// 백엔드(FastAPI) 대시보드 응답 형태. 금액은 모두 원 단위 정수.
export type Id = string;

export interface Kpis {
  dormitory_count: number;
  loan_count: number;
  total_assigned: number;
  total_remaining_principal: number;
  this_month_scheduled: number;
  next_month_scheduled: number;
  next_quarter_scheduled: number;                // Phase 20g
  next_quarter: { year: number; quarter: number; label: string; from: string; to: string };
  this_year_scheduled: number;
  this_year_interest: number;
  rate_change_upcoming_count: number;
  overdue_count: number;
  overdue_amount: number;
  period_scheduled?: number;
  notice_unreceived_count?: number;   // 관리자·자금담당자에게만
}

export interface MonthPoint { month: string; principal: number; interest: number; total: number }
export interface Amounts { principal: number; interest: number; total: number }
export interface QuarterPoint {
  year: number; quarter: number; label: string; months: string; principal: number; interest: number; total: number;
  planned: Amounts; paid: Amounts | null; started: boolean;   // paid: 아직 시작 안 한 분기는 null
  planned_due_total: number;                                   // 기준일까지 상환예정일이 지난 회차의 계획액
}
export interface FundSlice { fund: string; loan_count: number; assigned: number; remaining: number }

export interface LoanRow {
  loan_id: Id; loan_code: string; dormitory_id: Id; dormitory_name: string; school_name: string;
  fund: string; rate_type: "FIXED" | "VARIABLE"; current_rate: number | null;
  repay_method: string | null; repay_cycle: string | null; status: "ACTIVE" | "CLOSED" | "REFINANCED_OUT";
  assigned_amount: number; remaining_principal: number;
  refinanced_amount?: number; refinance_label?: string | null;   // 대환 이관 원금 / 대환 표기
  next_due_date: string | null; next_payment_deadline: string | null; next_due_total: number | null;
  schedule_version_no: number | null; schedule_status: "NORMAL" | "NEEDS_REVIEW" | "NO_SCHEDULE";
  has_midterm_event: boolean; midterm_labels?: string[]; has_rate_change: boolean;
  // Phase 21: 차입금 관리 목록
  project_type?: string | null; grace_start_date?: string | null; grace_end_date?: string | null;
  principal_repay_start_date?: string; repay_period_months?: number; maturity_date?: string | null;
}

interface LoanRef { loan_id: Id; loan_code: string; dormitory_name: string; fund: string }
export interface UpcomingItem extends LoanRef {
  due_date: string; payment_deadline: string; threshold: string; threshold_n: number; alert_date: string;
  principal: number; interest: number; total: number; outstanding: number;
  dormitory_id?: Id; notice_issued?: boolean; notice_received?: boolean; notice_id?: Id | null;
}
export interface RateChangeItem extends LoanRef {
  current_rate: number; change_date: string; new_rate: number | null; days_left: number; business_days_left: number;
  related_due_date: string | null; related_total: number | null; check_items: string;
}
export interface OverdueItem extends LoanRef {
  due_date: string; scheduled_total: number; paid_total: number; outstanding: number; status: string;
}
export type MidtermKind = "RATE_NOT_REGISTERED" | "RATE_NOT_APPLIED" | "OVERPAID" | "PAYMENT_UNMATCHED" | "APPROVAL_PENDING";
export interface MidtermItem extends LoanRef { key: string; kind: MidtermKind; label: string; detail: string }

/** 로그인 알림 팝업: 중도변수 미처리(MIDTERM) + 관리자 시스템 안내(SYSTEM) */
export interface PopupItem {
  key: string; group: "MIDTERM" | "SYSTEM"; kind: string; label: string; detail: string;
  loan_id?: Id; loan_code?: string; dormitory_name?: string; fund?: string;
}
export type Role = "SYSTEM_ADMIN" | "FOUNDATION_FUND_MANAGER" | "FOUNDATION_APPROVER" | "SPC_MANAGER" | "VIEWER";
export interface Me {
  id: Id; name: string; email: string; role: Role; spc_id: Id | null; can_download: boolean;
  last_login_at: string | null; password_changed_at: string | null; event_approval_required?: boolean;
}

export interface Popup { as_of: string; items: PopupItem[]; hidden_count: number; total_count: number }

export interface Alerts {
  as_of: string;
  repayment_upcoming: { count: number; items: UpcomingItem[] };
  rate_changes_upcoming: { count: number; items: RateChangeItem[] };
  overdue: { count: number; amount: number; items: OverdueItem[] };
  needs_attention: {
    calculation_errors: (LoanRef & { version_no: number; errors: string[] | null })[];
    balance_mismatches: (LoanRef & { total_principal: number; assigned_amount: number; final_balance: number })[];
    rate_not_registered: (LoanRef & { issue: string })[];
    holidays_not_registered_years: number[];
    midterm_pending: MidtermItem[];
    not_covered: string[];
    count: number;
  };
}

export interface Dashboard {
  as_of: string;
  period: { from: string; to: string } | null;
  kpis: Kpis;
  monthly_schedule: MonthPoint[];
  quarterly_schedule: QuarterPoint[];
  notices: NoticeStatus;
  by_fund: FundSlice[];
  loans: LoanRow[];
  alerts: Alerts;
}

export interface Option { id: Id; name?: string; label?: string; school?: string }
export interface FilterOptions {
  dormitories: { id: Id; name: string; school: string }[];
  schools: string[];
  spcs: { id: Id; name: string }[];
  managers: { id: Id; name: string }[];
  funds: { id: Id; name: string }[];
  rate_types: { value: string; label: string }[];
  repay_methods: { id: Id; label: string }[];
  repay_cycles: { id: Id; label: string }[];
  statuses: { value: string; label: string }[];
}

export interface Filters {
  dormitory_id?: string; school?: string; spc_id?: string; manager_user_id?: string; fund_id?: string;
  rate_type?: string; repay_method_code_id?: string; repay_cycle_code_id?: string; status?: string;
  has_rate_change?: "true" | "false"; has_midterm_event?: "true" | "false";
  period_from?: string; period_to?: string;
}

// ---------- 업무 화면(차입금·원리금 테이블) ----------
export interface Fund { id: Id; fund_name: string; default_day_count_basis: number; interest_method: string; is_active: boolean }
export interface Code { id: Id; group_code: string; code: string; label: string; extra_value: Record<string, unknown> | null; is_active: boolean }
export interface Spc { id: Id; spc_name: string }
export interface Dormitory {
  id: Id; dormitory_name: string; school_name: string; project_type: string | null; spc_id: Id;
  manager_user_id: Id | null; status: "IN_PROGRESS" | "CLOSED";
}
/** 관리자 › 기숙사 관리 목록 행 */
export interface DormAdminRow {
  id: Id; dormitory_name: string; school_name: string; project_type: string | null; spc_id: Id; spc_name: string | null;
  manager_user_id: Id | null; manager_name: string | null; status: "IN_PROGRESS" | "CLOSED"; loan_count: number; updated_at: string;
  bank_name: string | null; virtual_account: string | null; account_holder: string | null;
}
export interface RateInput {
  effective_start_date: string; effective_end_date?: string | null; annual_rate: string;
  rate_basis?: string | null; rate_table_name?: string | null;
}
export interface RateHistory extends RateInput { id: Id; loan_id: Id; is_deleted: boolean; annual_rate: string }
export interface LoanBase {
  dormitory_id: Id; fund_id: Id; loan_code: string; assigned_amount: number; assigned_date: string;
  rate_type: "FIXED" | "VARIABLE"; repay_cycle_code_id: Id; repay_method_code_id: Id; grace_type_code_id: Id | null;
  grace_start_date: string | null; grace_end_date: string | null; principal_repay_start_date: string;
  repay_period_months: number; interest_rounding: "ROUND" | "ROUNDDOWN" | "ROUNDDOWN10";
  principal_rounding?: "ROUND" | "ROUNDDOWN" | "ROUNDDOWN10";
  grace_principal_payments?: { due_date: string; amount: number }[];
  first_interest_date?: string | null;
  interest_adjustments?: { due_date: string; principal?: number | null; interest?: number | null; reason?: string }[] | null;
}
export interface LoanCreate extends LoanBase { initial_rate: RateInput }
export interface Loan extends LoanBase {
  id: Id; status: "ACTIVE" | "CLOSED" | "REFINANCED_OUT"; closed_by_full_repayment?: boolean; created_at: string; rate_history: RateHistory[];
  refinance_label?: string | null; refinanced_from_id?: Id | null; refinanced_from_code?: string | null;
  refinanced_to?: { id: Id; loan_code: string; refi_type: "FULL" | "PARTIAL"; amount: number; event_date: string }[];
}
export interface ScheduleRow {
  id: Id; seq_no: number; due_date: string; interest_calc_start: string; interest_calc_end: string; days: number;
  installment_no: number | null; balance_before: number; principal_amount: number; deferral_recovery_principal: number;
  principal_total: number; interest_amount: number; unpaid_interest_amount: number; interest_total: number;
  principal_and_interest_total: number; balance_after: number; applied_rate: number; row_type: string;
  memo_interest: number | null; year_interest: number; remark: string | null;
}
export interface ScheduleVersion {
  id: Id; loan_id: Id; version_no: number; generated_reason: string; is_current: boolean;
  status: "NORMAL" | "NEEDS_REVIEW"; validation_errors: string[] | null; rows: ScheduleRow[];
}
export interface CompareSide {
  version_no: number; generated_reason: string; status: string; row_count: number; total_principal: number;
  total_interest: number; last_payment_date: string | null; final_balance: number | null;
}
export interface Compare {
  from_version: CompareSide; to_version: CompareSide;
  diff: { total_principal: number; total_interest: number; changed_due_dates: number };
  changes: { due_date: string; change_type: "ADDED" | "REMOVED" | "CHANGED";
    from: { principal: number; interest: number; total: number }; to: { principal: number; interest: number; total: number };
    delta_principal: number; delta_interest: number; delta_total: number }[];
}
export interface VerificationCheck { no: number; title: string; status: "PASS" | "FAIL" | "NA"; detail: string; items: string[] }
export interface Verification {
  loan_id: Id; loan_code: string; version_no: number; version_status: string; overall: "NORMAL" | "NEEDS_REVIEW";
  failed: number[]; checks: VerificationCheck[];
}
export interface LoanEventItem {
  id: Id; event_type: string; event_date: string; status: string; reason: string | null; created_at: string;
  created_by: Id | null; created_by_name: string | null; resulting_version_no: number | null; detail: Record<string, unknown> | null;
}
export interface AuditItem {
  id: Id; table_name: string; record_id: Id; action: string; changed_field: string | null; before_value: string | null;
  after_value: string | null; changed_by: Id | null; changed_by_name: string | null; changed_at: string; change_reason: string | null;
}

// ---------- 업무 화면 2차(이벤트·납부·안내문·알림·관리자) ----------
export interface EventListItem extends LoanEventItem { loan_id: Id; loan_code: string | null; dormitory_name: string | null; cancellable: boolean }
export interface EventRequestItem {
  id: Id; loan_id: Id; loan_code: string | null; dormitory_name: string | null; event_type: string; event_label: string;
  payload: Record<string, unknown>; status: "REQUESTED" | "APPROVED" | "REJECTED" | "WITHDRAWN";
  requested_by: Id; requested_by_name: string | null; requested_at: string; decided_by: Id | null; decided_by_name: string | null;
  decided_at: string | null; decision_note: string | null; resulting_version_id: Id | null; last_error: string | null;
}
export interface PaymentRow {
  due_date: string; payment_deadline: string; scheduled_principal: number; scheduled_interest: number; scheduled_total: number;
  billed_interest: number; billed_total: number; interest_cut: number;   // 안내문 청구액(이자 10원 미만 절사)
  paid_principal: number; paid_interest: number; paid_total: number; difference: number; outstanding: number;
  status: "PAID" | "OVERPAID" | "PARTIAL" | "UNPAID" | "PENDING"; is_overdue: boolean; payment_count: number;
  last_paid_date: string | null; days_after_due: number | null;
}
export interface PaymentSummary {
  loan_id: Id; loan_code: string; as_of: string;
  totals: { scheduled_to_date: number; billed_to_date: number; interest_cut_to_date: number; paid_to_date: number; collection_rate: number | null; overdue_count: number; overdue_amount: number };
  rows: PaymentRow[]; unmatched_payments: { due_date: string; paid_total: number }[];
}
export interface Payment {
  id: Id; loan_id: Id; due_date: string; actual_paid_date: string; actual_principal: number; actual_interest: number;
  actual_total: number; status: "ACTIVE" | "CANCELLED"; remark: string | null; cancel_reason: string | null; created_at: string;
}
export interface OverdueList {
  as_of: string; overdue_count: number; overdue_amount: number;
  items: { loan_id: Id; loan_code: string; dormitory_name: string; due_date: string; scheduled_total: number; paid_total: number;
    outstanding: number; status: string }[];
  migration_stale?: { batch_id: Id; file_name: string; cutoff_date: string; count: number; loans: string[] }[];
}
export interface ResyncResult {
  total: number; fixed: number; added: number; cancelled: number;
  loans: { loan_id: Id; loan_code: string; changes: { due_date: string; before: number; after: number; kind: string }[] }[];
}
export interface Template { id: Id; template_name: string; template_type: string; config: { bank_account?: string; account_holder?: string }; is_active: boolean }
export interface NoticeData {
  title: string; dormitory: { id: Id; name: string; school: string }; due_date: string; payment_deadline: string;
  payment_deadline_adjusted: boolean; account: { bank_account: string; account_holder: string };
  interest_periods: { label: string; start: string; end: string; days: number; note: string; ipmt: boolean }[];
  balances: { label: string; assigned_amount: number; balance_before: number; principal: number; balance_after: number; check: boolean; ipmt: boolean }[];
  payments: { label: string; balance_before: number; rate: number; principal: number; interest: number; total: number; ipmt: boolean }[];
  totals: { balance_before: number; principal: number; interest: number; total: number };
  notes: string[]; warnings: string[]; sources: { loan_id: Id; loan_code: string; schedule_version_no: number }[];
  account_source?: "TEMPLATE" | "DORMITORY" | "OVERRIDE";
}
export interface Notice {
  id: Id; dormitory_id: Id; due_date: string; payment_deadline: string; title: string; created_at: string;
  created_by: Id | null; generated_data: NoticeData; notified_users?: number;
  received_at?: string | null; received_via?: "VIEW" | "DOWNLOAD" | "NOTIFICATION" | null;
}
export interface Contact {
  id: Id; dormitory_id: Id; name: string; organization: string | null; position: string | null; email: string | null;
  phone: string | null; is_primary: boolean; note: string | null; is_active: boolean;
}
export type ContactInput = Omit<Contact, "id" | "dormitory_id" | "is_active">;
export interface NotificationItem {
  id: Id; loan_id: Id; dormitory_id: Id; notification_type: string; reference_date: string; trigger_date: string;
  title: string; body: string; payload: Record<string, unknown>; channel: string; is_read: boolean; created_at: string;
}
export interface UserItem {
  id: Id; name: string; email: string; phone: string | null; role: Role; department: string | null; spc_id: Id | null;
  is_active: boolean; can_download: boolean; locked_until: string | null; last_login_at: string | null; created_at: string;
}
export interface Holiday { id: Id; holiday_date: string; holiday_name: string; holiday_type: string; source: string }
export interface AccessLogItem {
  at: string; user_id: Id | null; user: string | null; action: string; method: string | null; path: string | null; query: string | null;
  status_code: number | null; loan_id: Id | null; dormitory_id: Id | null; ip: string | null; duration_ms: number | null; detail: string | null;
}
export interface AdminAuditItem {
  changed_at: string; table_name: string; record_id: Id; loan_id: Id | null; action: string; field: string | null;
  before: string | null; after: string | null; changed_by: Id | null; changed_by_name: string | null; reason: string | null;
}
export interface Backups {
  last_success_at: string | null; last_restore_test_at: string | null;
  items: { kind: string; status: string; started_at: string; finished_at: string | null; file_name: string | null;
    size_bytes: number | null; sha256: string | null; encrypted: boolean | null; message: string | null }[];
}
export interface SecurityStatus {
  app_env: string; production_ready: boolean; problems: string[]; login_lock: { max_failures: number; lock_minutes: number };
  token_expire_minutes: number; event_approval_required: boolean; data_encryption_key_set: boolean; backup_encrypt: boolean;
}

// ---------- Phase 17: 증빙자료·상환일 메모 ----------
export type AttachmentOwner = "LOAN" | "LOAN_EVENT" | "EVENT_REQUEST" | "PAYMENT";
export interface Attachment {
  id: string; loan_id: string; owner_type: AttachmentOwner; owner_label: string; owner_id: string;
  file_name: string; content_type: string; size_bytes: number; sha256: string; description: string | null;
  created_at: string; created_by: string | null; created_by_name: string | null;
  active: boolean; deactivated_at: string | null; deactivate_reason: string | null;
}
export interface AttachmentSettings { max_mb: number; extensions: string[] }
export interface ScheduleNote {
  id: string; loan_id: string; due_date: string; note: string; written_on_version_no: number | null;
  created_at: string; created_by_name: string | null; active: boolean;
}

export interface DeletionRecord {
  id: Id; target_type: "DORMITORY" | "LOAN" | "SCHEDULE" | "NOTICE"; target_id: Id; label: string; reason: string;
  detail: Record<string, unknown>; created_at: string; created_by: Id | null; restored_at: string | null; restored_by: Id | null;
  deleted_by_name: string | null; restored_by_name: string | null;
}
export interface AdminDormitory { id: Id; dormitory_name: string; school_name: string; spc_name: string; loan_count: number; created_at: string }

// ---------- Phase 19: 기존 차입금 일괄 이관 ----------
export interface MigrationIssue { sheet: string; row: number | null; column: string | null; message: string }
export interface MigrationResult {
  ok: boolean; applied: boolean; batch_id: Id | null; errors: MigrationIssue[]; warnings: MigrationIssue[];
  counts: { dorm_rows: number; loan_rows: number; rate_rows: number; exception_rows: number };
  stats: Partial<Record<"spc_new" | "dorm_new" | "dorm_reused" | "loans" | "rates" | "versions" | "payments_full" | "payments_exception" | "unpaid_exceptions", number>>;
}
export interface MigrationBatch {
  id: Id; file_name: string; cutoff_date: string; mark_paid: boolean; summary: Record<string, number>; loan_ids: Id[];
  dormitory_ids: Id[]; created_at: string; created_by: Id | null; created_by_name: string | null;
  cancelled_at: string | null; cancel_reason: string | null;
}

// ---------- Phase 20: 안내문 발송·수신 현황 ----------
export interface NoticeStatusItem {
  notice_id: Id; dormitory_id: Id; dormitory_name: string; school_name: string; title: string; due_date: string;
  payment_deadline: string; issued_at: string; total: number | null; received: boolean; received_at: string | null;
  received_by_name: string | null; received_via: "VIEW" | "DOWNLOAD" | "NOTIFICATION" | "DEPOSIT" | null;
  // 발송완료 목록의 입금(상환) 상태(Phase 23)
  pay_status?: "PAID" | "CHECKING" | "PARTIAL" | "UNPAID" | "OVERDUE"; paid_date?: string | null; paid_time?: string | null;
  pay_via?: "AUTO" | "APPROVED" | "MANUAL" | "PAYMENT" | null;
  overdue?: boolean; days_left?: number | null; due_soon?: boolean;
}
export type NoticeStatus =
  | { scope: "FOUNDATION"; unreceived: { count: number; items: NoticeStatusItem[] };
      due_soon_unpaid?: { count: number; items: NoticeStatusItem[]; days: number } }
  | { scope: "SPC"; received: { count: number; unconfirmed: number; items: NoticeStatusItem[] } }
  | { scope: "NONE" };

// ---------- Phase 21: 기숙사 입금계좌 · 안내문 발송대상/발송완료 ----------
export interface DormAccount { dormitory_id: Id; bank_account: string | null; account_holder: string | null; uses_common: boolean; virtual_account?: string | null }
export interface NoticeTarget {
  dormitory_id: Id; dormitory_name: string; school_name: string; project_type: string | null; due_date: string;
  payment_deadline: string; business_days_left: number | null; loans: string[]; funds: string[];
  principal: number; interest: number; total: number; notice_id: Id | null; issued: boolean; issued_at: string | null; received: boolean;
}
export interface NoticeTargets { as_of: string; default_window: boolean; days: number; count: number; items: NoticeTarget[] }
export interface NoticesIssued { count: number; unreceived: number; unpaid?: number; items: NoticeStatusItem[] }

// 입금 확인·승인(Phase 23)
export interface DepositNotice {
  id: string; title: string; dormitory_id: string; dormitory_name: string; due_date: string; payment_deadline: string;
  total: number; principal: number; interest: number; is_deleted: boolean; received_at: string | null;
}
export interface Deposit {
  id: string; deposit_date: string; deposit_time?: string | null; depositor: string; amount: number; bank_memo: string | null; source: "UPLOAD" | "MANUAL";
  file_name: string | null; status: "PENDING" | "COMPLETED" | "EXCLUDED"; hold_reasons: { code: string; label: string }[];
  auto_approved: boolean; manual_done: boolean; decided_by_name: string | null; decided_at: string | null; decision_note: string | null;
  payment_count: number; created_at: string; notice: DepositNotice | null;
  customer_name?: string | null; customer_key?: string | null; virtual_account?: string | null;
  dormitory?: { id: string; name: string } | null;
  group?: { id: string; count: number; total: number; amounts: number[] } | null;
}
export interface DormIdent {
  id: string; dormitory_name: string; school_name: string | null; spc_name: string | null;
  virtual_account: string | null; virtual_account_masked: string | null; customer_key: string | null; payer_names: string[];
  bank_name?: string | null;
}
export interface DepositList { items: Deposit[]; counts: Record<"PENDING" | "COMPLETED" | "EXCLUDED", number>; auto_approve_limit: number }
export interface DepositUploadResult {
  added: number; duplicates: number; auto_completed: number; pending: number; read?: number; grouped?: number;
  errors: { row: number | null; message: string }[];
}
