"use client";
// 생성형 설계 — IFC가 없어도 문장만으로 법규를 만족하는 설계안(IFC)을 만들고, BIM 법규검토 엔진으로 스스로 검증한다.
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { IconAlert, IconBack, IconLogo } from "@/components/Icons";
import type { GenerateResult, LegalEnvelope, Massing, SchemeResult } from "@/lib/gen/types";
import type { Citation } from "@/lib/review/types";
import { putIfc } from "./store";

const EXAMPLES = [
  "서울 강남구 제2종일반주거지역 대지 330㎡에 5층 다세대주택 8세대, 1층 필로티 주차",
  "수원시 3종일반주거 대지 20m x 32m 아파트 7층 24세대, 남향에 조경 넉넉히",
  "마포구 일반상업지역 25x30m 땅에 10층 사옥(업무시설)",
  "성남시 2종 주거 땅 150평에 카페가 있는 근린생활시설 4층, 옥상정원",
];

const f1 = (x: number) => x.toLocaleString("ko-KR", { maximumFractionDigits: 1 });

function download(name: string, text: string, type: string) {
  const url = URL.createObjectURL(new Blob([text], { type: `${type};charset=utf-8` }));
  const a = document.createElement("a");
  a.href = url; a.download = name; a.click();
  setTimeout(() => URL.revokeObjectURL(url), 3000);
}

function Cite({ c }: { c?: Citation }) {
  if (!c) return null;
  return <a className="rv-cite" href={c.sourceUrl} target="_blank" rel="noreferrer" title={c.quote}>{c.label}</a>;
}

/** 배치도: 층별 바닥판을 겹쳐 그려 정북 셋백이 보이게. */
function PlanSvg({ env, m }: { env: LegalEnvelope; m: Massing }) {
  const { width: W, depth: D } = env.site;
  const pad = 2;
  const above = m.floors.filter(f => !f.basement && !f.pilotis);
  const n = above.length;
  const Y = (y: number) => D - y; // 북쪽이 위
  return (
    <svg viewBox={`${-pad} ${-pad} ${W + pad * 2} ${D + pad * 2 + 3}`} className="gen-svg" role="img" aria-label="배치도">
      <rect x={0} y={0} width={W} height={D} fill="var(--surface-2)" stroke="var(--ink-3)" strokeWidth={0.12} strokeDasharray="0.6 0.3" />
      {m.greens.map((g, i) => <rect key={`g${i}`} x={g.x0} y={Y(g.y1)} width={g.x1 - g.x0} height={g.y1 - g.y0} fill="#8bc34a" opacity={0.45} />)}
      {m.stalls.filter(s => s.level === 0).map((s, i) => <rect key={`s${i}`} x={s.x0} y={Y(s.y1)} width={s.x1 - s.x0} height={s.y1 - s.y0} fill="none" stroke="var(--ink-3)" strokeWidth={0.08} />)}
      {m.carLift && <rect x={m.carLift.x0} y={Y(m.carLift.y1)} width={m.carLift.x1 - m.carLift.x0} height={m.carLift.y1 - m.carLift.y0} fill="#ff7043" opacity={0.6} />}
      {above.map((f, i) => (
        <rect key={f.name} x={f.plate.x0} y={Y(f.plate.y1)} width={f.plate.x1 - f.plate.x0} height={f.plate.y1 - f.plate.y0} fill="var(--accent)" opacity={0.12 + (0.5 * (i + 1)) / Math.max(1, n)} stroke="var(--accent)" strokeWidth={0.06} />
      ))}
      {m.stairX.map((sx, i) => <rect key={`c${i}`} x={sx} y={Y(m.y0 + 0.2 + m.southDepth)} width={3.2} height={m.southDepth} fill="var(--ink-2)" opacity={0.7} />)}
      <text x={W / 2} y={D + 2.4} fontSize={1.3} textAnchor="middle" fill="var(--ink-3)">도로 {f1(m.roadWidth)}m (남측)</text>
      <g transform={`translate(${W + 0.6} ${-0.4})`}><path d="M0 2.4 L0.7 0 L1.4 2.4 L0.7 1.8 Z" fill="var(--ink-2)" /><text x={0.7} y={3.6} fontSize={1.1} textAnchor="middle" fill="var(--ink-2)">N</text></g>
    </svg>
  );
}

/** 남북 단면: 층별 블록 + 정북 일조 사선(10m 이하 1.5m, 초과 h/2). */
function SectionSvg({ env, m }: { env: LegalEnvelope; m: Massing }) {
  const D = env.site.depth;
  const top = Math.max(m.height + 3, 12);
  const bottom = m.basements ? -m.basements * 3.3 - 1 : -1;
  const Z = (z: number) => top - z;
  const env1 = env.north;
  const line: string[] = [];
  if (env1) for (let h = 0; h <= top; h += 0.5) { const d = h <= 10 ? env1.low : h * env1.ratio; line.push(`${(D - d).toFixed(2)},${Z(h).toFixed(2)}`); }
  return (
    <svg viewBox={`-2 0 ${D + 4} ${top - bottom}`} className="gen-svg" role="img" aria-label="단면도(남-북)">
      <rect x={0} y={Z(0)} width={D} height={-bottom} fill="var(--surface-3)" opacity={0.6} />
      <line x1={-2} x2={D + 2} y1={Z(0)} y2={Z(0)} stroke="var(--ink-3)" strokeWidth={0.12} />
      {m.floors.map(f => (
        <rect key={f.name} x={f.plate.y0} y={Z(f.elevation + f.height)} width={Math.max(0.1, f.plate.y1 - f.plate.y0)} height={f.height}
          fill={f.basement ? "var(--ink-3)" : f.pilotis ? "none" : "var(--accent)"} opacity={f.basement ? 0.35 : 0.55} stroke="var(--accent)" strokeWidth={0.08} strokeDasharray={f.pilotis ? "0.4 0.3" : undefined} />
      ))}
      {env1 && <polyline points={line.join(" ")} fill="none" stroke="#e53935" strokeWidth={0.15} strokeDasharray="0.6 0.3" />}
      <line x1={D} x2={D} y1={0} y2={Z(bottom)} stroke="var(--ink-3)" strokeWidth={0.1} strokeDasharray="0.4 0.3" />
      <text x={0.2} y={Z(0) + 1.3} fontSize={1} fill="var(--ink-3)">남(도로)</text>
      <text x={D - 0.2} y={Z(0) + 1.3} fontSize={1} textAnchor="end" fill="var(--ink-3)">정북 경계</text>
      {env1 && <text x={D - 0.4} y={Z(top - 1.2)} fontSize={1} textAnchor="end" fill="#e53935">정북 일조 사선</text>}
    </svg>
  );
}

function Verdict({ s }: { s: SchemeResult }) {
  const unclear = s.review.rules.filter(r => r.status === "UNCLEAR");
  return (
    <div className="gen-verdict">
      {s.passed
        ? <span className="rv-badge ok">자동검토 적합 · 부적합 0건</span>
        : <span className="rv-badge err">부적합 {s.fails.length}건: {s.fails.map(f => f.title).join(", ")}</span>}
      <span className="rv-help" style={{ margin: 0 }}>적합 {s.status.PASS} · 확인 필요 {s.status.UNCLEAR} · 해당 없음 {s.status.NOT_APPLICABLE}</span>
      {unclear.length > 0 && (
        <details className="gen-details"><summary>확인 필요 {unclear.length}건(자동 판정 불가 — 원문·조례 별표 확인)</summary>
          <ul>{unclear.map(r => <li key={r.check_id}><b>{r.title}</b> — {(r.issues[0]?.detail || r.notes[0] || r.requirement).slice(0, 180)}</li>)}</ul>
        </details>
      )}
    </div>
  );
}

function SchemeCard({ s, env, rank, onOpen }: { s: SchemeResult; env: LegalEnvelope; rank: number; onOpen: (s: SchemeResult) => void }) {
  const mt = s.metrics, m = s.massing;
  const rows: [string, string, string][] = [
    ["건폐율", `${f1(mt.bcr)}%`, `≤ ${env.bcr.value}%`],
    ["용적률", `${f1(mt.far)}%`, `≤ ${env.far.value}%`],
    ["연면적", `${f1(mt.gfa)}㎡`, `용적률 산정 ${f1(mt.farArea)}㎡`],
    ["규모", `지상 ${mt.floors}층${m.basements ? ` · 지하 ${m.basements}층` : ""}`, `높이 ${f1(mt.height)}m`],
    ...(env.useKind === "housing" ? [["세대수", `${mt.units}세대`, ""] as [string, string, string]] : []),
    ["주차", `${mt.parking}대`, `법정 ${m.parking.required}대 · ${m.parking.where}`],
    ["조경", `${f1(mt.landscape)}㎡`, `필요 ${f1(m.landscape.required)}㎡(${env.landscape.percent}%)`],
  ];
  return (
    <article className="rv-card gen-scheme">
      <header className="gen-scheme-head">
        <div><span className="gen-rank">{rank === 0 ? "추천" : `안 ${rank + 1}`}</span><h3>{s.concept.name}{s.concept.source === "ai" && <small className="gen-ai">AI 제안</small>}</h3></div>
        <p className="rv-help" style={{ margin: 0 }}>{s.concept.idea}</p>
      </header>
      <div className="gen-drawings"><PlanSvg env={env} m={m} /><SectionSvg env={env} m={m} /></div>
      <table className="rv-table gen-metrics"><tbody>{rows.map(([k, v, req]) => <tr key={k}><th>{k}</th><td>{v}</td><td className="rv-help">{req}</td></tr>)}</tbody></table>
      <Verdict s={s} />
      <ol className="gen-rounds">
        {s.rounds.map(r => <li key={r.round}><b>{r.round}회차</b> {r.fails.length ? <>부적합 {r.fails.join(", ")}{r.changes.length ? <> → {r.changes.join(" · ")}</> : " (자동 수정 불가)"}</> : "검토 엔진 적합"}</li>)}
      </ol>
      {m.log.length > 0 && <details className="gen-details"><summary>설계 판단 기록</summary><ul>{m.log.map((l, i) => <li key={i}>{l}</li>)}</ul></details>}
      <div className="rv-actions">
        <button type="button" className="primary" onClick={() => onOpen(s)}>3D로 열고 상세 검토</button>
        <button type="button" className="ghost" onClick={() => download(s.fileName, s.ifc, "application/x-step")}>IFC 내려받기</button>
        <button type="button" className="ghost" onClick={() => download(s.fileName.replace(/\.ifc$/, "-검토.md"), s.review.md, "text/markdown")}>검토 보고서(.md)</button>
      </div>
    </article>
  );
}

export default function GenerateDashboard() {
  const router = useRouter();
  const [text, setText] = useState("");
  const [ai, setAi] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [result, setResult] = useState<GenerateResult | null>(null);

  async function run(q = text) {
    if (!q.trim()) return;
    setBusy(true); setError(""); setResult(null);
    try {
      const res = await fetch("/api/gen", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ text: q, ai }) });
      const data = await res.json().catch(() => ({ error: `서버 응답 오류(${res.status})` }));
      if (!res.ok || !data.ok) throw new Error(data.error || `요청 실패(${res.status})`);
      setResult(data.result as GenerateResult);
    } catch (e) { setError(e instanceof Error ? e.message : String(e)); }
    finally { setBusy(false); }
  }

  async function open(s: SchemeResult) {
    const key = `gen-${Date.now().toString(36)}`;
    await putIfc(key, { name: s.fileName, ifc: s.ifc });
    router.push(`/bim?gen=${key}`);
  }

  const env = result?.envelope;
  return (
    <div className="rv-shell">
      <header className="rv-top">
        <Link href="/" className="ghost rv-back"><IconBack size={16} /> 법령 질의</Link>
        <div className="rv-brand"><span className="brand-mark"><IconLogo size={17} /></span><div><div className="brand-name">생성형 설계</div><div className="brand-sub">IFC 없이 말로 — 법규 한도 안에서 설계안 생성 · 자동 검증</div></div></div>
        <nav className="bim-nav"><Link href="/bim" className="ghost">BIM 법규검토</Link><Link href="/review" className="ghost">도면(PDF) 검토</Link></nav>
      </header>
      <main className="rv-main">
        <section className="rv-card">
          <h2>어떤 건물을 짓고 싶으세요?</h2>
          <p className="rv-help">지역·용도지역·대지 크기·용도·층수·세대수를 아는 만큼 적어 주세요. 모르는 값은 가정하고 그 가정을 함께 보여 줍니다. 만든 설계안은 도면·BIM 검토와 같은 규칙으로 다시 재서 판정하고, 부적합이면 스스로 고쳐 다시 검토합니다.</p>
          <textarea className="gen-input" rows={3} value={text} placeholder={EXAMPLES[0]} onChange={e => setText(e.target.value)} onKeyDown={e => { if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) void run(); }} disabled={busy} />
          <div className="rv-samples">{EXAMPLES.map(x => <button key={x} type="button" className="ghost" disabled={busy} onClick={() => { setText(x); void run(x); }}>{x.length > 34 ? `${x.slice(0, 34)}…` : x}</button>)}</div>
          <div className="rv-actions">
            <button type="button" className="primary" disabled={busy || !text.trim()} onClick={() => void run()}>{busy ? "설계·검토 중…" : "설계안 만들기"}</button>
            <label className="gen-toggle"><input type="checkbox" checked={ai} onChange={e => setAi(e.target.checked)} disabled={busy} /> AI로 문장 해석·창의 개념 추가(키가 있을 때)</label>
          </div>
          {busy && <div className="bim-progress" aria-live="polite"><div className="bim-bar"><span className="gen-indeterminate" /></div><span>조건 해석 → 법규 한도 계산 → 설계안 생성 → IFC 측정 → 18개+ 규칙 검토 → 수정 반복</span></div>}
          {error && <div className="rv-error"><IconAlert size={16} /> {error}</div>}
        </section>

        {result && env && (
          <>
            <section className="rv-card">
              <h2>읽은 조건과 법규 한도</h2>
              <table className="rv-table"><tbody>
                <tr><th>지역 · 용도지역</th><td>{env.region?.label || "지역 미상(국가 기준)"} · {env.zone}</td></tr>
                <tr><th>대지</th><td>{f1(env.site.width)}m × {f1(env.site.depth)}m = {f1(env.site.area)}㎡{env.site.assumed && <small className="rv-help"> (가정)</small>}</td></tr>
                <tr><th>용도</th><td>{env.use}{result.brief.floors ? ` · ${result.brief.floors}층` : ""}{result.brief.units ? ` · ${result.brief.units}세대` : ""}{result.brief.wishes.length ? ` · 요청: ${result.brief.wishes.join(", ")}` : ""}</td></tr>
                <tr><th>건폐율 · 용적률</th><td>{env.bcr.value}% · {env.far.value}% <Cite c={env.bcr.citation} /> <Cite c={env.far.citation} /></td></tr>
                <tr><th>정북 일조</th><td>{env.north ? <>높이 10m 이하 {env.north.low}m, 초과 부분 높이 × {env.north.ratio} 이상 <Cite c={env.north.citation} /></> : "적용 안 됨(전용·일반주거지역 아님)"}</td></tr>
                <tr><th>조경</th><td>{env.landscape.percent}% — {env.landscape.label} <Cite c={env.landscape.citation} /></td></tr>
                <tr><th>주차</th><td>{env.parking.label} <Cite c={env.parking.citation} /></td></tr>
                {env.typology && <tr><th>용도 정의</th><td>{env.typology.label}</td></tr>}
              </tbody></table>
              {[...result.brief.notes, ...env.notes.filter(n => n !== env.typology?.label)].length > 0 && <ul className="rv-help">{[...result.brief.notes, ...env.notes.filter(n => n !== env.typology?.label)].map((n, i) => <li key={i}>{n}</li>)}</ul>}
              {result.useAdvice && <div className="rv-error"><IconAlert size={16} /> 이 용도는 {env.zone}에서 지을 수 없다고 판정됐습니다. 형상으로는 피할 수 없으니 용도를 바꿔 보세요{result.useAdvice.length ? `: ${result.useAdvice.join(", ")}` : "."}</div>}
              <p className="rv-help">해석: {result.brief.source === "ai" ? "AI" : "규칙"} · {result.schemes.length}개 안 · {(result.ms / 1000).toFixed(1)}초. 결과는 계획 단계 검토용이며 인허가 가능성을 확정하지 않습니다.</p>
            </section>
            <div className="gen-grid">{result.schemes.map((s, i) => <SchemeCard key={s.concept.key} s={s} env={env} rank={i} onOpen={s2 => void open(s2)} />)}</div>
          </>
        )}
      </main>
    </div>
  );
}
