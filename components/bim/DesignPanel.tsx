"use client";
// IFC가 없을 때: 대지 + 말 한 줄 → 법규 안의 매스 대안 여러 개(형태 × 건폐율 사용률) → 같은 지표로 정렬·비교
// → 각 대안을 우리 BIM 검토로 다시 판정(부적합이면 조정해 다시 생성) → 3D(용도·타입 색, 법규 볼륨, 일조 그림자)
// → IFC·glTF·OBJ·DXF·보고서. 매스·좌표는 브라우저(워커)에서 코드로 만들고, 서버는 법규 한도와 검토만 한다.
// 생성형 단계(lib/design/concepts.ts): 기본 대안의 제약을 읽은 AI가 성향이 다른 설계 개념 3개를 생성기 파라미터로 제안
// → 코드가 만들고 BIM 규칙으로 검토·수정(회차 기록) → AI 크리틱이 비교·추천. 언어 모델은 해석·개념·크리틱 세 번만 부른다.
import { useEffect, useMemo, useRef, useState } from "react";
import { IconAlert } from "@/components/Icons";
import { DEFAULT_BRIEF, parseBriefRules } from "@/lib/design/brief";
import { applyConcept, type Concept, conceptContext, type Critique, type CritiqueItem, type Round, repairActions, type Score, scorecard } from "@/lib/design/concepts";
import { designToDxf } from "@/lib/design/dxf";
import { DEFAULT_FEASIBILITY, feasibility, type FeasibilityInput, won } from "@/lib/design/feasibility";
import type { Candidate, Tweak } from "@/lib/design/generate";
import { rectSite, repairTweak } from "@/lib/design/generate";
import { area, ccw, outward } from "@/lib/design/geom2d";
import { designToIfc } from "@/lib/design/ifc-write";
import { type ColorMode, renderThumbnail, typeColors, USE_COLOR } from "@/lib/design/mass3d";
import { unionAll } from "@/lib/design/poly";
import { designReport } from "@/lib/design/report";
import { type DesignBrief, type DesignLimits, type DesignSite, type DesignUse, type DesignVariant, type Form, FORM_LABEL, type RoadSide, type UnitType, type Vec2 } from "@/lib/design/types";
import type { BimReviewResult } from "@/lib/bim/types";
import type { SiteInfo, UseMatrix } from "@/lib/land/types";
import { mainUseZone, roadSideWidth } from "@/lib/land/zones";
import type { DesignIn, DesignOut } from "./design-worker";
import type { WorkerOut } from "./ifc-worker";
import MassViewer, { type MassViewerApi, type Sun } from "./MassViewer";

const ZONES = ["제1종전용주거지역", "제2종전용주거지역", "제1종일반주거지역", "제2종일반주거지역", "제3종일반주거지역", "준주거지역", "근린상업지역", "일반상업지역", "준공업지역", "자연녹지지역"];
const SIDES: RoadSide[] = ["남", "북", "동", "서"];
const DIR: Record<RoadSide, Vec2> = { 남: [0, -1], 북: [0, 1], 동: [1, 0], 서: [-1, 0] };
const REPAIRABLE = new Set(["B-NORTH", "4A", "2A", "2B", "3B", "3D", "B-EGRESS-DIST", "B-EGRESS-COUNT"]);
const EXAMPLES = ["다세대 5층, 1층 필로티 주차, 49/59타입", "오피스텔 8층, 1~2층 근생, 원룸 위주, 지하주차", "1층 카페, 2~4층 59㎡ 세대, ㄷ자"];
const FORMS: Form[] = ["step", "box", "L", "U", "chamfer", "tower"];
const USES: DesignUse[] = ["다세대주택", "오피스텔", "근린생활시설"];
const USE_ROW: Record<DesignUse, RegExp> = { 다세대주택: /공동주택/, 오피스텔: /업무시설/, 근린생활시설: /제2종\s*근린/ };
const TYPE_PRESETS = [25, 35, 45, 49, 59, 74, 84];
const SUN_DAYS = [{ label: "동지", month: 12, day: 22 }, { label: "춘·추분", month: 3, day: 21 }, { label: "하지", month: 6, day: 21 }];
type SortKey = "gfa" | "units" | "far" | "retail" | "profit";
const SORTS: { key: SortKey; label: string }[] = [{ key: "gfa", label: "연면적" }, { key: "units", label: "세대수" }, { key: "far", label: "용적률" }, { key: "retail", label: "근생 면적" }, { key: "profit", label: "수익" }];
const VALIDATE_TOP = 6;
type Shape = "rect" | "L" | "trap" | "custom";

type WithoutId<T> = T extends unknown ? Omit<T, "id"> : never;
type Checked = { fail: number; unclear: number; pass: number; fails: string[]; unclears: string[] };
type Card = Candidate & { status: "ready" | "checking" | "done" | "error"; check?: Checked; rounds: number; note?: string; thumb?: string; edited?: boolean; concept?: Concept; brief?: DesignBrief; history?: Round[] };

/** Parcel rings (lon/lat) → metres around a shared reference, +Y north. */
function toLocal(rings: [number, number][][], ref: { lon0: number; lat0: number; latMin: number }): Vec2[] | null {
  const ring = rings?.[0];
  if (!ring || ring.length < 4) return null;
  const pts = ring.slice(0, ring[0][0] === ring[ring.length - 1][0] && ring[0][1] === ring[ring.length - 1][1] ? -1 : undefined);
  const kx = 111320 * Math.cos((ref.lat0 * Math.PI) / 180), ky = 110540;
  const out = pts.map(([lon, lat]) => [(lon - ref.lon0) * kx, (lat - ref.latMin) * ky] as Vec2);
  const keep = out.filter((p, i) => {
    const a = out[(i - 1 + out.length) % out.length], b = out[(i + 1) % out.length];
    const cross = (p[0] - a[0]) * (b[1] - a[1]) - (p[1] - a[1]) * (b[0] - a[0]);
    return Math.abs(cross) / Math.max(1e-6, Math.hypot(b[0] - a[0], b[1] - a[1])) > 0.15;
  });
  return ccw(keep.length >= 3 ? keep : out);
}
const refOf = (rings: [number, number][][]) => { const pts = rings[0]; return { lat0: pts.reduce((a, p) => a + p[1], 0) / pts.length, lon0: Math.min(...pts.map(p => p[0])), latMin: Math.min(...pts.map(p => p[1])) }; };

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

const metricOf = (c: Card, k: SortKey, price: FeasibilityInput) => {
  const m = c.variant.metrics;
  return k === "gfa" ? m.gfa : k === "units" ? m.units : k === "far" ? m.far : k === "retail" ? m.retailArea : feasibility(c.variant, price).profit;
};
const save = (blob: Blob, name: string) => { const url = URL.createObjectURL(blob); const a = document.createElement("a"); a.href = url; a.download = name; a.click(); setTimeout(() => URL.revokeObjectURL(url), 2000); };

export default function DesignPanel(props: { site: SiteInfo | null; region: string; onOpen: (file: File) => void; busy: boolean }) {
  const { site: info, region, onOpen } = props;
  // ── 대지 ──
  const [shape, setShape] = useState<Shape>("rect");
  const [w, setW] = useState("18"), [d, setD] = useState("20");
  const [coords, setCoords] = useState("0,0 30,0 30,12 14,12 14,26 0,26");
  const [zone, setZone] = useState("제2종일반주거지역");
  const [sides, setSides] = useState<RoadSide[]>(["남"]);
  const [roadW, setRoadW] = useState("6");
  const [merged, setMerged] = useState<SiteInfo[]>([]);
  const [mergeAddr, setMergeAddr] = useState("");
  const [merging, setMerging] = useState(false);
  // ── 요구사항 ──
  const [text, setText] = useState("");
  const [brief, setBrief] = useState<DesignBrief>({ ...DEFAULT_BRIEF, forms: undefined });
  const [reading, setReading] = useState(false);
  const [uses, setUses] = useState<Partial<Record<DesignUse, string>>>({});
  const [price, setPrice] = useState<FeasibilityInput>({ ...DEFAULT_FEASIBILITY });
  // ── 결과 ──
  const [limits, setLimits] = useState<DesignLimits | null>(null);
  const [cards, setCards] = useState<Card[]>([]);
  const [failed, setFailed] = useState<{ form: Form; error: string }[]>([]);
  const [running, setRunning] = useState(false);
  const [stage, setStage] = useState("");
  const [error, setError] = useState("");
  const [sortKey, setSortKey] = useState<SortKey>("gfa");
  const [sel, setSel] = useState<string | null>(null);
  const [mode, setMode] = useState<ColorMode>("use");
  const [envelope, setEnvelope] = useState(false);
  const [sunOn, setSunOn] = useState(false);
  const [sunDay, setSunDay] = useState(0);
  const [hour, setHour] = useState(12);
  const [labels, setLabels] = useState(true);
  const [tab, setTab] = useState<"overview" | "floors" | "types" | "law" | "money" | "check">("overview");
  const [planFloor, setPlanFloor] = useState(1);
  const [cap, setCap] = useState<number | null>(null);
  const [bcrUse, setBcrUse] = useState(100);
  const [conceptSrc, setConceptSrc] = useState<"ai" | "rules" | null>(null);
  const [critique, setCritique] = useState<Critique | null>(null);
  const [onlyAi, setOnlyAi] = useState(false);
  const cardsRef = useRef<Card[]>([]);
  const designSite = useRef<DesignSite | null>(null);
  const runId = useRef(0);
  const viewer = useRef<MassViewerApi>(null);
  const worker = useRef<Worker | null>(null);
  const pending = useRef(new Map<number, (o: DesignOut) => void>());
  const seq = useRef(0);

  const parcelRings = info?.parcel;
  const infoZone = info ? mainUseZone(info.zones) : undefined;
  const zoneNow = infoZone || zone;
  const regionNow = info?.region?.key || region || undefined;

  // Worker for generation.
  useEffect(() => () => { worker.current?.terminate(); worker.current = null; }, []);
  const call = (msg: WithoutId<DesignIn>): Promise<DesignOut> => {
    if (!worker.current) {
      worker.current = new Worker(new URL("./design-worker.ts", import.meta.url), { type: "module" });
      worker.current.onmessage = (e: MessageEvent<DesignOut>) => { const f = pending.current.get(e.data.id); pending.current.delete(e.data.id); f?.(e.data); };
    }
    const id = ++seq.current;
    return new Promise(resolve => { pending.current.set(id, resolve); worker.current!.postMessage({ ...msg, id } as DesignIn); });
  };

  // Allowed uses for the zone (별표 + 조례) — no model call.
  useEffect(() => {
    let off = false;
    fetch("/api/land/uses", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ zone: zoneNow, region: regionNow, districts: info?.zones?.filter(z => z.kind === "용도지구") }) })
      .then(r => r.json()).then(d => {
        if (off || !d?.ok) return;
        const m = d.result as UseMatrix;
        const out: Partial<Record<DesignUse, string>> = {};
        for (const u of USES) { const row = m.rows.find(r => USE_ROW[u].test(r.name)); if (row) out[u] = row.verdict; }
        setUses(out);
      }).catch(() => {});
    return () => { off = true; };
  }, [zoneNow, regionNow, info]);

  const localSite = useMemo((): { polygon: Vec2[]; area: number; note?: string } | null => {
    if (parcelRings?.length) {
      const ref = refOf(parcelRings);
      const main = toLocal(parcelRings, ref);
      if (!main) return null;
      if (!merged.length) return { polygon: main, area: info?.area || Math.round(area(main) * 100) / 100 };
      const all = [main, ...merged.map(m => (m.parcel ? toLocal(m.parcel, ref) : null)).filter((x): x is Vec2[] => !!x)];
      const u = unionAll(...all.map(p => offsetTiny(p)));
      if (u.length !== 1) return { polygon: main, area: info?.area || area(main), note: "합필한 필지가 붙어 있지 않아 첫 필지만 씁니다." };
      return { polygon: u[0], area: Math.round(((info?.area || area(main)) + merged.reduce((a, m) => a + (m.area || 0), 0)) * 100) / 100 };
    }
    return null;
  }, [parcelRings, merged, info]);

  function buildSite(): DesignSite {
    const label = info?.region?.label;
    const width = Number(roadW) || roadSideWidth(info?.roadSide).min || 6;
    if (localSite) return { polygon: localSite.polygon, area: localSite.area, zone: zoneNow, region: regionNow, regionLabel: label, address: info?.address || info?.jibun, roads: roadEdges(localSite.polygon, sides, width) };
    const ww = Math.min(200, Math.max(6, Number(w) || 18)), dd = Math.min(200, Math.max(6, Number(d) || 20));
    let polygon: Vec2[];
    if (shape === "L") polygon = [[0, 0], [ww, 0], [ww, dd * 0.45], [ww * 0.5, dd * 0.45], [ww * 0.5, dd], [0, dd]];
    else if (shape === "trap") polygon = [[0, 0], [ww, 0], [ww * 0.85, dd], [ww * 0.1, dd * 0.92]];
    else if (shape === "custom") {
      const pts = coords.trim().split(/\s+/).map(t => t.split(",").map(Number)).filter(p => p.length === 2 && p.every(Number.isFinite)) as Vec2[];
      if (pts.length < 3) throw new Error("좌표는 'x,y x,y …'(m, 3점 이상)로 입력하세요.");
      polygon = pts;
    } else {
      const s = rectSite(ww, dd, null, { zone: zoneNow, region: regionNow, regionLabel: label });
      polygon = s.polygon;
    }
    polygon = ccw(polygon);
    return { polygon, area: Math.round(area(polygon) * 100) / 100, zone: zoneNow, region: regionNow, regionLabel: label, roads: roadEdges(polygon, sides, Number(roadW) || 6) };
  }

  async function addParcel() {
    if (!mergeAddr.trim()) return;
    setMerging(true); setError("");
    try {
      const res = await fetch("/api/land/lookup", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ address: mergeAddr.trim() }) });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.ok) throw new Error(data.error || `필지 조회 실패(${res.status})`);
      const s = data.result as SiteInfo;
      if (!s.parcel) throw new Error("필지 경계가 없습니다.");
      setMerged(m => [...m, s]); setMergeAddr("");
    } catch (e) { setError(e instanceof Error ? e.message : String(e)); } finally { setMerging(false); }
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
    const wk = new Worker(new URL("./ifc-worker.ts", import.meta.url), { type: "module" });
    try {
      const buffer = new TextEncoder().encode(ifc).buffer as ArrayBuffer;
      const out = await new Promise<Extract<WorkerOut, { type: "done" }>>((resolve, reject) => {
        wk.onmessage = (e: MessageEvent<WorkerOut>) => { if (e.data.type === "done") resolve(e.data); else if (e.data.type === "error") reject(new Error(e.data.message)); };
        wk.onerror = e => reject(new Error(e.message || "IFC 처리 오류"));
        wk.postMessage({ type: "open", buffer, name: "auto-design.ifc" }, [buffer]);
      });
      const res = await fetch("/api/bim/check", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ facts: out.facts, values: {}, region: s.region, site: info ? { ...info, parcel: undefined } : undefined }) });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.ok) throw new Error(data.error || `검토 실패(${res.status})`);
      return data.result as BimReviewResult;
    } finally { wk.terminate(); }
  }

  useEffect(() => { cardsRef.current = cards; }, [cards]);
  const patch = (id: string, p: Partial<Card>) => setCards(cs => cs.map(c => (c.id === id ? { ...c, ...p } : c)));

  /** Generate–validate–repair for one card. */
  async function check(card: Card, s: DesignSite, l: DesignLimits, run: number) {
    let tweak: Tweak = card.tweak, v = card.variant;
    const b = card.brief ?? brief;
    const history: Round[] = [];
    for (let round = 0; round < 3; round++) {
      const ifc = designToIfc(s, b, v, { name: `auto-design-${card.id}` });
      patch(card.id, { variant: v, status: "checking", rounds: round + 1 });
      let r: BimReviewResult;
      try { r = await validate(ifc, s); } catch (e) { patch(card.id, { status: "error", note: e instanceof Error ? e.message : String(e) }); return; }
      if (runId.current !== run) return;
      const fails = r.rules.filter(x => x.status === "FAIL"), unclears = r.rules.filter(x => x.status === "UNCLEAR");
      const ck: Checked = { fail: fails.length, unclear: unclears.length, pass: r.rules.filter(x => x.status === "PASS").length, fails: fails.map(x => x.title), unclears: unclears.map(x => x.title) };
      const ids = fails.map(x => x.check_id).filter(x => REPAIRABLE.has(x));
      const next = fails.length ? repairTweak(tweak, ids) : null;
      history.push({ round: round + 1, fail: ck.fail, unclear: ck.unclear, fails: ck.fails, action: next && round < 2 ? repairActions(ids) : undefined });
      if (!next || round === 2) { patch(card.id, { status: "done", check: ck, variant: v, tweak, history, note: round ? `검토에서 부적합이 나와 ${round}번 조정해 다시 만들었습니다.` : undefined }); return; }
      const o = await call({ type: "variant", site: s, limits: l, brief: b, form: card.form, tweak: next });
      if (o.type !== "variant" || "error" in o.variant) { patch(card.id, { status: "done", check: ck, history }); return; }
      tweak = next; v = card.concept ? { ...o.variant, id: card.id, label: card.variant.label, summary: card.variant.summary } : o.variant;
      patch(card.id, { thumb: renderThumbnail(s, v) });
    }
  }

  /** AI 설계 개념 → 생성기 파라미터 → 워커에서 안 생성. 실패한 개념은 버리고, 개념이 없으면 빈 목록. */
  async function conceptCards(s: DesignSite, l: DesignLimits, list: Card[], failedForms: { form: Form; error: string }[], run: number): Promise<Card[]> {
    try {
      const forms = brief.forms?.length ? brief.forms : FORMS.filter(f => brief.use !== "다세대주택" || f !== "tower");
      const baseline = forms.map(f => list.filter(c => c.form === f).sort((a, b) => b.variant.metrics.gfa - a.variant.metrics.gfa)[0]).filter((c): c is Card => !!c)
        .map(c => ({ form: c.form, gfa: Math.round(c.variant.metrics.gfa), far: c.variant.metrics.far, bcr: c.variant.metrics.bcr, floors: c.variant.metrics.floorsAbove, units: c.variant.metrics.units, parking: `${c.variant.metrics.parkingProvided}/${c.variant.metrics.parkingRequired}`, limitedBy: c.variant.limitedBy.slice(0, 3) }));
      const context = conceptContext(s, l, { ...brief, text }, baseline, failedForms, forms);
      const res = await fetch("/api/design/concepts", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ mode: "concepts", context }) });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.ok) throw new Error(data.error || `요청 실패(${res.status})`);
      const { concepts, source } = data.result as { concepts: Concept[]; source: "ai" | "rules" };
      if (runId.current !== run) return [];
      setConceptSrc(source);
      const out: Card[] = [];
      for (const c of concepts) {
        setStage(`${source === "ai" ? "AI" : "규칙"} 개념 ${out.length + 1}/${concepts.length} '${c.title}' 만드는 중…`);
        const a = applyConcept(brief, c);
        const o = await call({ type: "variant", site: s, limits: l, brief: a.brief, form: a.form, tweak: a.tweak });
        if (runId.current !== run) return [];
        if (o.type !== "variant" || "error" in o.variant || o.variant.metrics.floorsAbove < 2) continue;
        const v = { ...o.variant, id: c.id, label: c.title, summary: `${c.idea} — ${o.variant.summary}` };
        out.push({ id: c.id, form: a.form, tweak: a.tweak, variant: v, status: "ready", rounds: 0, concept: c, brief: a.brief, thumb: renderThumbnail(s, v) });
      }
      return out;
    } catch (e) {
      setError(`AI 설계 개념을 만들지 못해 기본 대안만 보여 줍니다: ${e instanceof Error ? e.message : String(e)}`);
      return [];
    }
  }

  /** 검토가 끝난 안들을 AI 크리틱에 보내 추천과 한 줄 평을 받는다. */
  async function critiqueNow(run: number) {
    await new Promise(r => setTimeout(r, 0)); // 마지막 검토 결과가 상태에 반영된 뒤
    const done = cardsRef.current.filter(c => c.check).slice(0, 10);
    if (done.length < 2) return;
    const sc = scorecard(done.map(scoreInput));
    const items: CritiqueItem[] = done.map(c => {
      const m = c.variant.metrics, f = feasibility(c.variant, price);
      return { id: c.id, label: c.variant.label, concept: c.concept ? `${c.concept.strategy}: ${c.concept.idea}` : undefined, metrics: { gfa: Math.round(m.gfa), far: m.far, floors: m.floorsAbove, units: m.units, parking: `${m.parkingProvided}/${m.parkingRequired}`, profit: won(f.profit) }, check: c.check ? { fail: c.check.fail, unclear: c.check.unclear, fails: c.check.fails.slice(0, 4) } : undefined, score: sc[c.id] };
    });
    try {
      const res = await fetch("/api/design/concepts", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ mode: "critique", items, brief: { use: brief.use, ground: brief.ground, floors: brief.floors, unitArea: brief.unitArea, unitTypes: brief.unitTypes, units: brief.units, parking: brief.parking, text } }) });
      const data = await res.json().catch(() => ({}));
      if (runId.current === run && res.ok && data.ok && data.result) setCritique(data.result as Critique);
    } catch { /* 크리틱은 없어도 된다 */ }
  }

  const scoreInput = (c: Card) => { const m = c.variant.metrics; return { id: c.id, gfa: m.gfa, units: m.units, profit: feasibility(c.variant, price).profit, parkingRequired: m.parkingRequired, parkingProvided: m.parkingProvided, fail: c.check?.fail, unclear: c.check?.unclear, checked: !!c.check }; };

  async function run() {
    const id = ++runId.current;
    setRunning(true); setError(""); setCards([]); setFailed([]); setSel(null); setCap(null); setBcrUse(100); setConceptSrc(null); setCritique(null); setOnlyAi(false);
    try {
      const s = buildSite();
      designSite.current = s;
      if (!s.roads.length) throw new Error("도로에 접한 변이 없습니다. 도로 방향을 고르세요(건축법 제44조 접도 의무).");
      setStage("법규 한도 계산 중…");
      const lr = await fetch("/api/design/limits", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ zone: s.zone, region: s.region, siteArea: s.area, use: brief.use, site: info ? { ...info, parcel: undefined } : undefined }) });
      const ld = await lr.json().catch(() => ({}));
      if (!lr.ok || !ld.ok) throw new Error(ld.error || `법규 한도 요청 실패(${lr.status})`);
      const l = ld.result as DesignLimits;
      setLimits(l);
      setStage("형태별 대안 만드는 중…");
      const o = await call({ type: "candidates", site: s, limits: l, brief });
      if (runId.current !== id) return;
      if (o.type === "error") throw new Error(o.message);
      if (o.type !== "candidates") return;
      setFailed(o.failed);
      if (!o.candidates.length) {
        const why = [...new Set(o.failed.map(f => f.error))].join(" · ");
        const hint = /주차/.test(why) && (brief.parking ?? "지상") === "지상" ? " — 도로에 면한 길이가 짧아 지상 주차가 모자랍니다. '주차: 기계식'(대수 입력)이나 '지하'를 고르세요." : "";
        throw new Error(`법규 안에서 배치되는 대안이 없습니다: ${why}${hint}`);
      }
      const list: Card[] = o.candidates.map(c => ({ ...c, status: "ready", rounds: 0 }));
      setCards(list);
      setSel(list[0].id);
      setStage(`대안 ${list.length}개(${(o.ms / 1000).toFixed(1)}초) — AI가 설계 개념을 제안하는 중…`);
      const thumbs = (async () => { for (const c of list) { await new Promise(r => setTimeout(r, 0)); if (runId.current !== id) return; patch(c.id, { thumb: renderThumbnail(s, c.variant) }); } })();
      // 생성형 단계: 기본 대안의 제약 → AI 개념 → 코드로 생성.
      const aiCards = await conceptCards(s, l, list, o.failed, id);
      await thumbs;
      if (runId.current !== id) return;
      // 개념안과 사실상 같은 기본 대안(같은 형태·층수, 연면적 1.5% 이내)은 개념안 하나로 합친다.
      const same = (a: Card, b: Card) => a.form === b.form && a.variant.metrics.floorsAbove === b.variant.metrics.floorsAbove && Math.abs(a.variant.metrics.gfa - b.variant.metrics.gfa) <= a.variant.metrics.gfa * 0.015;
      const base = list.filter(c => !aiCards.some(a => same(a, c)));
      if (aiCards.length) { setCards(cs => [...aiCards, ...cs.filter(c => !aiCards.some(a => same(a, c)))]); setSel(aiCards[0].id); setOnlyAi(false); }
      const top = [...aiCards, ...base.slice(0, Math.max(3, VALIDATE_TOP - aiCards.length))];
      for (let i = 0; i < top.length; i++) {
        setStage(`BIM 검토 ${i + 1}/${top.length} — 업로드한 IFC와 같은 규칙으로 다시 판정${top[i].concept ? " (AI 개념안)" : ""}`);
        await check(top[i], s, l, id);
        if (runId.current !== id) return;
      }
      setStage("AI 크리틱이 검토 결과를 비교하는 중…");
      await critiqueNow(id);
      if (runId.current !== id) return;
      setStage(base.length + aiCards.length > top.length ? `상위 ${top.length}개를 검토했습니다. 나머지는 카드에서 '검토'를 누르세요.` : "");
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e)); setStage("");
    } finally { if (runId.current === id) setRunning(false); }
  }

  const sorted = useMemo(() => [...cards].filter(c => !onlyAi || c.concept).sort((a, b) => metricOf(b, sortKey, price) - metricOf(a, sortKey, price)), [cards, sortKey, price, onlyAi]);
  const scores = useMemo(() => scorecard(cards.map(scoreInput)), [cards, price]); // eslint-disable-line react-hooks/exhaustive-deps
  const cur = cards.find(c => c.id === sel) || null;
  const s = designSite.current;

  // Live edit of the selected variant (층수 상한, 건폐 사용률) — regenerated in the worker.
  const editRun = useRef(0);
  async function edit(nextCap: number | null, nextBcr: number) {
    if (!cur || !s || !limits) return;
    setCap(nextCap); setBcrUse(nextBcr);
    const my = ++editRun.current;
    const tweak: Tweak = { ...cur.tweak, floorsCap: nextCap ?? undefined, capReason: nextCap ? "직접 조정" : undefined, bcrScale: nextBcr / 100 };
    const o = await call({ type: "variant", site: s, limits, brief: cur.brief ?? brief, form: cur.form, tweak });
    if (my !== editRun.current || o.type !== "variant") return;
    if ("error" in o.variant) { setError(o.variant.error); return; }
    setError("");
    const v = cur.concept ? { ...o.variant, id: cur.id, label: cur.variant.label } : o.variant;
    patch(cur.id, { variant: v, tweak, status: "ready", check: undefined, history: undefined, edited: true, thumb: renderThumbnail(s, v) });
  }

  const sun: Sun = sunOn ? { month: SUN_DAYS[sunDay].month, day: SUN_DAYS[sunDay].day, hour } : null;
  const toggleSide = (x: RoadSide) => setSides(c => (c.includes(x) ? c.filter(y => y !== x) : [...c, x]));
  const set = <K extends keyof DesignBrief>(k: K, v: DesignBrief[K]) => setBrief(b => ({ ...b, [k]: v, source: "form" }));
  const types: UnitType[] = brief.unitTypes?.length ? brief.unitTypes : [{ area: brief.unitArea, share: 100 }];
  const setTypes = (t: UnitType[]) => setBrief(b => ({ ...b, unitTypes: t.length > 1 ? t : undefined, unitArea: t.length ? Math.round((t.reduce((a, x) => a + x.area * x.share, 0) / Math.max(1e-9, t.reduce((a, x) => a + x.share, 0))) * 10) / 10 : b.unitArea, source: "form" }));
  const formsOn = brief.forms?.length ? brief.forms : null;
  const toggleForm = (f: Form) => { const curF = formsOn || []; const next = curF.includes(f) ? curF.filter(x => x !== f) : [...curF, f]; set("forms", next.length ? next : undefined); };
  const sitePreview = (() => { try { return buildSite(); } catch { return null; } })();

  const exportReport = () => {
    if (!cur || !s || !limits) return;
    const html = designReport(s, limits, cur.variant, { image: viewer.current?.capture(), check: cur.check, price });
    const wdw = window.open("", "_blank");
    if (!wdw) { save(new Blob([html], { type: "text/html" }), `auto-design-${cur.id}.html`); return; }
    wdw.document.write(html); wdw.document.close(); setTimeout(() => wdw.print(), 600);
  };

  return (
    <div className="ad">
      <div className="ad-layout">
        {/* ── 입력 ── */}
        <aside className="ad-input">
          <section>
            <h4>대지</h4>
            {localSite ? (
              <>
                <p className="ad-note">{info?.address || info?.jibun || "선택한 필지"} · {Math.round(localSite.area)}㎡ · {zoneNow}{merged.length ? ` · ${merged.length + 1}필지 합필` : ""}</p>
                {localSite.note && <p className="ad-note warn">{localSite.note}</p>}
                <div className="ad-row">
                  <input className="ad-in" placeholder="합필할 옆 필지 주소" value={mergeAddr} onChange={e => setMergeAddr(e.target.value)} onKeyDown={e => { if (e.key === "Enter" && !e.nativeEvent.isComposing) void addParcel(); }} />
                  <button type="button" className="ghost" disabled={merging || !mergeAddr.trim()} onClick={() => void addParcel()}>{merging ? "조회 중…" : "합필 추가"}</button>
                </div>
                {merged.length > 0 && <div className="ad-chips">{merged.map((m, i) => <button key={i} type="button" className="chip" onClick={() => setMerged(x => x.filter((_, j) => j !== i))}>{m.jibun || m.address} ✕</button>)}</div>}
              </>
            ) : (
              <>
                <div className="seg ad-seg">{(["rect", "L", "trap", "custom"] as Shape[]).map(x => <button key={x} type="button" className={shape === x ? "on" : ""} onClick={() => setShape(x)}>{{ rect: "직사각형", L: "ㄱ자", trap: "사다리꼴", custom: "좌표" }[x]}</button>)}</div>
                {shape === "custom" ? (
                  <textarea className="ad-in" rows={2} value={coords} onChange={e => setCoords(e.target.value)} aria-label="대지 꼭짓점 좌표(m)" />
                ) : (
                  <div className="ad-grid2">
                    <label>가로(동서)<span><input type="number" min={6} max={200} value={w} onChange={e => setW(e.target.value)} />m</span></label>
                    <label>세로(남북)<span><input type="number" min={6} max={200} value={d} onChange={e => setD(e.target.value)} />m</span></label>
                  </div>
                )}
                <label className="ad-lbl">용도지역<select value={zone} onChange={e => setZone(e.target.value)}>{ZONES.map(z => <option key={z}>{z}</option>)}</select></label>
              </>
            )}
            <div className="ad-grid2">
              <label>도로<span className="seg">{SIDES.map(x => <button key={x} type="button" className={sides.includes(x) ? "on" : ""} onClick={() => toggleSide(x)}>{x}</button>)}</span></label>
              <label>너비<span><input type="number" min={2} max={60} value={roadW} onChange={e => setRoadW(e.target.value)} />m</span></label>
            </div>
            {sitePreview && <SiteMini site={sitePreview} />}
            {!localSite && !region && <p className="ad-note">위 &apos;지역&apos;을 고르면 그 시·군·구 조례의 건폐율·용적률·일조·조경 기준을 씁니다.</p>}
          </section>

          <section>
            <h4>요구사항 <small>말로 쓰면 AI가 한 번 읽어 아래 값을 채웁니다</small></h4>
            <div className="ad-row">
              <input className="ad-in" value={text} maxLength={600} placeholder="예: 오피스텔 8층, 1~2층 근생, 원룸 위주" onChange={e => setText(e.target.value)} onKeyDown={e => { if (e.key === "Enter" && !e.nativeEvent.isComposing) void read(); }} />
              <button type="button" className="ghost ad-strong" disabled={reading || text.trim().length < 2} onClick={() => void read()}>{reading ? "읽는 중…" : "해석"}</button>
            </div>
            <div className="ad-chips">{EXAMPLES.map(x => <button key={x} type="button" className="chip" onClick={() => setText(x)}>{x}</button>)}</div>
            {brief.source === "ai" && <p className="ad-note">AI가 읽은 값입니다. 틀리면 아래에서 고치세요.</p>}
            {brief.notes.length > 0 && <ul className="ad-notes">{brief.notes.map((n, i) => <li key={i}>{n}</li>)}</ul>}
          </section>

          <section>
            <h4>용도 <small>이 용도지역에서: 별표·조례 판정</small></h4>
            <div className="ad-uses">
              {USES.map(u => (
                <button key={u} type="button" className={`ad-use ${brief.use === u ? "on" : ""}`} onClick={() => setBrief(b => ({ ...b, use: u, ground: u === "근린생활시설" ? "근린생활시설" : b.ground === "주택" && u === "오피스텔" ? "근린생활시설" : b.ground, unitArea: u === "오피스텔" && b.unitArea > 45 ? 28 : b.unitArea, source: "form" }))}>
                  <b>{u}</b>
                  {uses[u] && <span className={`ad-verdict v-${uses[u]}`}>{uses[u]}</span>}
                </button>
              ))}
            </div>
            <div className="ad-grid2">
              <label>1층<select value={brief.ground} onChange={e => set("ground", e.target.value as DesignBrief["ground"])}><option>필로티주차</option><option>근린생활시설</option>{brief.use !== "근린생활시설" && <option value="주택">{brief.use === "오피스텔" ? "오피스텔" : "주택"}</option>}</select></label>
              {brief.use !== "근린생활시설" && <label>근생 층 추가<span><input type="number" min={0} max={4} value={brief.retailUpper ?? 0} onChange={e => set("retailUpper", Number(e.target.value) || 0)} />개 층</span></label>}
            </div>
          </section>

          {brief.use !== "근린생활시설" && (
            <section>
              <h4>{brief.use === "오피스텔" ? "호실" : "세대"} 타입 <small>전용면적 · 비율</small></h4>
              {types.map((t, i) => (
                <div key={i} className="ad-type">
                  <span className="ad-dot" style={{ background: ["#4f8ff0", "#f0a13b", "#3fb68e", "#e8668f"][i % 4] }} />
                  <input type="number" min={15} max={135} value={t.area} onChange={e => setTypes(types.map((x, j) => (j === i ? { ...x, area: Number(e.target.value) || 15 } : x)))} />㎡
                  <input type="range" min={5} max={100} step={5} value={Math.round(t.share)} onChange={e => setTypes(types.map((x, j) => (j === i ? { ...x, share: Number(e.target.value) } : x)))} disabled={types.length < 2} />
                  <span className="ad-pct">{types.length < 2 ? "100" : Math.round((t.share / types.reduce((a, x) => a + x.share, 0)) * 100)}%</span>
                  {types.length > 1 && <button type="button" className="ghost ad-x" aria-label="타입 삭제" onClick={() => setTypes(types.filter((_, j) => j !== i))}>✕</button>}
                </div>
              ))}
              <div className="ad-chips">{TYPE_PRESETS.filter(a => !types.some(t => t.area === a)).map(a => <button key={a} type="button" className="chip" onClick={() => setTypes([...(types.length === 1 && !brief.unitTypes ? [{ area: types[0].area, share: 50 }] : types), { area: a, share: 50 }])}>+ {a}㎡</button>)}</div>
            </section>
          )}

          <section>
            <h4>형태 <small>{formsOn ? `${formsOn.length}개 선택` : "전부 만들어 비교"}</small></h4>
            <div className="ad-forms">{FORMS.map(f => <button key={f} type="button" className={`ad-form ${formsOn?.includes(f) ? "on" : ""}`} onClick={() => toggleForm(f)}><FormIcon f={f} /><span>{FORM_LABEL[f]}</span></button>)}</div>
          </section>

          <section>
            <h4>규모·주차</h4>
            <div className="ad-grid2">
              <label>층수 상한<span><input type="number" min={1} max={30} placeholder="법규 최대" value={brief.floors ?? ""} onChange={e => set("floors", e.target.value ? Number(e.target.value) : undefined)} />층</span></label>
              <label>층고<span><input type="number" step={0.1} min={2.6} max={4.5} value={brief.storeyHeight} onChange={e => set("storeyHeight", Number(e.target.value) || 2.9)} />m</span></label>
              <label>주차<span className="seg">{(["지상", "지하", "기계식"] as const).map(x => <button key={x} type="button" className={(brief.parking ?? "지상") === x ? "on" : ""} onClick={() => set("parking", x)}>{x}</button>)}</span></label>
              {brief.parking === "기계식" ? <label>기계식<span><input type="number" min={1} max={200} value={brief.mechanical ?? 6} onChange={e => set("mechanical", Number(e.target.value) || 0)} />대</span></label> : <span />}
              <label>승강기<span className="seg">{(["auto", "on", "off"] as const).map(x => <button key={x} type="button" className={(brief.elevator ?? "auto") === x ? "on" : ""} onClick={() => set("elevator", x)}>{{ auto: "자동", on: "설치", off: "없음" }[x]}</button>)}</span></label>
            </div>
          </section>

          <details className="ad-price">
            <summary>사업성 단가(가정값)</summary>
            <div className="ad-grid2">
              <label>분양가<span><input type="number" value={price.salePerM2} onChange={e => setPrice(p => ({ ...p, salePerM2: Number(e.target.value) || 0 }))} />만원/전용㎡</span></label>
              <label>근생 분양가<span><input type="number" value={price.retailPerM2} onChange={e => setPrice(p => ({ ...p, retailPerM2: Number(e.target.value) || 0 }))} />만원/㎡</span></label>
              <label>공사비<span><input type="number" value={price.buildPerM2} onChange={e => setPrice(p => ({ ...p, buildPerM2: Number(e.target.value) || 0 }))} />만원/㎡</span></label>
              <label>토지비<span><input type="number" value={price.land} onChange={e => setPrice(p => ({ ...p, land: Number(e.target.value) || 0 }))} />만원</span></label>
              <label>설계·감리<span><input type="number" value={price.designPct} onChange={e => setPrice(p => ({ ...p, designPct: Number(e.target.value) || 0 }))} />%</span></label>
              <label>금융<span><input type="number" value={price.financePct} onChange={e => setPrice(p => ({ ...p, financePct: Number(e.target.value) || 0 }))} />%</span></label>
            </div>
          </details>

          <button type="button" className="primary ad-go" disabled={running || props.busy} onClick={() => void run()}>{running ? "만들고 검토하는 중…" : "법규 안에서 대안 만들기"}</button>
          <p className="ad-note">AI는 요구사항을 읽고, 기본 대안의 제약을 보고 설계 개념을 제안하고, 검토 결과를 비교합니다. 좌표·법규 한도는 코드가 계산하고, 모든 안은 업로드한 IFC와 같은 리더·규칙으로 다시 검토합니다.</p>
        </aside>

        {/* ── 결과 ── */}
        <div className="ad-out">
          {error && <div className="rv-error"><IconAlert size={16} /> {error}</div>}
          {stage && <div className="ad-stage" aria-live="polite"><span className="ad-spin" />{stage}</div>}
          {!cards.length && !running && !error && <EmptyState />}
          {cards.length > 0 && s && (
            <>
              <div className="ad-bar">
                <span className="ad-count">대안 {cards.length}개</span>
                {cards.some(c => c.concept) && <div className="seg"><button type="button" className={!onlyAi ? "on" : ""} onClick={() => setOnlyAi(false)}>전체</button><button type="button" className={onlyAi ? "on" : ""} onClick={() => setOnlyAi(true)}><IconSpark /> {conceptSrc === "ai" ? "AI 개념안" : "개념안"}</button></div>}
                <div className="seg">{SORTS.map(x => <button key={x.key} type="button" className={sortKey === x.key ? "on" : ""} onClick={() => setSortKey(x.key)}>{x.label}순</button>)}</div>
              </div>
              {critique && (() => {
                const p = cards.find(c => c.id === critique.pick);
                return p ? (
                  <button type="button" className="ad-critic" onClick={() => setSel(p.id)}>
                    <span className="ad-critic-k"><IconSpark /> {critique.source === "ai" ? "AI 크리틱 추천" : "점수 합 추천"}</span>
                    <b>{p.variant.label}</b>
                    <span>{critique.summary}</span>
                  </button>
                ) : null;
              })()}
              <div className="ad-cards">
                {sorted.map((c, i) => {
                  const m = c.variant.metrics;
                  const f = feasibility(c.variant, price);
                  return (
                    <button key={c.id} type="button" className={`ad-card ${sel === c.id ? "on" : ""}`} onClick={() => { setSel(c.id); setCap(null); setBcrUse(Math.round((c.tweak.bcrScale ?? 1) * 100)); }}>
                      <div className="ad-thumb">{c.thumb ? <img src={c.thumb} alt="" /> : <span className="ad-spin" />}<span className="ad-rank">{i + 1}</span>{c.concept && <span className={`ad-ai ${c.concept.source}`}><IconSpark /> {c.concept.source === "ai" ? "AI 개념" : "개념"}</span>}{critique?.pick === c.id && <span className="ad-pick">추천</span>}</div>
                      <div className="ad-card-h"><b>{c.variant.label}</b><Badge c={c} /></div>
                      {c.concept && <div className="ad-concept-line">{c.concept.strategy} · {FORM_LABEL[c.form]}</div>}
                      <div className="ad-kpis">
                        <span><b>{Math.round(m.gfa).toLocaleString()}</b>㎡</span>
                        <span><b>{m.far}</b>%</span>
                        <span><b>{m.floorsAbove}</b>F{c.variant.basement ? "+B1" : ""}</span>
                        <span><b>{m.units || "-"}</b>{brief.use === "오피스텔" ? "실" : "세대"}</span>
                      </div>
                      <div className="ad-card-f"><span>주차 {m.parkingProvided}/{m.parkingRequired}</span><span className={f.profit >= 0 ? "pos" : "neg"}>{won(f.profit)}</span></div>
                      {critique?.comments[c.id] && <div className="ad-comment">“{critique.comments[c.id]}”</div>}
                    </button>
                  );
                })}
              </div>
              {failed.length > 0 && <p className="ad-note">안 만든 형태: {failed.map(f => `${FORM_LABEL[f.form]}(${f.error})`).join(" · ")}</p>}

              {cur && (
                <div className="ad-detail">
                  <div className="ad-detail-h">
                    <div>
                      <h3>{cur.variant.label} <Badge c={cur} /></h3>
                      <p>{cur.variant.summary}</p>
                    </div>
                    <div className="ad-actions">
                      <button type="button" className="primary" disabled={props.busy} onClick={() => onOpen(new File([designToIfc(s, cur.brief ?? brief, cur.variant, { name: `auto-design-${cur.id}` })], `auto-design-${cur.id}.ifc`, { type: "application/x-step" }))}>3D 검토 열기</button>
                      {cur.status !== "checking" && (!cur.check || cur.edited) && limits && <button type="button" className="ghost ad-strong" onClick={() => void check({ ...cur, edited: false }, s, limits, runId.current)}>검토</button>}
                    </div>
                  </div>
                  {(cur.concept || cur.history?.length) && <ConceptBox c={cur} score={scores[cur.id]} />}
                  <div className="ad-view">
                    <MassViewer ref={viewer} site={s} v={cur.variant} limits={limits} mode={mode} envelope={envelope} sun={sun} labels={labels} />
                    <div className="ad-tools">
                      <div className="seg">{(["use", "type", "floor"] as ColorMode[]).map(x => <button key={x} type="button" className={mode === x ? "on" : ""} onClick={() => setMode(x)}>{{ use: "용도", type: "타입", floor: "층" }[x]}</button>)}</div>
                      <button type="button" className={`ad-tool ${envelope ? "on" : ""}`} onClick={() => setEnvelope(x => !x)} title="정북 사선 + 대지 안의 공지로 지을 수 있는 최대 볼륨">법규 볼륨</button>
                      <button type="button" className={`ad-tool ${sunOn ? "on" : ""}`} onClick={() => setSunOn(x => !x)}>일조 그림자</button>
                      <button type="button" className={`ad-tool ${labels ? "on" : ""}`} onClick={() => setLabels(x => !x)}>라벨</button>
                      <button type="button" className="ad-tool" onClick={() => viewer.current?.reset()}>시점</button>
                      <button type="button" className="ad-tool" onClick={() => { const u = viewer.current?.capture(); if (u) fetch(u).then(r => r.blob()).then(b => save(b, `auto-design-${cur.id}.png`)); }}>캡처</button>
                    </div>
                    {sunOn && (
                      <div className="ad-sun">
                        <div className="seg">{SUN_DAYS.map((x, i) => <button key={x.label} type="button" className={sunDay === i ? "on" : ""} onClick={() => setSunDay(i)}>{x.label}</button>)}</div>
                        <input type="range" min={7} max={18} step={0.25} value={hour} onChange={e => setHour(Number(e.target.value))} aria-label="시각" />
                        <span>{String(Math.floor(hour)).padStart(2, "0")}:{String(Math.round((hour % 1) * 60)).padStart(2, "0")}</span>
                      </div>
                    )}
                    <Legend v={cur.variant} mode={mode} />
                  </div>
                  <div className="ad-sliders">
                    <label>층수 상한 <b>{cap ?? cur.variant.metrics.floorsAbove}층</b>
                      <input type="range" min={1} max={Math.max(cur.variant.metrics.floorsAbove, brief.floors ?? 0, 12)} value={cap ?? cur.variant.metrics.floorsAbove} onChange={e => void edit(Number(e.target.value), bcrUse)} />
                    </label>
                    <label>건폐율 사용 <b>{bcrUse}%</b>
                      <input type="range" min={50} max={100} step={5} value={bcrUse} onChange={e => void edit(cap, Number(e.target.value))} />
                    </label>
                    <span className="ad-note">법규를 넘는 값은 만들 수 없습니다 — 바꾸면 그 자리에서 다시 생성합니다.</span>
                  </div>

                  <div className="ad-tabs seg">{([["overview", "개요"], ["floors", "층별 면적"], ["types", "세대 타입"], ["law", "법규 근거"], ["money", "사업성"], ["check", "검토"]] as const).map(([k, lb]) => <button key={k} type="button" className={tab === k ? "on" : ""} onClick={() => setTab(k)}>{lb}</button>)}</div>
                  <div className="ad-tab">
                    {tab === "overview" && <Overview v={cur.variant} l={limits} />}
                    {tab === "floors" && <Floors site={s} v={cur.variant} floor={planFloor} setFloor={setPlanFloor} />}
                    {tab === "types" && <Types v={cur.variant} />}
                    {tab === "law" && limits && <Law l={limits} v={cur.variant} />}
                    {tab === "money" && <Money v={cur.variant} price={price} />}
                    {tab === "check" && <Check c={cur} />}
                  </div>
                  <div className="ad-export">
                    <span>내보내기</span>
                    <button type="button" className="ghost" onClick={() => save(new Blob([designToIfc(s, cur.brief ?? brief, cur.variant, { name: `auto-design-${cur.id}` })], { type: "application/x-step" }), `auto-design-${cur.id}.ifc`)}>IFC</button>
                    <button type="button" className="ghost" onClick={() => void viewer.current?.gltf().then(b => save(b, `auto-design-${cur.id}.glb`))}>glTF</button>
                    <button type="button" className="ghost" onClick={() => { const b = viewer.current?.obj(); if (b) save(b, `auto-design-${cur.id}.obj`); }}>OBJ</button>
                    <button type="button" className="ghost" onClick={() => save(new Blob([designToDxf(s, cur.variant)], { type: "application/dxf" }), `auto-design-${cur.id}.dxf`)}>DXF 평면</button>
                    <button type="button" className="ghost ad-strong" onClick={exportReport}>보고서(PDF 인쇄)</button>
                  </div>
                </div>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
}

/** Tiny outward offset so neighbouring parcels that touch along a shared edge union into one piece. */
function offsetTiny(p: Vec2[]): Vec2[] {
  const c: Vec2 = [p.reduce((a, q) => a + q[0], 0) / p.length, p.reduce((a, q) => a + q[1], 0) / p.length];
  return p.map(q => { const dx = q[0] - c[0], dy = q[1] - c[1], L = Math.hypot(dx, dy) || 1; return [q[0] + (dx / L) * 0.05, q[1] + (dy / L) * 0.05] as Vec2; });
}

function Badge({ c }: { c: Card }) {
  if (c.status === "checking") return <span className="rv-badge do">검토 중{c.rounds > 1 ? ` ${c.rounds}회차` : ""}</span>;
  if (c.status === "error") return <span className="rv-badge na">검토 실패</span>;
  if (c.status === "done" && c.check) return c.check.fail ? <span className="rv-badge err">부적합 {c.check.fail}</span> : <span className="rv-badge ok">부적합 0{c.check.unclear ? ` · 확인 ${c.check.unclear}` : ""}</span>;
  return <span className="rv-badge na">{c.edited ? "수정됨" : "미검토"}</span>;
}

function EmptyState() {
  return (
    <div className="ad-empty">
      <svg viewBox="0 0 220 120" aria-hidden="true">
        <polygon points="30,95 120,70 195,88 105,113" className="e-site" />
        <polygon points="70,88 120,75 158,84 108,97 108,60 70,52" className="e-a" />
        <polygon points="108,97 158,84 158,48 108,60" className="e-b" />
        <polygon points="70,52 108,60 158,48 120,40" className="e-c" />
        <polygon points="108,60 158,48 158,30 132,24 108,30" className="e-b2" />
        <polygon points="70,52 108,60 108,30 84,26" className="e-a2" />
      </svg>
      <b>대지와 요구사항을 넣고 &lsquo;법규 안에서 대안 만들기&rsquo;를 누르세요</b>
      <span>형태 6가지(계단식·정형·L자·ㄷ자·모서리 깎기·탑상)를 건폐율 사용률별로 만들어 연면적·세대수·수익으로 비교하고, 각 안을 BIM 규칙으로 다시 검토합니다.</span>
    </div>
  );
}

function FormIcon({ f }: { f: Form }) {
  const p: Record<Form, string> = {
    step: "M4 20h16v-4h-4v-4h-4v-4H8v12", box: "M5 6h14v14H5z", L: "M5 5h6v9h8v6H5z", U: "M4 5h16v15h-5v-7H9v7H4z",
    chamfer: "M8 5h8l4 4v11H4V9z", tower: "M8 3h8v18H8z",
  };
  return <svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true"><path d={p[f]} /></svg>;
}

function SiteMini({ site }: { site: DesignSite }) {
  const xs = site.polygon.map(p => p[0]), ys = site.polygon.map(p => p[1]);
  const x0 = Math.min(...xs), y0 = Math.min(...ys), W = Math.max(...xs) - x0 || 1, H = Math.max(...ys) - y0 || 1;
  const k = Math.min(140 / W, 70 / H);
  const P = (p: Vec2) => `${(10 + (p[0] - x0) * k).toFixed(1)},${(80 - (p[1] - y0) * k).toFixed(1)}`;
  const p0 = site.polygon;
  return (
    <svg className="ad-site" viewBox="0 0 200 90" aria-label="대지 모양">
      <polygon points={p0.map(P).join(" ")} />
      {site.roads.map(r => { const a = P(p0[r.edge]).split(","), b = P(p0[(r.edge + 1) % p0.length]).split(","); return <line key={r.edge} x1={a[0]} y1={a[1]} x2={b[0]} y2={b[1]} />; })}
      <text x={190} y={14} textAnchor="end">N↑ · {Math.round(site.area)}㎡</text>
    </svg>
  );
}

function Legend({ v, mode }: { v: DesignVariant; mode: ColorMode }) {
  const items: [string, string][] = mode === "type"
    ? [...typeColors(v).entries(), ...(v.floors.some(f => f.use === "근린생활시설") ? [["근생", USE_COLOR.근린생활시설] as [string, string]] : [])]
    : mode === "floor" ? [] : [["주택", USE_COLOR.주택], ["오피스텔", USE_COLOR.오피스텔], ["근생", USE_COLOR.근린생활시설], ["코어", USE_COLOR.코어], ["공용", USE_COLOR.공용], ["주차", USE_COLOR.주차], ["조경", USE_COLOR.조경]].filter(([k]) => k !== "주택" || v.floors.some(f => f.use === "주택")).filter(([k]) => k !== "오피스텔" || v.floors.some(f => f.use === "오피스텔")).filter(([k]) => k !== "근생" || v.floors.some(f => f.use === "근린생활시설")) as [string, string][];
  if (!items.length) return <div className="ad-legend"><span>1층 → {v.floors.length}층 (밝음 → 진함)</span></div>;
  return <div className="ad-legend">{items.map(([k, c]) => <span key={k}><i style={{ background: c }} />{k}</span>)}</div>;
}

function Overview({ v, l }: { v: DesignVariant; l: DesignLimits | null }) {
  const m = v.metrics;
  const tile = (label: string, val: string, sub?: string, pct?: number) => (
    <div className="ad-tile"><span>{label}</span><b>{val}</b>{sub && <small>{sub}</small>}{pct !== undefined && <i className="ad-meter"><em style={{ width: `${Math.min(100, pct)}%` }} /></i>}</div>
  );
  return (
    <>
      <div className="ad-tiles">
        {tile("건폐율", `${m.bcr}%`, l ? `한도 ${l.bcr}%` : undefined, l ? (m.bcr / l.bcr) * 100 : undefined)}
        {tile("용적률", `${m.far}%`, l ? `한도 ${l.far}%` : undefined, l ? (m.far / l.far) * 100 : undefined)}
        {tile("연면적", `${Math.round(m.gfa).toLocaleString()}㎡`, `용적률 산정 ${Math.round(m.farArea).toLocaleString()}㎡`)}
        {tile("높이", `${m.height}m`, `${v.basement ? "지하 1층 · " : ""}지상 ${m.floorsAbove}층${m.elevator ? " · 승강기" : ""}`)}
        {tile("주차", `${m.parkingProvided}대`, `법정 ${m.parkingRequired}${m.parkingBasement ? ` · 지하 ${m.parkingBasement}` : ""}${m.parkingMechanical ? ` · 기계식 ${m.parkingMechanical}` : ""}`, m.parkingRequired ? (m.parkingProvided / m.parkingRequired) * 100 : undefined)}
        {tile("조경", `${m.landscapeProvided}㎡`, `필요 ${m.landscapeRequired}㎡`)}
      </div>
      <div className="ad-why"><span>여기서 멈춘 이유</span>{v.limitedBy.map(x => <em key={x}>{x}</em>)}</div>
      {v.warnings.map((x, i) => <p key={i} className="ad-note warn">{x}</p>)}
      <p className="ad-note">{m.type} · 전용 합계 {m.exclusiveTotal}㎡{m.retailArea ? ` · 근생 ${m.retailArea}㎡` : ""}</p>
    </>
  );
}

function Floors({ site, v, floor, setFloor }: { site: DesignSite; v: DesignVariant; floor: number; setFloor: (n: number) => void }) {
  const fl = v.floors[Math.min(floor, v.floors.length) - 1];
  const tc = typeColors(v);
  const xs = site.polygon.map(p => p[0]), ys = site.polygon.map(p => p[1]);
  const x0 = Math.min(...xs), y0 = Math.min(...ys), W = Math.max(...xs) - x0 || 1, H = Math.max(...ys) - y0 || 1;
  const k = Math.min(300 / W, 240 / H);
  const P = (p: Vec2) => `${(10 + (p[0] - x0) * k).toFixed(1)},${(250 - (p[1] - y0) * k).toFixed(1)}`;
  const color = (u: string, t?: string) => (u === "계단실" || u === "승강기" ? USE_COLOR.코어 : u === "홀" || u === "복도" ? USE_COLOR.공용 : fl.use === "근린생활시설" ? USE_COLOR.근린생활시설 : tc.get(t || "") || USE_COLOR.주택);
  const rows = [...(v.basement ? [{ level: "B1", use: "지하주차", area: Math.round((v.metrics.gfa - v.metrics.farArea) * 10) / 10, exclusive: 0, units: 0 }] : []), ...v.table.map(r => ({ ...r, level: `${r.level}F` }))];
  return (
    <div className="ad-floors">
      <div>
        <div className="seg ad-seg">{v.floors.map(f => <button key={f.level} type="button" className={fl.level === f.level ? "on" : ""} onClick={() => setFloor(f.level)}>{f.level}F</button>)}</div>
        <svg className="ad-plan" viewBox="0 0 320 260" aria-label={`${fl.level}층 평면`}>
          <polygon points={site.polygon.map(P).join(" ")} className="site" />
          {fl.level === 1 && v.landscape.map((r, i) => <polygon key={`g${i}`} points={r.map(P).join(" ")} fill={USE_COLOR.조경} opacity={0.6} />)}
          {fl.level === 1 && v.stalls.map((r, i) => <polygon key={`s${i}`} points={r.map(P).join(" ")} className="stall" />)}
          <polygon points={fl.plate.map(P).join(" ")} className="plate" />
          {fl.spaces.map((sp, i) => <polygon key={i} points={sp.outline.map(P).join(" ")} fill={color(sp.use, sp.type)} className="room" />)}
          {fl.spaces.filter(sp => sp.use === "거실").map((sp, i) => { const c = sp.outline.reduce((a, p) => [a[0] + p[0] / sp.outline.length, a[1] + p[1] / sp.outline.length], [0, 0]); const [x, y] = P(c as Vec2).split(","); return <text key={`t${i}`} x={x} y={y} textAnchor="middle">{sp.name}<tspan x={x} dy="11">{fl.use === "근린생활시설" ? "근생" : sp.type}</tspan></text>; })}
        </svg>
      </div>
      <table className="ad-table">
        <thead><tr><th>층</th><th>용도</th><th>바닥면적</th><th>전용</th><th>세대·실</th></tr></thead>
        <tbody>{rows.map(r => <tr key={r.level}><td>{r.level}</td><td>{r.use}</td><td>{r.area.toLocaleString()}㎡</td><td>{r.exclusive ? `${r.exclusive}㎡` : "-"}</td><td>{r.units || "-"}</td></tr>)}</tbody>
        <tfoot><tr><th>합계</th><th /><th>{Math.round(v.metrics.gfa).toLocaleString()}㎡</th><th>{v.metrics.exclusiveTotal}㎡</th><th>{v.metrics.units || "-"}</th></tr></tfoot>
      </table>
    </div>
  );
}

function Types({ v }: { v: DesignVariant }) {
  const tc = typeColors(v);
  const types = [...tc.keys()].map(t => { const us = v.units.filter(u => u.type === t); return { t, n: us.length, ex: us.reduce((a, u) => a + u.exclusive, 0) / us.length, sup: us.reduce((a, u) => a + u.supply, 0) / us.length }; });
  if (!types.length) return <p className="ad-note">세대가 없는 안(근린생활시설)입니다.</p>;
  const total = types.reduce((a, x) => a + x.n, 0);
  return (
    <>
      <div className="ad-mix">{types.map(x => <span key={x.t} style={{ flex: x.n, background: tc.get(x.t) }} title={`${x.t} ${x.n}`}>{x.t.replace("타입", "")} · {x.n}</span>)}</div>
      <table className="ad-table">
        <thead><tr><th>타입</th><th>세대수</th><th>평균 전용</th><th>평균 공급</th><th>비율</th></tr></thead>
        <tbody>{types.map(x => <tr key={x.t}><td><i className="ad-dot" style={{ background: tc.get(x.t) }} />{x.t}</td><td>{x.n}</td><td>{x.ex.toFixed(1)}㎡</td><td>{x.sup.toFixed(1)}㎡</td><td>{Math.round((x.n / total) * 100)}%</td></tr>)}</tbody>
      </table>
      <p className="ad-note">전용률은 다세대 0.8, 오피스텔 0.6으로 가정했습니다. 세대 내부 벽·평면은 만들지 않습니다.</p>
    </>
  );
}

function Law({ l, v }: { l: DesignLimits; v: DesignVariant }) {
  return (
    <div className="ad-law">
      <ul>
        <li><b>건폐율 {l.bcr}% · 용적률 {l.far}%</b>{l.maxHeight ? ` · 최고 높이 ${l.maxHeight}m` : ""} — 대안: {v.metrics.bcr}% · {v.metrics.far}%</li>
        <li><b>정북 일조</b> {l.north.applies ? `높이 ${l.north.threshold}m 이하 ${l.north.near}m, 초과 부분 높이의 ${l.north.ratio === 0.5 ? "1/2" : l.north.ratio} 이상(시행령 제86조①)` : l.north.reason || "적용 안 함"}</li>
        <li><b>대지 안의 공지</b> 도로 쪽 {l.setback.road}m · 인접 대지 쪽 {l.setback.adjacent}m(오목한 모서리도 거리 그대로)</li>
        <li><b>조경</b> {l.landscape.tiers ? l.landscape.tiers.map(t => `연면적 ${t.gfa.toLocaleString()}㎡ 이상 ${t.percent}%`).join(" · ") : `대지면적의 ${l.landscape.percent}%`}</li>
        <li><b>주차</b> 전용 85㎡ 이하 {l.parking.per}㎡당 1대({l.parking.regionClass}), 세대당 0.7~1대 · 근생 {l.parking.retailPer}㎡당 1대</li>
        <li><b>직통계단 1개소</b> 층 거실 300㎡(공동주택·오피스텔)·400㎡(3층 이상 그 밖의 용도) 미만으로 맞춤(시행령 제34조②)</li>
        <li><b>다세대주택</b> 주택으로 쓰는 층 {l.housing.maxFloors}개 층 이하, 바닥면적 합계 {l.housing.maxArea}㎡ 이하(별표 1)</li>
      </ul>
      {l.notes.map((n, i) => <p key={i} className="ad-note">{n}</p>)}
      {l.citations.map((c, i) => (
        <div key={i} className="rv-cite">
          {c.sourceUrl ? <a href={c.sourceUrl} target="_blank" rel="noreferrer">{c.label}</a> : c.label} {c.verified ? <span className="rv-badge ok">원문 인용</span> : <span className="rv-badge na">원문 대조 필요</span>}
          {c.quote && <blockquote>{c.quote}</blockquote>}
        </div>
      ))}
    </div>
  );
}

function Money({ v, price }: { v: DesignVariant; price: FeasibilityInput }) {
  const f = feasibility(v, price);
  const bar = (label: string, x: number, cls: string) => <div className="ad-mbar"><span>{label}</span><i><em className={cls} style={{ width: `${Math.min(100, (Math.abs(x) / Math.max(1, f.revenue, f.cost)) * 100)}%` }} /></i><b>{won(x)}</b></div>;
  return (
    <div className="ad-money">
      {bar("분양 매출", f.revenue, "rev")}
      {bar("공사비", f.build, "cost")}
      {bar("토지비", f.land, "cost")}
      {bar("설계·감리·기타·금융", f.design + f.other + f.finance, "cost")}
      <div className={`ad-profit ${f.profit >= 0 ? "pos" : "neg"}`}><span>사업 이익</span><b>{won(f.profit)}</b><small>수익률 {f.margin}%{f.perUnitCost ? ` · 세대당 원가 ${won(f.perUnitCost)}` : ""}</small></div>
      <p className="ad-note">가정 단가(왼쪽 &lsquo;사업성 단가&rsquo;)로 대안끼리 비교하는 값입니다. {price.land ? "" : "토지비가 0이라 이익이 크게 나옵니다 — 토지비를 넣으세요."}</p>
    </div>
  );
}

function IconSpark() {
  return <svg width="12" height="12" viewBox="0 0 16 16" aria-hidden="true" style={{ verticalAlign: "-1px" }}><path d="M8 1.5l1.6 4.2 4.4 1.3-4.4 1.3L8 12.5 6.4 8.3 2 7l4.4-1.3z" fill="currentColor" /><path d="M13 11l.6 1.5 1.4.5-1.4.5L13 15l-.6-1.5L11 13l1.4-.5z" fill="currentColor" opacity=".7" /></svg>;
}

const SCORE_AXES: [keyof Score, string][] = [["scale", "규모"], ["money", "사업성"], ["parking", "주차"], ["law", "법규"]];

/** 선택한 안의 생성 과정: AI 개념 → 코드 생성 파라미터 → 검토 회차(부적합 → 조정) → 평가표. */
function ConceptBox({ c, score }: { c: Card; score?: Score }) {
  const k = c.concept;
  const steps: { k: string; t: string; d?: string; tone?: "ok" | "err" | "ai" }[] = [];
  if (k) steps.push({ k: k.source === "ai" ? "AI 개념" : "규칙 개념", t: k.title, d: k.idea, tone: "ai" });
  steps.push({ k: "코드 생성", t: `${FORM_LABEL[c.form]} · 건폐 사용 ${Math.round((c.tweak.bcrScale ?? 1) * 100)}%${c.tweak.floorsCap ? ` · ${c.tweak.floorsCap}층 상한` : ""}${k?.ground ? ` · 1층 ${k.ground}` : ""}${k?.parking ? ` · 주차 ${k.parking}` : ""}`, d: `${c.variant.metrics.floorsAbove}층 · 연면적 ${Math.round(c.variant.metrics.gfa).toLocaleString()}㎡ · 용적률 ${c.variant.metrics.far}%` });
  for (const r of c.history ?? []) steps.push({ k: `BIM 검토 ${r.round}회차`, t: r.fail ? `부적합 ${r.fail}${r.unclear ? ` · 확인 ${r.unclear}` : ""}` : `부적합 0${r.unclear ? ` · 확인 ${r.unclear}` : ""}`, d: r.fail ? `${r.fails.slice(0, 3).join(", ")}${r.action ? ` → ${r.action} 조정해 다시 생성` : ""}` : "규칙 검토 통과", tone: r.fail ? "err" : "ok" });
  if (c.status === "checking") steps.push({ k: "검토 중", t: "업로드한 IFC와 같은 규칙으로 판정하는 중…" });
  return (
    <div className="ad-concept">
      {k && (
        <div className="ad-concept-h">
          <span className={`ad-ai ${k.source}`}><IconSpark /> {k.strategy}</span>
          {k.why.length > 0 && <ul>{k.why.map((w, i) => <li key={i}>{w}</li>)}</ul>}
          {k.tradeoff && <p className="ad-note">⇄ {k.tradeoff}</p>}
        </div>
      )}
      <ol className="ad-steps">
        {steps.map((x, i) => (
          <li key={i} className={x.tone || ""}>
            <span className="ad-step-k">{x.k}</span>
            <b>{x.t}</b>
            {x.d && <span className="ad-step-d">{x.d}</span>}
          </li>
        ))}
      </ol>
      {score && (
        <div className="ad-score">
          {SCORE_AXES.map(([key, label]) => {
            const v = score[key];
            return (
              <div key={key} className="ad-score-row">
                <span>{label}</span>
                <span className="ad-score-bar"><i style={{ width: `${v ?? 0}%` }} className={v === null ? "na" : v >= 75 ? "hi" : v >= 45 ? "mid" : "lo"} /></span>
                <b>{v === null ? "–" : v}</b>
              </div>
            );
          })}
          <span className="ad-note">규모·사업성은 이번 대안들 중 상대 점수, 법규는 부적합 0이면 100(확인 필요마다 −8)</span>
        </div>
      )}
    </div>
  );
}

function Check({ c }: { c: Card }) {
  if (!c.check) return <p className="ad-note">{c.status === "checking" ? "검토 중입니다…" : "아직 검토하지 않았습니다 — 위의 '검토'를 누르세요."}</p>;
  return (
    <div>
      <div className="ad-checkrow"><span className="rv-badge err">부적합 {c.check.fail}</span><span className="rv-badge warn">확인 필요 {c.check.unclear}</span><span className="rv-badge ok">적합 {c.check.pass}</span></div>
      {c.check.fails.length > 0 && <p className="ad-note warn">부적합: {c.check.fails.join(", ")}</p>}
      {c.check.unclears.length > 0 && <p className="ad-note">확인 필요: {c.check.unclears.join(", ")}</p>}
      {c.note && <p className="ad-note">{c.note}</p>}
      <p className="ad-note">&lsquo;3D 검토 열기&rsquo;를 누르면 요소별 결과·근거 조문·보완요구서를 볼 수 있습니다.</p>
    </div>
  );
}
