"""
원리금 테이블 생성 서비스.
engine/schedule_engine.py(순수 계산)과 DB(Loan/InterestRateHistory/Code)를 연결한다.
"""
import uuid
from datetime import date

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.domain.rate_service import get_applicable_rate
from app.engine import schedule_engine as engine
from app.models.loan import Loan
from app.models.reference import Code, Fund, InterestMethod
from app.models.schedule import (
    RepaymentScheduleRow,
    RepaymentScheduleVersion,
    RowType,
    ScheduleVersionStatus,
)


def grace_payments_map(loan) -> dict[date, int]:
    """차입금의 '거치기간 중 원금상환'(JSON) → {상환예정일: 원금}."""
    return {date.fromisoformat(p["due_date"]): int(p["amount"]) for p in (loan.grace_principal_payments or [])}


class ScheduleGenerationError(Exception):
    pass


def apply_interest_adjustments(rows: list, adjustments: list | None) -> None:
    """
    회차 조정(2026-11-29) — 기존 엑셀의 예외 금액(수기 보정 등)을 그대로 이관하기 위해 그 상환일의 원금·이자를 지정 금액으로 맞춘다.
    · 이자: 그 상환일에 실제로 받는 이자 합계 — 연말 분리 등으로 행이 여럿이면 마지막(청구) 행에서 차액을 더하거나 뺀다.
    · 원금: 그 상환일의 원금 — 차액만큼 이후 행의 잔액이 함께 바뀐다(이자는 다시 계산하지 않음 = 엑셀과 같게).
      원금 합계가 배정액과 같아야 하므로, 다른 회차에서 반대로 맞춘 조정이 함께 있어야 한다.
    최초 원리금 테이블(V1)에만 적용(금리변동 등으로 다시 계산되는 회차에는 적용하지 않음).
    """
    for a in sorted(adjustments or [], key=lambda x: x["due_date"]):
        d = date.fromisoformat(a["due_date"])
        billed = [r for r in rows if r.due_date == d and r.row_type != "YEAR_END_SPLIT_MEMO"]
        if not billed:
            raise ScheduleGenerationError(f"회차 조정의 상환일 {d}이(가) 원리금 테이블에 없습니다.")
        last = billed[-1]
        notes = []
        if a.get("interest") is not None:
            delta = int(a["interest"]) - sum(r.interest_amount for r in billed)
            if last.interest_amount + delta < 0:
                raise ScheduleGenerationError(f"회차 조정({d}, 이자 {int(a['interest']):,}원)이 연말 분리된 앞 구간 이자보다 작습니다.")
            if delta:
                last.interest_amount += delta
                notes.append(f"이자 조정 {delta:+,}원")
        if a.get("principal") is not None:
            delta = int(a["principal"]) - sum(r.principal_amount for r in billed)
            if delta:
                if last.principal_amount + delta < 0:
                    raise ScheduleGenerationError(f"회차 조정({d}, 원금 {int(a['principal']):,}원)이 음수가 됩니다.")
                last.principal_amount += delta
                hit = False
                for r in rows:                         # 이 행부터 뒤의 잔액을 차액만큼 옮긴다
                    if r is last:
                        r.balance_after -= delta
                        hit = True
                    elif hit:
                        r.balance_before -= delta
                        r.balance_after -= delta
                notes.append(f"원금 조정 {delta:+,}원")
        if notes:
            note = " · ".join(notes) + "(기존 엑셀)"
            last.remark = f"{last.remark} · {note}" if last.remark else note

def _months_per_period(db: Session, repay_cycle_code_id: uuid.UUID) -> int:
    code = db.get(Code, repay_cycle_code_id)
    if code is None or not code.extra_value or "periods_per_year" not in code.extra_value:
        raise ScheduleGenerationError("상환주기 코드에 periods_per_year 정보가 없습니다.")
    return 12 // code.extra_value["periods_per_year"]


def generate_initial_schedule(
    db: Session, loan_id: uuid.UUID, *, generated_by: uuid.UUID | None = None, commit: bool = True
) -> RepaymentScheduleVersion:
    """최초 상환계획(V1) 생성. 이미 버전이 있으면 에러 — 재계산은 이벤트(Phase 6~8)를 통해서만."""
    loan = db.get(Loan, loan_id)
    if loan is None or loan.is_deleted:
        raise ScheduleGenerationError("차입금을 찾을 수 없습니다.")

    existing = db.execute(
        select(RepaymentScheduleVersion).where(RepaymentScheduleVersion.loan_id == loan_id,
                                               RepaymentScheduleVersion.is_deleted.is_(False))
    ).first()
    if existing:
        raise ScheduleGenerationError("이미 생성된 원리금 테이블이 있습니다.")

    fund = db.get(Fund, loan.fund_id)
    method_code = db.get(Code, loan.repay_method_code_id)
    months_per_period = _months_per_period(db, loan.repay_cycle_code_id)

    def rate_lookup(as_of_end_date: date) -> float:
        return float(get_applicable_rate(db, loan_id, as_of_end_date))

    rows: list[engine.ScheduleRow] = []

    # 거치기간(거치기간 중 원금상환 포함)
    if loan.grace_start_date and loan.grace_end_date:
        try:
            grace_rows = engine.generate_grace_period_rows(
                assigned_amount=loan.assigned_amount,
                start_date=loan.grace_start_date,
                grace_end_date=loan.grace_end_date,
                months_per_period=months_per_period,
                rate_lookup=rate_lookup,
                rounding=loan.interest_rounding,
                principal_payments=grace_payments_map(loan),
                first_due_date=loan.first_interest_date,
            )
        except ValueError as e:
            raise ScheduleGenerationError(str(e))
        rows += grace_rows
        # 상환기간은 '마지막 거치 이자 납입일'부터 이어진다. 거치종료일이 납입일 사이(예: 12/31)에 있어도
        # 그 사이 기간이 빠지지 않게 한다(검증된 원본 사례는 거치종료일=마지막 납입일이라 결과 동일).
        period_start_date = grace_rows[-1].due_date if grace_rows else loan.grace_start_date
    else:
        period_start_date = loan.assigned_date

    total_installments = round(loan.repay_period_months / months_per_period)
    balance_after_grace = loan.assigned_amount - sum(r.principal_amount for r in rows)

    if fund.interest_method == InterestMethod.SIMPLE or (method_code and method_code.code == "EQUAL_PRINCIPAL"):
        rows += engine.generate_equal_principal_schedule(
            balance_start=balance_after_grace,
            assigned_amount=loan.assigned_amount,
            first_due_date=loan.principal_repay_start_date,
            total_installments=total_installments,
            months_per_period=months_per_period,
            rate_lookup=rate_lookup,
            period_start_date=period_start_date,
            rounding=loan.interest_rounding, principal_rounding=loan.principal_rounding,
        )
    else:
        rows += engine.generate_equal_payment_schedule(
            balance_start=balance_after_grace,   # 거치기간 중 원금상환이 있으면 남은 원금으로 원리금균등액을 계산
            first_due_date=loan.principal_repay_start_date,
            total_installments=total_installments,
            months_per_period=months_per_period,
            rate_lookup=rate_lookup,
            period_start_date=period_start_date,
            rounding=loan.interest_rounding,
        )

    apply_interest_adjustments(rows, loan.interest_adjustments)
    validation = engine.validate_schedule(rows, loan.assigned_amount)

    # 삭제(숨김)된 이전 테이블이 있으면 번호를 이어서 매긴다 — 이미 발급한 공문의 '근거 V1' 등과 헷갈리지 않게
    from sqlalchemy import func
    last_no = db.execute(select(func.max(RepaymentScheduleVersion.version_no))
                         .where(RepaymentScheduleVersion.loan_id == loan_id)).scalar() or 0
    version = RepaymentScheduleVersion(
        loan_id=loan_id,
        version_no=last_no + 1,
        generated_reason="최초생성",
        is_current=True,
        status=ScheduleVersionStatus.NORMAL if validation.is_valid else ScheduleVersionStatus.NEEDS_REVIEW,
        validation_errors=validation.errors or None,
        created_by=generated_by,
    )
    db.add(version)
    db.flush()

    for seq, r in enumerate(rows, start=1):
        db.add(
            RepaymentScheduleRow(
                version_id=version.id,
                seq_no=seq,
                due_date=r.due_date,
                interest_calc_start=r.interest_calc_start,
                interest_calc_end=r.interest_calc_end,
                days=r.days,
                installment_no=r.installment_no,
                balance_before=r.balance_before,
                principal_amount=r.principal_amount,
                interest_amount=r.interest_amount,
                unpaid_interest_amount=0,
                balance_after=r.balance_after,
                applied_rate=r.applied_rate,
                row_type=RowType(r.row_type),
                memo_interest=r.memo_interest,
                remark=r.remark,
                created_by=generated_by,
            )
        )

    if commit:
        db.commit()
        db.refresh(version)
    else:
        db.flush()
    return version
