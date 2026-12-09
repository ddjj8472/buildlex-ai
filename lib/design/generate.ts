// 자동설계 생성 엔진 — 법규 가능 영역(envelope) 안에 매스·코어·세대·주차·조경을 배치한다.
// 좌표는 전부 결정론 코드로 계산한다(언어 모델은 요구사항 해석에만 쓴다).
//
//   1. 대지 안의 공지: 도로 쪽·인접 대지 쪽 변을 각각 안으로 민다(별표 2 + 조례). 오목한 대지도 정확(poly.ts).
//   2. 정북 일조(시행령 제86조①): 층 윗면 높이 H에서 정북으로 near(H≤10m) 또는 ratio×H 안에 경계가 없는 점만 남긴다.
//   3. 형태: 계단식 · 정형 · L자 · ㄷ자 · 모서리 깎기 · 탑상형. 위층은 그 높이의 정북 가능 영역으로 다시 자른다.
//   4. 건폐율·용적률·다세대 정의(주택 4개 층·660㎡)·주차·조경 안에서 층을 쌓고, 세대 타입 비율대로 나눈다.
//   5. 형태 × 건폐율 사용률로 후보를 여러 개 만들고 지표로 정렬한다(TestFit·플렉시티식 비교).
//
// [WIP] v2 초안 — DesignPanel(generateAll/STRATEGY_LABEL)·ifc-write.ts(엘리베이터·복도·타입)는 아직 이 API에 맞추지 않음.
import { add, area, ccw, contains, dot, exposedEdges, extent, type Frame, len, mul, outward, perp, rectIn, round, sub, toWorld, unit } from "./geom2d.ts";
import { differenceAll, insetEdgesExact, insetExact, intersect, intersectAll, largestRectAny, northErosion, offsetAll, outsideArea, overlapArea, unionAll } from "./poly.ts";
import { type Core, type DesignBrief, type DesignLimits, type DesignSite, type DesignVariant, type Floor, type FloorRow, type Form, FORM_LABEL, type Space, type UnitInfo, type UnitType, type Vec2 } from "./types.ts";

export const CORE = { width: 2.8, lift: 2.4, flight: 1.2, landing: 1.3, tread: 0.26, wall: 0.2, maxRiser: 0.17, liftDepth: 2.6 };
export const STALL = { width: 2.5, length: 5.0 };
const MIN_LIVE = 0.8; // 층 바닥판 최소 = 코어 + 평균 세대 공급면적의 80%
const MIN_UNIT = 0.55; // 한 조각에 세대를 둘 최소 면적(평균 공급면적 대비)
const CORRIDOR = 1.9; // 양옆 거실 복도 유효너비 1.8m 이상(피난·방화규칙 제15조의2, 공동주택·오피스텔) + 여유
export const BASEMENT = { depth: 3.5, ramp: 21, rampWidth: 3.5, aisle: 6, wall: 0.5 };
/** 직통계단 1개소로 둘 수 있는 층 거실 면적 한도(시행령 제34조②3·4호: 공동주택·오피스텔 300㎡, 3층 이상 그 밖의 용도 400㎡) — 여유를 둔 값. */
const ONE_STAIR = { unit: 290, other: 390 };

export type Tweak = { northMargin?: number; allMargin?: number; bcrScale?: number; farScale?: number; floorsCap?: number; capReason?: string; because?: string[] };

/** 전용률(공급면적 대비 전용면적) — 개략값(내부 가정). */
export const effOf = (b: DesignBrief) => (b.use === "오피스텔" ? 0.6 : 0.8);
export const typesOf = (b: DesignBrief): UnitType[] => {
  const t = (b.unitTypes || []).filter(x => x.area >= 15 && x.share > 0);
  if (!t.length) return [{ area: b.unitArea, share: 1 }];
  const s = t.reduce((a, x) => a + x.share, 0);
  return t.map(x => ({ area: x.area, share: x.share / s }));
};
const avgGross = (b: DesignBrief) => typesOf(b).reduce((a, x) => a + x.share * x.area, 0) / effOf(b);
const typeLabel = (a: number) => `${Math.round(a)}타입`;

/** Frame: u along the longest site edge, turned to run roughly east–west; v its left normal facing north. */
export function siteFrame(poly: Vec2[]): Frame {
  let best = 0, bi = 0;
  for (let i = 0; i < poly.length; i++) { const L = len(sub(poly[(i + 1) % poly.length], poly[i])); if (L > best) { best = L; bi = i; } }
  let u = unit(sub(poly[(bi + 1) % poly.length], poly[bi]));
  if (Math.abs(u[1]) > Math.abs(u[0])) u = perp(u);
  if (u[0] < 0) u = mul(u, -1);
  let v = perp(u);
  if (dot(v, [0, 1]) < 0) v = mul(v, -1);
  const o = poly.reduce<Vec2>((m, p) => [Math.min(m[0], p[0]), Math.min(m[1], p[1])], [Infinity, Infinity]);
  return { o, u, v };
}

/** 정북 이격거리 요구(높이 H의 부분). */
export function northRequired(l: DesignLimits, H: number): number {
  return H <= l.north.threshold + 1e-9 ? l.north.near : H * l.north.ratio;
}

/** 지상 buildable area after 대지 안의 공지 (exact for concave lots). */
export function groundArea(site: DesignSite, l: DesignLimits, extra = 0): Vec2[] {
  const p = ccw(site.polygon);
  const roads = new Set(site.roads.map(r => r.edge));
  return insetEdgesExact(p, p.map((_, i) => (roads.has(i) ? l.setback.road : l.setback.adjacent) + extra));
}

/** Part of `poly` whose points at height H keep the 정북 distance (plus margin) — exact for any lot. */
export function northClip(poly: Vec2[], site: DesignSite, l: DesignLimits, H: number, margin = 0): Vec2[] {
  if (!l.north.applies || site.northNotResidential || !poly.length) return poly;
  // 외벽은 바닥판 외곽선(벽 중심선)에서 0.1m 밖으로 나오므로, 정북 가능 영역을 사방으로 0.15m 더 줄여 쓴다
  // (ㄱ자 대지처럼 북쪽 경계가 계단진 곳에서 벽 두께만큼 넘어가지 않게).
  const env = northErosion(site.polygon, northRequired(l, H) + margin).flatMap(e => offsetAll(e, -0.15));
  let best: Vec2[] = [];
  for (const e of env) for (const piece of intersectAll(poly, e)) if (area(piece) > area(best)) best = piece;
  return best;
}

/** Shrink a polygon uniformly until its area ≤ target. */
function shrinkTo(poly: Vec2[], target: number): Vec2[] {
  if (area(poly) <= target) return poly;
  let lo = 0, hi = 30, best: Vec2[] = [];
  for (let k = 0; k < 30; k++) {
    const mid = (lo + hi) / 2;
    const q = insetExact(poly, mid);
    if (!q.length || area(q) <= target) { if (q.length) best = q; hi = mid; } else lo = mid;
  }
  return best;
}

/** Cut a plate from its north side (along v) until its area ≤ target. */
function trimNorth(poly: Vec2[], f: Frame, target: number): Vec2[] {
  if (area(poly) <= target) return poly;
  const e = extent(f, poly);
  let lo = e.v0, hi = e.v1, best: Vec2[] = [];
  for (let k = 0; k < 30; k++) {
    const mid = (lo + hi) / 2;
    const q = intersect(poly, rectIn(f, e.u0 - 1, e.v0 - 1, e.u1 + 1, mid));
    if (!q.length || area(q) <= target) { if (q.length) best = q; lo = mid; } else hi = mid;
  }
  return best;
}

// ── floors: heights, uses ───────────────────────────────────────────────────────────────────────────
const retailN = (b: DesignBrief) => Math.max(0, Math.min(5, b.retailUpper ?? 0));
export function floorUse(b: DesignBrief, k: number): Floor["use"] {
  if (b.use === "근린생활시설") return k === 0 && b.ground === "필로티주차" ? "필로티주차" : "근린생활시설";
  const unitUse = b.use === "오피스텔" ? "오피스텔" : "주택";
  if (k === 0) return b.ground === "주택" ? unitUse : b.ground;
  if (k <= retailN(b)) return "근린생활시설";
  return unitUse;
}
export function floorHeight(b: DesignBrief, k: number): number {
  const u = floorUse(b, k);
  if (k === 0 && u === "필로티주차") return 3.0;
  if (u === "근린생활시설" && b.use !== "근린생활시설") return 3.6;
  return b.storeyHeight;
}
const floorZ = (b: DesignBrief, k: number) => { let z = 0; for (let i = 0; i < k; i++) z += floorHeight(b, i); return z; };
const floorTop = (b: DesignBrief, k: number) => floorZ(b, k) + floorHeight(b, k);
const isUnitFloor = (b: DesignBrief, k: number) => { const u = floorUse(b, k); return u === "주택" || u === "오피스텔"; };

/** 계단실 깊이: 아래 계단참 + 가장 긴 경간 + 중간 계단참 + 북측 벽 (반 층씩 오르는 2경간 계단). */
export function coreDepth(b: DesignBrief): number {
  const H = Math.max(...Array.from({ length: 8 }, (_, k) => floorHeight(b, k)), b.parking === "지하" ? BASEMENT.depth : 0);
  const half = Math.ceil(H / CORE.maxRiser / 2);
  return round(CORE.landing + (half - 1) * CORE.tread + CORE.landing + CORE.wall, 2);
}
/** 승강기: 켜기/끄기, auto = 6층 이상(건축법 제64조 대상 규모 근처)이거나 오피스텔·근생 5층 이상. */
export function needsLift(b: DesignBrief, floors: number): boolean {
  if (b.elevator === "on") return true;
  if (b.elevator === "off") return false;
  return floors >= 6 || (b.use !== "다세대주택" && floors >= 5);
}
const coreWidth = (lift: boolean) => CORE.width + (lift ? CORE.lift : 0);

function caps(site: DesignSite, l: DesignLimits, b: DesignBrief, t: Tweak) {
  let maxFloors = 40;
  if (b.use === "다세대주택") {
    let extra = 0;
    for (let k = 0; k < 12; k++) if (!isUnitFloor(b, k)) extra++; else break;
    maxFloors = l.housing.maxFloors + extra;
  }
  const naturalCap = maxFloors;
  if (l.maxFloors) maxFloors = Math.min(maxFloors, l.maxFloors);
  if (b.floors) maxFloors = Math.min(maxFloors, b.floors);
  const capped = !!t.floorsCap && t.floorsCap < maxFloors;
  if (t.floorsCap) maxFloors = Math.min(maxFloors, t.floorsCap);
  const bcrArea = (l.bcr / 100) * site.area * 0.985 * (t.bcrScale ?? 1);
  const farArea = (l.far / 100) * site.area * 0.985 * (t.farScale ?? 1);
  const capLabel = capped ? t.capReason || "층수 조정" : b.floors && b.floors <= naturalCap ? "요청 층수" : l.maxFloors && l.maxFloors < naturalCap ? "최고 층수" : b.use === "다세대주택" ? "다세대 층수(주택 4개 층)" : "층수 상한";
  return { maxFloors, bcrArea, farArea, capLabel };
}

/** Footprint shape for a form, cut from the largest rectangle that fits the ground envelope, scaled by `sc`
 *  (kept on the rectangle's south edge, so the north clearance grows as it shrinks). */
function formShape(form: Form, base: Vec2[], f: Frame, sc = 1): Vec2[] | null {
  if (form === "step") return base;
  const r0 = largestRectAny(base, f.o, f.u, f.v);
  if (!r0) return null;
  const W = (r0.u1 - r0.u0) * sc, D = (r0.v1 - r0.v0) * sc, cu = (r0.u0 + r0.u1) / 2;
  const r = { u0: cu - W / 2, u1: cu + W / 2, v0: r0.v0, v1: r0.v0 + D };
  const R = rectIn(f, r.u0, r.v0, r.u1, r.v1);
  if (form === "box") return R;
  if (form === "L") {
    if (W < 13 || D < 11) return null;
    return differenceAll(R, rectIn(f, r.u1 - 0.42 * W, r.v0 - 1, r.u1 + 1, r.v0 + 0.45 * D))[0] || null;
  }
  if (form === "U") {
    if (W < 18 || D < 13) return null;
    return differenceAll(R, rectIn(f, r.u0 + 0.34 * W, r.v0 - 1, r.u1 - 0.34 * W, r.v0 + 0.42 * D))[0] || null;
  }
  if (form === "chamfer") {
    const c = Math.min(4.5, 0.28 * Math.min(W, D));
    if (c < 1.5) return null;
    const p = (u: number, v: number) => toWorld(f, [u, v]);
    return differenceAll(R, [p(r.u0 - 1, r.v0 - 1), p(r.u0 + c, r.v0 - 1), p(r.u0 - 1, r.v0 + c + 1)], [p(r.u1 - c, r.v0 - 1), p(r.u1 + 1, r.v0 - 1), p(r.u1 + 1, r.v0 + c + 1)])[0] || null;
  }
  if (form === "tower") {
    const k = 0.8, cv = (r.v0 + r.v1) / 2;
    if (W * k < 9 || D * k < 9) return null;
    return rectIn(f, cu - (W * k) / 2, cv - (D * k) / 2, cu + (W * k) / 2, cv + (D * k) / 2);
  }
  return null;
}

type Plan = { plates: Vec2[][]; limitedBy: Set<string> };

/** Floor plates. plates[0] = 1층 바닥판(=건축면적); 위층은 아래층 안에 들어간다. */
function plan(site: DesignSite, l: DesignLimits, b: DesignBrief, f: Frame, form: Form, t: Tweak, lift: boolean): Plan {
  const limitedBy = new Set<string>(t.because || []);
  const nm = (t.northMargin ?? 0) + 0.05;
  const g0 = groundArea(site, l, t.allMargin ?? 0);
  if (!g0.length) return { plates: [], limitedBy: new Set(["대지 안의 공지를 띄우면 지을 땅이 남지 않음"]) };
  const { maxFloors, bcrArea, farArea, capLabel } = caps(site, l, b, t);
  const housingMaxArea = b.use === "다세대주택" ? l.housing.maxArea * 0.99 : Infinity;
  const isHousing = (k: number) => b.use === "다세대주택" && floorUse(b, k) === "주택";
  const coreArea = coreWidth(lift) * coreDepth(b);
  const minPlate = coreArea + (b.use === "근린생활시설" ? 30 : avgGross(b) * MIN_LIVE);
  const farOf = (k: number, plate: Vec2[]) => (k === 0 && floorUse(b, 0) === "필로티주차" ? coreArea : area(plate));
  const tooHigh = (k: number) => !!l.maxHeight && floorTop(b, k) > l.maxHeight;
  // 계단 1개소 한도: 피난층(1층) 위 층의 거실 합계가 300㎡(공동주택·오피스텔)·400㎡(3층 이상 그 밖의 용도)를 넘지 않게.
  const stairCap = (k: number) => (k === 0 ? Infinity : isUnitFloor(b, k) ? ONE_STAIR.unit + coreArea + (b.use === "오피스텔" ? 25 : 0) : k >= 2 && floorUse(b, k) === "근린생활시설" ? ONE_STAIR.other + coreArea : Infinity);

  if (form === "box") {
    let best: { n: number; rect: Vec2[]; total: number } | null = null;
    for (let n = 1; n <= maxFloors; n++) {
      if (tooHigh(n - 1)) { limitedBy.add("최고 높이"); break; }
      const env = northClip(g0, site, l, floorTop(b, n - 1), nm);
      const r = largestRectAny(env, f.o, f.u, f.v);
      if (!r) break;
      let rect = rectIn(f, r.u0, r.v0, r.u1, r.v1);
      const cap = Math.min(bcrArea, ...Array.from({ length: n }, (_, k) => stairCap(k)));
      if (area(rect) > cap) { const cut = (r.u1 - r.u0) * (cap / area(rect)); const mid = (r.u0 + r.u1) / 2; rect = rectIn(f, mid - cut / 2, r.v0, mid + cut / 2, r.v1); if (cap < bcrArea) limitedBy.add("직통계단 1개소 면적"); }
      if (area(rect) < minPlate) break;
      const housingFloors = Array.from({ length: n }, (_, k) => k).filter(isHousing).length;
      if (housingFloors * area(rect) > housingMaxArea) { limitedBy.add("다세대 바닥면적 660㎡"); break; }
      const total = Array.from({ length: n }, (_, k) => farOf(k, rect)).reduce((a, x) => a + x, 0);
      if (total > farArea) { limitedBy.add("용적률"); break; }
      if (!best || total > best.total + 1) best = { n, rect, total };
    }
    if (!best) return { plates: [], limitedBy: new Set(["정형 사각형이 들어갈 자리가 없음"]) };
    if (best.n === maxFloors) limitedBy.add(capLabel); else if (!limitedBy.size) limitedBy.add("정북 일조 사선");
    return { plates: Array.from({ length: best.n }, () => best!.rect), limitedBy };
  }

  const base = northClip(g0, site, l, floorTop(b, 0), nm);
  const shapeAt = (sc: number) => { const g = formShape(form, base, f, sc); return g && g.length ? (form === "step" ? g : intersect(g, base)) : null; };
  let ground = shapeAt(1);
  if (!ground || !ground.length) return { plates: [], limitedBy: new Set([`이 대지에는 ${FORM_LABEL[form]}이 들어가지 않음`]) };
  if (area(ground) > bcrArea) {
    limitedBy.add("건폐율");
    if (form === "step") ground = shrinkTo(ground, bcrArea);
    else {
      // 형태 비율을 지키며 줄인다(안쪽으로 깎으면 ㄷ자 팔이 가늘어진다).
      let lo = 0.4, hi = 1, best: Vec2[] | null = null;
      for (let i = 0; i < 18; i++) { const mid = (lo + hi) / 2; const g = shapeAt(mid); if (g && area(g) <= bcrArea) { best = g; lo = mid; } else hi = mid; }
      if (!best) return { plates: [], limitedBy: new Set([`건폐율 안에서 ${FORM_LABEL[form]}이 성립하지 않음`]) };
      ground = best;
    }
  }
  if (area(ground) < minPlate) return { plates: [], limitedBy: new Set(["건축 가능 면적이 코어+1세대보다 작음"]) };
  const plates: Vec2[][] = [ground];
  let far = farOf(0, ground), housing = isHousing(0) ? area(ground) : 0;
  for (let k = 1; k < maxFloors; k++) {
    if (tooHigh(k)) { limitedBy.add("최고 높이"); break; }
    let p = northClip(plates[k - 1], site, l, floorTop(b, k), nm);
    if (p.length && area(p) < area(plates[k - 1]) - 0.5) limitedBy.add("정북 일조 사선");
    if (!p.length || area(p) < minPlate) { limitedBy.add("정북 일조 사선"); break; }
    if (far + area(p) > farArea) { p = trimNorth(p, f, farArea - far); limitedBy.add("용적률"); if (!p.length || area(p) < minPlate) break; }
    if (area(p) > stairCap(k)) { p = trimNorth(p, f, stairCap(k)); limitedBy.add("직통계단 1개소 면적"); if (!p.length || area(p) < minPlate) break; }
    if (isHousing(k) && housing + area(p) > housingMaxArea) { p = trimNorth(p, f, housingMaxArea - housing); limitedBy.add("다세대 바닥면적 660㎡"); if (!p.length || area(p) < minPlate) break; }
    plates.push(p);
    far += area(p);
    if (isHousing(k)) housing += area(p);
    if (k === maxFloors - 1) limitedBy.add(capLabel);
  }
  return { plates, limitedBy };
}

/** Width of the rectangle with the same area and perimeter (how the reviewer measures a corridor). */
function rectWidth(p: Vec2[]): number {
  const A = area(p);
  let P = 0;
  for (let i = 0; i < p.length; i++) P += len(sub(p[(i + 1) % p.length], p[i]));
  return (P - Math.sqrt(Math.max(0, P * P - 16 * A))) / 4;
}

/** Point just in front (south) of the stair opening. */
const hallPoint = (f: Frame, u: number, v: number): Vec2 => toWorld(f, [u + CORE.width / 2, v - 0.6]);

/**
 * Walkable from the stair? Every floor minus the core, eroded by 0.45 m (a 0.9 m passage between walls):
 * the piece that holds the stair front must hold nearly all of it, or some rooms are cut off.
 */
function walkable(floors: Vec2[][], core: Vec2[], hall: Vec2): boolean {
  for (const fl of floors) {
    const free = differenceAll(fl, core);
    const er = free.flatMap(p => offsetAll(p, -0.45));
    const total = er.reduce((a, p) => a + area(p), 0);
    const main = er.find(p => contains(p, hall));
    if (!main || area(main) < total * 0.93) return false;
  }
  return true;
}

/** Core rectangle inside a region: as far north as it fits, centred along u, reachable from every floor. */
function placeCore(region: Vec2[], f: Frame, W: number, D: number, lift: boolean, floors: Vec2[][] = []): Core | null {
  const e = extent(f, region);
  const uc = (e.u0 + e.u1) / 2;
  let fallback: Core | null = null, tries = 0;
  for (let v = e.v1 - D; v >= e.v0 - 1e-6; v -= 0.25) {
    for (let du = 0; du <= (e.u1 - e.u0) / 2; du += 0.5) {
      for (const s of du ? [1, -1] : [1]) {
        const u = uc - W / 2 + s * du;
        const rect = rectIn(f, u, v, u + W, v + D);
        // 계단실 앞(남쪽)에 1.2m 이상 홀이 있어야 세대에서 계단으로 걸어 들어온다.
        if (outsideArea(rect, region) >= 0.02 || outsideArea(rectIn(f, u, v - 1.2, u + CORE.width, v), region) >= 0.02) continue;
        const core: Core = { rect, origin: toWorld(f, [u, v]), u: f.u, v: f.v, width: W, depth: D, lift: lift ? CORE.lift : 0 };
        if (!floors.length) return core;
        fallback ??= core;
        if (tries++ > 24) return fallback; // 걸어서 닿는 자리를 못 찾으면 첫 자리(닿지 않는 조각은 공용으로 바뀐다)
        if (walkable(floors, rect, hallPoint(f, u, v))) return core;
      }
    }
  }
  return fallback;
}

/** Hands out unit types so the overall mix follows the requested shares. */
class Mix {
  count: number[];
  types: UnitType[];
  constructor(types: UnitType[]) { this.types = types; this.count = types.map(() => 0); }
  take(): number {
    const total = this.count.reduce((a, x) => a + x, 0) + 1;
    let best = 0, gap = -Infinity;
    this.types.forEach((t, i) => { const g = t.share * total - this.count[i]; if (g > gap + 1e-9) { gap = g; best = i; } });
    this.count[best]++;
    return best;
  }
}

/** Spaces of one floor: 계단실·승강기·홀 in the core strip; units/shops (and a corridor if needed) on both sides. */
function layoutFloor(plate: Vec2[], core: Core, f: Frame, b: DesignBrief, level: number, use: Floor["use"], mix: Mix): Space[] {
  const ou = dot(sub(core.origin, f.o), f.u), ov = dot(sub(core.origin, f.o), f.v);
  const cu0 = ou, cu1 = ou + core.width, cv0 = ov, cv1 = ov + core.depth;
  const e = extent(f, plate);
  const box = (u0: number, u1: number, v0 = e.v0 - 1, v1 = e.v1 + 1) => rectIn(f, u0, v0, u1, v1);
  const spaces: Space[] = [];
  const add_ = (name: string, use_: Space["use"], ps: Vec2[][], extra: Partial<Space> = {}) => ps.filter(p => area(p) > 0.3).forEach((p, i) => spaces.push({ name: ps.length > 1 ? `${name}-${i + 1}` : name, use: use_, outline: p, ...extra }));
  add_(`${level}F-계단실`, "계단실", intersectAll(plate, box(cu0, cu0 + CORE.width, cv0, cv1)));
  if (core.lift) {
    add_(`${level}F-승강기`, "승강기", intersectAll(plate, box(cu0 + CORE.width, cu1, cv1 - CORE.liftDepth, cv1)));
    add_(`${level}F-승강기홀`, "홀", intersectAll(plate, box(cu0 + CORE.width, cu1, cv0, cv1 - CORE.liftDepth)));
  }
  const eff = effOf(b), types = mix.types, gAvg = avgGross(b);
  const W = e.u1 - e.u0, Dp = e.v1 - e.v0;
  const isUnits = use === "주택" || use === "오피스텔";
  const smallUnits = b.use === "오피스텔" || gAvg < 50;
  // Layout: 넓은 판(동서로 긴) + 작은 세대 → 코어 앞 동서 복도(중복도), 그 밖 → 코어에서 남쪽으로 내려가는 복도(척추)와 좌우 날개.
  const ewCorridor = isUnits && smallUnits && W > Dp * 1.1 && W >= 16 && area(plate) >= W * Dp * 0.95;
  /** 복도 조각이 1.8m보다 가늘어지는 곳(오목한 판에 걸린 부분)은 떼어 홀로 둔다 — 복도는 어디서나 1.8m 이상. */
  const addCorridor = (name: string, ps: Vec2[][]) => {
    for (const c of ps) {
      if (rectWidth(c) >= CORRIDOR - 0.05) { add_(name, "복도", [c]); continue; }
      const opened = offsetAll(c, -0.94).flatMap(p => offsetAll(p, 0.94)).map(p => intersect(p, c)).filter(p => p.length >= 3 && area(p) > 1);
      add_(name, "복도", opened);
      add_(`${level}F-홀`, "홀", opened.length ? differenceAll(c, ...opened) : [c]);
    }
  };
  const rows: { piece: Vec2[]; axis: "u" | "v" }[] = [];
  const north = box(cu0, cu1, cv1, e.v1 + 1);
  if (use === "필로티주차" || use === "지하주차") {
    add_(`${level}F-홀`, "홀", intersectAll(plate, box(cu0, cu1, e.v0 - 1, cv0)));
    add_(`${level}F-홀(북)`, "홀", intersectAll(plate, north));
    return spaces;
  }
  if (ewCorridor) {
    addCorridor(`${level}F-복도`, intersectAll(plate, box(e.u0 - 1, e.u1 + 1, cv0 - CORRIDOR, cv0)));
    add_(`${level}F-홀(북)`, "홀", intersectAll(plate, north));
    for (const p of [...intersectAll(plate, box(e.u0 - 1, cu0, cv0, e.v1 + 1)), ...intersectAll(plate, box(cu1, e.u1 + 1, cv0, e.v1 + 1)), ...intersectAll(plate, box(e.u0 - 1, e.u1 + 1, e.v0 - 1, cv0 - CORRIDOR))]) rows.push({ piece: p, axis: "u" });
  } else {
    // 척추: 계단 앞에서 남쪽 끝까지 복도(1층·세대가 많은 날개) 또는 1.5m 홀만 두고 나머지는 양쪽 날개에 나눠 준다.
    const sMid = cu0 + CORE.width / 2, s0 = sMid - CORRIDOR / 2, s1 = sMid + CORRIDOR / 2;
    const wingW = Math.max(cu0 - e.u0, e.u1 - cu1);
    const perWing = isUnits ? (Math.max(cu0 - e.u0, 0) * Dp) / gAvg : 1;
    const fullSpine = level === 1 || (isUnits && (smallUnits || perWing >= 1.6) && wingW > 0);
    const front = cv0 - 1.5;
    add_(`${level}F-홀`, "홀", intersectAll(plate, box(cu0, cu1, front, cv0)));
    if (fullSpine) { if (isUnits) addCorridor(`${level}F-복도`, intersectAll(plate, box(s0, s1, e.v0 - 1, front))); else add_(`${level}F-홀`, "홀", intersectAll(plate, box(s0, s1, e.v0 - 1, front))); }
    const westExtra = [box(cu0, fullSpine ? s0 : sMid, e.v0 - 1, front)];
    const eastExtra = [box(fullSpine ? s1 : sMid, cu1, e.v0 - 1, front)];
    const northSmall = overlapArea(plate, north) < 6;
    if (northSmall) add_(`${level}F-홀(북)`, "홀", intersectAll(plate, north));
    const westZone = unionAll(box(e.u0 - 1, cu0), ...westExtra, ...(northSmall ? [] : [box(cu0, sMid, cv1, e.v1 + 1)]));
    const eastZone = unionAll(box(cu1, e.u1 + 1), ...eastExtra, ...(northSmall ? [] : [box(sMid, cu1, cv1, e.v1 + 1)]));
    // 날개가 넓으면(세대 깊이의 1.6배 초과) 척추에서 동서 복도를 빗살처럼 내서 복도 양쪽에 세대를 둔다(편복도·중복도 조합).
    const du = smallUnits ? 7.5 : 9.5;
    for (const z of [...westZone, ...eastZone]) for (const p of intersectAll(plate, z)) {
      const pe = extent(f, p);
      const wide = pe.u1 - pe.u0 > du * 1.6 && pe.v1 - pe.v0 >= 2 * du + CORRIDOR - 1;
      if (!isUnits || !wide) { rows.push({ piece: p, axis: pe.v1 - pe.v0 >= (pe.u1 - pe.u0) * 0.9 ? "v" : "u" }); continue; }
      const ys: number[] = [];
      for (let y = Math.min(front, pe.v1 - du); y - CORRIDOR - du * 0.6 > pe.v0; y -= CORRIDOR + 2 * du) ys.push(y);
      let top = pe.v1 + 1;
      for (const y of ys) {
        addCorridor(`${level}F-복도`, intersectAll(p, box(pe.u0 - 1, pe.u1 + 1, y - CORRIDOR, y)));
        for (const q of intersectAll(p, box(pe.u0 - 1, pe.u1 + 1, y, top))) rows.push({ piece: q, axis: "u" });
        top = y - CORRIDOR;
      }
      for (const q of intersectAll(p, box(pe.u0 - 1, pe.u1 + 1, pe.v0 - 1, top))) rows.push({ piece: q, axis: "u" });
    }
  }
  if (use === "근린생활시설") {
    rows.filter(r => area(r.piece) > 4).forEach((r, i) => spaces.push({ name: `${level}${String(i + 1).padStart(2, "0")}`, use: "거실", outline: r.piece, unit: `상가${i + 1}`, type: "근린생활시설", exclusive: round(area(r.piece) * 0.85, 2) }));
    return spaces;
  }
  let no = 1;
  const outer = ccw(plate);
  const coreZone = rectIn(f, cu0 - 0.6, cv0 - 0.6, cu1 + 0.6, cv1 + 0.6);
  /** Length of a piece's boundary on the building's outer wall (away from the core) — where its windows can go. */
  const facade = (piece: Vec2[]) => {
    let L = 0;
    for (let i = 0; i < piece.length; i++) {
      const a = piece[i], c = piece[(i + 1) % piece.length];
      const m: Vec2 = [(a[0] + c[0]) / 2, (a[1] + c[1]) / 2];
      if (contains(coreZone, m)) continue;
      if (outer.some((p, j) => segDist(m, p, outer[(j + 1) % outer.length]) < 0.05)) L += len(sub(c, a)) - 0.6;
    }
    return L;
  };
  // 채광창(시행령 제51조, 거실 바닥면적의 1/10)을 낼 외벽이 모자라면 옆 세대와 합친다(창 높이 2.1m, 여유 25%).
  // 계단에서 걸어 닿는 부분(0.9m 통로) — 닿지 않는 조각은 세대로 쓰지 않는다.
  const walkMain = (() => { const er = differenceAll(plate, core.rect).flatMap(p => offsetAll(p, -0.45)); const h = toWorld(f, [cu0 + CORE.width / 2, cv0 - 0.6]); return er.find(p => contains(p, h)) || null; })();
  const reach = (piece: Vec2[]) => !walkMain || offsetAll(piece, -0.45).some(p => overlapArea(p, walkMain) > 0.5);
  const glazeOk = (piece: Vec2[]) => facade(piece) * 0.8 * 2.1 >= area(piece) * 0.1 * 1.25 + 0.5;
  for (const { piece: row, axis } of rows.filter(r => area(r.piece) > 1)) {
    const A = area(row);
    const minG = Math.min(...types.map(t => t.area / eff));
    if (A < minG * MIN_UNIT) { add_(`${level}F-공용`, "홀", [row]); continue; }
    const n = Math.max(1, Math.round(A / gAvg));
    const picks = Array.from({ length: n }, () => mix.take());
    const weights = picks.map(i => types[i].area);
    const sumW = weights.reduce((a, x) => a + x, 0);
    const re = extent(f, row);
    const [lo, hi] = axis === "u" ? [re.u0, re.u1] : [re.v0, re.v1];
    let t = lo;
    const parts: { piece: Vec2[]; ti: number }[] = [];
    picks.forEach((ti, j) => {
      const w = (hi - lo) * (weights[j] / sumW);
      const a0 = j === 0 ? lo - 1 : t, a1 = j === n - 1 ? hi + 1 : t + w;
      const piece = intersectAll(row, axis === "u" ? box(a0, a1) : box(re.u0 - 1, re.u1 + 1, a0, a1))[0];
      t += w;
      if (piece && area(piece) >= 3) parts.push({ piece, ti });
    });
    for (let j = 0; j < parts.length; j++) {
      if (parts.length < 2 || glazeOk(parts[j].piece)) continue;
      const k = j > 0 ? j - 1 : j + 1;
      const merged = unionAll(parts[k].piece, parts[j].piece)[0];
      if (!merged) continue;
      const keep = types[parts[k].ti].area >= types[parts[j].ti].area ? parts[k].ti : parts[j].ti;
      parts[Math.min(j, k)] = { piece: merged, ti: keep };
      parts.splice(Math.max(j, k), 1);
      j = -1;
    }
    for (const { piece, ti } of parts) {
      if (!reach(piece)) { add_(`${level}F-공용`, "홀", [piece]); continue; }
      const num = `${level}${String(no).padStart(2, "0")}`;
      no++;
      // 라벨은 실제 크기로: 요청 타입과 ±12% 안이면 그 타입, 아니면 실제 전용면적.
      const ex = area(piece) * eff;
      const near = types.reduce((a, t) => (Math.abs(t.area - ex) < Math.abs(a.area - ex) ? t : a), types[ti]);
      spaces.push({ name: num, use: "거실", outline: piece, unit: num, type: typeLabel(Math.abs(near.area - ex) / near.area <= 0.12 ? near.area : ex), exclusive: round(ex, 2) });
    }
  }
  return spaces;
}

/** Parking stalls perpendicular to road edges (도로를 차로로 쓰는 소규모 주차장). */
function placeStalls(site: DesignSite, core: Core, enclosed: Vec2[], pilotis: boolean, max: number): Vec2[][] {
  const p = ccw(site.polygon);
  const out: Vec2[][] = [];
  const coreBox = rectInflate(core.rect, 0.3);
  const roads = [...site.roads].sort((a, c) => len(sub(p[(c.edge + 1) % p.length], p[c.edge])) - len(sub(p[(a.edge + 1) % p.length], p[a.edge])));
  for (const r of roads) {
    const a = p[r.edge], c = p[(r.edge + 1) % p.length];
    const t = unit(sub(c, a)), m = mul(outward(p, r.edge), -1);
    const L = len(sub(c, a));
    for (let s = 0.5; s + STALL.width <= L - 0.5 + 1e-6 && out.length < max; s += STALL.width) {
      const q0 = add(a, mul(t, s)), q1 = add(a, mul(t, s + STALL.width));
      const stall: Vec2[] = ccw([q0, q1, add(q1, mul(m, STALL.length)), add(q0, mul(m, STALL.length))]);
      if (outsideArea(stall, p) > 0.02) continue;
      if (overlapArea(stall, coreBox) > 0.01) continue;
      if (!pilotis && overlapArea(stall, enclosed) > 0.01) continue;
      if (out.some(o => overlapArea(stall, o) > 0.05)) continue;
      out.push(stall);
    }
  }
  return out;
}
function rectInflate(r: Vec2[], d: number): Vec2[] {
  const c: Vec2 = [r.reduce((a, p) => a + p[0], 0) / r.length, r.reduce((a, p) => a + p[1], 0) / r.length];
  return r.map(p => { const v = sub(p, c); const l = len(v) || 1; return add(p, mul(v, d * Math.SQRT2 / l)); });
}

/** Landscape cells: open ground away from the road, not under the building or a stall. */
function placeLandscape(site: DesignSite, footprint: Vec2[], stalls: Vec2[][], need: number): Vec2[][] {
  if (need <= 0) return [];
  const p = ccw(site.polygon);
  const roads = site.roads.map(r => [p[r.edge], p[(r.edge + 1) % p.length]] as [Vec2, Vec2]);
  const cell = 0.5;
  const xs = p.map(q => q[0]), ys = p.map(q => q[1]);
  const x0 = Math.min(...xs), x1 = Math.max(...xs), y0 = Math.min(...ys), y1 = Math.max(...ys);
  const nx = Math.ceil((x1 - x0) / cell), ny = Math.ceil((y1 - y0) / cell);
  const fpBig = offsetAll(footprint, 0.3)[0] || footprint;
  const stallBig = stalls.map(s => rectInflate(s, 0.6));
  const blocked = (q: Vec2) => contains(fpBig, q) || stallBig.some(s => contains(s, q));
  const cand: { i: number; j: number; d: number }[] = [];
  for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
    const c: Vec2[] = [[x0 + i * cell, y0 + j * cell], [x0 + (i + 1) * cell, y0 + j * cell], [x0 + (i + 1) * cell, y0 + (j + 1) * cell], [x0 + i * cell, y0 + (j + 1) * cell]];
    const mid: Vec2 = [x0 + (i + 0.5) * cell, y0 + (j + 0.5) * cell];
    if (!c.every(q => contains(p, q, 0.05))) continue;
    if (blocked(mid) || c.some(blocked)) continue;
    const d = roads.length ? Math.min(...roads.map(([a, b]) => segDist(mid, a, b))) : 0;
    if (d < 1.5) continue; // 보행 진입로
    cand.push({ i, j, d });
  }
  cand.sort((a, b) => b.d - a.d);
  const take = new Set<string>();
  let got = 0;
  for (const c of cand) { if (got >= need * 1.1) break; take.add(`${c.i},${c.j}`); got += cell * cell; }
  const rects: Vec2[][] = [];
  for (let j = 0; j < ny; j++) {
    let start = -1;
    for (let i = 0; i <= nx; i++) {
      const on = take.has(`${i},${j}`);
      if (on && start < 0) start = i;
      if (!on && start >= 0) { rects.push([[x0 + start * cell, y0 + j * cell], [x0 + i * cell, y0 + j * cell], [x0 + i * cell, y0 + (j + 1) * cell], [x0 + start * cell, y0 + (j + 1) * cell]]); start = -1; }
    }
  }
  return rects;
}
function segDist(p: Vec2, a: Vec2, b: Vec2) {
  const ab = sub(b, a), t = Math.max(0, Math.min(1, dot(sub(p, a), ab) / Math.max(1e-9, dot(ab, ab))));
  return len(sub(p, add(a, mul(ab, t))));
}

/** 지하 자주식 주차장(개략): 가장 긴 도로 변에 맞춘 직사각형 — 도로 쪽 직선 램프(경사 약 17%) + 차로 6m 양쪽 직각 주차. */
export function planBasement(site: DesignSite, core: Core): NonNullable<DesignVariant["basement"]> | null {
  if (!site.roads.length) return null;
  const sp = ccw(site.polygon);
  const r = [...site.roads].sort((x, y) => len(sub(sp[(y.edge + 1) % sp.length], sp[y.edge])) - len(sub(sp[(x.edge + 1) % sp.length], sp[x.edge])))[0];
  const a = sp[r.edge], b = sp[(r.edge + 1) % sp.length];
  const u = unit(sub(b, a)), v = mul(outward(sp, r.edge), -1);
  const region = insetExact(sp, BASEMENT.wall);
  if (!region.length) return null;
  const R = largestRectAny(region, a, u, v);
  const need = 5 + BASEMENT.aisle + 5;
  if (!R || R.u1 - R.u0 < BASEMENT.ramp + 5.5 || R.v1 - R.v0 < need) return null;
  const at = (uu: number, vv: number): Vec2 => add(a, add(mul(u, uu), mul(v, vv)));
  const rect = (u0: number, v0: number, u1: number, v1: number): Vec2[] => ccw([at(u0, v0), at(u1, v0), at(u1, v1), at(u0, v1)]);
  const { u0, u1, v0 } = R;
  const outline = rect(u0, v0, u1, R.v1);
  if (outsideArea(core.rect, outline) > 0.05) return null;
  if (overlapArea(rect(u0, v0 + 5, u1, v0 + 5 + BASEMENT.aisle), core.rect) > 0.3) return null; // 차로가 코어에 막힘
  const ramp = rect(u0, v0, u0 + BASEMENT.ramp, v0 + BASEMENT.rampWidth);
  const coreBig = rectInflate(core.rect, 0.4);
  const stalls: Vec2[][] = [];
  const row = (from: number, vv: number) => { for (let x = from; x + STALL.width <= u1 + 1e-6; x += STALL.width) { const st = rect(x, vv, x + STALL.width, vv + STALL.length); if (overlapArea(st, coreBig) < 0.01) stalls.push(st); } };
  row(u0 + BASEMENT.ramp + 0.5, v0);
  row(u0, v0 + 5 + BASEMENT.aisle);
  if (stalls.length < 4) return null;
  return { outline, stalls, ramp, depth: BASEMENT.depth };
}

/** 조경 비율: 조례의 연면적 구간표가 있으면 그 연면적에 맞는 값. */
export function landscapePercent(l: DesignLimits, gfa: number): number {
  const t = l.landscape.tiers;
  if (!t?.length) return l.landscape.percent;
  let p = t[0].percent;
  for (const x of t) if (gfa + 1e-6 >= x.gfa) p = x.percent;
  return p;
}

export function parkingRequired(l: DesignLimits, units: { exclusive: number }[], retailArea: number): number {
  const sum = units.reduce((a, u) => a + u.exclusive, 0);
  const small = units.filter(u => u.exclusive <= 85).reduce((a, u) => a + u.exclusive, 0);
  const byArea = small / l.parking.per + (sum - small) / l.parking.perLarge;
  const perUnit = units.reduce((a, u) => a + (u.exclusive <= 60 ? l.parking.minPerSmallUnit : l.parking.minPerUnit), 0);
  const housing = units.length ? Math.ceil(Math.max(byArea, perUnit) - 1e-9) : 0;
  const retail = retailArea > 0 ? Math.ceil(retailArea / l.parking.retailPer - 1e-9) : 0;
  return housing + retail;
}

type Built = { error: string; limitedBy: string[] } | { ok: true; variant: DesignVariant } | { ok: false; next: Tweak[]; partial?: DesignVariant };
const because = (t: Tweak, r: string): string[] => [...new Set([...(t.because || []), r])];

/** One build for a tweak: feasible, or the stricter tweaks worth trying next. */
function buildOnce(site: DesignSite, l: DesignLimits, b: DesignBrief, f: Frame, form: Form, tweak: Tweak): Built {
  let lift = b.elevator === "on";
  let pl = plan(site, l, b, f, form, tweak, lift);
  if (!lift && pl.plates.length && needsLift(b, pl.plates.length)) { lift = true; pl = plan(site, l, b, f, form, tweak, true); }
  const { plates, limitedBy } = pl;
  if (!plates.length) return { error: [...limitedBy][0] || "배치할 수 없습니다.", limitedBy: [...limitedBy] };

  // 1층이 필로티가 아니면 가장 긴 도로 변을 따라 주차 띠(깊이 5m + 0.5m)를 비우고 위층은 그 위로 둔다(부분 필로티).
  let groundOutline = plates[0];
  const W = coreWidth(lift), D = coreDepth(b);
  if (floorUse(b, 0) !== "필로티주차" && site.roads.length && (b.parking ?? "지상") === "지상") {
    const sp = ccw(site.polygon);
    const r = [...site.roads].sort((x, y) => len(sub(sp[(y.edge + 1) % sp.length], sp[y.edge])) - len(sub(sp[(x.edge + 1) % sp.length], sp[x.edge])))[0];
    const n = outward(sp, r.edge);
    const cutBand = differenceAll(plates[0], bandAlong(sp[r.edge], sp[(r.edge + 1) % sp.length], n, STALL.length + 0.5))[0];
    if (cutBand && area(cutBand) >= W * D + 20) groundOutline = cutBand;
  }
  const coreRegion = groundOutline === plates[0] ? plates[plates.length - 1] : intersect(plates[plates.length - 1], groundOutline);
  const check = [...new Map(plates.map((p, k) => [Math.round(area(k === 0 ? groundOutline : p) * 10), k === 0 ? groundOutline : p])).values()];
  let core = coreRegion.length ? placeCore(coreRegion, f, W, D, lift, check) : null;
  if (!core && groundOutline !== plates[0]) {
    // 얕은 대지: 코어를 도로 쪽 필로티 주차 띠에 두고(공동현관이 필로티에 면함), 1층 실내에 붙인다.
    const c2 = placeCore(plates[plates.length - 1], f, W, D, lift, plates.slice(1));
    const joined = c2 ? unionAll(groundOutline, c2.rect) : [];
    if (c2 && joined.length === 1) { core = c2; groundOutline = joined[0]; }
  }
  if (!core) {
    if (plates.length === 1) return { error: "코어(계단실)가 들어갈 자리가 없습니다.", limitedBy: [...limitedBy] };
    return { ok: false, next: [{ ...tweak, floorsCap: plates.length - 1, capReason: "코어 자리" }] };
  }
  const mix = new Mix(typesOf(b));
  const floors: Floor[] = plates.map((plate, k) => {
    const use = floorUse(b, k);
    const outline = k === 0 ? groundOutline : plate;
    const fl: Floor = { level: k + 1, z: floorZ(b, k), height: floorHeight(b, k), outline, plate, use, spaces: [], terraceEdges: [] };
    fl.spaces = layoutFloor(outline, core, f, b, k + 1, use, mix);
    return fl;
  });
  for (let k = 1; k < floors.length; k++) floors[k].terraceEdges = exposedEdges(floors[k - 1].plate, floors[k].outline);
  const roofZ = floors[floors.length - 1].z + floors[floors.length - 1].height;

  const units: UnitInfo[] = floors.flatMap(fl => (fl.use === "주택" || fl.use === "오피스텔" ? fl.spaces.filter(s => s.use === "거실").map(s => ({ name: s.name, floor: fl.level, type: s.type || "", exclusive: s.exclusive || 0, supply: round(area(s.outline), 2) })) : []));
  if (b.use !== "근린생활시설" && !units.length) return { error: "세대를 둘 층이 남지 않습니다(주차·정북 사선에 막힘).", limitedBy: [...limitedBy] };
  const retailArea = round(floors.filter(fl => fl.use === "근린생활시설").reduce((a, fl) => a + fl.spaces.filter(s => s.use === "거실").reduce((x, s) => x + area(s.outline), 0), 0), 2);
  if (b.use === "근린생활시설" && retailArea < 20) return { error: "근생을 둘 층이 남지 않습니다.", limitedBy: [...limitedBy] };
  const mechanical = b.parking === "기계식" ? Math.max(0, Math.round(b.mechanical ?? 0)) : 0;
  const basement = b.parking === "지하" ? planBasement(site, core) : null;
  // 근생 주차(주차장법 별표 1)는 시설면적 기준 — 검토와 같게 근생 층 바닥면적(전용 건물이면 지하 포함)으로 센다.
  const retailGross = floors.filter(fl => fl.use === "근린생활시설").reduce((a, fl) => a + area(fl.outline), 0) + (b.use === "근린생활시설" && basement ? area(basement.outline) : 0);
  const required = parkingRequired(l, units, Math.max(retailArea, retailGross));
  const below = basement?.stalls.length ?? 0;
  const stalls = placeStalls(site, core, groundOutline, floorUse(b, 0) === "필로티주차", Math.max(required - mechanical - below, 0));
  const provided = stalls.length + mechanical + below;
  const next: Tweak[] = [];
  if (provided < required) {
    limitedBy.add("주차대수");
    // Two ways to need fewer stalls: one floor less, or smaller plates on every floor. The search keeps the bigger result.
    const jump = Math.max(1, Math.floor(floors.length * Math.max(0.3, (provided + 0.5) / required)));
    if (floors.length > 2 && jump < floors.length - 1) next.push({ ...tweak, floorsCap: jump, capReason: "주차대수", because: because(tweak, "주차대수") });
    if (floors.length > 1) next.push({ ...tweak, floorsCap: floors.length - 1, capReason: "주차대수", because: because(tweak, "주차대수") });
    if ((tweak.bcrScale ?? 1) > 0.5) next.push({ ...tweak, bcrScale: (tweak.bcrScale ?? 1) * 0.88, because: because(tweak, "주차대수") });
  }
  // 직통계단 1개소 한도 재확인(실제 거실 합계로): 넘으면 바닥판을 줄여 다시.
  const hab = (fl: Floor) => fl.spaces.filter(x => x.use === "거실").reduce((a, x) => a + area(x.outline), 0);
  if (floors.some((fl, k) => k > 0 && ((isUnitFloor(b, k) && hab(fl) > ONE_STAIR.unit + 7) || (fl.use === "근린생활시설" && k >= 2 && hab(fl) > ONE_STAIR.other + 7)))) {
    limitedBy.add("직통계단 1개소 면적");
    if ((tweak.bcrScale ?? 1) > 0.5) next.push({ ...tweak, bcrScale: (tweak.bcrScale ?? 1) * 0.93, because: because(tweak, "직통계단 1개소 면적") });
  }
  const coreA = core.width * core.depth;
  const farArea = floors.reduce((a, fl, k) => a + (k === 0 && fl.use === "필로티주차" ? coreA : area(fl.outline)), 0);
  const gfa = farArea + (basement ? area(basement.outline) : 0);
  const landscapeNeed = site.area >= l.landscape.minSite ? (landscapePercent(l, gfa) / 100) * site.area : 0;
  const landscape = placeLandscape(site, plates[0], stalls, landscapeNeed);
  const landscapeArea = landscape.reduce((a, r) => a + area(r), 0);
  if (landscapeArea + 1e-6 < landscapeNeed) {
    limitedBy.add("조경 면적");
    if ((tweak.bcrScale ?? 1) > 0.5) next.push({ ...tweak, bcrScale: (tweak.bcrScale ?? 1) * 0.9, because: because(tweak, "조경 면적") });
  }
  const footprint = area(plates[0]);
  const housingFloors = floors.filter(fl => fl.use === "주택").length;
  const housingArea = floors.filter(fl => fl.use === "주택").reduce((a, fl) => a + area(fl.outline), 0);
  const type = b.use === "근린생활시설" ? "제2종 근린생활시설" : b.use === "오피스텔" ? "업무시설(오피스텔)" : housingFloors <= l.housing.maxFloors && housingArea <= l.housing.maxArea ? "공동주택(다세대주택)" : housingFloors <= l.housing.maxFloors ? "공동주택(연립주택)" : "공동주택(아파트)";
  const warnings: string[] = [];
  if (stalls.length > 8) warnings.push(`지상 주차 ${stalls.length}대 — 도로를 차로로 쓰는 배치는 소규모(8대 이하)에서만 쓰는 것이 일반적이어서 별도 차로 검토가 필요합니다(내부 기준).`);
  if (provided < required) warnings.push(`법정 주차 ${required}대 중 ${provided}대만 배치했습니다${b.parking === "기계식" ? "" : " — 기계식 주차 대수를 넣으면 층을 덜 줄입니다"}.`);
  if (landscapeArea + 1e-6 < landscapeNeed) warnings.push(`조경 ${round(landscapeNeed, 1)}㎡ 중 ${round(landscapeArea, 1)}㎡만 배치했습니다.`);
  if (floors.length >= 6 && !lift) warnings.push("6층 이상은 승강기 설치 대상인지 확인하세요(건축법 제64조, 연면적 2천㎡ 이상).");
  if (mechanical) warnings.push(`기계식 주차 ${mechanical}대는 대수만 반영했습니다(설비 형상은 만들지 않음).`);
  if (b.parking === "지하" && !basement) warnings.push("대지가 좁거나 코어가 차로에 걸려 지하 주차장(램프 21m + 차로 6m)을 넣지 못했습니다 — 지상·기계식으로 계산했습니다.");
  if (basement) warnings.push(`지하 1층 자주식 주차 ${below}대(개략 배치) — 램프 진입 위치·회전반경·환기는 상세 검토가 필요합니다.`);
  if (b.use === "오피스텔") warnings.push("오피스텔 주차대수는 조례(주차장법 별표 1 위임)에 따라 다릅니다 — 여기서는 주택건설기준 산식으로 개략 계산했습니다.");
  const unitCount = units.length;
  const table: FloorRow[] = floors.map((fl, k) => ({
    level: fl.level, use: fl.use === "주택" ? "주택" : fl.use,
    area: round(k === 0 && fl.use === "필로티주차" ? coreA : area(fl.outline), 1),
    exclusive: round(fl.spaces.filter(s => s.use === "거실").reduce((a, s) => a + (s.exclusive || 0), 0), 1),
    units: fl.spaces.filter(s => s.use === "거실").length,
  }));
  const groundLabel = floorUse(b, 0) === "필로티주차" ? "1층 필로티" : floorUse(b, 0) === "근린생활시설" ? `1${retailN(b) ? `~${retailN(b) + 1}` : ""}층 근생` : "";
  const metrics: DesignVariant["metrics"] = {
    footprint: round(footprint, 1), bcr: round((footprint / site.area) * 100, 1), gfa: round(gfa, 1), farArea: round(farArea, 1), far: round((farArea / site.area) * 100, 1),
    height: round(roofZ, 2), floorsAbove: floors.length, housingFloors, units: unitCount, exclusiveTotal: round(units.reduce((a, u) => a + u.exclusive, 0), 1),
    parkingRequired: required, parkingProvided: provided, parkingMechanical: mechanical, parkingBasement: below, retailArea, elevator: lift,
    landscapeRequired: round(landscapeNeed, 1), landscapeProvided: round(landscapeArea, 1), type,
  };
  const label = `${FORM_LABEL[form]}${(tweak.bcrScale ?? 1) < 0.99 && !(tweak.because || []).length ? " · 여유" : ""}`;
  const variant: DesignVariant = {
    id: `${form}`, form, label,
    summary: `${basement ? "지하 1층 · " : ""}지상 ${floors.length}층${groundLabel ? `(${groundLabel})` : ""} · ${unitCount ? `${unitCount}${b.use === "오피스텔" ? "실" : "세대"} · ` : ""}연면적 ${round(gfa, 0)}㎡ · 용적률 ${metrics.far}%`,
    floors, core, stalls, landscape, roofZ, units, table, metrics, limitedBy: [...limitedBy], warnings, ...(basement ? { basement } : {}),
  };
  return next.length ? { ok: false, next, partial: variant } : { ok: true, variant };
}
function bandAlong(a: Vec2, b: Vec2, n: Vec2, depth: number): Vec2[] {
  const t = unit(sub(b, a));
  const a0 = add(a, mul(t, -2)), b0 = add(b, mul(t, 2));
  return ccw([add(a0, mul(n, 1)), add(b0, mul(n, 1)), add(b0, mul(n, -depth)), add(a0, mul(n, -depth))]);
}

/** One variant: search stricter tweaks (fewer floors / smaller plates) and keep the feasible one with the most floor area. */
export function generateVariant(site: DesignSite, l: DesignLimits, b: DesignBrief, form: Form, t: Tweak = {}, budget = 24): DesignVariant | { error: string; limitedBy: string[] } {
  const f = siteFrame(ccw(site.polygon));
  const queue: Tweak[] = [{ ...t }];
  const seen = new Set<string>();
  let best: DesignVariant | null = null, partial: DesignVariant | null = null, err: { error: string; limitedBy: string[] } | null = null;
  for (let evals = 0; queue.length && evals < budget;) {
    const tw = queue.shift()!;
    const key = JSON.stringify({ ...tw, because: undefined, capReason: undefined, bcrScale: tw.bcrScale ? Math.round(tw.bcrScale * 1000) : undefined });
    if (seen.has(key)) continue;
    seen.add(key); evals++;
    const r = buildOnce(site, l, b, f, form, tw);
    if ("error" in r) { err ??= r; continue; }
    if (r.ok) { if (!best || r.variant.metrics.gfa > best.metrics.gfa + 0.5) best = r.variant; continue; }
    if (r.partial && (!partial || r.partial.metrics.gfa > partial.metrics.gfa)) partial = r.partial;
    queue.push(...r.next);
  }
  const out = best || partial || err || { error: "주차·조경을 맞추며 줄여도 배치되지 않습니다.", limitedBy: [] };
  if (!("error" in out) && t.bcrScale && t.bcrScale < 0.99) out.id = `${form}-${Math.round(t.bcrScale * 100)}`;
  return out;
}

export const defaultForms = (b: DesignBrief): Form[] => (b.use === "다세대주택" ? ["step", "box", "L", "U", "chamfer"] : ["step", "box", "L", "U", "chamfer", "tower"]);

export type Candidate = { id: string; form: Form; tweak: Tweak; variant: DesignVariant };

/** Every form × 건폐율 사용률(100%, 85%) → feasible, distinct candidates, largest floor area first. */
export function generateCandidates(site: DesignSite, l: DesignLimits, b: DesignBrief, forms = b.forms?.length ? b.forms : defaultForms(b)): { candidates: Candidate[]; failed: { form: Form; error: string }[] } {
  const candidates: Candidate[] = [], failed: { form: Form; error: string }[] = [];
  for (const form of forms) {
    for (const scale of [1, 0.85]) {
      const tweak: Tweak = scale < 1 ? { bcrScale: scale } : {};
      const v = generateVariant(site, l, b, form, tweak, scale < 1 ? 12 : 24);
      if ("error" in v) { if (scale === 1) failed.push({ form, error: v.error }); continue; }
      if (v.metrics.floorsAbove < 2) { if (scale === 1) failed.push({ form, error: "1개 층만 들어감" }); continue; }
      if (v.metrics.parkingProvided < v.metrics.parkingRequired || v.metrics.landscapeProvided + 0.05 < v.metrics.landscapeRequired) { if (scale === 1) failed.push({ form, error: `주차·조경을 맞추지 못함(주차 ${v.metrics.parkingProvided}/${v.metrics.parkingRequired}대)` }); continue; }
      const dup = candidates.find(c => Math.abs(c.variant.metrics.gfa - v.metrics.gfa) < Math.max(5, v.metrics.gfa * 0.015) && c.variant.metrics.floorsAbove === v.metrics.floorsAbove && c.form === form);
      if (dup) continue;
      candidates.push({ id: v.id, form, tweak, variant: v });
    }
  }
  candidates.sort((a, c) => c.variant.metrics.gfa - a.variant.metrics.gfa);
  return { candidates, failed };
}

/** Map failed review rules to a stricter tweak (generate–validate–repair). Unknown failures are not retried. */
export function repairTweak(t: Tweak, failed: string[]): Tweak | null {
  const next = { ...t };
  let changed = false;
  for (const id of failed) {
    if (id === "B-NORTH" || id === "4A") { next.northMargin = (next.northMargin ?? 0) + 0.5; changed = true; }
    else if (id === "2A") { next.bcrScale = (next.bcrScale ?? 1) * 0.95; changed = true; }
    else if (id === "2B") { next.farScale = (next.farScale ?? 1) * 0.95; changed = true; }
    else if (id === "3B" || id === "3D") { next.allMargin = (next.allMargin ?? 0) + 0.5; changed = true; }
    else if (id === "B-EGRESS-DIST" || id === "B-EGRESS-COUNT") { next.bcrScale = (next.bcrScale ?? 1) * 0.9; changed = true; }
  }
  return changed ? next : null;
}

/** Rectangle site helper (manual input): width along x (east), depth along y (north), road on one side. */
export function rectSite(width: number, depth: number, road: { side: "남" | "북" | "동" | "서"; width: number } | null, rest: Omit<DesignSite, "polygon" | "area" | "roads">): DesignSite {
  const polygon: Vec2[] = [[0, 0], [width, 0], [width, depth], [0, depth]];
  const edge = road ? { 남: 0, 동: 1, 북: 2, 서: 3 }[road.side] : -1;
  return { ...rest, polygon, area: round(width * depth, 2), roads: road ? [{ edge, width: road.width }] : [] };
}
