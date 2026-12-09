"use client";
// 시공 점검 탭 — 모델에서 생성한 골조 공사 검측 계획(lib/bim/construction-plan.ts).
// 모델(층·타설 물량·슬래브 두께·동바리 높이·단부·개구부·굴착)과 공사 조건으로 층별 기준값을 만들고,
// 근거는 KCS 표준시방서 원문(lib/bim/kcs.ts)과 산업안전보건기준에 관한 규칙·건설기술 진흥법 시행령 조문이다.
// 현장 기록을 넣으면 법규 검토와 같은 방식으로 적합·부적합을 판정한다.
import { useEffect, useMemo, useState, type ReactNode } from "react";
import { IconAlert } from "@/components/Icons";
import type { PlanCheck, PlanInput, PlanRecords, PlanResult, PourPlan, PourRecord, Verdict } from "@/lib/bim/construction-plan";
import { CEMENT_LABEL, type Cement } from "@/lib/bim/kcs";
import type { BimFacts, BimIssue } from "@/lib/bim/types";
import type { Citation, ProjectValues } from "@/lib/review/types";

const CLS: Record<Verdict, string> = { "적합": "ok", "부적합": "err", "확인 필요": "warn", "입력 전": "na", "대상": "do", "해당 없음": "na" };
const ORDER: Verdict[] = ["부적합", "확인 필요", "적합", "대상", "입력 전"];
const fmt = (x: number) => x.toLocaleString("ko-KR", { maximumFractionDigits: 1 });
const worst = (cs: PlanCheck[]): Verdict => (["부적합", "확인 필요", "적합", "입력 전"] as Verdict[]).find(v => cs.some(c => c.verdict === v)) ?? "입력 전";

export default function ConstructionTab(props: { facts: BimFacts; values: ProjectValues; selKey?: string; onFocus: (i: BimIssue) => void; onResult?: (md: string) => void }) {
  const { facts, values, selKey, onFocus, onResult } = props;
  const [input, setInput] = useState<PlanInput>({ fck: 24, cycle: 7, cement: "보통" });
  const [rec, setRec] = useState<PlanRecords>({ pours: {} });
  const [res, setRes] = useState<PlanResult | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [open, setOpen] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const valuesKey = useMemo(() => JSON.stringify({ u: values.주용도?.value, s: values.구조?.value }), [values]);

  useEffect(() => {
    const ctrl = new AbortController();
    const timer = setTimeout(() => {
      setBusy(true); setError("");
      fetch("/api/bim/construction", { method: "POST", headers: { "Content-Type": "application/json" }, signal: ctrl.signal, body: JSON.stringify({ facts, values: { 주용도: values.주용도, 구조: values.구조, 용도지역: values.용도지역, 세대수: values.세대수 }, input, records: rec }) })
        .then(async r => { const d = await r.json().catch(() => ({ error: `서버 응답 오류(${r.status})` })); if (!r.ok || !d.ok) throw new Error(d.error || `요청 실패(${r.status})`); return d.result as PlanResult; })
        .then(r => { setRes(r); onResult?.(r.md); })
        .catch(e => { if (!ctrl.signal.aborted) setError(e instanceof Error ? e.message : String(e)); })
        .finally(() => { if (!ctrl.signal.aborted) setBusy(false); });
    }, 300);
    return () => { clearTimeout(timer); ctrl.abort(); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [facts, valuesKey, input, rec]);

  const setIn = (p: Partial<PlanInput>) => setInput(cur => ({ ...cur, ...p }));
  const setPour = (key: string, p: Partial<PourRecord>) => setRec(cur => ({ ...cur, pours: { ...cur.pours, [key]: { ...cur.pours?.[key], ...p } } }));
  const issueById = useMemo(() => new Map((res?.fall.issues ?? []).map(i => [i.id, i])), [res]);

  return (
    <div className="bim-cs">
      <p className="rv-help">
        모델의 층·슬래브·벽·기둥 물량과 높이로 <b>층별 타설·검측 계획</b>을 만들고, 기준값마다 <b>KCS 표준시방서</b>(거푸집 및 동바리·일반·한중·서중 콘크리트)와
        <b> 산업안전보건기준에 관한 규칙</b> 원문을 근거로 붙입니다. 현장 기록을 넣으면 기준과 비교해 적합·부적합을 판정합니다.
      </p>
      <details className="bim-cs-q" open>
        <summary>공사 조건 <small>모델에 없는 값 — 기본값으로도 계획이 나옵니다</small></summary>
        <Row label="골조 착공일(첫 타설)"><input type="date" value={input.start ?? ""} onChange={e => setIn({ start: e.target.value || undefined })} aria-label="골조 착공일" /></Row>
        <Row label="층당 골조 일수"><Num value={input.cycle} onChange={x => setIn({ cycle: x })} label="층당 골조 일수" /> 일</Row>
        <Row label="설계기준압축강도 fck"><Num value={input.fck} onChange={x => setIn({ fck: x })} label="설계기준압축강도" /> MPa</Row>
        <Row label="호칭강도(기온보정 포함)" hint="KCS 14 20 40: 예상 평균기온에 따라 KCS 14 20 10(2.2.2)의 기온보정값을 더한 강도. 비우면 fck"><Num value={input.fcn} onChange={x => setIn({ fcn: x })} label="호칭강도" placeholder={String(input.fck ?? 24)} /> MPa</Row>
        <Row label="시멘트">
          <select value={input.cement ?? "보통"} onChange={e => setIn({ cement: e.target.value as Cement })} aria-label="시멘트 종류">
            {(Object.keys(CEMENT_LABEL) as Cement[]).map(c => <option key={c} value={c}>{CEMENT_LABEL[c]}</option>)}
          </select>
        </Row>
        <Row label="갱폼·ACS(작업발판 일체형 거푸집)" hint="건설기술 진흥법 시행령 제101조의2①2 — 관계전문가 구조안전 확인 대상"><Seg value={input.gangForm} onChange={v => setIn({ gangForm: v })} /></Row>
        <Row label="내구성이 중요한 구조물" hint="KCS 14 20 12 3.3.1(3): 측면 거푸집 해체 10 MPa"><Seg value={input.durable} onChange={v => setIn({ durable: v })} /></Row>
      </details>

      {error && <div className="rv-error"><IconAlert size={16} /> {error}</div>}
      {!res && !error && <div className="rv-help"><span className="caret" /> 시공 점검계획을 만드는 중…</div>}
      {res && (
        <>
          <div className="bim-cs-count">
            <span className="chip">타설 {res.pours.length}회 · 콘크리트 {fmt(res.totals.volume)}㎥ · 압축강도 시험 {res.totals.tests}회(공시체 {res.totals.specimens}개)</span>
            {ORDER.filter(v => res.counts[v] > 0).map(v => <span key={v} className={`rv-badge ${CLS[v]}`}>{v} {res.counts[v]}</span>)}
            {busy && <span className="rv-help" style={{ margin: 0 }}><span className="caret" /></span>}
          </div>

          <div className="bim-section">
            <h3>층별 타설·검측 계획</h3>
            {!res.pours.length ? <div className="rv-note">모델에서 콘크리트 물량을 읽지 못했습니다. IFC를 다시 불러오면 슬래브·벽·기둥 체적을 잽니다.</div> : (
              <div style={{ overflowX: "auto" }}>
                <table className="rv-table cs-plan">
                  <thead><tr><th>타설</th><th>예정일</th><th>콘크리트</th><th>시험</th><th>밑면 해체</th><th>동바리 존치</th><th>판정</th></tr></thead>
                  <tbody>
                    {res.pours.map(p => {
                      const v = worst(p.checks);
                      return (
                        <tr key={p.key} className={open === p.key ? "on" : ""} onClick={() => setOpen(open === p.key ? null : p.key)} style={{ cursor: "pointer" }}>
                          <td><b>{p.label}</b>{p.regime && p.regime !== "표준" && <span className="chip" style={{ marginLeft: 4 }}>{p.regime}</span>}</td>
                          <td>{p.date ?? "-"}</td>
                          <td title={`슬래브 ${p.volume.slab} · 벽 ${p.volume.wall} · 기둥 ${p.volume.column} · 보 ${p.volume.beam} · 기초 ${p.volume.footing}㎥`}>{fmt(p.volume.total)}㎥</td>
                          <td>{p.tests}회</td>
                          <td>{p.bottom !== undefined ? `${fmt(p.bottom)} MPa` : "-"}</td>
                          <td>{p.shoresKeep.length > 1 ? p.shoresKeep.join("·") : "-"}</td>
                          <td><span className={`rv-badge ${CLS[v]}`}>{v}</span></td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
            {open && (() => {
              const p = res.pours.find(x => x.key === open);
              return p ? <PourCard p={p} r={rec.pours?.[p.key] ?? {}} set={x => setPour(p.key, x)} /> : null;
            })()}
            <p className="rv-help" style={{ marginTop: 6 }}>행을 누르면 그 타설의 기준·근거와 현장 기록 칸이 열립니다. 시험 횟수는 하루에 한 층을 타설한다고 보고 셉니다.</p>
          </div>

          <div className="bim-section">
            <h3>가설구조물·동바리·타설 안전</h3>
            {res.site.map(c => <Check key={c.id} c={c} />)}
          </div>

          <div className="bim-section">
            <h3>추락 방호 (모델 단부·개구부)</h3>
            {res.fall.checks.map(c => (
              <Check key={c.id} c={c}>
                {c.id === "F-GUARD" && (
                  <>
                    <Row label="상부 난간대 높이"><Num value={rec.guard?.top} onChange={x => setRec(cur => ({ ...cur, guard: { ...cur.guard, top: x } }))} label="상부 난간대 높이" /> cm</Row>
                    <Row label="발끝막이판 높이"><Num value={rec.guard?.toe} onChange={x => setRec(cur => ({ ...cur, guard: { ...cur.guard, toe: x } }))} label="발끝막이판 높이" /> cm</Row>
                  </>
                )}
              </Check>
            ))}
            {res.fall.issues.length > 0 && (
              <details className="rv-cites">
              <summary>추락 위험 지점 {res.fall.issues.length}곳 — 누르면 3D에서 위치를 보여 줍니다</summary>
              <ul className="bim-issues">
                {res.fall.issues.map(i => (
                  <li key={i.id} className={`bim-issue${selKey === i.id ? " on" : ""}`}>
                    <span className={`bim-sev ${i.severity}`}>{i.severity === "critical" ? "고위험" : "위험"}</span>
                    <button type="button" onClick={() => onFocus(issueById.get(i.id) ?? i)} style={{ border: 0, background: "none", textAlign: "left", flex: 1, padding: 0, font: "inherit", cursor: "pointer" }}>
                      <b>{i.title}</b> <small className="rv-help" style={{ margin: 0 }}>{i.detail}</small>
                    </button>
                  </li>
                ))}
              </ul>
              </details>
            )}
          </div>

          <details className="rv-cites">
            <summary>근거 원문 {res.sources.length}건 (KCS {res.sources.filter(s => s.id.startsWith("KCS")).length} · 법령 {res.sources.filter(s => !s.id.startsWith("KCS")).length})</summary>
            {res.sources.map(c => <Cite key={c.label} c={c} />)}
          </details>
          <button type="button" className="chip" style={{ marginTop: 8 }} onClick={() => { navigator.clipboard?.writeText(res.md).then(() => { setCopied(true); setTimeout(() => setCopied(false), 1500); }).catch(() => undefined); }}>{copied ? "복사했습니다" : "시공 점검계획 Markdown 복사"}</button>
        </>
      )}
    </div>
  );
}

function PourCard({ p, r, set }: { p: PourPlan; r: PourRecord; set: (x: Partial<PourRecord>) => void }) {
  return (
    <div className="rv-item do" style={{ marginTop: 8 }}>
      <div className="rv-item-body">
        <div><span className="rv-k">물량</span>슬래브 {fmt(p.volume.slab)} · 벽 {fmt(p.volume.wall)} · 기둥 {fmt(p.volume.column)} · 보 {fmt(p.volume.beam)}{p.volume.footing ? ` · 기초 ${fmt(p.volume.footing)}` : ""} = {fmt(p.volume.total)}㎥{p.volume.slabThickness ? ` · 슬래브 두께 ${Math.round(p.volume.slabThickness * 1000)}mm` : ""}{p.volume.shoreHeight ? ` · 동바리 높이 ${fmt(p.volume.shoreHeight)}m` : ""}</div>
        {p.shoreUntil && <div><span className="rv-k">이 층 동바리</span>{p.shoreUntil}</div>}
        <details className="rv-cites" open>
          <summary>현장 기록</summary>
          <div className="cs-rec">
            <Row label="타설일 일평균기온"><Num value={r.mean} onChange={x => set({ mean: x })} label="일평균기온" /> ℃</Row>
            <Row label="24h 최저 / 최고"><Num value={r.min24} onChange={x => set({ min24: x })} label="24시간 최저기온" /> / <Num value={r.max24} onChange={x => set({ max24: x })} label="24시간 최고기온" /> ℃</Row>
            <Row label="타설 온도"><Num value={r.place} onChange={x => set({ place: x })} label="타설 온도" /> ℃</Row>
            <Row label="비비기~타설 종료"><Num value={r.mix} onChange={x => set({ mix: x })} label="비비기부터 타설 종료까지" /> 분</Row>
            <Row label="강우·강설">
              <select value={r.rain ?? ""} onChange={e => set({ rain: (e.target.value || undefined) as PourRecord["rain"] })} aria-label="강우·강설">
                <option value="">모름</option><option value="없음">없음</option><option value="보호·승인">있음 — 보호 조치·승인</option><option value="조치 없음">있음 — 조치 없음</option>
              </select>
            </Row>
            <Row label="측면 해체 강도"><Num value={r.side} onChange={x => set({ side: x })} label="측면 거푸집 해체 강도" /> MPa</Row>
            {p.bottom !== undefined && <Row label="밑면 해체 강도"><Num value={r.bottom} onChange={x => set({ bottom: x })} label="밑면 거푸집 해체 강도" /> MPa</Row>}
            {p.shoresKeep.length > 1 && <Row label={`동바리 ${p.shoresKeep.length}개 층 존치`}><Seg value={r.shores} onChange={v => set({ shores: v })} /></Row>}
            <Row label="압축강도 1회 시험값" hint="공시체 3개 평균, 쉼표로 여러 회"><List value={r.tests} onChange={x => set({ tests: x })} /> MPa</Row>
          </div>
        </details>
        {p.checks.map(c => <Check key={c.id} c={c} />)}
      </div>
    </div>
  );
}

function Check({ c, children }: { c: PlanCheck; children?: ReactNode }) {
  const [open, setOpen] = useState(c.verdict === "부적합");
  useEffect(() => { if (c.verdict === "부적합") setOpen(true); }, [c.verdict]);
  const labels = [...new Set(c.citations.map(x => x.label))];
  return (
    <div className={`rv-item ${CLS[c.verdict]}`}>
      <button type="button" className="bim-rule-head" onClick={() => setOpen(!open)} aria-expanded={open}>
        <span className={`rv-badge ${CLS[c.verdict]}`}>{c.verdict}</span>
        <strong>{c.title}</strong>
        <small className="rv-help" style={{ margin: 0 }}>{c.measured}</small>
      </button>
      {open && (
        <div className="rv-item-body">
          <div><span className="rv-k">기준</span>{c.criterion}</div>
          <div><span className="rv-k">현황</span>{c.measured}</div>
          {c.notes?.map((n, i) => <div key={i} className="rv-note">{n}</div>)}
          {children}
          {c.citations.length > 0 && (
            <details className="rv-cites" open>
              <summary>근거 {labels.length}건</summary>
              {c.citations.map((x, i) => <Cite key={i} c={x} />)}
            </details>
          )}
        </div>
      )}
    </div>
  );
}

function Cite({ c }: { c: Citation }) {
  return (
    <div className="rv-cite">
      {c.sourceUrl ? <a href={c.sourceUrl} target="_blank" rel="noreferrer">{c.label}</a> : c.label}
      {c.quote && <blockquote>{c.quote}</blockquote>}
      {!c.verified && <span className="rv-unverified">원문 대조 안 됨</span>}
    </div>
  );
}

function Row({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  return <div className="bim-cs-row" title={hint}><span>{label}</span><span className="bim-cs-field">{children}</span></div>;
}

function Seg({ value, onChange }: { value?: boolean; onChange: (v: boolean | undefined) => void }) {
  return (
    <div className="seg" role="group">
      {([[true, "예"], [false, "아니오"], [undefined, "모름"]] as const).map(([v, l]) => (
        <button key={l} type="button" className={value === v ? "on" : ""} onClick={() => onChange(v)}>{l}</button>
      ))}
    </div>
  );
}

/** 숫자 칸 — 칸을 벗어나거나 Enter를 누를 때 반영한다. */
function Num({ value, onChange, label, placeholder }: { value?: number; onChange: (x: number | undefined) => void; label: string; placeholder?: string }) {
  const [s, setS] = useState(value === undefined ? "" : String(value));
  useEffect(() => { setS(value === undefined ? "" : String(value)); }, [value]);
  const commit = () => { const t = s.trim(); const x = t === "" ? undefined : Number(t); if (x === undefined || Number.isFinite(x)) { if (x !== value) onChange(x); } else setS(value === undefined ? "" : String(value)); };
  return <input type="number" inputMode="decimal" step="any" style={{ width: "5.5em" }} value={s} placeholder={placeholder} aria-label={label} onChange={e => setS(e.target.value)} onBlur={commit} onKeyDown={e => { if (e.key === "Enter") commit(); }} />;
}

function List({ value, onChange }: { value?: number[]; onChange: (x: number[] | undefined) => void }) {
  const [s, setS] = useState(value?.join(", ") ?? "");
  useEffect(() => { setS(value?.join(", ") ?? ""); }, [value]);
  const commit = () => { const xs = s.split(/[,\s]+/).filter(Boolean).map(Number).filter(Number.isFinite); onChange(xs.length ? xs : undefined); };
  return <input style={{ width: "10em" }} value={s} placeholder="예: 26.1, 25.4" aria-label="압축강도 시험값" onChange={e => setS(e.target.value)} onBlur={commit} onKeyDown={e => { if (e.key === "Enter") commit(); }} />;
}
