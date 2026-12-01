"""
Phase 1: 기숙사 / SPC / 사용자 관리
ERD 설계(2단계 산출물) 3번 '조직 테이블' 섹션 그대로 구현.
"""
import enum
import uuid

from datetime import date, datetime

from sqlalchemy import Boolean, Date, DateTime, Enum, ForeignKey, Integer, String
from sqlalchemy.dialects.postgresql import JSONB, UUID
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app.models.base import AuditMixin, Base


class UserRole(str, enum.Enum):
    SYSTEM_ADMIN = "SYSTEM_ADMIN"              # 시스템관리자
    FOUNDATION_FUND_MANAGER = "FOUNDATION_FUND_MANAGER"  # 재단 자금담당자
    FOUNDATION_APPROVER = "FOUNDATION_APPROVER"  # 재단 결재권자
    SPC_MANAGER = "SPC_MANAGER"                 # SPC 담당자
    VIEWER = "VIEWER"                            # 조회자


class DormitoryStatus(str, enum.Enum):
    IN_PROGRESS = "IN_PROGRESS"
    CLOSED = "CLOSED"


class SPC(Base, AuditMixin):
    __tablename__ = "spc"

    spc_name: Mapped[str] = mapped_column(String(100), nullable=False)
    contact_info: Mapped[dict | None] = mapped_column(JSONB, nullable=True)  # 담당자 연락처(알림 대상)

    dormitories: Mapped[list["Dormitory"]] = relationship(back_populates="spc")

    def __repr__(self) -> str:
        return f"<SPC {self.spc_name}>"


class User(Base, AuditMixin):
    __tablename__ = "app_user"

    name: Mapped[str] = mapped_column(String(50), nullable=False)
    email: Mapped[str] = mapped_column(String(120), unique=True, nullable=False, index=True)
    phone: Mapped[str | None] = mapped_column(String(20), nullable=True)
    role: Mapped[UserRole] = mapped_column(Enum(UserRole), nullable=False)
    department: Mapped[str | None] = mapped_column(String(50), nullable=True)
    hashed_password: Mapped[str] = mapped_column(String(255), nullable=False)
    is_active: Mapped[bool] = mapped_column(default=True, nullable=False)

    # Phase 14 보안: 로그인 실패 잠금, 비밀번호 변경 시 기존 토큰 무효화, 조회자 다운로드 허용 여부(§45 '별도 설정')
    failed_login_count: Mapped[int] = mapped_column(Integer, default=0, server_default="0", nullable=False)
    locked_until: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    password_changed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    last_login_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    can_download: Mapped[bool] = mapped_column(default=True, server_default="true", nullable=False)

    # SPC 담당자인 경우 소속 SPC (row-level 권한 필터링에 사용)
    spc_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), ForeignKey("spc.id"), nullable=True
    )

    def __repr__(self) -> str:
        return f"<User {self.email} ({self.role})>"


class Dormitory(Base, AuditMixin):
    __tablename__ = "dormitory"

    dormitory_name: Mapped[str] = mapped_column(String(100), nullable=False, index=True)
    school_name: Mapped[str] = mapped_column(String(100), nullable=False)
    project_type: Mapped[str | None] = mapped_column(String(30), nullable=True)
    # 행복기숙사(사립)/행복기숙사(연합)/에듀21/기숙사형 청년주택

    spc_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), ForeignKey("spc.id"), nullable=False)
    manager_user_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), ForeignKey("app_user.id"), nullable=True
    )
    status: Mapped[DormitoryStatus] = mapped_column(
        Enum(DormitoryStatus), default=DormitoryStatus.IN_PROGRESS, nullable=False
    )

    # Phase 21: 기숙사별 입금계좌(안내문에 인쇄). 비우면 안내문 양식의 공통 계좌를 쓴다. 계좌번호는 암호화 저장
    bank_account: Mapped[str | None] = mapped_column(String(400), nullable=True)
    account_holder: Mapped[str | None] = mapped_column(String(100), nullable=True)
    # 은행 입금 식별정보(Phase 23 — 가상계좌 CMS): 입금내역의 가상계좌번호·고객KEY·입금인명으로 기숙사를 알아본다
    bank_name: Mapped[str | None] = mapped_column(String(50), nullable=True)               # 가상계좌 은행(2026-11-29, 확인·표시용)
    bank_virtual_account: Mapped[str | None] = mapped_column(String(400), nullable=True)   # 암호화 저장
    bank_customer_key: Mapped[str | None] = mapped_column(String(50), nullable=True)
    bank_payer_names: Mapped[list | None] = mapped_column(JSONB, nullable=True)            # 은행에 찍히는 입금인명·고객명(여러 개)

    spc: Mapped["SPC"] = relationship(back_populates="dormitories")

    def __repr__(self) -> str:
        return f"<Dormitory {self.dormitory_name}>"


class DormitoryContact(Base, AuditMixin):
    """Phase 18: 기숙사별 안내문 수신처·연락처(학교·SPC 담당자). 지우지 않고 사용중지(is_active=False)."""
    __tablename__ = "dormitory_contact"

    dormitory_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), ForeignKey("dormitory.id"), nullable=False, index=True)
    name: Mapped[str] = mapped_column(String(50), nullable=False)                         # 담당자 이름
    organization: Mapped[str | None] = mapped_column(String(100), nullable=True)          # 소속(학교·SPC·기관)
    position: Mapped[str | None] = mapped_column(String(100), nullable=True)              # 부서·직위
    email: Mapped[str | None] = mapped_column(String(120), nullable=True)
    phone: Mapped[str | None] = mapped_column(String(30), nullable=True)
    is_primary: Mapped[bool] = mapped_column(default=False, nullable=False)               # 주 수신처(메일 받는 사람)
    note: Mapped[str | None] = mapped_column(String(300), nullable=True)
    is_active: Mapped[bool] = mapped_column(default=True, nullable=False)


class DeletionRecord(Base, AuditMixin):
    """Phase 18c: 관리자 삭제(숨김) 기록 — 무엇을·왜·누가 지웠는지, 함께 숨긴 항목, 복구 여부. 이 기록으로 그대로 되돌린다."""
    __tablename__ = "deletion_record"

    target_type: Mapped[str] = mapped_column(String(20), nullable=False)      # DORMITORY / LOAN / SCHEDULE / NOTICE
    target_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), nullable=False, index=True)
    label: Mapped[str] = mapped_column(String(300), nullable=False)           # 화면 표시용(기숙사명·차입금 코드·안내문 제목)
    reason: Mapped[str] = mapped_column(String(300), nullable=False)
    detail: Mapped[dict] = mapped_column(JSONB, nullable=False)               # 함께 숨긴 차입금·버전·알림, 원래 차입금 코드 등
    restored_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    restored_by: Mapped[uuid.UUID | None] = mapped_column(UUID(as_uuid=True), nullable=True)


class MigrationBatch(Base, AuditMixin):
    """Phase 19: 기존 차입금 일괄 이관 기록 — 어떤 파일로·기준일 언제로 무엇을 만들었는지(대조표·이관 취소에 사용)."""
    __tablename__ = "migration_batch"

    file_name: Mapped[str] = mapped_column(String(200), nullable=False)
    cutoff_date: Mapped[date] = mapped_column(Date, nullable=False)
    mark_paid: Mapped[bool] = mapped_column(Boolean, default=True, nullable=False)
    summary: Mapped[dict] = mapped_column(JSONB, default=dict, nullable=False)
    loan_ids: Mapped[list] = mapped_column(JSONB, default=list, nullable=False)
    dormitory_ids: Mapped[list] = mapped_column(JSONB, default=list, nullable=False)
    cancelled_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    cancelled_by: Mapped[uuid.UUID | None] = mapped_column(UUID(as_uuid=True), nullable=True)
    cancel_reason: Mapped[str | None] = mapped_column(String(300), nullable=True)
