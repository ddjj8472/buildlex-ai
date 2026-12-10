// MCP 자동설계 — 웹 자동설계와 같은 생성기(lib/design)를 이 컴퓨터에서 돌린다.
// 법규 한도는 서버(/api/design/limits), 검토는 서버 규칙(/api/bim/check). 어떤 개념(형태·건폐 사용률·층수)으로
// 만들지는 사용자의 AI가 concepts로 정할 수 있다 — 없으면 형태별 기본 대안.
import { DEFAULT_BRIEF, parseBriefRules } from "../lib/design/brief.ts";
import { designToDxf } from "../lib/design/dxf.ts";
import { DEFAULT_FEASIBILITY, feasibility, won } from "../lib/design/feasibility.ts";
import { generateCandidates, generateVariant, repairTweak, type Tweak } from "../lib/design/generate.ts";
import { area, ccw, outward } from "../lib/design/geom2d.ts";
import { designToIfc } from "../lib/design/ifc-write.ts";
import { designReport } from "../lib/design/report.ts";
import { FORM_LABEL, type DesignBrief, type DesignLimits, type DesignSite, type DesignUse, type DesignVariant, type Form, type GroundUse, type ParkingMode, type UnitType, type Vec2 } from "../lib/design/types.ts";

export const REPAIRABLE = new Set(["B-NORTH", "4A", "2A", "2B", "3B", "3D", "B-EGRESS-DIST", "B-EGRESS-COUNT"]);
const DIR: Record<string, Vec2> = { 남: [0, -1], 북: [0, 1], 동: [1, 0], 서: [-1, 0] };
const ACTION: Record<string, string> = { "B-NORTH": "정북 이격 +0.5m", "4A": "정북 이격 +0.5m", "2A": "건폐율 사용 −5%", "2B": "용적률 사용 −5%", "3B": "대지 안의 공지 +0.5m", "3D": "대지 안의 공지 +0.5m", "B-EGRESS-DIST": "바닥판 −10%", "B-EGRESS-COUNT": "바닥판 −10%" };

export type SiteArgs = { width?: number; depth?: number; polygon?: number[][]; road_sides?: string[]; road_width?: number; zone: string; region?: string; site_area?: number };

/** 대지: 직사각형(width×depth, +y가 북) 또는 다각형, 도로는 방위로. */
export function buildSite(a: SiteArgs): DesignSite {
  let poly: Vec2[];
  if (a.polygon && a.polygon.length >= 3) poly = ccw(a.polygon.map(p => [Number(p[0]), Number(p[1])] as Vec2));
  else {
    const w = Math.min(200, Math.max(6, a.width ?? 18)), d = Math.min(200, Math.max(6, a.depth ?? 20));
    poly = [[0, 0], [w, 0], [w, d], [0, d]];
  }
  const sides = (a.road_sides?.length ? a.road_sides : ["남"]).filter(s => DIR[s]);
  const width = a.road_width ?? 6;
  const roads: DesignSite["roads"] = [];
  poly.forEach((p, i) => {
    const q = poly[(i + 1) % poly.length];
    if (Math.hypot(q[0] - p[0], q[1] - p[1]) < 3) return;
    const n = outward(poly, i);
    if (sides.some(s => n[0] * DIR[s][0] + n[1] * DIR[s][1] > 0.7)) roads.push({ edge: i, width });
  });
  return { polygon: poly, area: a.site_area ?? Math.round(area(poly) * 100) / 100, zone: a.zone, region: a.region, regionLabel: a.region?.replace("/", " "), roads };
}

export type BriefArgs = { use?: DesignUse; requirements?: string; floors?: number; unit_area?: number; unit_types?: UnitType[]; units?: number; ground?: GroundUse; parking?: ParkingMode };

export function buildBrief(a: BriefArgs): DesignBrief {
  const base = { ...DEFAULT_BRIEF, use: a.use ?? DEFAULT_BRIEF.use };
  const b = a.requirements ? parseBriefRules(a.requirements, base) : base;
  return {
    ...b,
    floors: a.floors ?? b.floors, unitArea: a.unit_area ?? b.unitArea, unitTypes: a.unit_types?.length ? a.unit_types : b.unitTypes,
    units: a.units ?? b.units, ground: a.ground ?? b.ground, parking: a.parking ?? b.parking, text: a.requirements,
  };
}

export type Concept = { name: string; form: Form; bcr_scale?: number; floors_cap?: number; idea?: string };
export type Option = { id: string; name: string; idea?: string; form: Form; tweak: Tweak; brief: DesignBrief; variant: DesignVariant };

/** 개념(사용자 AI가 정함) 또는 형태별 기본 대안. */
export function makeOptions(site: DesignSite, l: DesignLimits, b: DesignBrief, concepts: Concept[] | undefined, count: number): { options: Option[]; failed: string[] } {
  const failed: string[] = [];
  if (concepts?.length) {
    const options: Option[] = [];
    concepts.slice(0, 6).forEach((c, i) => {
      const tweak: Tweak = { bcrScale: c.bcr_scale && c.bcr_scale < 0.995 ? Math.max(0.5, c.bcr_scale) : undefined, floorsCap: c.floors_cap, capReason: c.floors_cap ? `개념: ${c.name}` : undefined };
      const brief = { ...b, forms: [c.form] };
      const v = generateVariant(site, l, brief, c.form, tweak);
      if ("error" in v) { failed.push(`${c.name}(${FORM_LABEL[c.form]}): ${v.error}`); return; }
      options.push({ id: `c${i + 1}`, name: c.name, idea: c.idea, form: c.form, tweak, brief, variant: v });
    });
    return { options, failed };
  }
  const { candidates, failed: f } = generateCandidates(site, l, b);
  for (const x of f) failed.push(`${FORM_LABEL[x.form]}: ${x.error}`);
  return { options: candidates.slice(0, count).map(c => ({ id: c.id, name: c.variant.label, form: c.form, tweak: c.tweak, brief: b, variant: c.variant })), failed };
}

export type Round = { round: number; fail: number; unclear: number; fails: string[]; action?: string };

/** 검토 → 부적합이면 고쳐서 다시 생성(최대 3회). check는 IFC 텍스트를 받아 서버 판정을 돌려준다. */
export async function reviewOption(site: DesignSite, l: DesignLimits, o: Option, check: (ifc: string) => Promise<{ rules: { check_id: string; title: string; status: string }[] }>): Promise<{ option: Option; history: Round[]; last: { fail: number; unclear: number; pass: number; fails: string[]; unclears: string[] } }> {
  let tweak = o.tweak, v = o.variant;
  const history: Round[] = [];
  for (let round = 0; round < 3; round++) {
    const r = await check(designToIfc(site, o.brief, v, { name: `BuildLex-${o.name}` }));
    const fails = r.rules.filter(x => x.status === "FAIL"), unclears = r.rules.filter(x => x.status === "UNCLEAR");
    const ids = fails.map(x => x.check_id).filter(x => REPAIRABLE.has(x));
    const next = fails.length ? repairTweak(tweak, ids) : null;
    history.push({ round: round + 1, fail: fails.length, unclear: unclears.length, fails: fails.map(x => x.title), action: next && round < 2 ? [...new Set(ids.map(i => ACTION[i]))].join(", ") : undefined });
    const last = { fail: fails.length, unclear: unclears.length, pass: r.rules.filter(x => x.status === "PASS").length, fails: fails.map(x => x.title), unclears: unclears.map(x => x.title) };
    if (!next || round === 2) return { option: { ...o, tweak, variant: v }, history, last };
    const nv = generateVariant(site, l, o.brief, o.form, next);
    if ("error" in nv) return { option: { ...o, tweak, variant: v }, history, last };
    tweak = next; v = nv;
  }
  throw new Error("unreachable");
}

export const summarize = (o: Option) => {
  const m = o.variant.metrics, f = feasibility(o.variant, DEFAULT_FEASIBILITY);
  return {
    id: o.id, name: o.name, idea: o.idea, form: FORM_LABEL[o.form], bcr_use: Math.round((o.tweak.bcrScale ?? 1) * 100),
    floors: m.floorsAbove, height_m: m.height, gfa_m2: Math.round(m.gfa), far_pct: m.far, bcr_pct: m.bcr, units: m.units,
    parking: `${m.parkingProvided}/${m.parkingRequired}${m.parkingBasement ? ` (지하 ${m.parkingBasement})` : ""}`, elevator: m.elevator,
    profit_estimate: won(f.profit), limited_by: o.variant.limitedBy.slice(0, 4), warnings: o.variant.warnings.slice(0, 3),
  };
};

export const files = (site: DesignSite, l: DesignLimits, o: Option, check?: { fail: number; unclear: number; pass: number; fails: string[]; unclears: string[] }) => ({
  ifc: designToIfc(site, o.brief, o.variant, { name: `BuildLex-${o.name}` }),
  dxf: designToDxf(site, o.variant),
  report: designReport(site, l, o.variant, { check, price: DEFAULT_FEASIBILITY }),
});
