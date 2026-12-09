"use client";
// IFC가 없을 때: 대지 + 말 한 줄 → 법규 안의 매스 대안 3개 → 각 대안을 우리 BIM 검토로 다시 판정
// (부적합이면 조정해서 다시 생성) → 고른 안을 3D 검토 화면에서 연다. 매스·좌표는 브라우저에서 코드로 만들고,
// 서버는 법규 한도(조문·조례 파서)와 검토만 한다. 언어 모델은 요구사항 해석에 한 번만 쓴다.
import { useRef, useState } from "react";
import { IconAlert } from "@/components/Icons";
import { DEFAULT_BRIEF, parseBriefRules } from "@/lib/design/brief";
import { generateVariant, rectSite, repairTweak, type Tweak } from "@/lib/design/generate";
import { area, ccw, outward } from "@/lib/design/geom2d";
import { designToIfc } from "@/lib/design/ifc-write";
import type { DesignBrief, DesignLimits, DesignSite, DesignVariant, RoadSide, Strategy, Vec2 } from "@/lib/design/types";
import type { BimReviewResult } from "@/lib/bim/types";
import type { SiteInfo } from "@/lib/land/types";
import { mainUseZone, roadSideWidth } from "@/lib/land/zones";
import type { WorkerOut } from "./ifc-worker";

const ZONES = ["제1종전용주거지역", "제2종전용주거지역", "제1종일반주거지역", "제2종일반주거지역", "제3종일반주거지역", "준주거지역", "근린상업지역", "일반상업지역", "준공업지역", "자연녹지지역"];
const SIDES: RoadSide[] = ["남", "북", "동", "서"];
const DIR: Record<RoadSide, Vec2> = { 남: [0, -1], 북: [0, 1], 동: [1, 0], 서: [-1, 0] };
const REPAIRABLE = new Set(["B-NORTH", "4A", "2A", "2B", "3B", "3D", "B-EGRESS-DIST", "B-EGRESS-COUNT"]);
const EXAMPLES = ["다세대 5층, 1층은 필로티 주차, 투룸 위주", "1층 카페, 2~4층 59㎡ 세대", "4층 근린생활시설 사무실"];

type Checked = { fail: number; unclear: number; pass: number; fails: string[]; unclears: string[] };
type Card = { strategy: Strategy; variant?: DesignVariant; error?: string; ifc?: string; status: "making" | "checking" | "done" | "error"; check?: Checked; rounds: number; note?: string };

/** Parcel ring (lon/lat) → metres, +Y north. */
function parcelToLocal(site: SiteInfo): Vec2[] | null {
  const ring = site.parcel?.[0];
  if (!ring || ring.length < 4) return null;
  const pts = ring.slice(0, ring[0][0] === ring[ring.length - 1][0] && ring[0][1] === ring[ring.length - 1][1] ? -1 : undefined);
  const lat0 = pts.reduce((a, p) => a + p[1], 0) / pts.length, lon0 = Math.min(...pts.map(p => p[0])), latMin = Math.min(...pts.map(p => p[1]));
  const kx = 111320 * Math.cos((lat0 * Math.PI) / 180), ky = 110540;
  const out = pts.map(([lon, lat]) => [(lon - lon0) * kx, (lat - latMin) * ky] as Vec2);
  // Drop near-collinear points (지적 경계는 꼭짓점이 많다).
  const keep = out.filter((p, i) => {
    const a = out[(i - 1 + out.length) % out.length], b = out[(i + 1) % out.length];
    const cross = (p[0] - a[0]) * (b[1] - a[1]) - (p[1] - a[1]) * (b[0] - a[0]);
    return Math.abs(cross) / Math.max(1e-6, Math.hypot(b[0] - a[0], b[1] - a[1])) > 0.15;
  });
  return ccw(keep.length >= 3 ? keep : out);
}

function roadEdges(poly: Vec2[], sides: RoadSide[], width: number) {
  const roads: DesignSite["roads"] = [];
  poly.forEach((p, i) => {
    const q = poly[(i + 1) % poly.length];
    if (Math.hypot(q[0] - p[0], q[1] - p[1]) < 3) return;
    const n = outward(poly, i);
    if (sides.some(s => n[0] * DIR[s][0] + n[1] * DIR[s][1] > 0.7)) roads.push({ edge: i, width });
  });
  return roads;
}

export default function DesignPanel(props: { site: SiteInfo | null; region: string; onOpen: (file: File) => void; busy: boolean }) {
  const { site: info, region, onOpen } = props;
  const [w, setW] = useState("18"), [d, setD] = useState("20");
  const [zone, setZone] = useState("제2종일반주거지역");
  const [sides, setSides] = useState<RoadSide[]>(["남"]);
  const [roadW, setRoadW] = useState("6");
  const [text, setText] = useState("");
  const [brief, setBrief] = useState<DesignBrief>({ ...DEFAULT_BRIEF });
  const [reading, setReading] = useState(false);
  const [limits, setLimits] = useState<DesignLimits | null>(null);
  const [cards, setCards] = useState<Card[]>([]);
  const [running, setRunning] = useState(false);
  const [error, setError] = useState("");
  const designSite = useRef<DesignSite | null>(null);
  const runId = useRef(0);

  const parcel = info ? parcelToLocal(info) : null;
  const infoZone = info ? mainUseZone(info.zones) : undefined;

  function buildSite(): DesignSite {
    const z = infoZone || zone;
    const reg = info?.region?.key || region || undefined;
    const label = info?.region?.label;
    if (parcel) {
      const width = Number(roadW) || roadSideWidth(info?.roadSide).min || 6;
      return { polygon: parcel, area: info?.area || Math.round(area(parcel) * 100) / 100, zone: z, region: reg, regionLabel: label, address: info?.address || info?.jibun, roads: roadEdges(parcel, sides, width) };
    }
    const ww = Math.min(200, Math.max(6, Number(w) || 18)), dd = Math.min(200, Math.max(6, Number(d) || 20));
    const s = rectSite(ww, dd, sides.length ? { side: sides[0], width: Number(roadW) || 6 } : null, { zone: z, region: reg, regionLabel: label });
    if (sides.length > 1) s.roads = roadEdges(s.polygon, sides, Number(roadW) || 6);
    return s;
  }

  async function read() {
    if (text.trim().length < 2) return;
    setReading(true); setError("");
    try {
      const res = await fetch("/api/design/brief", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ text }) });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.ok) throw new Error(data.error || `요청 실패(${res.status})`);
      setBrief(data.result as DesignBrief);
    } catch (e) {
      setBrief(parseBriefRules(text));
      setError(`AI 해석 실패 — 규칙 해석으로 채웠습니다: ${e instanceof Error ? e.message : String(e)}`);
    } finally { setReading(false); }
  }

  /** IFC text → worker (same reader as uploads) → /api/bim/check. */
  async function validate(ifc: string, s: DesignSite): Promise<BimReviewResult> {
    const worker = new Worker(new URL("./ifc-worker.ts", import.meta.url), { type: "module" });
    try {
      const buffer = new TextEncoder().encode(ifc).buffer as ArrayBuffer;
      const out = await new Promise<Extract<WorkerOut, { type: "done" }>>((resolve, reject) => {
        worker.onmessage = (e: MessageEvent<WorkerOut>) => { if (e.data.type === "done") resolve(e.data); else if (e.data.type === "error") reject(new Error(e.data.message)); };
        worker.onerror = e => reject(new Error(e.message || "IFC 처리 오류"));
        worker.postMessage({ type: "open", buffer, name: "auto-design.ifc" }, [buffer]);
      });
      const res = await fetch("/api/bim/check", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ facts: out.facts, values: {}, region: s.region, site: info ? { ...info, parcel: undefined } : undefined }) });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.ok) throw new Error(data.error || `검토 실패(${res.status})`);
      return data.result as BimReviewResult;
    } finally { worker.terminate(); }
  }

  async function run() {
    const id = ++runId.current;
    setRunning(true); setError(""); setCards([]);
    try {
      const s = buildSite();
      designSite.current = s;
      if (!s.roads.length) throw new Error("도로에 접한 변이 없습니다. 도로 방향을 고르세요(건축법 제44조 접도 의무).");
      const lr = await fetch("/api/design/limits", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ zone: s.zone, region: s.region, siteArea: s.area, use: brief.use, site: info ? { ...info, parcel: undefined } : undefined }) });
      const ld = await lr.json().catch(() => ({}));
      if (!lr.ok || !ld.ok) throw new Error(ld.error || `법규 한도 요청 실패(${lr.status})`);
      const l = ld.result as DesignLimits;
      setLimits(l);
      const strategies: Strategy[] = ["max", "box", "relaxed"];
      setCards(strategies.map(strategy => ({ strategy, status: "making", rounds: 0 })));
      const patch = (strategy: Strategy, p: Partial<Card>) => { if (runId.current === id) setCards(cs => cs.map(c => (c.strategy === strategy ? { ...c, ...p } : c))); };
      // Generate–validate–repair, one variant at a time (each validation = one worker parse + one check request).
      for (const strategy of strategies) {
        let tweak: Tweak = {};
        for (let round = 0; round < 3; round++) {
          const v = generateVariant(s, l, brief, strategy, tweak);
          if ("error" in v) { patch(strategy, { status: "error", error: v.error }); break; }
          const ifc = designToIfc(s, brief, v, { name: `auto-design-${strategy}` });
          patch(strategy, { variant: v, ifc, status: "checking", rounds: round + 1 });
          const r = await validate(ifc, s);
          if (runId.current !== id) return;
          const fails = r.rules.filter(x => x.status === "FAIL"), unclears = r.rules.filter(x => x.status === "UNCLEAR");
          const check: Checked = { fail: fails.length, unclear: unclears.length, pass: r.rules.filter(x => x.status === "PASS").length, fails: fails.map(x => x.title), unclears: unclears.map(x => x.title) };
          const next = fails.length ? repairTweak(tweak, fails.map(x => x.check_id).filter(x => REPAIRABLE.has(x))) : null;
          if (!next || round === 2) { patch(strategy, { status: "done", check, note: round ? `검토에서 부적합이 나와 ${round}번 조정해 다시 만들었습니다.` : undefined }); break; }
          tweak = next;
        }
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally { if (runId.current === id) setRunning(false); }
  }

  const download = (c: Card) => {
    if (!c.ifc) return;
    const url = URL.createObjectURL(new Blob([c.ifc], { type: "application/x-step" }));
    const a = document.createElement("a"); a.href = url; a.download = `auto-design-${c.strategy}.ifc`; a.click(); URL.revokeObjectURL(url);
  };
  const toggleSide = (s: RoadSide) => setSides(cur => (cur.includes(s) ? cur.filter(x => x !== s) : [...cur, s]));
  const set = <K extends keyof DesignBrief>(k: K, v: DesignBrief[K]) => setBrief(b => ({ ...b, [k]: v, source: "form" }));

  return (
    <div className="dz">
      <div className="dz-grid">
        <div>
          <h3>대지</h3>
          {parcel ? (
            <p className="rv-help">위에서 고른 필지({info?.address || info?.jibun || "선택한 필지"}, {Math.round(info?.area || area(parcel))}㎡, {infoZone || "용도지역 미상"})로 만듭니다.</p>
          ) : (
            <div className="dz-fields">
              <label>가로(동서) <input type="number" min={6} max={200} value={w} onChange={e => setW(e.target.value)} /> m</label>
              <label>세로(남북) <input type="number" min={6} max={200} value={d} onChange={e => setD(e.target.value)} /> m</label>
              <label>용도지역 <select value={zone} onChange={e => setZone(e.target.value)}>{ZONES.map(z => <option key={z}>{z}</option>)}</select></label>
            </div>
          )}
          <div className="dz-fields">
            <span>도로</span>
            <div className="seg" role="group" aria-label="도로 방향">{SIDES.map(s => <button key={s} type="button" className={sides.includes(s) ? "on" : ""} onClick={() => toggleSide(s)}>{s}</button>)}</div>
            <label>너비 <input type="number" min={2} max={60} value={roadW} onChange={e => setRoadW(e.target.value)} /> m</label>
          </div>
          {!parcel && !region && <p className="rv-help">지역을 고르면(위 '지역') 그 시·군·구 조례의 건폐율·용적률·일조·조경 기준을 씁니다.</p>}
        </div>
        <div>
          <h3>요구사항 <small className="bim-optional">말로 쓰면 AI가 한 번 읽어 아래 값을 채웁니다</small></h3>
          <div className="dz-ask">
            <input value={text} maxLength={600} placeholder="예: 다세대 5층, 1층은 필로티 주차, 투룸 위주" onChange={e => setText(e.target.value)} onKeyDown={e => { if (e.key === "Enter" && !e.nativeEvent.isComposing) void read(); }} />
            <button type="button" className="ghost" disabled={reading || text.trim().length < 2} onClick={() => void read()}>{reading ? "읽는 중…" : "해석"}</button>
          </div>
          <div className="rc-sugs">{EXAMPLES.map(x => <button key={x} type="button" className="chip" onClick={() => setText(x)}>{x}</button>)}</div>
          <div className="dz-fields">
            <label>용도 <select value={brief.use} onChange={e => set("use", e.target.value as DesignBrief["use"])}><option>다세대주택</option><option>근린생활시설</option></select></label>
            <label>1층 <select value={brief.ground} onChange={e => set("ground", e.target.value as DesignBrief["ground"])}><option>필로티주차</option><option>근린생활시설</option>{brief.use === "다세대주택" && <option>주택</option>}</select></label>
            <label>층수 <input type="number" min={1} max={30} placeholder="최대" value={brief.floors ?? ""} onChange={e => set("floors", e.target.value ? Number(e.target.value) : undefined)} /></label>
            {brief.use === "다세대주택" && <label>세대 전용 <input type="number" min={15} max={135} value={brief.unitArea} onChange={e => set("unitArea", Number(e.target.value) || 49)} /> ㎡</label>}
            <label>층고 <input type="number" step={0.1} min={2.6} max={4.5} value={brief.storeyHeight} onChange={e => set("storeyHeight", Number(e.target.value) || 2.9)} /> m</label>
          </div>
          {brief.notes.length > 0 && <ul className="dz-notes">{brief.notes.map((n, i) => <li key={i}>{n}</li>)}</ul>}
          {brief.source === "ai" && <p className="rv-help" style={{ margin: "2px 0 0" }}>AI가 읽은 값입니다. 틀리면 고치세요.</p>}
        </div>
      </div>
      <div className="rv-actions" style={{ justifyContent: "flex-start" }}>
        <button type="button" className="primary" disabled={running || props.busy} onClick={() => void run()}>{running ? "만들고 검토하는 중…" : "법규 안에서 대안 만들기"}</button>
        <span className="rv-help" style={{ margin: 0 }}>만든 안은 업로드한 IFC와 같은 방식으로 다시 검토합니다.</span>
      </div>
      {error && <div className="rv-error"><IconAlert size={16} /> {error}</div>}

      {cards.length > 0 && designSite.current && (
        <div className="dz-cards">
          {cards.map(c => (
            <div key={c.strategy} className="dz-card">
              <div className="dz-head">
                <strong>{c.variant?.label || c.strategy}</strong>
                {c.status === "making" && <span className="rv-badge do">생성 중</span>}
                {c.status === "checking" && <span className="rv-badge do">검토 중{c.rounds > 1 ? ` (${c.rounds}회차)` : ""}</span>}
                {c.status === "error" && <span className="rv-badge na">배치 불가</span>}
                {c.status === "done" && c.check && (c.check.fail ? <span className="rv-badge err">부적합 {c.check.fail}</span> : <span className="rv-badge ok">부적합 0</span>)}
                {c.status === "done" && c.check && c.check.unclear > 0 && <span className="rv-badge warn" title={c.check.unclears.join(", ")}>확인 필요 {c.check.unclear}</span>}
              </div>
              {c.error && <p className="rv-help">{c.error}</p>}
              {c.variant && (
                <>
                  <Plan site={designSite.current!} v={c.variant} />
                  <p className="dz-sum">{c.variant.summary}</p>
                  <table className="dz-metrics"><tbody>
                    <tr><th>건폐율</th><td>{c.variant.metrics.bcr}% <small>/ {limits?.bcr}%</small></td><th>용적률</th><td>{c.variant.metrics.far}% <small>/ {limits?.far}%</small></td></tr>
                    <tr><th>높이</th><td>{c.variant.metrics.height}m</td><th>용도</th><td>{c.variant.metrics.type.replace("공동주택", "")}</td></tr>
                    <tr><th>주차</th><td>{c.variant.metrics.parkingProvided}대 <small>/ 법정 {c.variant.metrics.parkingRequired}</small></td><th>조경</th><td>{c.variant.metrics.landscapeProvided}㎡ <small>/ {c.variant.metrics.landscapeRequired}</small></td></tr>
                  </tbody></table>
                  {c.variant.limitedBy.length > 0 && <div className="dz-by">한계: {c.variant.limitedBy.map(x => <span key={x} className="chip">{x}</span>)}</div>}
                  {c.check && c.check.fail > 0 && <p className="rv-help dz-warn">부적합: {c.check.fails.join(", ")}</p>}
                  {c.note && <p className="rv-help">{c.note}</p>}
                  {c.variant.warnings.map((x, i) => <p key={i} className="rv-help dz-warn">{x}</p>)}
                  <div className="dz-btns">
                    <button type="button" className="primary" disabled={!c.ifc || props.busy} onClick={() => c.ifc && onOpen(new File([c.ifc], `auto-design-${c.strategy}.ifc`, { type: "application/x-step" }))}>3D로 열어 검토</button>
                    <button type="button" className="ghost" disabled={!c.ifc} onClick={() => download(c)}>IFC 다운로드</button>
                  </div>
                </>
              )}
            </div>
          ))}
        </div>
      )}

      {limits && (
        <details className="rv-cites dz-limits">
          <summary>적용한 법규 한도와 근거</summary>
          <ul>
            <li>건폐율 {limits.bcr}% · 용적률 {limits.far}%{limits.maxHeight ? ` · 최고 높이 ${limits.maxHeight}m` : ""}</li>
            <li>{limits.north.applies ? `정북 일조: 높이 ${limits.north.threshold}m 이하 ${limits.north.near}m, 초과 부분 높이의 ${limits.north.ratio === 0.5 ? "1/2" : limits.north.ratio} 이상` : limits.north.reason || "정북 일조 적용 안 함"}</li>
            <li>대지 안의 공지: 도로 쪽 {limits.setback.road}m, 인접 대지 쪽 {limits.setback.adjacent}m</li>
            <li>조경: {limits.landscape.percent ? `대지면적의 ${limits.landscape.percent}%` : "대상 아님"} · 주차: 전용 85㎡ 이하 {limits.parking.per}㎡당 1대({limits.parking.regionClass}), 세대당 0.7~1대</li>
            <li>다세대주택: 주택으로 쓰는 층 {limits.housing.maxFloors}개 층 이하, 바닥면적 합계 {limits.housing.maxArea}㎡ 이하(필로티 주차층 제외)</li>
          </ul>
          {limits.notes.map((n, i) => <div key={i} className="rv-note">{n}</div>)}
          {limits.citations.map((c, i) => (
            <div key={i} className="rv-cite">
              {c.sourceUrl ? <a href={c.sourceUrl} target="_blank" rel="noreferrer">{c.label}</a> : c.label} {c.verified ? <span className="rv-badge ok">원문 인용</span> : <span className="rv-badge na">원문 대조 필요</span>}
              {c.quote && <blockquote>{c.quote}</blockquote>}
            </div>
          ))}
          <p className="rv-help">한계: 매스·코어·세대 구획 수준의 기획설계입니다. 실 배치, 세대 내부 벽, 승강기, 지하층은 만들지 않습니다.</p>
        </details>
      )}
    </div>
  );
}

/** Plan diagram: site, ground plate, upper floors, core, stalls, landscape; north up. */
function Plan({ site, v }: { site: DesignSite; v: DesignVariant }) {
  const pts = site.polygon;
  const xs = pts.map(p => p[0]), ys = pts.map(p => p[1]);
  const x0 = Math.min(...xs), x1 = Math.max(...xs), y0 = Math.min(...ys), y1 = Math.max(...ys);
  const W = 240, H = 180, pad = 10;
  const k = Math.min((W - 2 * pad) / (x1 - x0 || 1), (H - 2 * pad) / (y1 - y0 || 1));
  const P = (p: Vec2) => `${(pad + (p[0] - x0) * k).toFixed(1)},${(H - pad - (p[1] - y0) * k).toFixed(1)}`;
  const poly = (p: Vec2[]) => p.map(P).join(" ");
  const p0 = ccw(site.polygon);
  return (
    <svg className="dz-plan" viewBox={`0 0 ${W} ${H}`} role="img" aria-label="배치 개요">
      <polygon points={poly(site.polygon)} className="site" />
      {site.roads.map(r => { const a = p0[r.edge], b = p0[(r.edge + 1) % p0.length]; return <line key={r.edge} x1={P(a).split(",")[0]} y1={P(a).split(",")[1]} x2={P(b).split(",")[0]} y2={P(b).split(",")[1]} className="road" />; })}
      {v.landscape.map((r, i) => <polygon key={`l${i}`} points={poly(r)} className="green" />)}
      {v.stalls.map((r, i) => <polygon key={`s${i}`} points={poly(r)} className="stall" />)}
      <polygon points={poly(v.floors[0].plate)} className="f0" />
      {v.floors.slice(1).map((f, i) => <polygon key={`f${i}`} points={poly(f.outline)} className="fu" style={{ opacity: 0.18 + 0.12 * i }} />)}
      <polygon points={poly(v.core.rect)} className="core" />
      <g transform={`translate(${W - 16},18)`}><path d="M0,-10 L5,4 L0,1 L-5,4 Z" className="north" /><text y={14} textAnchor="middle">N</text></g>
    </svg>
  );
}
