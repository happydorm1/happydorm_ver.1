import { useState } from "react";
import { api } from "../../api/client";
import type { Me } from "../../api/types";
import { Button, Field, Modal, Notice, inputCls } from "../../components/ui";
import { BankDatalist } from "../../lib/banks";
import { refreshRefData, useRefData } from "../../lib/refdata";

const PROJECT_TYPES = ["행복기숙사(사립)", "행복기숙사(연합)", "에듀21", "기숙사형 청년주택"];

/** 기숙사 등록(§50 첫 단계). SPC는 기존 것을 고르거나 새로 만든다. */
export function DormitoryDialog({ onClose, onSaved }: { me: Me | null; onClose: () => void; onSaved: (name: string) => void }) {
  const ref = useRefData();
  const [name, setName] = useState("");
  const [school, setSchool] = useState("");
  const [ptype, setPtype] = useState(PROJECT_TYPES[0]);
  const [spcId, setSpcId] = useState("");
  const [newSpc, setNewSpc] = useState("");
  const [manager, setManager] = useState("");
  const [bank, setBank] = useState("");
  const [va, setVa] = useState("");
  const [holder, setHolder] = useState("");
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const useNew = spcId === "__new";
  const acctErr = holder.trim() && !va.trim() ? "예금주를 넣으려면 가상계좌번호도 넣어 주세요." : null;
  const ok = name.trim() && school.trim() && (useNew ? newSpc.trim() : spcId) && !acctErr;

  async function save() {
    setBusy(true); setErr(null);
    try {
      const spc = useNew ? (await api.createSpc({ spc_name: newSpc.trim() })).id : spcId;
      await api.createDormitory({ dormitory_name: name.trim(), school_name: school.trim(), project_type: ptype, spc_id: spc,
        manager_user_id: manager || null,
        bank_name: bank.trim() || null, virtual_account: va.trim() || null, account_holder: holder.trim() || null });
      await refreshRefData();
      onSaved(name.trim());
    } catch (e) { setErr(e instanceof Error ? e.message : "등록하지 못했습니다."); }
    finally { setBusy(false); }
  }

  return (
    <Modal title="기숙사 등록" onClose={onClose}
      footer={<><Button onClick={onClose}>취소</Button><Button variant="primary" disabled={!ok || busy} onClick={save}>{busy ? "저장 중…" : "등록"}</Button></>}>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="기숙사명" required><input className={inputCls} value={name} onChange={(e) => setName(e.target.value)} /></Field>
        <Field label="학교명" required><input className={inputCls} value={school} onChange={(e) => setSchool(e.target.value)} /></Field>
        <Field label="사업유형">
          <select className={inputCls} value={ptype} onChange={(e) => setPtype(e.target.value)}>
            {PROJECT_TYPES.map((t) => <option key={t}>{t}</option>)}
          </select>
        </Field>
        <Field label="재단 담당자" hint="비우면 알림은 자금담당 전원에게 갑니다.">
          <select className={inputCls} value={manager} onChange={(e) => setManager(e.target.value)}>
            <option value="">지정 안 함</option>
            {ref?.managers.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}
          </select>
        </Field>
        <Field label="SPC" required className="sm:col-span-2">
          <select className={inputCls} value={spcId} onChange={(e) => setSpcId(e.target.value)}>
            <option value="">선택</option>
            {ref?.spcs.map((s) => <option key={s.id} value={s.id}>{s.spc_name}</option>)}
            <option value="__new">+ 새 SPC 등록</option>
          </select>
        </Field>
        {useNew && <Field label="새 SPC명" required className="sm:col-span-2">
          <input className={inputCls} value={newSpc} onChange={(e) => setNewSpc(e.target.value)} placeholder="예: ○○기숙사(주)" />
        </Field>}
      </div>
      <section aria-label="입금계좌" className="mt-4 border-t border-line pt-3">
        <h3 className="text-sm font-semibold">입금계좌 <span className="font-normal text-ink-3">(선택 — 알고 있으면 함께 등록)</span></h3>
        <p className="text-[11px] text-ink-3 mt-0.5 mb-2">은행·가상계좌번호는 '입금 확인·승인'의 기숙사별 입금 식별정보에 저장됩니다.
          예금주까지 넣으면 이 기숙사 안내문의 입금계좌로도 쓰입니다(비우면 안내문 양식의 공통 계좌).</p>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="은행"><input className={inputCls} list="dorm-banks" value={bank} onChange={(e) => setBank(e.target.value)} placeholder="예: NH농협은행" /></Field>
          <Field label="가상계좌번호"><input className={inputCls} value={va} onChange={(e) => setVa(e.target.value)} placeholder="000-000000-00-000" /></Field>
          <Field label="예금주" error={acctErr ?? undefined}><input className={inputCls} value={holder} onChange={(e) => setHolder(e.target.value)} placeholder="예: 한국사학진흥재단" /></Field>
        </div>
        <BankDatalist id="dorm-banks" />
      </section>
      {err && <div className="mt-3"><Notice tone="error">{err}</Notice></div>}
    </Modal>
  );
}
