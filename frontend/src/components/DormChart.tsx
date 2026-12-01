import { useEffect, useMemo, useRef, useState } from "react";
import type { LoanRow } from "../api/types";
import { compactWon, won } from "../lib/format";

/**
 * 기숙사별 차입금 현황 — 기숙사마다 막대 3개(차입금 · 상환완료 · 잔여원금).
 * 순서: 연합 → 사립 → 나머지 유형(에듀21 · 기숙사형 청년주택 · 기타), 같은 유형 안에서는 가나다순.
 * 기숙사가 많아 한 화면을 넘으면 이 영역만 가로로 스크롤(마우스로 끌기 · 스크롤바 · Shift+휠)한다.
 */

interface Dorm {
  id: string; name: string; short: string; school: string; type: string; group: string;
  assigned: number; repaid: number; remaining: number; count: number;
}

const SERIES = [
  { key: "assigned", label: "차입금", color: "var(--text-muted)", opacity: 0.45 },
  { key: "repaid", label: "상환완료", color: "var(--series-1)", opacity: 0.4 },
  { key: "remaining", label: "잔여원금", color: "var(--series-1)", opacity: 1 },
] as const;

const GROUP_ORDER = ["연합", "사립", "에듀21", "기숙사형 청년주택"];

/** 사업유형 → 묶음 이름. '행복기숙사(연합)' → '연합' */
function groupOf(t: string | null | undefined): string {
  if (!t) return "기타";
  const m = t.match(/\(([^)]+)\)/);
  return m ? m[1] : t;
}
function groupRank(g: string) {
  const i = GROUP_ORDER.indexOf(g);
  return i < 0 ? GROUP_ORDER.length : i;
}
/** 막대 아래 이름은 짧게: '대구 행복기숙사(연합)' → '대구' (전체 이름은 툴팁에) */
function shortName(n: string) {
  const s = n.replace(/\s*행복기숙사(\([^)]*\))?\s*$/, "").trim();
  return s || n;
}

function niceMax(v: number): { max: number; step: number } {
  if (v <= 0) return { max: 1e9, step: 2.5e8 };
  const rough = v / 4;
  const mag = 10 ** Math.floor(Math.log10(rough));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => s >= rough)!;
  return { max: Math.ceil(v / step) * step, step };
}

export function buildDorms(rows: LoanRow[]): Dorm[] {
  const map = new Map<string, Dorm>();
  for (const r of rows) {
    let d = map.get(r.dormitory_id);
    if (!d) {
      const group = groupOf(r.project_type);
      d = { id: r.dormitory_id, name: r.dormitory_name, short: shortName(r.dormitory_name), school: r.school_name,
        type: r.project_type ?? "", group, assigned: 0, repaid: 0, remaining: 0, count: 0 };
      map.set(r.dormitory_id, d);
    }
    d.assigned += r.assigned_amount - (r.refinanced_amount ?? 0);   // 대환 이관분은 신규 차입금 쪽에서 집계
    d.remaining += r.remaining_principal;
    d.count += 1;
  }
  const list = [...map.values()];
  list.forEach((d) => { d.repaid = Math.max(d.assigned - d.remaining, 0); });
  return list.sort((a, b) => groupRank(a.group) - groupRank(b.group) || a.group.localeCompare(b.group, "ko")
    || a.name.localeCompare(b.name, "ko"));
}

const H = 240;        // 막대 영역 높이(px)
const BAR = 28, SLOT = 34;  // 막대 폭, 막대 칸
const MIN_GROUP_W = SLOT * 3 + 40;  // 기숙사 한 칸 최소 폭(막대 3개 + 여백). 화면이 넓으면 균등하게 넓힌다

/** embedded: '차입금 현황' 카드 안에 들어갈 때(제목·테두리·표로 보기 없이 그래프만). onSelect: 기숙사 막대를 누르면 호출 */
export function DormChart({ rows, embedded = false, onSelect }: { rows: LoanRow[]; embedded?: boolean; onSelect?: (dormitoryId: string) => void }) {
  const dorms = useMemo(() => buildDorms(rows), [rows]);
  const [hover, setHover] = useState<string | null>(null);
  const [asTable, setAsTable] = useState(false);
  const scroller = useRef<HTMLDivElement | null>(null);
  const drag = useRef<{ x: number; left: number; moved: boolean } | null>(null);
  const [dragging, setDragging] = useState(false);
  const justDragged = useRef(false);  // 끌기 직후의 클릭은 막대 선택으로 보지 않는다
  const [viewW, setViewW] = useState(0);

  const top = niceMax(Math.max(...dorms.map((d) => d.assigned), 0));
  const ticks = Array.from({ length: Math.round(top.max / top.step) + 1 }, (_, i) => i * top.step);
  const h = (v: number) => (top.max > 0 ? (v / top.max) * H : 0);

  // 유형 묶음(연합 n곳 / 사립 n곳 …) — 막대 위 띠로 표시
  const bands = useMemo(() => {
    const out: { group: string; start: number; n: number }[] = [];
    dorms.forEach((d, i) => {
      const last = out[out.length - 1];
      if (last && last.group === d.group) last.n += 1; else out.push({ group: d.group, start: i, n: 1 });
    });
    return out;
  }, [dorms]);

  useEffect(() => {
    const el = scroller.current;
    if (!el) return;
    const check = () => setViewW(el.clientWidth);
    check();
    const ro = new ResizeObserver(check);
    ro.observe(el);
    return () => ro.disconnect();
  }, [dorms.length, asTable]);

  const onDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 || !scroller.current) return;
    drag.current = { x: e.clientX, left: scroller.current.scrollLeft, moved: false };
  };
  const onMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const d = drag.current, el = scroller.current;
    if (!d || !el) return;
    const dx = e.clientX - d.x;
    if (!d.moved && Math.abs(dx) > 4) { d.moved = true; justDragged.current = true; setDragging(true); el.setPointerCapture(e.pointerId); }
    if (d.moved) el.scrollLeft = d.left - dx;
  };
  const onUp = (e: React.PointerEvent<HTMLDivElement>) => {
    if (drag.current?.moved && scroller.current?.hasPointerCapture(e.pointerId)) scroller.current.releasePointerCapture(e.pointerId);
    drag.current = null; setDragging(false);
    setTimeout(() => { justDragged.current = false; }, 0);
  };
  const GROUP_W = Math.max(MIN_GROUP_W, dorms.length ? Math.floor(viewW / dorms.length) : MIN_GROUP_W);
  const overflow = viewW > 0 && dorms.length * GROUP_W > viewW + 1;
  const nudge = (dir: number) => scroller.current?.scrollBy({ left: dir * GROUP_W * 3, behavior: "smooth" });

  const title = "기숙사별 차입금 현황";
  return (
    <section className={embedded ? "px-4 pt-3 pb-2 min-w-0 border-b border-line" : "bg-surface border border-line rounded-xl p-4 min-w-0"} aria-label={title}>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2 mb-3">
        {!embedded && <h2 className="font-semibold text-sm">{title}</h2>}
        <ul className="flex flex-wrap gap-3 text-xs text-ink-2" aria-label="범례">
          {SERIES.map((s) => (
            <li key={s.key} className="flex items-center gap-1">
              <span aria-hidden className="inline-block w-3 h-3 rounded-sm" style={{ background: s.color, opacity: s.opacity }} />{s.label}
            </li>
          ))}
        </ul>
        {onSelect && <span className="text-xs text-ink-3">막대를 누르면 해당 기숙사의 차입금 목록이 열립니다</span>}
        <div className="ml-auto flex items-center gap-2">
          {overflow && !asTable && (
            <>
              <span className="text-xs text-ink-3 hidden sm:inline">마우스로 끌어 좌우 이동</span>
              <button type="button" aria-label="왼쪽으로" onClick={() => nudge(-1)} className="rounded-md border border-line px-2 py-1 text-xs hover:bg-surface-2">◀</button>
              <button type="button" aria-label="오른쪽으로" onClick={() => nudge(1)} className="rounded-md border border-line px-2 py-1 text-xs hover:bg-surface-2">▶</button>
            </>
          )}
          {!embedded && <button type="button" onClick={() => setAsTable((v) => !v)}
            className="rounded-md border border-line px-2 py-1 text-xs hover:bg-surface-2">{asTable ? "차트로 보기" : "표로 보기"}</button>}
        </div>
      </div>

      {dorms.length === 0 && <p className="text-sm text-ink-3">조건에 맞는 차입금이 없습니다.</p>}

      {dorms.length > 0 && asTable && (
        <div className="overflow-x-auto">
          <table className="w-full text-sm tabular">
            <thead><tr className="bg-surface-2 text-xs text-ink-2">
              {["유형", "기숙사", "차입금", "상환완료", "잔여원금", "상환율", "차입금 건수"].map((c, i) =>
                <th key={c} className={`px-3 py-2 font-medium ${i >= 2 ? "text-right" : "text-left"}`}>{c}</th>)}
            </tr></thead>
            <tbody>
              {dorms.map((d) => (
                <tr key={d.id} className="border-t border-line">
                  <td className="px-3 py-1.5 text-ink-2">{d.group}</td>
                  <td className="px-3 py-1.5">{d.name}</td>
                  <td className="px-3 py-1.5 text-right">{won(d.assigned)}</td>
                  <td className="px-3 py-1.5 text-right">{won(d.repaid)}</td>
                  <td className="px-3 py-1.5 text-right font-medium">{won(d.remaining)}</td>
                  <td className="px-3 py-1.5 text-right">{d.assigned ? `${Math.round((d.repaid / d.assigned) * 1000) / 10}%` : "-"}</td>
                  <td className="px-3 py-1.5 text-right">{d.count}건</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {dorms.length > 0 && !asTable && (
        <div className="flex">
          {/* 세로축: 스크롤해도 고정 */}
          <div className="relative shrink-0 w-14 text-[11px] text-ink-3 tabular" style={{ height: H + 26 + 64 }} aria-hidden>
            {ticks.map((t) => (
              <span key={t} className="absolute right-2 -translate-y-1/2" style={{ top: 26 + H - h(t) }}>{t === 0 ? "0" : compactWon(t)}</span>
            ))}
          </div>

          <div ref={scroller} role="group" aria-label={`${title} — 가로로 스크롤할 수 있습니다`} tabIndex={0}
            onPointerDown={onDown} onPointerMove={onMove} onPointerUp={onUp} onPointerCancel={onUp}
            onKeyDown={(e) => { if (e.key === "ArrowRight") nudge(1); if (e.key === "ArrowLeft") nudge(-1); }}
            className={`relative flex-1 min-w-0 overflow-x-auto pb-2 select-none focus:outline-none focus-visible:ring-2 focus-visible:ring-series-1 rounded ${overflow ? (dragging ? "cursor-grabbing" : "cursor-grab") : ""}`}>
            <div className="relative" style={{ width: Math.max(dorms.length * GROUP_W, 100), height: H + 26 + 64 }}>
              {/* 가로 눈금선 */}
              {ticks.map((t) => (
                <div key={t} aria-hidden className={`absolute left-0 right-0 border-t ${t === 0 ? "border-ink-3" : "border-line border-dashed"}`} style={{ top: 26 + H - h(t) }} />
              ))}
              {/* 유형 경계 세로선 */}
              {bands.slice(1).map((b) => (
                <div key={"div" + b.start} aria-hidden className="absolute border-l border-dashed border-ink-3/40" style={{ left: b.start * GROUP_W, top: 0, height: H + 26 + 56 }} />
              ))}
              {/* 유형 띠 */}
              {bands.map((b) => (
                <div key={b.group + b.start} className="absolute top-0 h-5 px-1" style={{ left: b.start * GROUP_W + 6, width: b.n * GROUP_W - 12 }}>
                  <div className="h-full rounded bg-surface-2 border border-line text-[11px] text-ink-2 font-medium flex items-center justify-center whitespace-nowrap overflow-hidden">
                    {b.group} · {b.n}곳
                  </div>
                </div>
              ))}
              {dorms.map((d, i) => {
                const dim = hover !== null && hover !== d.id;
                const ratio = d.assigned ? Math.round((d.repaid / d.assigned) * 1000) / 10 : 0;
                return (
                  <div key={d.id} className={`absolute top-0 transition-opacity ${onSelect ? "cursor-pointer" : ""}`} style={{ left: i * GROUP_W, width: GROUP_W, opacity: dim ? 0.4 : 1 }}
                    onMouseEnter={() => setHover(d.id)} onMouseLeave={() => setHover(null)}
                    onClick={onSelect ? () => { if (!justDragged.current) onSelect(d.id); } : undefined}
                    title={`${d.name} (${d.school})\n차입금 ${won(d.assigned)}\n상환완료 ${won(d.repaid)} (${ratio}%)\n잔여원금 ${won(d.remaining)}\n차입금 ${d.count}건${onSelect ? "\n(누르면 차입금 목록)" : ""}`}
                    aria-label={`${d.name}: 차입금 ${won(d.assigned)}, 상환완료 ${won(d.repaid)}, 잔여원금 ${won(d.remaining)}`}>
                    {/* 기숙사 칸 바탕 — 이웃 기숙사와 구분 */}
                    <div aria-hidden className={`absolute rounded-lg transition-colors ${hover === d.id ? "bg-surface-2" : "bg-surface-2/50"}`}
                      style={{ left: 8, right: 8, top: 30, bottom: 0 }} />
                    <div className="relative flex items-end justify-center" style={{ height: H + 26 }}>
                      {SERIES.map((s) => {
                        const v = d[s.key];
                        const bh = Math.max(h(v), v > 0 ? 1 : 0);
                        return (
                          <div key={s.key} className="relative flex flex-col items-center justify-end" style={{ width: SLOT, height: H }}>
                            <span className={`text-[10px] tabular whitespace-nowrap mb-0.5 ${s.key === "remaining" ? "text-ink font-semibold" : "text-ink-3"}`}>
                              {v > 0 ? compactWon(v) : "0"}
                            </span>
                            <div className="rounded-t" style={{ width: BAR, height: bh, background: s.color, opacity: s.opacity }} />
                          </div>
                        );
                      })}
                    </div>
                    <div className="relative pt-1.5 pb-2 px-2 text-center leading-tight">
                      <div className="text-xs font-medium text-ink line-clamp-2 break-keep">{d.short}</div>
                      <div className="text-[11px] text-ink-3 tabular">상환 {ratio}%</div>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        </div>
      )}
    </section>
  );
}
