import uuid
from datetime import date

from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy import select
from sqlalchemy.orm import Session, selectinload

from app.core.database import get_db
from app.api.v1.access import get_accessible_loan
from app.core.security import get_current_user, require_roles
from app.domain.audit import record_audit
from app.models.schedule import RepaymentScheduleVersion
from app.domain.rate_service import RateNotRegisteredError, get_applicable_rate
from app.models.loan import InterestRateHistory, Loan
from app.models.organization import Dormitory, User, UserRole
from app.schemas.loan import (
    InterestRateHistoryCreate,
    InterestRateHistoryRead,
    LoanCreate,
    LoanRead,
    LoanUpdate,
)

router = APIRouter(prefix="/loans", tags=["차입금"])

WRITE_ROLES = (UserRole.SYSTEM_ADMIN, UserRole.FOUNDATION_FUND_MANAGER)
CONTRACT_FIELDS = {"assigned_amount", "grace_start_date", "grace_end_date", "principal_repay_start_date", "repay_period_months",
                   "grace_principal_payments", "first_interest_date", "interest_adjustments"}


def grace_payments_json(payments) -> list | None:
    """거치기간 중 원금상환 → DB(JSON) 저장 형식. 날짜순, 없으면 None."""
    if not payments:
        return None
    items = [p if isinstance(p, dict) else p.model_dump() for p in payments]
    return [{"due_date": str(p["due_date"]), "amount": int(p["amount"])} for p in sorted(items, key=lambda p: str(p["due_date"]))]


def interest_adjustments_json(items) -> list | None:
    """회차 이자 조정 → DB(JSON) 저장 형식. 날짜순, 없으면 None."""
    if not items:
        return None
    rows = [a if isinstance(a, dict) else a.model_dump() for a in items]
    num = lambda x: None if x is None else int(x)  # noqa: E731
    return [{"due_date": str(a["due_date"]), "principal": num(a.get("principal")), "interest": num(a.get("interest")),
             "reason": a.get("reason") or ""} for a in sorted(rows, key=lambda a: str(a["due_date"]))]


def _loan_query():
    return select(Loan).options(selectinload(Loan.rate_history))


@router.get("", response_model=list[LoanRead])
def list_loans(
    dormitory_id: uuid.UUID | None = None,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    stmt = _loan_query().where(Loan.is_deleted.is_(False))

    if current_user.role == UserRole.SPC_MANAGER:
        if current_user.spc_id is None:
            return []
        stmt = stmt.join(Dormitory, Dormitory.id == Loan.dormitory_id).where(
            Dormitory.spc_id == current_user.spc_id
        )

    if dormitory_id:
        stmt = stmt.where(Loan.dormitory_id == dormitory_id)

    return db.execute(stmt).scalars().unique().all()


@router.post("", response_model=LoanRead, status_code=201)
def create_loan(
    payload: LoanCreate,
    db: Session = Depends(get_db),
    current_user: User = Depends(require_roles(*WRITE_ROLES)),
):
    dormitory = db.get(Dormitory, payload.dormitory_id)
    if dormitory is None or dormitory.is_deleted:
        raise HTTPException(status_code=404, detail="기숙사를 찾을 수 없습니다.")

    existing = db.execute(select(Loan).where(Loan.loan_code == payload.loan_code)).scalar_one_or_none()
    if existing:
        raise HTTPException(status_code=409, detail="이미 등록된 차입금 코드입니다.")

    data = payload.model_dump(exclude={"initial_rate"})
    data["grace_principal_payments"] = grace_payments_json(payload.grace_principal_payments)
    data["interest_adjustments"] = interest_adjustments_json(payload.interest_adjustments)
    loan = Loan(**data, created_by=current_user.id)
    db.add(loan)
    db.flush()  # loan.id 확보

    rate = InterestRateHistory(
        loan_id=loan.id,
        **payload.initial_rate.model_dump(),
        created_by=current_user.id,
    )
    db.add(rate)
    db.commit()
    db.refresh(loan)
    return db.execute(_loan_query().where(Loan.id == loan.id)).scalar_one()


@router.get("/refinance-code")
def refinance_code(assigned_date: date, fund_id: uuid.UUID, db: Session = Depends(get_db),
                   current_user: User = Depends(get_current_user)):
    """대환 후 신규 차입금 코드 미리보기 — '배정일-재원약칭-번호'(같은 앞부분이 있으면 01, 02 …)."""
    from app.domain.refinancing_service import next_refinance_code
    from app.models.reference import Fund
    fund = db.get(Fund, fund_id)
    if fund is None:
        raise HTTPException(status_code=404, detail="재원을 찾을 수 없습니다.")
    return {"loan_code": next_refinance_code(db, assigned_date, fund.fund_name)}


@router.get("/{loan_id}", response_model=LoanRead)
def get_loan(
    loan_id: uuid.UUID,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    loan = db.execute(_loan_query().where(Loan.id == loan_id)).scalar_one_or_none()
    if loan is None or loan.is_deleted:
        raise HTTPException(status_code=404, detail="차입금을 찾을 수 없습니다.")

    if current_user.role == UserRole.SPC_MANAGER:
        dormitory = db.get(Dormitory, loan.dormitory_id)
        if dormitory is None or dormitory.spc_id != current_user.spc_id:
            raise HTTPException(status_code=403, detail="해당 차입금에 대한 접근 권한이 없습니다.")

    # 전액 조기상환이 적용돼 있으면 화면 상태는 '종료'(이벤트 취소·삭제 시 자동으로 진행중)
    from app.domain.loan_filters import full_repaid_exists
    loan.closed_by_full_repayment = bool(db.execute(select(full_repaid_exists()).where(Loan.id == loan.id)).scalar())
    # 대환 연결(2026-12-01 재설계: 대환 후 테이블은 별도 신규 차입금)
    from app.domain.refinancing_service import refinance_labels
    from app.models.event import LoanEvent, LoanEventStatus, Refinancing
    loan.refinance_label = refinance_labels(db, [loan.id]).get(loan.id)
    src = db.get(Loan, loan.refinanced_from_loan_id) if loan.refinanced_from_loan_id else None
    loan.refinanced_from_id = src.id if src and not src.is_deleted else None
    loan.refinanced_from_code = src.loan_code if src and not src.is_deleted else None
    loan.refinanced_to = [
        {"id": str(nl.id), "loan_code": nl.loan_code, "refi_type": r.refi_type, "amount": r.converted_amount,
         "event_date": ev.event_date.isoformat()}
        for r, ev, nl in db.execute(
            select(Refinancing, LoanEvent, Loan).join(LoanEvent, LoanEvent.id == Refinancing.loan_event_id)
            .join(Loan, Loan.id == Refinancing.new_loan_id)
            .where(LoanEvent.loan_id == loan.id, LoanEvent.status == LoanEventStatus.APPLIED,
                   LoanEvent.is_deleted.is_(False), Loan.is_deleted.is_(False))
            .order_by(LoanEvent.event_date)).all()]
    return loan


@router.put("/{loan_id}", response_model=LoanRead)
def update_loan(
    loan_id: uuid.UUID,
    payload: LoanUpdate,
    db: Session = Depends(get_db),
    current_user: User = Depends(require_roles(*WRITE_ROLES)),
):
    loan = db.get(Loan, loan_id)
    if loan is None or loan.is_deleted:
        raise HTTPException(status_code=404, detail="차입금을 찾을 수 없습니다.")

    changes = payload.model_dump(exclude_unset=True, exclude={"change_reason"})
    if "grace_principal_payments" in changes:
        from app.schemas.loan import GracePrincipalPayment, check_grace_payments
        gp = [GracePrincipalPayment(**p) for p in (changes["grace_principal_payments"] or [])]
        try:
            check_grace_payments(sorted(gp, key=lambda p: p.due_date), changes.get("grace_start_date", loan.grace_start_date),
                                 changes.get("grace_end_date", loan.grace_end_date), changes.get("assigned_amount", loan.assigned_amount))
        except ValueError as e:
            raise HTTPException(status_code=422, detail=str(e))
        changes["grace_principal_payments"] = grace_payments_json(gp)
    if "first_interest_date" in changes:
        from app.schemas.loan import check_first_interest_date
        try:
            check_first_interest_date(changes["first_interest_date"], changes.get("grace_start_date", loan.grace_start_date),
                                      changes.get("grace_end_date", loan.grace_end_date))
        except ValueError as e:
            raise HTTPException(status_code=422, detail=str(e))
    if "interest_adjustments" in changes:
        from app.schemas.loan import InterestAdjustment, check_interest_adjustments
        ia = [InterestAdjustment(**a) for a in (changes["interest_adjustments"] or [])]
        try:
            check_interest_adjustments(ia)
        except ValueError as e:
            raise HTTPException(status_code=422, detail=str(e))
        changes["interest_adjustments"] = interest_adjustments_json(ia)
    contract_fields = set(changes) & CONTRACT_FIELDS
    if contract_fields:
        # §50: 기존 데이터를 임의로 덮어쓰지 않는다 — 원리금 테이블이 이미 있으면 계약조건은 이벤트로만 변경
        has_schedule = db.execute(
            select(RepaymentScheduleVersion.id).where(RepaymentScheduleVersion.loan_id == loan_id,
                                                      RepaymentScheduleVersion.is_deleted.is_(False))
        ).first()
        if has_schedule:
            raise HTTPException(
                status_code=422,
                detail=f"원리금 테이블이 이미 생성된 차입금의 계약조건({', '.join(sorted(contract_fields))})은 "
                       "직접 수정할 수 없습니다. 조기상환·유예·금리변동 등 이벤트로 처리하세요.",
            )

    for field, value in changes.items():
        before = getattr(loan, field)
        if before == value:
            continue
        record_audit(db, table_name="loan", record_id=loan.id, loan_id=loan.id, action="UPDATE",
                     user_id=current_user.id, field=field, before=before, after=value, reason=payload.change_reason)
        setattr(loan, field, value)
    loan.updated_by = current_user.id
    db.commit()
    return db.execute(_loan_query().where(Loan.id == loan_id)).scalar_one()


@router.post("/{loan_id}/rate-history", response_model=InterestRateHistoryRead, status_code=201)
def add_rate_history(
    loan_id: uuid.UUID,
    payload: InterestRateHistoryCreate,
    db: Session = Depends(get_db),
    current_user: User = Depends(require_roles(*WRITE_ROLES)),
):
    """
    7번 요구사항: 금리는 '현재금리 1개'가 아니라 이력으로 관리.
    (실제 금리변동 이벤트에 따른 버전 생성은 Phase 7에서 LOAN_EVENT와 함께 구현 예정 —
    여기서는 기준정보로서의 이력 추가만 제공)
    """
    loan = db.get(Loan, loan_id)
    if loan is None or loan.is_deleted:
        raise HTTPException(status_code=404, detail="차입금을 찾을 수 없습니다.")

    rate = InterestRateHistory(loan_id=loan_id, **payload.model_dump(), created_by=current_user.id)
    db.add(rate)
    db.commit()
    db.refresh(rate)
    return rate


@router.get("/{loan_id}/applicable-rate")
def get_rate_as_of(
    loan_id: uuid.UUID,
    as_of_end_date: date,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """
    1단계에서 실데이터로 검증한 규칙 그대로: 회차의 이자계산종료일 기준 적용금리 조회.
    Phase 3 계산엔진이 회차별로 호출하게 될 핵심 조회 API.
    """
    get_accessible_loan(db, loan_id, current_user)
    try:
        rate = get_applicable_rate(db, loan_id, as_of_end_date)
    except RateNotRegisteredError as e:
        raise HTTPException(status_code=422, detail=str(e))
    return {"loan_id": loan_id, "as_of_end_date": as_of_end_date, "annual_rate": rate}
