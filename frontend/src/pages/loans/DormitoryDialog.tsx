import { useState } from "react";
import { api } from "../../api/client";
import type { DormAdminRow, Me } from "../../api/types";
import { Button, Field, Modal, Notice, inputCls } from "../../components/ui";
import { BankDatalist } from "../../lib/banks";
import { refreshRefData, useRefData } from "../../lib/refdata";

const PROJECT_TYPES = ["행복기숙사(사립)", "행복기숙사(연합)", "에듀21", "기숙사형 청년주택"];

/** 기숙사 등록(§50 첫 단계) · 정보 수정(관리자 › 기숙사 관리, dorm을 주면 수정). SPC는 기존 것을 고르거나 새로 만든다. */
export function DormitoryDialog({ onClose, onSaved, dorm }: { me: Me | null; onClose: () => void; onSaved: (name: string) => void; dorm?: DormAdminRow }) {
  const ref = useRefData();
  const edit = !!dorm;
  const [name, setName] = useState(dorm?.dormitory_name ?? "");
  const [school, setSchool] = useState(dorm?.school_name ?? "");
  const [ptype, setPtype] = useState(dorm?.project_type ?? PROJECT_TYPES[0]);
  const [spcId, setSpcId] = useState(dorm?.spc_id ?? "");
  const [newSpc, setNewSpc] = useState("");
  const [manager, setManager] = useState(dorm?.manager_user_id ?? "");
  const [status, setStatus] = useState(dorm?.status ?? "IN_PROGRESS");
  const [bank, setBank] = useState(dorm?.bank_name ?? "");
  const [va, setVa] = useState(dorm?.virtual_account ?? "");
  const [holder, setHolder] = useState(dorm?.account_holder ?? "");
  const [reason, setReason] = useState("");
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const useNew = spcId === "__new";
  const acctErr = holder.trim() && !va.trim() ? "예금주를 넣으려면 가상계좌번호도 넣어 주세요." : null;
  const ok = name.trim() && school.trim() && (useNew ? newSpc.trim() : spcId) && !acctErr;
  // 수정 화면: 지금 SPC가 목록(삭제 기숙사 SPC 숨김)에 없어도 고를 수 있게 넣어 둔다
  const spcs = [...(ref?.spcs ?? [])];
  if (dorm && dorm.spc_id && !spcs.some((s) => s.id === dorm.spc_id)) spcs.unshift({ id: dorm.spc_id, spc_name: dorm.spc_name ?? "(현재 SPC)" } as (typeof spcs)[number]);

  async function save() {
    setBusy(true); setErr(null);
    try {
      const spc = useNew ? (await api.createSpc({ spc_name: newSpc.trim() })).id : spcId;
      const body = { dormitory_name: name.trim(), school_name: school.trim(), project_type: ptype, spc_id: spc,
        manager_user_id: manager || null,
        bank_name: bank.trim() || null, virtual_account: va.trim() || null, account_holder: holder.trim() || null };
      if (edit) await api.updateDormitory(dorm!.id, { ...body, status, bank_name: bank.trim(), virtual_account: va.trim(),
        account_holder: holder.trim(), reason: reason.trim() || null });
      else await api.createDormitory(body);
      await refreshRefData();
      onSaved(name.trim());
    } catch (e) { setErr(e instanceof Error ? e.message : "저장하지 못했습니다."); }
    finally { setBusy(false); }
  }

  return (
    <Modal title={edit ? "기숙사 정보 수정" : "기숙사 등록"} onClose={onClose}
      footer={<><Button onClick={onClose}>취소</Button><Button variant="primary" disabled={!ok || busy} onClick={save}>{busy ? "저장 중…" : edit ? "저장" : "등록"}</Button></>}>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="기숙사명" required><input className={inputCls} value={name} onChange={(e) => setName(e.target.value)} /></Field>
        <Field label="학교명" required><input className={inputCls} value={school} onChange={(e) => setSchool(e.target.value)} /></Field>
        <Field label="사업유형">
          <select className={inputCls} value={ptype} onChange={(e) => setPtype(e.target.value)}>
            {[...PROJECT_TYPES, ...(PROJECT_TYPES.includes(ptype) ? [] : [ptype])].map((t) => <option key={t}>{t}</option>)}
          </select>
        </Field>
        <Field label="재단 담당자" hint="비우면 알림은 자금담당 전원에게 갑니다.">
          <select className={inputCls} value={manager} onChange={(e) => setManager(e.target.value)}>
            <option value="">지정 안 함</option>
            {ref?.managers.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}
          </select>
        </Field>
        <Field label="SPC" required className={edit ? "" : "sm:col-span-2"}>
          <select className={inputCls} value={spcId} onChange={(e) => setSpcId(e.target.value)}>
            <option value="">선택</option>
            {spcs.map((s) => <option key={s.id} value={s.id}>{s.spc_name}</option>)}
            <option value="__new">+ 새 SPC 등록</option>
          </select>
        </Field>
        {edit && <Field label="사업상태">
          <select className={inputCls} value={status} onChange={(e) => setStatus(e.target.value as typeof status)}>
            <option value="IN_PROGRESS">운영 중</option><option value="CLOSED">사업종료</option>
          </select>
        </Field>}
        {useNew && <Field label="새 SPC명" required className="sm:col-span-2">
          <input className={inputCls} value={newSpc} onChange={(e) => setNewSpc(e.target.value)} placeholder="예: ○○기숙사(주)" />
        </Field>}
      </div>
      <section aria-label="입금계좌" className="mt-4 border-t border-line pt-3">
        <h3 className="text-sm font-semibold">입금계좌 <span className="font-normal text-ink-3">({edit ? "비우면 지웁니다" : "선택 — 알고 있으면 함께 등록"})</span></h3>
        <p className="text-[11px] text-ink-3 mt-0.5 mb-2">은행·가상계좌번호는 '입금 확인·승인'의 기숙사별 입금 식별정보에 저장되고, 안내문 입금계좌로도 쓰입니다
          (예금주를 비우면 안내문 양식의 공통 예금주).</p>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="은행"><input className={inputCls} list="dorm-banks" value={bank} onChange={(e) => setBank(e.target.value)} placeholder="예: NH농협은행" /></Field>
          <Field label="가상계좌번호"><input className={inputCls} value={va} onChange={(e) => setVa(e.target.value)} placeholder="000-000000-00-000" /></Field>
          <Field label="예금주" error={acctErr ?? undefined}><input className={inputCls} value={holder} onChange={(e) => setHolder(e.target.value)} placeholder="예: 한국사학진흥재단" /></Field>
        </div>
        <BankDatalist id="dorm-banks" />
      </section>
      {edit && <div className="mt-3"><Field label="변경 사유" hint="감사로그에 남습니다(선택)">
        <input className={inputCls} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="예: SPC 변경 공문(2026-12-02)" /></Field></div>}
      {err && <div className="mt-3"><Notice tone="error">{err}</Notice></div>}
    </Modal>
  );
}
