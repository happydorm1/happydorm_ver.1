"""
대환대출 처리 (2026-12-01 재설계) — 대환 전·후 원리금 테이블을 '별도 차입금'으로 관리한다.

[전액 대환]
  - 기존 차입금: 대환일까지의 테이블만 남기고 종료. 대환일에 잔여원금 전액을 '대환 이관' 행(REFINANCE_OUT)으로
    넘겨 잔액 0 → 상태 '상환종료(대환)'(REFINANCED_OUT). 대환일 이후 회차는 없어진다.
  - 신규 차입금: 같은 기숙사, 새 재원·금리, 배정금액 = 이관 잔액. 상환조건은 담당자가 '신규등록'처럼 입력.
    코드 = '배정일-재원약칭-번호'(예: 2024-02-29-주택-00, 같은 앞부분이 있으면 01, 02 …). 표기 '공자 대환'.
[일부 대환]
  - 기존 차입금: 이벤트로 새 버전(이력 보존). 대환일에 대환금액만 '대환 이관' 행으로 넘기고,
    남은 회차(거치·상환 구조 그대로)를 줄어든 잔액으로 다시 계산. 화면 상태 '대환대출'.
  - 신규 차입금: 배정금액 = 대환금액, 나머지는 전액 대환과 같다. 표기 '공자 일부 대환'.
공통
  - 대환일이 상환일 사이면, 직전 상환일~대환일 경과이자를 기존 금리로 대환일에 정산한다(조기상환과 같은 규칙).
  - '대환 이관' 원금은 기숙사가 내는 돈이 아니므로 안내문·수납·상환예정액 집계에서 빠진다(schedule_amounts).
  - 이벤트 취소·삭제 시 신규 차입금을 숨기고 기존 차입금 상태를 되돌린다(신규 차입금에 이후 이력이 없을 때만).
  - 예전 방식(같은 원장 재원·금리 교체)으로 적용된 기존 이벤트도 그대로 취소·삭제된다(Refinancing.new_loan_id 없음).
"""
import uuid
from datetime import date

from pydantic import ValidationError
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.domain.rate_service import get_applicable_rate
from app.domain.schedule_service import ScheduleGenerationError, _months_per_period, generate_initial_schedule
from app.domain.version_utils import copy_row, get_current_version, start_next_version
from app.engine import schedule_engine as engine
from app.engine.schedule_engine import calc_simple_interest, days_between, split_at_year_end
from app.models.event import LoanEvent, LoanEventStatus, LoanEventType, Refinancing
from app.models.loan import InterestRateHistory, Loan, LoanStatus
from app.models.reference import Code, Fund, InterestMethod
from app.models.schedule import RepaymentScheduleRow, RowType, ScheduleVersionStatus


class RefinancingError(Exception):
    pass


def fund_short(fund_name: str) -> str:
    """재원 약칭 — 차입금 코드·상태 표기에 쓴다(주택도시기금 → 주택, 공공자금관리기금 → 공자)."""
    if "주택" in fund_name:
        return "주택"
    if "공공" in fund_name or "공자" in fund_name:
        return "공자"
    return fund_name.replace("기금", "")[:4] or fund_name


def next_refinance_code(db: Session, assigned_date: date, fund_name: str) -> str:
    """'배정일-재원약칭-번호' — 같은 앞부분 코드가 있으면 번호를 하나씩 올린다(00, 01, 02 …)."""
    prefix = f"{assigned_date.isoformat()}-{fund_short(fund_name)}-"
    used = set(db.execute(select(Loan.loan_code).where(Loan.loan_code.like(prefix + "%"))).scalars())
    n = 0
    while f"{prefix}{n:02d}" in used:
        n += 1
    return f"{prefix}{n:02d}"


def refinance_label(refi_type: str, old_fund_name: str) -> str:
    """신규 차입금 상태 표기 — '공자 대환' / '공자 일부 대환'."""
    return f"{fund_short(old_fund_name)} {'대환' if refi_type == 'FULL' else '일부 대환'}"


def _is_equal_principal(fund: Fund, method_code: Code | None) -> bool:
    return fund.interest_method == InterestMethod.SIMPLE or bool(method_code and method_code.code == "EQUAL_PRINCIPAL")


def _row(version_id, seq, due, start, end, days, inst, bb, principal, interest, ba, rate, rtype, remark, by, memo=None):
    return RepaymentScheduleRow(
        version_id=version_id, seq_no=seq, due_date=due, interest_calc_start=start, interest_calc_end=end,
        days=days, installment_no=inst, balance_before=bb, principal_amount=principal, interest_amount=interest,
        unpaid_interest_amount=0, balance_after=ba, applied_rate=rate, row_type=rtype, remark=remark,
        memo_interest=memo, created_by=by,
    )


def _tail_after_partial(db, loan, fund, method_code, months, next_rows, start: date, new_balance: int, completed: int):
    """일부 대환 뒤 남은 회차를 줄어든 잔액으로 다시 만든다 — 남은 거치(이자만) 회차와 원금상환 회차 수·날짜는 그대로."""
    def rate_lookup(as_of: date) -> float:
        return float(get_applicable_rate(db, loan.id, as_of))

    inst_dues = sorted({r.due_date for r in next_rows if r.installment_no is not None})
    grace_dues = sorted({r.due_date for r in next_rows if r.installment_no is None and (not inst_dues or r.due_date < inst_dues[0])})
    if any(r.principal_amount > 0 for r in next_rows if r.installment_no is None and r.due_date in grace_dues):
        raise RefinancingError("대환일 뒤 거치기간 중 원금상환 예정이 있어 일부 대환을 자동 계산할 수 없습니다.")
    rows: list[engine.ScheduleRow] = []
    period_start = start
    if grace_dues:
        rows += engine.generate_grace_period_rows(
            assigned_amount=new_balance, start_date=start, grace_end_date=grace_dues[-1], months_per_period=months,
            rate_lookup=rate_lookup, rounding=loan.interest_rounding, first_due_date=grace_dues[0])
        period_start = grace_dues[-1]
    if inst_dues:
        if _is_equal_principal(fund, method_code):
            rows += engine.generate_equal_principal_schedule(
                balance_start=new_balance, assigned_amount=new_balance, first_due_date=inst_dues[0],
                total_installments=len(inst_dues), months_per_period=months, rate_lookup=rate_lookup,
                period_start_date=period_start, rounding=loan.interest_rounding, principal_rounding=loan.principal_rounding)
        else:
            rows += engine.generate_equal_payment_schedule(
                balance_start=new_balance, first_due_date=inst_dues[0], total_installments=len(inst_dues),
                months_per_period=months, rate_lookup=rate_lookup, period_start_date=period_start,
                rounding=loan.interest_rounding)
    for r in rows:
        if r.installment_no:
            r.installment_no += completed
    return rows


def apply_refinancing(
    db: Session,
    loan_id: uuid.UUID,
    *,
    refi_type: str,
    event_date: date,
    new_fund_id: uuid.UUID,
    new_annual_rate,
    rate_table_name: str | None,
    converted_amount: int | None,
    new_loan: dict | None,
    reason: str | None,
    created_by: uuid.UUID | None,
    remaining_amount: int | None = None,   # 예전 일부대환(잔류·재합류) 입력 — 더 이상 쓰지 않음
    rejoin_date: date | None = None,
) -> LoanEvent:
    from app.schemas.loan import LoanCreate   # 순환 import 방지

    loan = db.get(Loan, loan_id)
    if loan is None or loan.is_deleted:
        raise RefinancingError("차입금을 찾을 수 없습니다.")
    if loan.status != LoanStatus.ACTIVE:
        raise RefinancingError("진행 중인 차입금만 대환할 수 있습니다.")
    new_fund = db.get(Fund, new_fund_id)
    if new_fund is None or not new_fund.is_active:
        raise RefinancingError("새 재원을 찾을 수 없습니다.")
    if refi_type not in ("FULL", "PARTIAL"):
        raise RefinancingError("대환 방식은 전액(FULL) 또는 일부(PARTIAL)여야 합니다.")
    if not new_loan:
        raise RefinancingError("대환 후 신규 차입금의 상환조건(상환주기·상환유형·원금상환시작일·상환기간 등)을 입력하세요.")

    current = get_current_version(db, loan_id)
    old_rows = sorted(current.rows, key=lambda r: r.seq_no)
    if any(r.row_type == RowType.DEFERRAL_RECOVERY for r in old_rows):
        raise RefinancingError("상환유예 회수가 진행 중인 차입금은 대환을 자동 계산할 수 없습니다.")
    if any(r.row_type == RowType.REFINANCE_OUT for r in old_rows if r.due_date > event_date):
        raise RefinancingError("대환일 뒤에 이미 다른 대환 이관이 있습니다.")
    try:
        months = _months_per_period(db, loan.repay_cycle_code_id)
    except ScheduleGenerationError as e:
        raise RefinancingError(str(e))

    prev_rows = [r for r in old_rows if r.due_date <= event_date]
    next_rows = [r for r in old_rows if r.due_date > event_date]
    if not next_rows:
        raise RefinancingError("대환일 뒤에 남은 상환회차가 없습니다.")
    prev_due = max((r.due_date for r in prev_rows), default=loan.assigned_date)
    balance = prev_rows[-1].balance_after if prev_rows else loan.assigned_amount
    if balance <= 0:
        raise RefinancingError("이미 상환이 끝난 차입금입니다.")
    completed = max(((r.installment_no or 0) for r in prev_rows), default=0)

    if refi_type == "FULL":
        amount = balance
    else:
        if not converted_amount or converted_amount <= 0:
            raise RefinancingError("일부 대환은 대환금액을 넣어야 합니다.")
        if converted_amount >= balance:
            raise RefinancingError(f"대환금액({converted_amount:,}원)이 대환일 잔여원금({balance:,}원) 이상입니다. 전액 대환으로 처리하세요.")
        amount = converted_amount

    old_fund = db.get(Fund, loan.fund_id)
    method_code = db.get(Code, loan.repay_method_code_id)

    # ---- 신규 차입금 조건 확인(신규등록과 같은 검사)
    terms = dict(new_loan)
    assigned_date = date.fromisoformat(str(terms.get("assigned_date") or event_date.isoformat()))
    code = (terms.get("loan_code") or "").strip() or next_refinance_code(db, assigned_date, new_fund.fund_name)
    if db.execute(select(Loan.id).where(Loan.loan_code == code)).first():
        raise RefinancingError(f"이미 쓰고 있는 차입금 코드입니다: {code}")
    try:
        create = LoanCreate.model_validate({
            **{k: v for k, v in terms.items() if k not in ("loan_code", "assigned_date", "initial_rate")},
            "dormitory_id": str(loan.dormitory_id), "fund_id": str(new_fund.id), "loan_code": code,
            "assigned_amount": amount, "assigned_date": assigned_date.isoformat(),
            "initial_rate": {"effective_start_date": assigned_date.isoformat(), "annual_rate": str(new_annual_rate),
                             "rate_table_name": rate_table_name,
                             "rate_basis": f"대환대출({refinance_label(refi_type, old_fund.fund_name)}) — 기존 {loan.loan_code}"},
        })
    except ValidationError as e:
        msg = "; ".join(err.get("msg", "") for err in e.errors())
        raise RefinancingError(f"신규 차입금 조건을 확인하세요: {msg}")
    if create.principal_repay_start_date <= assigned_date:
        raise RefinancingError("신규 차입금의 원금상환시작일은 배정일(대환일) 이후여야 합니다.")

    try:
        return _apply(db, loan, current, prev_rows, next_rows, prev_due, balance, completed, amount, refi_type, event_date,
                      new_fund, new_annual_rate, old_fund, method_code, months, code, create, reason, created_by)
    except Exception:
        db.rollback()
        raise


def _apply(db, loan, current, prev_rows, next_rows, prev_due, balance, completed, amount, refi_type, event_date,
           new_fund, new_annual_rate, old_fund, method_code, months, code, create, reason, created_by):
    loan_id = loan.id
    # ---- 기존 차입금 새 버전
    label = "대환대출(전액)" if refi_type == "FULL" else "대환대출(일부)"
    new_version = start_next_version(db, current, label, created_by)
    seq = 0
    for old in prev_rows:
        seq += 1
        db.add(copy_row(old, new_version.id, seq, created_by))

    cur_rate = float(get_applicable_rate(db, loan_id, event_date))
    if event_date > prev_due:   # 직전 상환일 ~ 대환일 경과이자(기존 금리) 정산
        for s, e in split_at_year_end(prev_due, event_date):
            seq += 1
            rate = float(get_applicable_rate(db, loan_id, e))
            db.add(_row(new_version.id, seq, event_date, s, e, days_between(s, e), None, balance, 0,
                        calc_simple_interest(balance, days_between(s, e), rate, loan.interest_rounding), balance, rate,
                        RowType.NORMAL, "대환일까지 경과이자(기존 재원·금리)", created_by))

    seq += 1
    word = "전액 대환" if refi_type == "FULL" else "일부 대환"
    db.add(_row(new_version.id, seq, event_date, event_date, event_date, 0, None, balance, amount, 0, balance - amount,
                cur_rate, RowType.REFINANCE_OUT,
                f"{word} — {amount:,}원을 신규 차입금 {code}({new_fund.fund_name} {float(new_annual_rate)}%)로 이관(기숙사 납부 아님)",
                created_by))

    tail_principal = 0
    final_balance = balance - amount
    if refi_type == "PARTIAL":
        start = max(prev_due, event_date)
        try:
            tail = _tail_after_partial(db, loan, old_fund, method_code, months, next_rows, start, balance - amount, completed)
        except ValueError as e:
            raise RefinancingError(str(e))
        for i, r in enumerate(tail):
            seq += 1
            remark = r.remark
            if i == 0:
                remark = ((remark + " / ") if remark else "") + f"일부 대환 후 잔액({balance - amount:,}원) 기준 재계산"
            db.add(_row(new_version.id, seq, r.due_date, r.interest_calc_start, r.interest_calc_end, r.days, r.installment_no,
                        r.balance_before, r.principal_amount, r.interest_amount, r.balance_after, r.applied_rate,
                        RowType(r.row_type), remark, created_by, memo=r.memo_interest))
            tail_principal += r.principal_amount
        final_balance = tail[-1].balance_after if tail else balance - amount

    errors = []
    if sum(r.principal_amount for r in prev_rows) + amount + tail_principal != loan.assigned_amount:
        errors.append("총 원금상환액(대환 이관 포함)이 배정금액과 일치하지 않습니다.")
    if final_balance != 0:
        errors.append(f"최종 잔여원금이 0원이 아닙니다({final_balance:,}).")
    new_version.status = ScheduleVersionStatus.NORMAL if not errors else ScheduleVersionStatus.NEEDS_REVIEW
    new_version.validation_errors = errors or None

    # ---- 신규 차입금 + 원리금 테이블
    from app.api.v1.loan import grace_payments_json, interest_adjustments_json
    data = create.model_dump(exclude={"initial_rate"})
    data["grace_principal_payments"] = grace_payments_json(create.grace_principal_payments)
    data["interest_adjustments"] = interest_adjustments_json(create.interest_adjustments)
    nl = Loan(**data, created_by=created_by, refinanced_from_loan_id=loan.id)
    db.add(nl)
    db.flush()
    db.add(InterestRateHistory(loan_id=nl.id, **create.initial_rate.model_dump(), created_by=created_by))
    db.flush()
    try:
        generate_initial_schedule(db, nl.id, generated_by=created_by, commit=False)
    except (ScheduleGenerationError, ValueError) as e:
        raise RefinancingError(f"신규 차입금 원리금 테이블을 만들 수 없습니다: {e}")

    loan.refinanced_to_loan_id = nl.id
    if refi_type == "FULL":
        loan.status = LoanStatus.REFINANCED_OUT

    event = LoanEvent(loan_id=loan_id, event_type=LoanEventType.REFINANCING, event_date=event_date,
                      resulting_version_id=new_version.id, reason=reason, created_by=created_by)
    db.add(event)
    db.flush()
    db.add(Refinancing(loan_event_id=event.id, refi_type=refi_type, new_fund_id=new_fund.id, converted_amount=amount,
                       remaining_amount=balance - amount if refi_type == "PARTIAL" else None, rejoin_date=None,
                       new_annual_rate=new_annual_rate, old_fund_id=loan.fund_id, new_loan_id=nl.id,
                       created_by=created_by))
    db.commit()
    db.refresh(event)
    return event


# ------------------------------------------------------------------ 취소·삭제 때 되돌리기
def refinance_detach(db: Session, refi: Refinancing, old_loan: Loan, *, tag: str, user_id, reason: str, hide) -> dict:
    """신규 차입금을 숨기고 기존 차입금 상태를 되돌린다. hide(loan, tag)가 숨김 처리(코드 비우기 포함)를 맡는다."""
    new_loan = db.get(Loan, refi.new_loan_id)
    out: dict = {"old_status": old_loan.status.value,
                 "old_refinanced_to": str(old_loan.refinanced_to_loan_id) if old_loan.refinanced_to_loan_id else None}
    if new_loan is not None and not new_loan.is_deleted:
        busy = db.execute(select(LoanEvent.id).where(LoanEvent.loan_id == new_loan.id, LoanEvent.is_deleted.is_(False),
                                                     LoanEvent.status == LoanEventStatus.APPLIED)).first()
        if busy:
            raise RefinancingError(f"신규 차입금 {new_loan.loan_code}에 적용된 이벤트가 있습니다. 그 이벤트를 먼저 취소하세요.")
        from app.models.document import GeneratedDocument
        docs = [d for d in db.execute(select(GeneratedDocument).where(GeneratedDocument.is_deleted.is_(False))).scalars()
                if any(s.get("loan_id") == str(new_loan.id) for s in (d.generated_data or {}).get("sources", []))]
        if docs:
            raise RefinancingError(f"신규 차입금 {new_loan.loan_code}로 발송한 안내문이 있습니다. 안내문을 먼저 삭제하세요.")
        out["new_loan"] = hide(new_loan, tag)
    old_loan.status = LoanStatus.ACTIVE
    prev_refi = db.execute(
        select(Refinancing).join(LoanEvent, LoanEvent.id == Refinancing.loan_event_id)
        .where(LoanEvent.loan_id == old_loan.id, LoanEvent.status == LoanEventStatus.APPLIED, LoanEvent.is_deleted.is_(False),
               Refinancing.id != refi.id, Refinancing.new_loan_id.is_not(None))
        .order_by(LoanEvent.created_at.desc())
    ).scalars().first()
    old_loan.refinanced_to_loan_id = prev_refi.new_loan_id if prev_refi else None
    return out


def refinance_reattach(db: Session, old_loan: Loan, side: dict, unhide) -> None:
    """refinance_detach를 되돌린다(삭제 기록 복구 때)."""
    if side.get("new_loan"):
        unhide(side["new_loan"])
    if side.get("old_status"):
        old_loan.status = LoanStatus(side["old_status"])
    old_loan.refinanced_to_loan_id = uuid.UUID(side["old_refinanced_to"]) if side.get("old_refinanced_to") else None


def refinance_labels(db: Session, loan_ids) -> dict:
    """차입금별 대환 표기 — 신규 차입금: '공자 대환'·'공자 일부 대환', 일부 대환한 기존 차입금: '대환대출'.
    (전액 대환한 기존 차입금은 상태 REFINANCED_OUT = '상환종료(대환)'로 표기)"""
    ids = list(loan_ids)
    if not ids:
        return {}
    out: dict = {}
    q = (select(Refinancing, LoanEvent.loan_id, Fund.fund_name)
         .join(LoanEvent, LoanEvent.id == Refinancing.loan_event_id)
         .join(Fund, Fund.id == Refinancing.old_fund_id)
         .where(LoanEvent.status == LoanEventStatus.APPLIED, LoanEvent.is_deleted.is_(False),
                Refinancing.new_loan_id.is_not(None))
         .where((Refinancing.new_loan_id.in_(ids)) | (LoanEvent.loan_id.in_(ids))))
    for refi, old_id, old_fund_name in db.execute(q).all():
        out[refi.new_loan_id] = refinance_label(refi.refi_type, old_fund_name)
        if refi.refi_type == "PARTIAL" and old_id not in out:
            out[old_id] = "대환대출"
    return out
