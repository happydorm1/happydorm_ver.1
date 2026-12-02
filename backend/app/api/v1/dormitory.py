import uuid

from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.database import get_db
from app.core.security import get_current_user, require_roles
from app.models.organization import Dormitory, User, UserRole
from app.schemas.organization import DormitoryCreate, DormitoryRead, DormitoryUpdate

router = APIRouter(prefix="/dormitories", tags=["기숙사"])

WRITE_ROLES = (UserRole.SYSTEM_ADMIN, UserRole.FOUNDATION_FUND_MANAGER)


@router.get("", response_model=list[DormitoryRead])
def list_dormitories(
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    stmt = select(Dormitory).where(Dormitory.is_deleted.is_(False))

    # Row-level 권한: SPC 담당자는 자신의 SPC 소속 기숙사만 조회 가능 (ERD 설계 4-2 원칙)
    if current_user.role == UserRole.SPC_MANAGER:
        if current_user.spc_id is None:
            return []
        stmt = stmt.where(Dormitory.spc_id == current_user.spc_id)

    stmt = stmt.order_by(Dormitory.dormitory_name)
    return db.execute(stmt).scalars().all()


def _apply_account(db: Session, dormitory: Dormitory, bank: str, va: str, holder: str) -> None:
    """입금계좌 — 은행·가상계좌번호는 입금 식별정보, 예금주까지 있으면 안내문 입금계좌로도. 빈 값이면 지운다."""
    from app.core.crypto import encrypt_str
    from app.domain import deposit_service as dsvc
    if holder and not va:
        raise HTTPException(status_code=422, detail="예금주를 넣으려면 가상계좌번호도 넣어 주세요.")
    if va and not dsvc._acct(va):
        raise HTTPException(status_code=422, detail="가상계좌번호에 숫자가 없습니다.")
    if va:
        try:
            dsvc.check_ident_conflict(db, dormitory.id, va, None)
        except dsvc.DepositError as e:
            raise HTTPException(status_code=422, detail=str(e))
    dormitory.bank_name = bank or None
    dormitory.bank_virtual_account = encrypt_str(va) if va else None
    if va and holder:
        dormitory.bank_account = encrypt_str(f"{bank} {va}".strip())
        dormitory.account_holder = holder
    else:
        dormitory.bank_account = None
        dormitory.account_holder = None


def _account_view(d: Dormitory) -> dict:
    from app.core.crypto import decrypt_str
    return {"bank_name": d.bank_name, "virtual_account": decrypt_str(d.bank_virtual_account) if d.bank_virtual_account else None,
            "account_holder": d.account_holder}


@router.get("/admin-list")
def admin_dormitory_list(db: Session = Depends(get_db), current_user: User = Depends(require_roles(*WRITE_ROLES))):
    """관리자 › 기숙사 관리 — 삭제하지 않은 기숙사 전체와 SPC·담당자·입금계좌·차입금 수."""
    from sqlalchemy import func
    from app.models.loan import Loan
    from app.models.organization import SPC
    users = {u.id: u.name for u in db.execute(select(User)).scalars()}
    spcs = {s.id: s.spc_name for s in db.execute(select(SPC)).scalars()}
    counts = dict(db.execute(select(Loan.dormitory_id, func.count()).where(Loan.is_deleted.is_(False))
                             .group_by(Loan.dormitory_id)).all())
    out = []
    for d in db.execute(select(Dormitory).where(Dormitory.is_deleted.is_(False)).order_by(Dormitory.dormitory_name)).scalars():
        out.append({"id": str(d.id), "dormitory_name": d.dormitory_name, "school_name": d.school_name,
                    "project_type": d.project_type, "spc_id": str(d.spc_id), "spc_name": spcs.get(d.spc_id),
                    "manager_user_id": str(d.manager_user_id) if d.manager_user_id else None,
                    "manager_name": users.get(d.manager_user_id), "status": d.status.value,
                    "loan_count": counts.get(d.id, 0), "updated_at": d.updated_at.isoformat(), **_account_view(d)})
    return out


@router.post("", response_model=DormitoryRead, status_code=201)
def create_dormitory(
    payload: DormitoryCreate,
    db: Session = Depends(get_db),
    current_user: User = Depends(require_roles(*WRITE_ROLES)),
):
    acct = {k: (getattr(payload, k) or "").strip() for k in ("bank_name", "virtual_account", "account_holder")}
    dormitory = Dormitory(**payload.model_dump(exclude={"bank_name", "virtual_account", "account_holder"}),
                          created_by=current_user.id)
    if acct["virtual_account"] or acct["bank_name"] or acct["account_holder"]:
        # 입금계좌(선택) — 입금 식별정보에 저장, 예금주까지 있으면 안내문 입금계좌로도
        _apply_account(db, dormitory, acct["bank_name"], acct["virtual_account"], acct["account_holder"])
    db.add(dormitory)
    db.commit()
    db.refresh(dormitory)
    return dormitory


@router.get("/{dormitory_id}", response_model=DormitoryRead)
def get_dormitory(
    dormitory_id: uuid.UUID,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    dormitory = db.get(Dormitory, dormitory_id)
    if dormitory is None or dormitory.is_deleted:
        raise HTTPException(status_code=404, detail="기숙사를 찾을 수 없습니다.")

    if (
        current_user.role == UserRole.SPC_MANAGER
        and dormitory.spc_id != current_user.spc_id
    ):
        raise HTTPException(status_code=403, detail="해당 기숙사에 대한 접근 권한이 없습니다.")

    return dormitory


@router.put("/{dormitory_id}", response_model=DormitoryRead)
def update_dormitory(
    dormitory_id: uuid.UUID,
    payload: DormitoryUpdate,
    db: Session = Depends(get_db),
    current_user: User = Depends(require_roles(*WRITE_ROLES)),
):
    dormitory = db.get(Dormitory, dormitory_id)
    if dormitory is None or dormitory.is_deleted:
        raise HTTPException(status_code=404, detail="기숙사를 찾을 수 없습니다.")
    from app.domain.audit import record_audit
    from app.models.organization import SPC
    data = payload.model_dump(exclude_unset=True)
    reason = (data.pop("reason", None) or "").strip() or "기숙사 정보 수정"
    acct_keys = {"bank_name", "virtual_account", "account_holder"}
    acct = {k: (data.pop(k) or "").strip() for k in list(data) if k in acct_keys}
    for k in ("dormitory_name", "school_name"):
        if k in data and not (data[k] or "").strip():
            raise HTTPException(status_code=422, detail="기숙사명·학교명은 비울 수 없습니다.")
    if "spc_id" in data:
        spc = db.get(SPC, data["spc_id"]) if data["spc_id"] else None
        if spc is None or spc.is_deleted:
            raise HTTPException(status_code=422, detail="SPC를 찾을 수 없습니다.")
    if data.get("manager_user_id"):
        u = db.get(User, data["manager_user_id"])
        if u is None or not u.is_active:
            raise HTTPException(status_code=422, detail="재단 담당자를 찾을 수 없습니다.")
    for field, value in data.items():
        if isinstance(value, str):
            value = value.strip()
        before = getattr(dormitory, field)
        if before != value:
            record_audit(db, table_name="dormitory", record_id=dormitory.id, loan_id=None, action="UPDATE",
                         user_id=current_user.id, field=field,
                         before=before.value if hasattr(before, "value") else before,
                         after=value.value if hasattr(value, "value") else value, reason=reason)
            setattr(dormitory, field, value)
    if acct:
        old = _account_view(dormitory)
        new = {**old, **{k: v or None for k, v in acct.items()}}
        if new != old:
            _apply_account(db, dormitory, new["bank_name"] or "", new["virtual_account"] or "", new["account_holder"] or "")
            for k in acct_keys:
                if old[k] != new[k]:   # 계좌번호는 감사로그에 끝 4자리만
                    mask = (lambda v: None if not v else ("****" + v[-4:] if k == "virtual_account" else v))
                    record_audit(db, table_name="dormitory", record_id=dormitory.id, loan_id=None, action="UPDATE",
                                 user_id=current_user.id, field=k, before=mask(old[k]), after=mask(new[k]), reason=reason)
    dormitory.updated_by = current_user.id
    db.commit()
    db.refresh(dormitory)
    return dormitory


@router.delete("/{dormitory_id}", status_code=204)
def close_dormitory(
    dormitory_id: uuid.UUID,
    db: Session = Depends(get_db),
    current_user: User = Depends(require_roles(UserRole.SYSTEM_ADMIN)),
):
    """사업종료 처리 — 물리삭제 대신 상태값 변경."""
    from app.models.organization import DormitoryStatus

    dormitory = db.get(Dormitory, dormitory_id)
    if dormitory is None or dormitory.is_deleted:
        raise HTTPException(status_code=404, detail="기숙사를 찾을 수 없습니다.")
    dormitory.status = DormitoryStatus.CLOSED
    dormitory.updated_by = current_user.id
    db.commit()
