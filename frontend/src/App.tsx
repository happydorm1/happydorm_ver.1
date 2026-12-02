import { useEffect, useState } from "react";
import { api, auth } from "./api/client";
import type { Me } from "./api/types";
import { Layout } from "./components/Layout";
import { today } from "./lib/format";
import { useRoute } from "./lib/router";
import { DashboardPage } from "./pages/DashboardPage";
import { LoginPage } from "./pages/LoginPage";
import { LoanDetailPage } from "./pages/loans/LoanDetailPage";
import { LoanFormPage } from "./pages/loans/LoanFormPage";
import { LoansPage } from "./pages/loans/LoansPage";
import { SchedulePage } from "./pages/SchedulePage";
import { AuditPage, ReferencePage, UsersPage } from "./pages/admin/AdminPages";
import { DormitoriesAdminPage } from "./pages/admin/DormitoriesAdminPage";
import { DeletionsPage } from "./pages/admin/DeletionsPage";
import { MigrationPage } from "./pages/admin/MigrationPage";
import { EventsPage } from "./pages/events/EventsPage";
import { NoticesPage } from "./pages/NoticesPage";
import { NoticeIssuedPage, NoticeTargetsPage, NoticeReceivedPage } from "./pages/NoticeListsPage";
import { NotificationsPage } from "./pages/NotificationsPage";
import { DepositsPage } from "./pages/DepositsPage";
import { PaymentsPage } from "./pages/PaymentsPage";

const TABS = ["info", "rates", "schedule", "evidence", "history"] as const;

export default function App() {
  const [signedIn, setSignedIn] = useState(() => Boolean(auth.token));
  const [asOf, setAsOf] = useState(today());
  const [me, setMe] = useState<Me | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const route = useRoute();

  useEffect(() => {
    if (!signedIn) { setMe(null); return; }
    api.me().then(setMe).catch(() => setMe(null));
  }, [signedIn]);

  useEffect(() => {
    const onExpired = () => setSignedIn(false);
    window.addEventListener("auth:expired", onExpired);
    return () => window.removeEventListener("auth:expired", onExpired);
  }, []);

  if (!signedIn) return <LoginPage notice={notice} onDone={() => { setNotice(null); setSignedIn(true); }} />;

  const [section, sub] = route.path;
  let title = "대시보드";
  let page = <DashboardPage asOf={asOf} canDownload={me?.can_download ?? false} />;
  if (section === "loans") {
    title = sub === "new" ? "신규등록" : "차입금 관리";
    if (sub === "new") page = <LoanFormPage me={me} defaultDormitory={route.query.get("dormitory") ?? undefined} />;
    else if (sub) {
      const t = route.query.get("tab") as (typeof TABS)[number] | null;
      page = <LoanDetailPage id={sub} tab={t && TABS.includes(t) ? t : "info"} me={me} asOf={asOf} />;
    } else page = <LoansPage me={me} asOf={asOf} />;
  } else if (section === "schedule") {
    title = "원리금 테이블";
    page = <SchedulePage me={me} asOf={asOf} loanId={route.query.get("loan") ?? undefined} />;
  } else if (section === "events") {
    title = "이벤트 등록";
    const t = route.query.get("tab");
    page = <EventsPage me={me} asOf={asOf} loanId={route.query.get("loan") ?? undefined}
      tab={t === "list" || t === "approval" ? t : "new"} />;
  } else if (section === "deposits") {
    title = "입금 확인·승인";
    const t = route.query.get("tab");
    page = <DepositsPage me={me} tab={t === "COMPLETED" || t === "EXCLUDED" || t === "ALL" ? t : "PENDING"} />;
  } else if (section === "payments") {
    title = "상환 실적 관리";
    page = <PaymentsPage me={me} asOf={asOf} tab={route.query.get("tab") === "loan" ? "loan" : "overdue"} loanId={route.query.get("loan") ?? undefined} />;
  } else if (section === "notices" && me?.role === "SPC_MANAGER") {
    // SPC 담당자는 재단용 작성·발송 화면 대신 '접수 안내문'만 본다(안내문 알림·옛 링크로 들어와도 여기로)
    title = "안내문 · 접수 안내문";
    page = <NoticeReceivedPage me={me} openId={route.query.get("open") ?? undefined} />;
  } else if (section === "notices") {
    if (sub === "targets") { title = "안내문 · 발송대상 현황"; page = <NoticeTargetsPage me={me} asOf={asOf} />; }
    else if (sub === "issued") { title = "안내문 · 발송완료"; page = <NoticeIssuedPage me={me} asOf={asOf} remindId={route.query.get("remind") ?? undefined} />; }
    else {
      title = "안내문 · 안내문 작성·발송";
      page = <NoticesPage me={me} asOf={asOf} tab={route.query.get("tab") === "templates" ? "templates" : "issue"}
        dormId={route.query.get("dormitory") ?? undefined} due={route.query.get("due") ?? undefined} />;
    }
  } else if (section === "notifications") {
    title = "알림";
    page = <NotificationsPage me={me} asOf={asOf} />;
  } else if (section === "admin") {
    const tab = route.query.get("tab") ?? "";
    if (sub === "reference") { title = "기준정보"; page = <ReferencePage me={me} tab={tab} />; }
    else if (sub === "users") { title = "사용자·권한설정"; page = <UsersPage me={me} />; }
    else if (sub === "migration") { title = "기존 차입금 이관"; page = <MigrationPage me={me} />; }
    else if (sub === "dormitories") { title = "기숙사 관리"; page = <DormitoriesAdminPage me={me} />; }
    else if (sub === "deletions") { title = "삭제·복구"; page = <DeletionsPage me={me} />; }
    else { title = "감사로그"; page = <AuditPage me={me} tab={tab} />; }
  }
  const navKey = section === "admin" ? `admin/${sub ?? "audit"}`
    : section === "loans" && sub === "new" ? "loans/new"
    : section === "notices" ? (me?.role === "SPC_MANAGER" ? "notices/received" : `notices/${sub === "issued" ? "issued" : "targets"}`)
    : section === "schedule" ? "loans" : section ?? "dashboard";

  return (
    <Layout asOf={asOf} onAsOf={setAsOf} me={me} section={navKey} title={title}
      onLogout={() => { auth.clear(); setSignedIn(false); }}
      onPasswordChanged={() => { auth.clear(); setNotice("비밀번호를 변경했습니다. 새 비밀번호로 다시 로그인하세요."); setSignedIn(false); }}>
      {page}
    </Layout>
  );
}
