import { useMemo, useState } from "react";
import { api } from "../../api/client";
import type { DormAdminRow, Me } from "../../api/types";
import { Badge, Button, Card, Loading, Notice, PageHeader, fmtDateTime, inputCls, useAsync } from "../../components/ui";
import { canWrite } from "../../lib/perm";
import { DormitoryDialog } from "../loans/DormitoryDialog";

/** 관리자 › 기숙사 관리 — 등록 후에도 기숙사명·학교·사업유형·SPC·담당자·입금계좌·사업상태를 고친다(변경은 감사로그). */
export function DormitoriesAdminPage({ me }: { me: Me | null }) {
  const [key, setKey] = useState(0);
  const { data, error } = useAsync<DormAdminRow[]>(() => api.dormAdminList(), [key]);
  const [q, setQ] = useState("");
  const [edit, setEdit] = useState<DormAdminRow | null>(null);
  const [adding, setAdding] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const rows = useMemo(() => {
    const k = q.trim().toLowerCase();
    return (data ?? []).filter((d) => !k || [d.dormitory_name, d.school_name, d.spc_name, d.manager_name, d.project_type]
      .some((v) => (v ?? "").toLowerCase().includes(k)));
  }, [data, q]);
  if (!canWrite(me)) return <Notice tone="error">시스템관리자·자금담당자만 볼 수 있습니다.</Notice>;
  const saved = (m: string) => { setEdit(null); setAdding(false); setMsg(m); setKey((x) => x + 1); };

  return (
    <div className="space-y-4">
      <PageHeader title="기숙사 관리" sub="기숙사별 기본 정보(기숙사명·학교·사업유형·SPC·담당자·입금계좌·사업상태)를 확인하고 고칩니다. 바꾼 내용은 감사로그에 남습니다."
        actions={<Button variant="primary" onClick={() => setAdding(true)}>+ 기숙사 등록</Button>} />
      {msg && <Notice tone="success" onClose={() => setMsg(null)}>{msg}</Notice>}
      <Card title={`기숙사 목록${data ? ` (${rows.length}${q ? ` / ${data.length}` : ""})` : ""}`}
        actions={<input className={`${inputCls} w-56`} aria-label="기숙사 검색" placeholder="기숙사·학교·SPC·담당자 검색" value={q} onChange={(e) => setQ(e.target.value)} />}>
        {error && <Notice tone="error">{error}</Notice>}
        {!data ? <Loading /> : rows.length === 0 ? <p className="text-sm text-ink-3">{q ? "검색 결과가 없습니다." : "기숙사가 없습니다."}</p> : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm" aria-label="기숙사 관리 목록">
              <thead><tr className="text-xs text-ink-2">{["기숙사", "학교", "사업유형", "SPC", "재단 담당자", "입금계좌", "차입금", "상태", "수정일", ""].map((h) =>
                <th key={h} scope="col" className="px-2 py-1.5 text-left font-medium bg-surface-2 whitespace-nowrap">{h}</th>)}</tr></thead>
              <tbody>
                {rows.map((d) => (
                  <tr key={d.id} className="border-t border-line">
                    <td className="px-2 py-1.5 font-medium whitespace-nowrap">{d.dormitory_name}</td>
                    <td className="px-2 py-1.5 whitespace-nowrap">{d.school_name}</td>
                    <td className="px-2 py-1.5 whitespace-nowrap">{d.project_type ?? "-"}</td>
                    <td className="px-2 py-1.5 whitespace-nowrap">{d.spc_name ?? "-"}</td>
                    <td className="px-2 py-1.5 whitespace-nowrap">{d.manager_name ?? <span className="text-ink-3">지정 안 함</span>}</td>
                    <td className="px-2 py-1.5 whitespace-nowrap text-xs">{d.virtual_account
                      ? <>{d.bank_name ?? ""} {d.virtual_account}{d.account_holder ? <span className="text-ink-3"> ({d.account_holder})</span> : null}</>
                      : <span className="text-ink-3">미등록</span>}</td>
                    <td className="px-2 py-1.5 text-right tabular-nums">{d.loan_count}건</td>
                    <td className="px-2 py-1.5">{d.status === "CLOSED" ? <Badge tone="neutral">사업종료</Badge> : <Badge tone="good">운영 중</Badge>}</td>
                    <td className="px-2 py-1.5 whitespace-nowrap text-xs text-ink-3">{fmtDateTime(d.updated_at)}</td>
                    <td className="px-2 py-1.5"><Button size="sm" onClick={() => setEdit(d)}>수정</Button></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>
      <p className="text-xs text-ink-3 px-1">기숙사 삭제·복구는 '관리자 › 삭제·복구'에서 합니다. 삭제한 기숙사만 쓰던 SPC는 기숙사 등록·수정의 SPC 목록에 나타나지 않습니다.</p>
      {edit && <DormitoryDialog me={me} dorm={edit} onClose={() => setEdit(null)} onSaved={(n) => saved(`'${n}' 정보를 저장했습니다.`)} />}
      {adding && <DormitoryDialog me={me} onClose={() => setAdding(false)} onSaved={(n) => saved(`'${n}'을(를) 등록했습니다.`)} />}
    </div>
  );
}
