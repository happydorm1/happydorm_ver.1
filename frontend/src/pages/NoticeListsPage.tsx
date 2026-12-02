import { useEffect, useState } from "react";
import { api, downloadFile } from "../api/client";
import type { Contact, Me, Notice as NoticeT, NoticesIssued, NoticeStatusItem, NoticeTargets } from "../api/types";
import { MailDialog, NoticePreview } from "./NoticesPage";
import { Badge, Button, Card, Field, Loading, Modal, Notice, PageHeader, fmtDateTime, inputCls, useAsync } from "../components/ui";
import { compactWon, won } from "../lib/format";
import { canWrite } from "../lib/perm";
import { useRefData } from "../lib/refdata";
import { go, href } from "../lib/router";

const VIA: Record<string, string> = { VIEW: "열람", DOWNLOAD: "내려받기", NOTIFICATION: "알림 확인", DEPOSIT: "입금 확인으로 수신" };
const th = "px-3 py-2 font-medium text-xs text-ink-2 bg-surface-2 whitespace-nowrap";
/** 기숙사명 짧게: '동소문 행복기숙사(연합)' → '동소문 행복기숙사' (형태는 옆 칸에, 전체는 툴팁) */
const shortDorm = (n: string) => n.replace(/\s*\((연합|사립)\)\s*$/, "");
/** 기숙사형태 짧게: '행복기숙사(연합)' → '연합', '기숙사형 청년주택' → '청년주택' (전체는 툴팁) */
const typeShort = (t?: string | null) => !t ? "-" : (t.match(/\(([^)]+)\)/)?.[1] ?? t.replace("기숙사형 ", ""));

function addDays(iso: string, n: number) {
  const d = new Date(`${iso}T00:00:00`);
  d.setDate(d.getDate() + n);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

/** 원리금 상환 → 안내문 → 발송대상 현황 — 기숙사·상환예정일 단위. 누르면 안내문 작성·발송 화면으로. */
export function NoticeTargetsPage({ me, asOf }: { me: Me | null; asOf: string }) {
  const [draft, setDraft] = useState({ mode: "default", from: asOf, to: addDays(asOf, 90), withIssued: false });
  const [q, setQ] = useState(draft);
  const custom = q.mode === "range";
  const { data, error, loading } = useAsync<NoticeTargets>(() => api.noticeTargets({
    as_of: asOf, date_from: custom ? q.from : undefined, date_to: custom ? q.to : undefined,
    include_issued: q.withIssued ? "true" : undefined }), [asOf, JSON.stringify(q)]);
  const dirty = JSON.stringify(draft) !== JSON.stringify(q);
  const writer = canWrite(me);

  return (
    <div className="space-y-4">
      <PageHeader title="발송대상 현황" sub="안내문을 보내야 할 기숙사·상환예정일 목록입니다. 행을 누르면 안내문 작성·발송 화면으로 이동하고, 발송하면 '발송완료'로 넘어갑니다." />
      <form role="search" aria-label="발송대상 검색조건" className="bg-surface border border-line rounded-xl px-4 py-3 flex flex-wrap gap-3 items-end"
        onSubmit={(e) => { e.preventDefault(); setQ(draft); }}>
        <fieldset className="flex flex-wrap gap-3 text-sm">
          <legend className="sr-only">대상 기준</legend>
          <label className="flex items-center gap-1.5"><input type="radio" name="mode" checked={draft.mode === "default"}
            onChange={() => setDraft({ ...draft, mode: "default" })} />납부기한 영업일 D-15 이내</label>
          <label className="flex items-center gap-1.5"><input type="radio" name="mode" checked={draft.mode === "range"}
            onChange={() => setDraft({ ...draft, mode: "range" })} />상환예정일 기간 지정</label>
        </fieldset>
        {draft.mode === "range" && <div className="flex items-center gap-1">
          <input type="date" className={inputCls} aria-label="기간 시작" value={draft.from} onChange={(e) => setDraft({ ...draft, from: e.target.value })} />
          <span>~</span>
          <input type="date" className={inputCls} aria-label="기간 종료" value={draft.to} onChange={(e) => setDraft({ ...draft, to: e.target.value })} />
        </div>}
        <label className="flex items-center gap-1.5 text-sm"><input type="checkbox" checked={draft.withIssued}
          onChange={(e) => setDraft({ ...draft, withIssued: e.target.checked })} />발송한 건도 보기</label>
        <Button type="submit" variant={dirty ? "primary" : "secondary"} className="ml-auto">조회</Button>
      </form>

      {error && <Notice tone="error">{error}</Notice>}
      {!data ? <Loading /> : (
        <Card title={`발송대상 ${data.count}건${data.default_window ? ` (기준일 ${data.as_of}, 납부기한 영업일 D-${data.days} 이내)` : ` (상환예정일 ${q.from} ~ ${q.to})`}`}>
          <div className={`overflow-x-auto ${loading ? "opacity-60" : ""}`}>
            {data.items.length === 0 ? <p className="text-sm text-ink-3 py-3">안내문을 보낼 대상이 없습니다{data.default_window ? " — 기간을 지정하면 미리 발송할 수 있습니다" : ""}.</p> : (
              <table className="w-full text-sm" aria-label="발송대상 목록">
                <thead><tr>{["납부기한", "형태", "기숙사", "상환예정일", "차입금(재원)", "원금", "이자", "합계", "상태", ""].map((h, i) =>
                  <th key={h + i} scope="col" className={`${th} !px-2 ${i >= 5 && i <= 7 ? "text-right" : "text-left"}`}>{h}</th>)}</tr></thead>
                <tbody>{data.items.map((x) => {
                  const open = () => go("notices", { dormitory: x.dormitory_id, due: x.due_date });
                  return (
                    <tr key={`${x.dormitory_id}-${x.due_date}`} className="border-t border-line hover:bg-surface-2/60 cursor-pointer" onClick={open}>
                      <td className="px-2 py-2 tabular whitespace-nowrap">{x.payment_deadline}
                        {x.business_days_left != null && <span className="ml-1 rounded border border-line px-1 text-[11px] font-bold">D-{x.business_days_left}</span>}</td>
                      <td className="px-2 py-2 text-ink-2 whitespace-nowrap" title={x.project_type ?? ""}>{typeShort(x.project_type)}</td>
                      <td className="px-2 py-2 max-w-[180px]" title={`${x.dormitory_name} (${x.school_name})`}>
                        <div className="font-medium truncate">{shortDorm(x.dormitory_name)}</div>
                        <div className="text-xs text-ink-3 truncate">{x.school_name}</div></td>
                      <td className="px-2 py-2 tabular whitespace-nowrap">{x.due_date}</td>
                      <td className="px-2 py-2 text-xs max-w-[200px]" title={`${x.loans.join("\n")}\n(${x.funds.join(", ")})`}>
                        <div className="truncate">{x.loans[0]}{x.loans.length > 1 && <span className="ml-1 rounded bg-surface-2 px-1 text-ink-2">외 {x.loans.length - 1}건</span>}</div>
                        <div className="text-ink-3 truncate">{x.funds.join(", ")}</div></td>
                      <td className="px-2 py-2 text-right tabular whitespace-nowrap" title={won(x.principal)}>{compactWon(x.principal)}원</td>
                      <td className="px-2 py-2 text-right tabular whitespace-nowrap" title={won(x.interest)}>{compactWon(x.interest)}원</td>
                      <td className="px-2 py-2 text-right tabular whitespace-nowrap font-semibold">{won(x.total)}</td>
                      <td className="px-2 py-2 whitespace-nowrap">{x.issued
                        ? <Badge tone={x.received ? "good" : "warning"}>발송완료{x.received ? "·수신" : "·미수신"}</Badge>
                        : <Badge>미발송</Badge>}</td>
                      <td className="px-2 py-2 text-right whitespace-nowrap"><Button size="sm" variant={x.issued ? "secondary" : "primary"}
                        onClick={(e) => { e.stopPropagation(); open(); }}>{x.issued ? "다시 보기" : writer ? "안내문 작성" : "보기"}</Button></td>
                    </tr>);
                })}</tbody>
              </table>
            )}
          </div>
          <p className="mt-2 text-xs text-ink-3">같은 기숙사·같은 상환예정일의 차입금은 한 안내문으로 묶입니다. 금액은 안내문 청구액(이자 차입금별 10원 미만 절사)입니다. 차입금 코드는 첫 건만 보이고, 마우스를 올리면 전체가 보입니다.</p>
        </Card>
      )}
    </div>
  );
}

/** 원리금 상환 → 안내문 → 발송완료 — 발송한 안내문과 기숙사 측 수신 확인 여부 */
const PAY_VIA: Record<string, string> = { AUTO: "자동 승인", APPROVED: "승인", MANUAL: "수동 처리", PAYMENT: "실적 입력" };

function payBadge(x: NoticeStatusItem) {
  switch (x.pay_status) {
    case "PAID": return <><Badge tone="good">입금 완료</Badge><div className="text-[11px] text-ink-3 mt-0.5">{PAY_VIA[x.pay_via ?? ""] ?? ""}</div></>;
    case "CHECKING": return <a href={href("deposits", { tab: "PENDING" })}><Badge tone="brand">확인 중</Badge></a>;
    case "PARTIAL": return <Badge tone="critical">{x.overdue ? "일부 입금 · 기한 경과" : "일부 입금"}</Badge>;
    case "OVERDUE": return <Badge tone="critical">미입금 · 기한 경과</Badge>;
    case "UNPAID": return <Badge>입금 전</Badge>;
    default: return <span className="text-ink-3">-</span>;
  }
}

// 진행 단계(Phase 23) — 한 안내문은 한 단계에만 속한다(위에서부터 우선)
type Stage = "done" | "checking" | "overdue" | "soon" | "unreceived" | "waiting";
function stageOf(x: NoticeStatusItem): Stage {
  if (x.pay_status === "PAID") return "done";
  if (x.pay_status === "CHECKING") return "checking";
  if (x.overdue) return "overdue";
  if (x.due_soon) return "soon";
  if (!x.received) return "unreceived";
  return "waiting";
}
const STAGES: { key: Stage | "all"; label: string; hint: string; tone: string }[] = [
  { key: "all", label: "발송 전체", hint: "조회한 기간의 발송완료 안내문", tone: "border-line" },
  { key: "unreceived", label: "미수신", hint: "기숙사가 아직 안내문을 열지 않음(입금 전)", tone: "border-warning" },
  { key: "waiting", label: "입금 대기", hint: "수신 확인, 납부기한 전", tone: "border-line" },
  { key: "soon", label: "기한 임박 미입금", hint: "납부기한 영업일 D-3 이내", tone: "border-critical" },
  { key: "overdue", label: "기한 경과 미입금", hint: "납부기한이 지났는데 입금 없음(일부 포함)", tone: "border-critical" },
  { key: "checking", label: "입금 확인 중", hint: "입금 확인·승인에서 대기 중", tone: "border-brand" },
  { key: "done", label: "완료", hint: "입금 완료(자동·승인·수동·실적 입력)", tone: "border-good" },
];

/** 발송 → 수신 → 입금 확인 → 완료 단계 표시 */
function Stepper({ x }: { x: NoticeStatusItem }) {
  const steps: [string, boolean][] = [["발송", true], ["수신", x.received], ["입금 확인", x.pay_status === "CHECKING" || x.pay_status === "PAID"],
    ["완료", x.pay_status === "PAID"]];
  return (
    <ol className="relative mt-1 flex flex-wrap items-center gap-1 text-[11px]" aria-label="진행 단계">
      {steps.map(([t, on], i) => (
        <li key={t} className="flex items-center gap-1">
          {i > 0 && <span aria-hidden className={`w-3 h-px ${on ? "bg-good" : "bg-line"}`} />}
          <span className={`inline-flex items-center gap-0.5 ${on ? "text-ink font-semibold" : "text-ink-3"}`}>
            <span aria-hidden className={on ? "text-good" : ""}>{on ? "●" : "○"}</span>{t}<span className="sr-only">{on ? " 완료" : " 전"}</span></span>
        </li>))}
    </ol>
  );
}

/** 독촉 메일 — 안내문 원문·수신처를 읽어 메일 작성 창을 연다 */
function ReminderMail({ noticeId, dormId, overdue, onClose }: { noticeId: string; dormId: string; overdue: boolean; onClose: () => void }) {
  const { data, error } = useAsync<[NoticeT, Contact[]]>(() => Promise.all([api.notice(noticeId), api.contacts(dormId)]), [noticeId, dormId]);
  if (error) return <Modal title="독촉 메일" onClose={onClose} footer={<Button onClick={onClose}>닫기</Button>}><Notice tone="error">{error}</Notice></Modal>;
  if (!data) return null;
  const [n, contacts] = data;
  if (!contacts.some((c) => c.email)) return (
    <Modal title="독촉 메일" onClose={onClose} footer={<><Button onClick={onClose}>닫기</Button>
      <Button variant="primary" onClick={() => go("notices", { dormitory: dormId })}>연락처 등록하러 가기</Button></>}>
      <p className="text-sm">이 기숙사에 이메일이 있는 수신처가 없습니다. 안내문 작성·발송 화면의 '수신처·연락처'에서 먼저 등록하세요.</p>
    </Modal>);
  return <MailDialog n={n} contacts={contacts} onClose={onClose} reminder={overdue ? "overdue" : "soon"} />;
}

export function NoticeIssuedPage({ me, asOf, remindId }: { me: Me | null; asOf: string; remindId?: string }) {
  const ref = useRefData();
  const [draft, setDraft] = useState({ from: addDays(asOf, -60), to: "", received: "", paid: "", dorm: "" });
  const [q, setQ] = useState(draft);
  const { data, error, loading, reload } = useAsync<NoticesIssued>(() => api.noticesIssued({
    date_from: q.from || undefined, date_to: q.to || undefined, received: q.received || undefined, dormitory_id: q.dorm || undefined,
    paid: q.paid || undefined,
  }), [JSON.stringify(q)]);
  const [err, setErr] = useState<string | null>(null);
  const dirty = JSON.stringify(draft) !== JSON.stringify(q);
  const canDownload = me?.can_download ?? false;
  const [stage, setStage] = useState<Stage | "all">("all");
  const [remind, setRemind] = useState<NoticeStatusItem | null>(null);
  const [remindFromLink, setRemindFromLink] = useState(remindId);
  // 대시보드 '독촉 메일'에서 들어오면 해당 안내문의 메일 창을 바로 연다
  if (remindFromLink && data) {
    const hit = data.items.find((x) => x.notice_id === remindFromLink);
    setRemindFromLink(undefined);
    if (hit) setRemind(hit);
  }
  const counts = new Map<string, number>();
  for (const x of data?.items ?? []) counts.set(stageOf(x), (counts.get(stageOf(x)) ?? 0) + 1);
  const shown = (data?.items ?? []).filter((x) => stage === "all" || stageOf(x) === stage);
  const [bulk, setBulk] = useState<"xlsx" | "pdf" | null>(null);
  const stageLabel = stage === "all" ? "" : STAGES.find((s) => s.key === stage)?.label ?? "";
  // 조회 결과(진행 단계 카드로 거른 경우 그 목록) 전체를 한 파일로 — Excel은 '목록' 시트 + 안내문별 시트, PDF는 안내문별 페이지
  async function downloadAll(fmt: "xlsx" | "pdf") {
    setBulk(fmt); setErr(null);
    const dorm = q.dorm ? ref?.dormitories.find((d) => d.id === q.dorm)?.dormitory_name : "";
    const label = [`상환예정일 ${q.from || "처음"} ~ ${q.to || "끝"}`, dorm && `기숙사 ${dorm}`,
      q.received && (q.received === "true" ? "수신 확인" : "미수신"), q.paid && `입금 ${q.paid === "PAID" ? "완료" : q.paid === "CHECKING" ? "확인 중" : "미입금"}`,
      stageLabel && `단계 ${stageLabel}`, `${shown.length}건`].filter(Boolean).join(" · ");
    try {
      await downloadFile("/notices/bulk-download", {}, `발송완료_안내문_${shown.length}건.${fmt}`,
        { ids: shown.map((x) => x.notice_id), format: fmt, label });
      reload();
    } catch (e) { setErr(e instanceof Error ? e.message : "내려받지 못했습니다."); }
    finally { setBulk(null); }
  }
  const bulkOff = !data || shown.length === 0 || dirty || bulk !== null;
  const bulkTitle = dirty ? "바뀐 조건으로 먼저 [조회]하세요" : !shown.length ? "내려받을 안내문이 없습니다"
    : `조회 결과${stageLabel ? `(${stageLabel})` : ""} ${shown.length}건을 한 파일로 내려받습니다`;

  return (
    <div className="space-y-4">
      <PageHeader title="발송완료" sub="발송한 안내문 목록입니다. 기숙사 측(SPC 담당자)이 안내문을 열람·내려받거나 안내문 알림을 읽으면 '수신 확인'으로 바뀝니다." />
      <form role="search" aria-label="발송완료 검색조건" className="bg-surface border border-line rounded-xl px-4 py-3 flex flex-wrap gap-3 items-end"
        onSubmit={(e) => { e.preventDefault(); setQ(draft); }}>
        <Field label="상환예정일 기간">
          <div className="flex items-center gap-1">
            <input type="date" className={inputCls} aria-label="기간 시작" value={draft.from} onChange={(e) => setDraft({ ...draft, from: e.target.value })} />
            <span>~</span>
            <input type="date" className={inputCls} aria-label="기간 종료" value={draft.to} onChange={(e) => setDraft({ ...draft, to: e.target.value })} />
          </div>
        </Field>
        <Field label="수신 상태">
          <select className={inputCls} aria-label="수신 상태" value={draft.received} onChange={(e) => setDraft({ ...draft, received: e.target.value })}>
            <option value="">전체</option><option value="false">미수신</option><option value="true">수신 확인</option>
          </select>
        </Field>
        <Field label="입금 상태">
          <select className={inputCls} aria-label="입금 상태" value={draft.paid} onChange={(e) => setDraft({ ...draft, paid: e.target.value })}>
            <option value="">전체</option><option value="PAID">입금 완료</option><option value="CHECKING">확인 중</option>
            <option value="UNPAID">미입금(일부·기한 경과 포함)</option>
          </select>
        </Field>
        <Field label="기숙사">
          <select className={inputCls} aria-label="기숙사" value={draft.dorm} onChange={(e) => setDraft({ ...draft, dorm: e.target.value })}>
            <option value="">전체</option>
            {ref?.dormitories.map((d) => <option key={d.id} value={d.id}>{d.dormitory_name} ({d.school_name})</option>)}
          </select>
        </Field>
        <div className="ml-auto mb-0.5 flex flex-wrap items-center gap-2">
          {canDownload && (
            <div role="group" aria-label="조회 결과 전체 내려받기" className="flex items-center gap-2 pr-2 mr-0.5 border-r border-line">
              <span className="text-xs text-ink-2 whitespace-nowrap">조회 결과 전체{data ? <b className="tabular"> {shown.length}건</b> : ""}</span>
              <Button type="button" disabled={bulkOff} title={bulkTitle} onClick={() => downloadAll("xlsx")}>{bulk === "xlsx" ? "만드는 중…" : "Excel"}</Button>
              <Button type="button" disabled={bulkOff} title={bulkTitle} onClick={() => downloadAll("pdf")}>{bulk === "pdf" ? "만드는 중…" : "PDF"}</Button>
            </div>
          )}
          <Button type="submit" variant={dirty ? "primary" : "secondary"}>조회</Button>
        </div>
      </form>

      {(error || err) && <Notice tone="error" onClose={() => setErr(null)}>{error ?? err}</Notice>}
      {data && (
        <section aria-label="진행 단계 요약" className="grid gap-2 grid-cols-2 sm:grid-cols-4 xl:grid-cols-7">
          {STAGES.map((s) => {
            const n = s.key === "all" ? data.count : counts.get(s.key) ?? 0;
            const on = stage === s.key;
            return (
              <button key={s.key} type="button" aria-pressed={on} title={s.hint} onClick={() => setStage(on && s.key !== "all" ? "all" : s.key)}
                className={`text-left rounded-xl border-2 px-3 py-2 bg-surface ${on ? `${s.tone} ring-2 ring-offset-1 ring-brand/40` : "border-line"} hover:bg-surface-2`}>
                <div className="text-xs text-ink-2">{s.label}</div>
                <div className={`text-xl font-bold tabular ${n && (s.key === "soon" || s.key === "overdue") ? "text-critical-ink" : ""}`}>{n}<span className="text-sm font-normal">건</span></div>
              </button>);
          })}
        </section>
      )}
      {!data ? <Loading /> : (
        <Card title={stage === "all" ? `발송완료 ${data.count}건` : `${STAGES.find((s) => s.key === stage)?.label} ${shown.length}건`} actions={<span className="text-xs text-ink-2">미수신 <b className={data.unreceived ? "text-warning-ink" : ""}>{data.unreceived}건</b>
          {data.unpaid != null && <> · 미입금 <b className={data.unpaid ? "text-critical-ink" : ""}>{data.unpaid}건</b></>}</span>}>
          <div className={`overflow-x-auto ${loading ? "opacity-60" : ""}`}>
            {shown.length === 0 ? <p className="text-sm text-ink-3 py-3">조건에 맞는 발송 안내문이 없습니다.</p> : (
              <table className="w-full text-sm" aria-label="발송완료 목록">
                <thead><tr>{["상환예정일", "납부기한", "기숙사", "안내문", "납부금액", "발송일시", "수신확인", "입금확인", "입금일시", ""].map((h, i) =>
                  <th key={h + i} scope="col" className={`${th} ${i === 4 ? "text-right" : "text-left"}`}>{h}</th>)}</tr></thead>
                <tbody>{shown.map((x) => (
                  <tr key={x.notice_id} className="border-t border-line align-top">
                    <td className="px-3 py-2 tabular whitespace-nowrap">{x.due_date}</td>
                    <td className="px-3 py-2 tabular whitespace-nowrap">{x.payment_deadline}</td>
                    <td className="px-3 py-2 max-w-[220px]" title={`${x.dormitory_name} (${x.school_name})`}><div className="font-medium truncate">{x.dormitory_name}</div><div className="text-xs text-ink-3 truncate">{x.school_name}</div></td>
                    <td className="px-3 py-2 min-w-[250px] break-words">{x.title}<Stepper x={x} /></td>
                    <td className="px-3 py-2 text-right tabular whitespace-nowrap">{x.total != null ? won(x.total) : "-"}</td>
                    <td className="px-3 py-2 text-xs text-ink-2 whitespace-nowrap">{fmtDateTime(x.issued_at)}</td>
                    <td className="px-3 py-2 whitespace-nowrap">{x.received
                      ? <><Badge tone="good">수신 확인</Badge><div className="text-[11px] text-ink-3 mt-0.5">{x.received_by_name ?? ""} · {VIA[x.received_via ?? ""] ?? ""}<br />{fmtDateTime(x.received_at)}</div></>
                      : <Badge tone="warning">미수신</Badge>}</td>
                    <td className="px-3 py-2 whitespace-nowrap">{payBadge(x)}
                      {x.due_soon && <div className="text-[11px] text-critical-ink font-semibold mt-0.5">기한 임박 D-{x.days_left}</div>}</td>
                    <td className="px-3 py-2 text-xs tabular whitespace-nowrap">{x.paid_date
                      ? <>{x.paid_date}{x.paid_time ? ` ${x.paid_time.slice(0, 5)}` : ""}{x.pay_status === "CHECKING" && <div className="text-[11px] text-ink-3">대기 입금</div>}</>
                      : <span className="text-ink-3">-</span>}</td>
                    <td className="px-3 py-2 text-right whitespace-nowrap">
                      <span className="inline-flex gap-1">
                        {canDownload && <Button size="sm" onClick={() => downloadFile(`/notices/${x.notice_id}/download`, { format: "xlsx" }, `${x.title}.xlsx`)
                          .then(reload, (e) => setErr(e.message))}>Excel</Button>}
                        {canWrite(me) && (x.due_soon || x.overdue) &&
                          <Button size="sm" variant="danger" onClick={() => setRemind(x)}>독촉 메일</Button>}
                        <Button size="sm" onClick={() => go("notices", { dormitory: x.dormitory_id })}>이력·메일</Button>
                      </span>
                    </td>
                  </tr>))}</tbody>
              </table>
            )}
          </div>
          <p className="mt-2 text-xs text-ink-3">같은 상환예정일 안내문을 다시 발송하면 최근 발송본만 보이며, 수신 여부도 새 발송본 기준으로 다시 확인합니다.
            재단 직원이 내려받는 것은 수신으로 보지 않습니다. 위 '조회 결과 전체 Excel·PDF'는 지금 표에 보이는 안내문을 한 파일로 받습니다(Excel: 목록 시트 + 안내문별 시트, PDF: 안내문별 한 페이지). '이력·메일'에서 PDF·메일 작성·삭제를 할 수 있습니다.
            입금확인은 '입금 확인·승인'에서 완료된 입금(또는 상환 실적 관리의 납부 기록)을 기준으로 합니다 — '확인 중'은 연결된 입금이 승인 대기 중인 건입니다.</p>
        </Card>
      )}
      {remind && <ReminderMail noticeId={remind.notice_id} dormId={remind.dormitory_id} overdue={Boolean(remind.overdue)} onClose={() => setRemind(null)} />}
    </div>
  );
}

/** SPC 담당자 전용 '접수 안내문'(2026-11-22) — 우리 기숙사로 발송된 안내문을 보고, 안내문별 진행(발송→접수→입금 확인→완료)을 확인한다.
 *  안내문을 열거나 내려받으면 재단 쪽에 '수신 확인'으로 기록된다. 재단용 작성·발송·메일 기능은 보이지 않는다. */
const SPC_STAGES: { key: Stage | "all"; label: string; hint: string; tone: string }[] = [
  { key: "all", label: "전체", hint: "조회 기간에 받은 안내문", tone: "border-line" },
  { key: "unreceived", label: "새 안내문", hint: "아직 열어 보지 않은 안내문", tone: "border-warning" },
  { key: "waiting", label: "입금 대기", hint: "안내문 확인, 납부기한 전", tone: "border-line" },
  { key: "soon", label: "기한 임박", hint: "납부기한 영업일 D-3 이내, 입금 전", tone: "border-critical" },
  { key: "overdue", label: "기한 경과", hint: "납부기한이 지났는데 입금이 확인되지 않음(일부 포함)", tone: "border-critical" },
  { key: "checking", label: "입금 확인 중", hint: "재단이 입금을 확인하고 있음", tone: "border-brand" },
  { key: "done", label: "완료", hint: "재단이 입금을 확인함", tone: "border-good" },
];

function spcPayBadge(x: NoticeStatusItem) {
  switch (x.pay_status) {
    case "PAID": return <Badge tone="good">입금 확인 완료</Badge>;
    case "CHECKING": return <Badge tone="brand">재단 확인 중</Badge>;
    case "PARTIAL": return <Badge tone="critical">{x.overdue ? "일부 입금 · 기한 경과" : "일부 입금"}</Badge>;
    case "OVERDUE": return <Badge tone="critical">미입금 · 기한 경과</Badge>;
    case "UNPAID": return <Badge>입금 전</Badge>;
    default: return <span className="text-ink-3">-</span>;
  }
}

export function NoticeReceivedPage({ me, openId }: { me: Me | null; openId?: string }) {
  const today = new Date().toISOString().slice(0, 10);
  const [draft, setDraft] = useState({ from: addDays(today, -365), to: "", dorm: "" });
  const [q, setQ] = useState(draft);
  const { data, error, loading, reload } = useAsync<NoticesIssued>(() => api.noticesIssued({
    date_from: q.from || undefined, date_to: q.to || undefined, dormitory_id: q.dorm || undefined }), [JSON.stringify(q)]);
  const [err, setErr] = useState<string | null>(null);
  const [stage, setStage] = useState<Stage | "all">("all");
  const [view, setView] = useState<NoticeT | null>(null);
  const [opening, setOpening] = useState<string | null>(null);
  const [pendingOpen, setPendingOpen] = useState(openId);
  const canDownload = me?.can_download ?? false;
  const dorms = [...new Map((data?.items ?? []).map((x) => [x.dormitory_id, x.dormitory_name])).entries()];
  const counts = new Map<string, number>();
  for (const x of data?.items ?? []) counts.set(stageOf(x), (counts.get(stageOf(x)) ?? 0) + 1);
  const shown = (data?.items ?? []).filter((x) => stage === "all" || stageOf(x) === stage);

  async function open(id: string) {
    setOpening(id); setErr(null);
    try { setView(await api.notice(id)); reload(); }      // 여는 순간 재단에 '수신 확인'으로 기록
    catch (e) { setErr(e instanceof Error ? e.message : "안내문을 열지 못했습니다."); }
    finally { setOpening(null); }
  }
  // 알림의 '안내문' 링크로 들어오면 해당 안내문을 바로 연다
  useEffect(() => {
    if (pendingOpen && data) { setPendingOpen(undefined); void open(pendingOpen); }
  }, [pendingOpen, data]); // eslint-disable-line react-hooks/exhaustive-deps
  const dl = (x: { notice_id: string; title: string }, fmt: "xlsx" | "pdf") =>
    downloadFile(`/notices/${x.notice_id}/download`, { format: fmt }, `${x.title}.${fmt}`).then(reload, (e) => setErr(e.message));

  return (
    <div className="space-y-4">
      <PageHeader title="접수 안내문" sub="우리 기숙사로 발송된 원리금 상환 안내문입니다. 안내문을 열어 보거나 내려받으면 재단에 '수신 확인'으로 알려집니다. 입금 여부는 재단이 은행 입금을 확인한 뒤 바뀝니다." />
      <form role="search" aria-label="접수 안내문 검색조건" className="bg-surface border border-line rounded-xl px-4 py-3 flex flex-wrap gap-3 items-end"
        onSubmit={(e) => { e.preventDefault(); setQ(draft); }}>
        <Field label="상환예정일 기간">
          <div className="flex items-center gap-1">
            <input type="date" className={inputCls} aria-label="기간 시작" value={draft.from} onChange={(e) => setDraft({ ...draft, from: e.target.value })} />
            <span>~</span>
            <input type="date" className={inputCls} aria-label="기간 종료" value={draft.to} onChange={(e) => setDraft({ ...draft, to: e.target.value })} />
          </div>
        </Field>
        {dorms.length > 1 && <Field label="기숙사">
          <select className={inputCls} aria-label="기숙사" value={draft.dorm} onChange={(e) => setDraft({ ...draft, dorm: e.target.value })}>
            <option value="">전체</option>{dorms.map(([id, name]) => <option key={id} value={id}>{name}</option>)}
          </select></Field>}
        <Button type="submit" variant={JSON.stringify(draft) !== JSON.stringify(q) ? "primary" : "secondary"} className="ml-auto mb-0.5">조회</Button>
      </form>
      {(error || err) && <Notice tone="error" onClose={() => setErr(null)}>{error ?? err}</Notice>}
      {data && (
        <section aria-label="진행 단계 요약" className="grid gap-2 grid-cols-2 sm:grid-cols-4 xl:grid-cols-7">
          {SPC_STAGES.map((s) => {
            const n = s.key === "all" ? data.count : counts.get(s.key) ?? 0;
            const on = stage === s.key;
            return (
              <button key={s.key} type="button" aria-pressed={on} title={s.hint} onClick={() => setStage(on && s.key !== "all" ? "all" : s.key)}
                className={`text-left rounded-xl border-2 px-3 py-2 bg-surface ${on ? `${s.tone} ring-2 ring-offset-1 ring-brand/40` : "border-line"} hover:bg-surface-2`}>
                <div className="text-xs text-ink-2">{s.label}</div>
                <div className={`text-xl font-bold tabular ${n && (s.key === "soon" || s.key === "overdue" || s.key === "unreceived") ? "text-critical-ink" : ""}`}>{n}<span className="text-sm font-normal">건</span></div>
              </button>);
          })}
        </section>
      )}
      {!data ? <Loading /> : (
        <Card title={stage === "all" ? `접수 안내문 ${data.count}건` : `${SPC_STAGES.find((s) => s.key === stage)?.label} ${shown.length}건`}
          actions={<span className="text-xs text-ink-2">새 안내문 <b className={data.unreceived ? "text-warning-ink" : ""}>{data.unreceived}건</b></span>}>
          <div className={`overflow-x-auto ${loading ? "opacity-60" : ""}`}>
            {shown.length === 0 ? <p className="text-sm text-ink-3 py-3">조건에 맞는 안내문이 없습니다.</p> : (
              <table className="w-full text-sm" aria-label="접수 안내문 목록">
                <thead><tr>{["상환예정일", "납부기한", "기숙사", "안내문 · 진행", "납부금액", "발송일시", "접수", "입금", ""].map((h, i) =>
                  <th key={h + i} scope="col" className={`${th} ${i === 4 ? "text-right" : "text-left"}`}>{h}</th>)}</tr></thead>
                <tbody>{shown.map((x) => (
                  <tr key={x.notice_id} className="border-t border-line align-top">
                    <td className="px-3 py-2 tabular whitespace-nowrap">{x.due_date}</td>
                    <td className="px-3 py-2 tabular whitespace-nowrap">{x.payment_deadline}
                      {x.due_soon && <div className="text-[11px] text-critical-ink font-semibold">D-{x.days_left}</div>}</td>
                    <td className="px-3 py-2 max-w-[220px] font-medium truncate" title={x.dormitory_name}>{x.dormitory_name}</td>
                    <td className="px-3 py-2 min-w-[240px] break-words">
                      <button type="button" className="text-left underline decoration-line hover:decoration-ink" onClick={() => open(x.notice_id)}>{x.title}</button>
                      <Stepper x={x} /></td>
                    <td className="px-3 py-2 text-right tabular whitespace-nowrap font-semibold">{x.total != null ? won(x.total) : "-"}</td>
                    <td className="px-3 py-2 text-xs text-ink-2 whitespace-nowrap">{fmtDateTime(x.issued_at)}</td>
                    <td className="px-3 py-2 whitespace-nowrap">{x.received
                      ? <><Badge tone="good">접수 완료</Badge><div className="text-[11px] text-ink-3 mt-0.5">{fmtDateTime(x.received_at)}</div></>
                      : <Badge tone="warning">새 안내문</Badge>}</td>
                    <td className="px-3 py-2 whitespace-nowrap">{spcPayBadge(x)}
                      {x.paid_date && <div className="text-[11px] text-ink-3 mt-0.5 tabular">입금 {x.paid_date}{x.paid_time ? ` ${x.paid_time.slice(0, 5)}` : ""}</div>}</td>
                    <td className="px-3 py-2 text-right whitespace-nowrap">
                      <span className="inline-flex gap-1">
                        <Button size="sm" variant="primary" disabled={opening === x.notice_id} onClick={() => open(x.notice_id)}>{opening === x.notice_id ? "여는 중…" : "안내문 보기"}</Button>
                        {canDownload && <Button size="sm" onClick={() => dl(x, "pdf")}>PDF</Button>}
                        {canDownload && <Button size="sm" onClick={() => dl(x, "xlsx")}>Excel</Button>}
                      </span>
                    </td>
                  </tr>))}</tbody>
              </table>
            )}
          </div>
          <p className="mt-2 text-xs text-ink-3">같은 상환예정일 안내문이 다시 발송되면 최근 발송본만 보이며, 새 발송본은 다시 '새 안내문'으로 표시됩니다.
            입금은 안내문의 납부금액 전액을 납부기한까지 안내된 계좌로 보내 주세요. 재단이 은행 입금을 확인하면 '입금 확인 완료'로 바뀝니다.</p>
        </Card>
      )}
      {view && <Modal wide title={view.title} onClose={() => setView(null)} footer={<>
        {canDownload && <Button onClick={() => dl({ notice_id: view.id, title: view.title }, "pdf")}>PDF 내려받기</Button>}
        {canDownload && <Button onClick={() => dl({ notice_id: view.id, title: view.title }, "xlsx")}>Excel 내려받기</Button>}
        <Button variant="primary" onClick={() => setView(null)}>닫기</Button></>}>
        <p className="mb-2 text-xs text-ink-2">상환예정일 {view.due_date} · 납부기한 {view.payment_deadline} · 발송 {fmtDateTime(view.created_at)}
          {view.received_at && <> · 접수 {fmtDateTime(view.received_at)}</>}</p>
        <NoticePreview d={view.generated_data} title="안내문 내용" />
      </Modal>}
    </div>
  );
}
