import uuid
from datetime import date, datetime
from decimal import Decimal

from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator

from app.models.loan import LoanStatus, RateType


# ---------- InterestRateHistory ----------
class InterestRateHistoryBase(BaseModel):
    effective_start_date: date
    effective_end_date: date | None = None
    annual_rate: Decimal = Field(..., gt=0, lt=100)
    rate_basis: str | None = None
    rate_table_name: str | None = None


class InterestRateHistoryCreate(InterestRateHistoryBase):
    pass


class InterestRateHistoryRead(InterestRateHistoryBase):
    model_config = ConfigDict(from_attributes=True)
    id: uuid.UUID
    loan_id: uuid.UUID
    is_deleted: bool = False


# ---------- Loan ----------
class GracePrincipalPayment(BaseModel):
    """거치기간 중 원금상환 1건 — 거치기간의 이자 납입일(상환예정일)에 원금을 함께 갚는다."""
    due_date: date
    amount: int = Field(..., gt=0)


def check_grace_payments(payments, grace_start, grace_end, assigned_amount) -> None:
    if not payments:
        return
    if not (grace_start and grace_end):
        raise ValueError("거치기간 중 원금상환은 거치기간(시작·종료일)을 넣어야 입력할 수 있습니다.")
    dates = [p.due_date for p in payments]
    if len(set(dates)) != len(dates):
        raise ValueError("거치기간 중 원금상환에 같은 날짜가 두 번 있습니다.")
    for d in dates:
        if not (grace_start < d <= grace_end):
            raise ValueError(f"거치기간 중 원금상환일 {d}이(가) 거치기간({grace_start} ~ {grace_end}) 밖입니다.")
    if assigned_amount is not None and sum(p.amount for p in payments) >= assigned_amount:
        raise ValueError("거치기간 중 원금상환 합계가 배정금액보다 작아야 합니다.")


class InterestAdjustment(BaseModel):
    """회차 조정 1건 — 기존 엑셀의 예외 금액을 그대로 이관할 때(2026-11-29). 그 상환일의 원금·이자를 이 금액으로(비우면 그대로)."""
    due_date: date
    principal: int | None = Field(default=None, ge=0)
    interest: int | None = Field(default=None, ge=0)
    reason: str | None = Field(default=None, max_length=200)

    @model_validator(mode="after")
    def _one(self):
        if self.principal is None and self.interest is None:
            raise ValueError("회차 조정은 원금·이자 중 하나 이상 적어야 합니다.")
        return self


def check_interest_adjustments(items) -> None:
    dates = [a.due_date for a in items or []]
    if len(set(dates)) != len(dates):
        raise ValueError("회차 이자 조정에 같은 상환일이 두 번 있습니다.")


def check_first_interest_date(first, grace_start, grace_end) -> None:
    if first is None:
        return
    if not (grace_start and grace_end):
        raise ValueError("첫 이자납입일은 거치기간(시작·종료일)이 있을 때만 지정할 수 있습니다.")
    if not (grace_start < first <= grace_end):
        raise ValueError(f"첫 이자납입일 {first}이(가) 거치기간({grace_start} ~ {grace_end}) 밖입니다.")


class LoanBase(BaseModel):
    dormitory_id: uuid.UUID
    fund_id: uuid.UUID
    loan_code: str = Field(..., max_length=30)
    assigned_amount: int = Field(..., gt=0)
    assigned_date: date
    rate_type: RateType
    repay_cycle_code_id: uuid.UUID
    repay_method_code_id: uuid.UUID
    grace_type_code_id: uuid.UUID | None = None
    grace_start_date: date | None = None
    grace_end_date: date | None = None
    principal_repay_start_date: date
    repay_period_months: int = Field(..., gt=0)
    interest_rounding: Literal["ROUND", "ROUNDDOWN", "ROUNDDOWN10"] = "ROUND"
    principal_rounding: Literal["ROUND", "ROUNDDOWN", "ROUNDDOWN10"] = "ROUND"   # 원금균등 회차당 원금
    grace_principal_payments: list[GracePrincipalPayment] = []
    first_interest_date: date | None = None                       # 비우면 지급일 다음 상환일
    interest_adjustments: list[InterestAdjustment] = []           # 기존 엑셀 예외(최초 원리금 테이블에만 적용)

    @field_validator("grace_principal_payments", "interest_adjustments", mode="before")
    @classmethod
    def _none_to_list(cls, v):
        return v or []

    @model_validator(mode="after")
    def check_grace_dates(self):
        if (self.grace_start_date is None) != (self.grace_end_date is None):
            raise ValueError("거치시작일과 거치종료일은 둘 다 입력하거나 둘 다 비워야 합니다.")
        if (
            self.grace_start_date
            and self.grace_end_date
            and self.grace_start_date > self.grace_end_date
        ):
            raise ValueError("거치종료일은 거치시작일보다 빠를 수 없습니다.")
        check_grace_payments(sorted(self.grace_principal_payments, key=lambda p: p.due_date),
                             self.grace_start_date, self.grace_end_date, self.assigned_amount)
        check_first_interest_date(self.first_interest_date, self.grace_start_date, self.grace_end_date)
        check_interest_adjustments(self.interest_adjustments)
        return self


class LoanCreate(LoanBase):
    # 최초 등록 시 금리이력 1건을 함께 입력(배정 시점 적용금리)
    initial_rate: InterestRateHistoryCreate


class LoanUpdate(BaseModel):
    assigned_amount: int | None = None
    grace_start_date: date | None = None
    grace_end_date: date | None = None
    principal_repay_start_date: date | None = None
    repay_period_months: int | None = None
    grace_principal_payments: list[GracePrincipalPayment] | None = None
    first_interest_date: date | None = None
    interest_adjustments: list[InterestAdjustment] | None = None
    status: LoanStatus | None = None
    change_reason: str | None = Field(default=None, max_length=500, description="변경사유(변경이력에 기록)")


class LoanRead(LoanBase):
    model_config = ConfigDict(from_attributes=True)
    id: uuid.UUID
    status: LoanStatus
    closed_by_full_repayment: bool = False   # 전액 조기상환 적용 중 → 화면 상태 '종료'
    refinance_label: str | None = None        # 대환 표기: 신규 '공자 대환'·'공자 일부 대환' / 일부 대환한 기존 '대환대출'
    refinanced_from_id: uuid.UUID | None = None
    refinanced_from_code: str | None = None   # 신규 차입금: 대환 전 차입금 코드
    refinanced_to: list[dict] = []            # 기존 차입금: 대환으로 만든 신규 차입금 [{id, loan_code, refi_type, amount, event_date}]
    created_at: datetime
    rate_history: list[InterestRateHistoryRead] = []
