// 자동설계 생성 엔진 — 법규 가능 영역(envelope) 안에 매스·코어·세대·주차·조경을 배치한다.
// 좌표는 전부 결정론 코드로 계산한다(언어 모델은 요구사항 해석에만 쓴다).
//
//   1. 대지 안의 공지: 도로 쪽 변과 인접 대지 쪽 변을 각각 안으로 민다(별표 2 + 조례).
//   2. 정북 일조(시행령 제86조①): 층 윗면 높이 H에서 정북 방향 대지경계선까지 near(H≤10m) 또는 ratio×H.
//      볼록 대지에서 "정북으로 d 이상 떨어진 점"은 북향 변마다 반평면 n·(p−a) ≤ −n_y·d 의 교집합이다.
//   3. 건폐율·용적률·다세대 정의(층수 4개 층·660㎡)·주차·조경 한도 안에서 층을 쌓는다.
//   4. 대안 3개: 계단식(층마다 사선에 맞춰 최대), 정형(같은 사각형 반복), 일조·조경 여유형.
import { add, area, ccw, clipBox, clipConvex, clipHalfPlane, contains, dot, exposedEdges, extent, type Frame, inset, insetEdges, largestRect, len, mul, outward, perp, rectIn, round, sub, toWorld, unit } from "./geom2d.ts";
import type { Core, DesignBrief, DesignLimits, DesignSite, DesignVariant, Floor, Space, Strategy, Vec2 } from "./types.ts";

export const CORE = { width: 2.8, flight: 1.2, landing: 1.3, tread: 0.26, wall: 0.2, maxRiser: 0.17 };
/** 계단실 깊이: 아래 계단참 + 가장 긴 경간 + 중간 계단참 + 북측 벽 (반 층씩 오르는 2경간 계단). */
export function coreDepth(b: DesignBrief): number {
  const H = Math.max(groundHeight(b), b.storeyHeight);
  const half = Math.ceil(H / CORE.maxRiser / 2);
  return round(CORE.landing + (half - 1) * CORE.tread + CORE.landing + CORE.wall, 2);
}
export const STALL = { width: 2.5, length: 5.0 };
const SLAB = 0.2;
const MIN_LIVE = 0.8; // 층 바닥판 최소 = 코어 + 목표 공급면적의 80%
const MIN_UNIT = 0.55; // 한쪽 날개에 세대를 둘 최소 면적(목표 공급면적 대비)
const EFF = 0.8; // 전용률(공급면적 대비 전용면적) — 다세대 개략값(내부 가정)

export type Tweak = { northMargin?: number; allMargin?: number; bcrScale?: number; farScale?: number; floorsCap?: number; capReason?: string; because?: string[] };

const north: Vec2 = [0, 1];

/** Frame: u along the longest site edge, v its left normal turned to face north. */
export function siteFrame(poly: Vec2[]): Frame {
  let best = 0, bi = 0;
  for (let i = 0; i < poly.length; i++) { const L = len(sub(poly[(i + 1) % poly.length], poly[i])); if (L > best) { best = L; bi = i; } }
  let u = unit(sub(poly[(bi + 1) % poly.length], poly[bi]));
  // Prefer u running roughly east–west so v (depth) runs north–south.
  if (Math.abs(u[1]) > Math.abs(u[0])) u = perp(u);
  if (u[0] < 0) u = mul(u, -1);
  let v = perp(u);
  if (dot(v, north) < 0) v = mul(v, -1);
  const o = poly.reduce<Vec2>((m, p) => [Math.min(m[0], p[0]), Math.min(m[1], p[1])], [Infinity, Infinity]);
  return { o, u, v };
}

/** 정북 이격거리 요구(높이 H의 부분). */
export function northRequired(l: DesignLimits, H: number): number {
  return H <= l.north.threshold + 1e-9 ? l.north.near : H * l.north.ratio;
}

/** 지상 buildable area after 대지 안의 공지. */
export function groundArea(site: DesignSite, l: DesignLimits, extra = 0): Vec2[] {
  const p = ccw(site.polygon);
  const roads = new Set(site.roads.map(r => r.edge));
  return insetEdges(p, p.map((_, i) => (roads.has(i) ? l.setback.road : l.setback.adjacent) + extra));
}

/** Part of `poly` whose points at height H keep the 정북 distance (plus margin). */
export function northClip(poly: Vec2[], site: DesignSite, l: DesignLimits, H: number, margin = 0): Vec2[] {
  if (!l.north.applies || site.northNotResidential) return poly;
  const p = ccw(site.polygon);
  const d = northRequired(l, H) + margin;
  let out = poly;
  for (let i = 0; i < p.length && out.length; i++) {
    const n = outward(p, i);
    if (n[1] <= 0.01) continue;
    out = clipHalfPlane(out, n, dot(n, p[i]) - n[1] * d);
  }
  return out;
}

/** Shrink a polygon uniformly until its area ≤ target (binary search on the inset). */
function shrinkTo(poly: Vec2[], target: number): Vec2[] {
  if (area(poly) <= target) return poly;
  let lo = 0, hi = 30, best: Vec2[] = [];
  for (let k = 0; k < 40; k++) {
    const mid = (lo + hi) / 2;
    const q = inset(poly, mid);
    if (!q.length || area(q) <= target) { if (q.length) best = q; hi = mid; } else lo = mid;
  }
  return best;
}

/** Cut a plate from its north side (along v) until its area ≤ target. */
function trimNorth(poly: Vec2[], f: Frame, target: number): Vec2[] {
  if (area(poly) <= target) return poly;
  const e = extent(f, poly);
  let lo = e.v0, hi = e.v1, best: Vec2[] = [];
  for (let k = 0; k < 40; k++) {
    const mid = (lo + hi) / 2;
    const q = clipBox(poly, f, -Infinity, Infinity, -Infinity, mid);
    if (!q.length || area(q) <= target) { if (q.length) best = q; lo = mid; } else hi = mid;
  }
  return best;
}

type Plan = { plates: Vec2[][]; limitedBy: Set<string> };

function groundHeight(b: DesignBrief) { return b.ground === "필로티주차" ? 3.0 : b.ground === "근린생활시설" ? 3.6 : b.storeyHeight; }
const floorZ = (b: DesignBrief, k: number) => (k === 0 ? 0 : groundHeight(b) + (k - 1) * b.storeyHeight);
const floorTop = (b: DesignBrief, k: number) => floorZ(b, k) + (k === 0 ? groundHeight(b) : b.storeyHeight);

function caps(site: DesignSite, l: DesignLimits, b: DesignBrief, t: Tweak) {
  const housingGround = b.ground === "주택";
  const maxHousing = b.use === "다세대주택" ? l.housing.maxFloors : 99;
  let maxFloors = (housingGround ? maxHousing : maxHousing + 1);
  if (l.maxFloors) maxFloors = Math.min(maxFloors, l.maxFloors);
  if (b.floors) maxFloors = Math.min(maxFloors, b.floors);
  const capped = !!t.floorsCap && t.floorsCap < maxFloors;
  if (t.floorsCap) maxFloors = Math.min(maxFloors, t.floorsCap);
  const bcrArea = (l.bcr / 100) * site.area * 0.985 * (t.bcrScale ?? 1);
  const farArea = (l.far / 100) * site.area * 0.985 * (t.farScale ?? 1);
  const capLabel = capped ? t.capReason || "층수 조정" : b.floors ? "요청 층수" : b.use === "다세대주택" ? "다세대 층수(주택 4개 층)" : "층수 상한";
  return { maxFloors, bcrArea, farArea, capLabel };
}

/** Floor plates for a strategy. plates[0] = 1층 바닥판(=건축면적), 위층은 아래층 안에 들어간다. */
function plan(site: DesignSite, l: DesignLimits, b: DesignBrief, f: Frame, strategy: Strategy, t: Tweak): Plan {
  const limitedBy = new Set<string>(t.because || []);
  const extra = (strategy === "relaxed" ? 0.5 : 0) + (t.allMargin ?? 0);
  const nm = (strategy === "relaxed" ? 1.0 : 0) + (t.northMargin ?? 0) + 0.05;
  const g0 = groundArea(site, l, extra);
  if (!g0.length) return { plates: [], limitedBy: new Set(["대지 안의 공지를 띄우면 지을 땅이 남지 않음"]) };
  const { maxFloors, bcrArea, farArea, capLabel } = caps(site, l, b, t);
  const housingMaxArea = b.use === "다세대주택" ? l.housing.maxArea * 0.99 : Infinity;
  const isHousing = (k: number) => b.use === "다세대주택" && (k > 0 || b.ground === "주택");
  const coreArea = CORE.width * coreDepth(b);
  const minPlate = coreArea + (b.use === "다세대주택" ? (b.unitArea / EFF) * MIN_LIVE : 30);
  // Ground floor area that counts toward FAR: 필로티 → only the core.
  const farOf = (k: number, plate: Vec2[]) => (k === 0 && b.ground === "필로티주차" ? coreArea : area(plate));

  if (strategy === "box") {
    let best: { n: number; rect: Vec2[]; total: number } | null = null;
    for (let n = 1; n <= maxFloors; n++) {
      if (l.maxHeight && floorTop(b, n - 1) > l.maxHeight) { limitedBy.add("최고 높이"); break; }
      const env = northClip(g0, site, l, floorTop(b, n - 1), nm);
      const r = largestRect(env, f);
      if (!r) break;
      let rect = rectIn(f, r.u0, r.v0, r.u1, r.v1);
      if (area(rect) > bcrArea) { const cut = (r.u1 - r.u0) * (bcrArea / area(rect)); const mid = (r.u0 + r.u1) / 2; rect = rectIn(f, mid - cut / 2, r.v0, mid + cut / 2, r.v1); }
      if (area(rect) < minPlate) break;
      const housingFloors = Array.from({ length: n }, (_, k) => k).filter(isHousing).length;
      if (housingFloors * area(rect) > housingMaxArea) break;
      const total = Array.from({ length: n }, (_, k) => farOf(k, rect)).reduce((a, x) => a + x, 0);
      if (total > farArea) { limitedBy.add("용적률"); break; }
      if (!best || total > best.total + 1) best = { n, rect, total };
    }
    if (!best) return { plates: [], limitedBy: new Set(["정형 사각형이 들어갈 자리가 없음"]) };
    if (best.n === maxFloors) limitedBy.add(capLabel);
    else limitedBy.add("정북 일조 사선");
    return { plates: Array.from({ length: best.n }, () => best!.rect), limitedBy };
  }

  // 계단식(용적률 최대 / 여유형)
  const plates: Vec2[][] = [];
  let ground = northClip(g0, site, l, floorTop(b, 0), nm);
  if (area(ground) > bcrArea) { ground = shrinkTo(ground, bcrArea); limitedBy.add("건폐율"); }
  if (strategy === "relaxed") ground = shrinkTo(ground, Math.min(area(ground), bcrArea * 0.85));
  if (area(ground) < minPlate) return { plates: [], limitedBy: new Set(["건축 가능 면적이 코어+1세대보다 작음"]) };
  plates.push(ground);
  let far = farOf(0, ground), housing = isHousing(0) ? area(ground) : 0;
  for (let k = 1; k < maxFloors; k++) {
    if (l.maxHeight && floorTop(b, k) > l.maxHeight) { limitedBy.add("최고 높이"); break; }
    let p = northClip(plates[k - 1], site, l, floorTop(b, k), nm);
    if (p.length && area(p) < area(plates[k - 1]) - 0.5) limitedBy.add("정북 일조 사선");
    if (!p.length || area(p) < minPlate) { limitedBy.add("정북 일조 사선"); break; }
    if (far + area(p) > farArea) { p = trimNorth(p, f, farArea - far); limitedBy.add("용적률"); if (!p.length || area(p) < minPlate) break; }
    if (isHousing(k) && housing + area(p) > housingMaxArea) { p = trimNorth(p, f, housingMaxArea - housing); limitedBy.add("다세대 바닥면적 660㎡"); if (!p.length || area(p) < minPlate) break; }
    plates.push(p);
    far += area(p);
    if (isHousing(k)) housing += area(p);
    if (k === maxFloors - 1) limitedBy.add(capLabel);
  }
  if (strategy === "relaxed" && plates.length > 2 && !b.floors) plates.pop();
  return { plates, limitedBy };
}

/** Core rectangle inside the top plate: as far north as it fits, centred along u. */
function placeCore(top: Vec2[], f: Frame, D: number): Core | null {
  const e = extent(f, top);
  const W = CORE.width;
  let best: { u: number; v: number; score: number } | null = null;
  const uc = (e.u0 + e.u1) / 2;
  for (let v = e.v1 - D; v >= e.v0 - 1e-6; v -= 0.25) {
    for (let du = 0; du <= (e.u1 - e.u0) / 2; du += 0.25) {
      for (const s of [1, -1]) {
        const u = uc - W / 2 + s * du;
        const rect = rectIn(f, u, v, u + W, v + D);
        if (rect.every(p => contains(top, p) || top.some((_, i) => distToEdge(top, i, p) < 1e-3))) {
          const score = v * 10 - du;
          if (!best || score > best.score) best = { u, v, score };
        }
      }
      if (best && best.v === v) break;
    }
    if (best) break;
  }
  if (!best) return null;
  const origin = toWorld(f, [best.u, best.v]);
  return { rect: rectIn(f, best.u, best.v, best.u + W, best.v + D), origin, u: f.u, v: f.v, width: W, depth: D };
}
function distToEdge(poly: Vec2[], i: number, p: Vec2) {
  const a = poly[i], b = poly[(i + 1) % poly.length];
  const ab = sub(b, a), t = Math.max(0, Math.min(1, dot(sub(p, a), ab) / Math.max(1e-9, dot(ab, ab))));
  return len(sub(p, add(a, mul(ab, t))));
}

/** Spaces of one floor: 계단실·홀 in the core strip, units (or shops) on both sides. */
function layoutFloor(plate: Vec2[], core: Core, f: Frame, b: DesignBrief, level: number, use: Floor["use"]): Space[] {
  const cu0 = dot(sub(core.origin, f.o), f.u), cv0 = dot(sub(core.origin, f.o), f.v);
  const cu1 = cu0 + core.width, cv1 = cv0 + core.depth;
  const e = extent(f, plate);
  const spaces: Space[] = [];
  const stair = clipBox(plate, f, cu0, cu1, cv0, cv1);
  if (stair.length) spaces.push({ name: `${level}F-계단실`, use: "계단실", outline: stair });
  for (const [v0, v1, nm] of [[-Infinity, cv0, "홀"], [cv1, Infinity, "홀(북)"]] as const) {
    const h = clipBox(plate, f, cu0, cu1, v0, v1);
    if (h.length && area(h) > 0.3) spaces.push({ name: `${level}F-${nm}`, use: "홀", outline: h });
  }
  if (use === "필로티주차") return spaces;
  const gross = use === "근린생활시설" ? Infinity : b.unitArea / EFF;
  let no = 1;
  for (const [u0, u1] of [[e.u0, cu0], [cu1, e.u1]] as const) {
    const side = clipBox(plate, f, u0, u1);
    if (!side.length || u1 - u0 < 0.5) continue;
    const A = area(side);
    if (use === "근린생활시설") { spaces.push({ name: `${level}${String(no).padStart(2, "0")}`, use: "거실", outline: side, unit: `상가${no}` }); no++; continue; }
    // As many units of about the target size as fit; a short side still gets one smaller unit.
    const n = A < gross * MIN_UNIT ? 0 : Math.max(1, Math.round(A / gross));
    if (n === 0) { spaces.push({ name: `${level}F-공용`, use: "홀", outline: side }); continue; }
    const w = (u1 - u0) / n;
    for (let k = 0; k < n; k++) {
      const piece = clipBox(side, f, u0 + k * w, u0 + (k + 1) * w);
      if (!piece.length) continue;
      const num = `${level}${String(no).padStart(2, "0")}`;
      spaces.push({ name: num, use: "거실", outline: piece, unit: num });
      no++;
    }
  }
  return spaces;
}

/** Parking stalls perpendicular to road edges (도로를 차로로 쓰는 소규모 주차장). */
function placeStalls(site: DesignSite, core: Core, footprint: Vec2[], pilotis: boolean, max: number): Vec2[][] {
  const p = ccw(site.polygon);
  const out: Vec2[][] = [];
  const coreBox = inset(core.rect, -0.3);
  for (const r of [...site.roads].sort((a, c) => len(sub(p[(c.edge + 1) % p.length], p[c.edge])) - len(sub(p[(a.edge + 1) % p.length], p[a.edge])))) {
    const a = p[r.edge], c = p[(r.edge + 1) % p.length];
    const t = unit(sub(c, a)), m = mul(outward(p, r.edge), -1);
    const L = len(sub(c, a));
    for (let s = 0.5; s + STALL.width <= L - 0.5 + 1e-6 && out.length < max; s += STALL.width) {
      const q0 = add(a, mul(t, s)), q1 = add(a, mul(t, s + STALL.width));
      const stall: Vec2[] = [q0, q1, add(q1, mul(m, STALL.length)), add(q0, mul(m, STALL.length))];
      if (!stall.every(q => contains(p, q) || p.some((_, i) => distToEdge(p, i, q) < 1e-3))) continue;
      if (clipConvex(ccw(stall), ccw(coreBox)).length) continue;
      if (!pilotis && clipConvex(ccw(stall), ccw(footprint)).length) continue;
      if (out.some(o => clipConvex(ccw(stall), ccw(o)).length && area(clipConvex(ccw(stall), ccw(o))) > 0.05)) continue;
      out.push(ccw(stall));
    }
  }
  return out;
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
  const cand: { i: number; j: number; d: number }[] = [];
  const blocked = (q: Vec2) => contains(inset(footprint, -0.3), q) || stalls.some(s => contains(inset(s, -0.6), q));
  for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
    const c: Vec2[] = [[x0 + i * cell, y0 + j * cell], [x0 + (i + 1) * cell, y0 + j * cell], [x0 + (i + 1) * cell, y0 + (j + 1) * cell], [x0 + i * cell, y0 + (j + 1) * cell]];
    const mid: Vec2 = [x0 + (i + 0.5) * cell, y0 + (j + 0.5) * cell];
    if (!c.every(q => contains(p, q, 0.05))) continue;
    if (blocked(mid) || c.some(blocked)) continue;
    const d = roads.length ? Math.min(...roads.map(([a, b]) => distToEdge([a, b], 0, mid))) : 0;
    if (d < 1.5) continue; // 보행 진입로
    cand.push({ i, j, d });
  }
  cand.sort((a, b) => b.d - a.d);
  const take = new Set<string>();
  let got = 0;
  for (const c of cand) { if (got >= need * 1.1) break; take.add(`${c.i},${c.j}`); got += cell * cell; }
  // Merge taken cells into row runs.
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

export function parkingRequired(l: DesignLimits, units: { exclusive: number }[], retailArea: number): number {
  const sum = units.reduce((a, u) => a + u.exclusive, 0);
  const small = units.filter(u => u.exclusive <= 85).reduce((a, u) => a + u.exclusive, 0);
  const byArea = small / l.parking.per + (sum - small) / l.parking.perLarge;
  const perUnit = units.reduce((a, u) => a + (u.exclusive <= 60 ? l.parking.minPerSmallUnit : l.parking.minPerUnit), 0);
  const housing = units.length ? Math.ceil(Math.max(byArea, perUnit) - 1e-9) : 0;
  const retail = retailArea > 0 ? Math.ceil(retailArea / l.parking.retailPer - 1e-9) : 0;
  return housing + retail;
}

const STRATEGY_LABEL: Record<Strategy, string> = { max: "A. 계단식(사선 맞춤)", box: "B. 정형 매스", relaxed: "C. 일조·조경 여유형" };

type Built = { error: string; limitedBy: string[] } | { ok: true; variant: DesignVariant } | { ok: false; next: Tweak[]; partial?: DesignVariant };
const because = (t: Tweak, r: string): string[] => [...new Set([...(t.because || []), r])];

/** One build for a tweak: feasible, or the stricter tweaks worth trying next. */
function buildOnce(site: DesignSite, l: DesignLimits, b: DesignBrief, f: Frame, strategy: Strategy, tweak: Tweak): Built {
  {
    const { plates, limitedBy } = plan(site, l, b, f, strategy, tweak);
    if (!plates.length) return { error: [...limitedBy][0] || "배치할 수 없습니다.", limitedBy: [...limitedBy] };
    // 1층이 필로티가 아니면 가장 긴 도로 변을 따라 주차 띠(깊이 5m + 0.5m)를 비우고 위층은 그 위로 둔다(부분 필로티).
    let groundOutline = plates[0];
    const minGround = CORE.width * coreDepth(b) + 20;
    if (b.ground !== "필로티주차" && site.roads.length) {
      const sp = ccw(site.polygon);
      const r = [...site.roads].sort((x, y) => len(sub(sp[(y.edge + 1) % sp.length], sp[y.edge])) - len(sub(sp[(x.edge + 1) % sp.length], sp[x.edge])))[0];
      const n = outward(sp, r.edge);
      const cut = clipHalfPlane(plates[0], n, dot(n, sp[r.edge]) - (STALL.length + 0.5));
      if (cut.length && area(cut) >= minGround) groundOutline = cut;
    }
    const coreRegion = groundOutline === plates[0] ? plates[plates.length - 1] : clipConvex(plates[plates.length - 1], ccw(groundOutline));
    const core = coreRegion.length ? placeCore(coreRegion, f, coreDepth(b)) : null;
    if (!core) {
      if (plates.length === 1) return { error: "코어(계단실)가 들어갈 자리가 없습니다.", limitedBy: [...limitedBy] };
      return { ok: false, next: [{ ...tweak, floorsCap: plates.length - 1, capReason: "코어 자리" }] };
    }
    const floors: Floor[] = plates.map((plate, k) => {
      const use: Floor["use"] = k === 0 ? b.ground : "주택";
      const outline = k === 0 ? groundOutline : plate;
      const fl: Floor = { level: k + 1, z: floorZ(b, k), height: k === 0 ? groundHeight(b) : b.storeyHeight, outline, plate, use: b.use === "근린생활시설" ? (k === 0 && b.ground === "필로티주차" ? "필로티주차" : "근린생활시설") : use, spaces: [], terraceEdges: [] };
      fl.spaces = layoutFloor(outline, core, f, b, k + 1, fl.use);
      return fl;
    });
    for (let k = 1; k < floors.length; k++) floors[k].terraceEdges = exposedEdges(floors[k - 1].plate, floors[k].outline);
    const roofZ = floors[floors.length - 1].z + floors[floors.length - 1].height;

    const unitSpaces = floors.filter(fl => fl.use === "주택").flatMap(fl => fl.spaces.filter(s => s.use === "거실"));
    const units = unitSpaces.map(s => ({ exclusive: round(area(s.outline) * EFF, 2) }));
    const retailArea = floors.filter(fl => fl.use === "근린생활시설").reduce((a, fl) => a + fl.spaces.filter(s => s.use === "거실").reduce((x, s) => x + area(s.outline), 0), 0);
    const required = parkingRequired(l, units, retailArea);
    const stalls = placeStalls(site, core, groundOutline, b.ground === "필로티주차", Math.max(required, 0));
    const next: Tweak[] = [];
    if (stalls.length < required) {
      limitedBy.add("주차대수");
      // Two ways to need fewer stalls: one floor less, or smaller plates on every floor. The search keeps the bigger result.
      if (floors.length > 1) next.push({ ...tweak, floorsCap: floors.length - 1, capReason: "주차대수", because: because(tweak, "주차대수") });
      if ((tweak.bcrScale ?? 1) > 0.5) next.push({ ...tweak, bcrScale: (tweak.bcrScale ?? 1) * 0.88, because: because(tweak, "주차대수") });
    }
    const gfa = floors.reduce((a, fl, k) => a + (k === 0 && fl.use === "필로티주차" ? CORE.width * core.depth : area(fl.outline)), 0);
    const landscapeNeed = site.area >= l.landscape.minSite ? (l.landscape.percent / 100) * site.area : 0;
    const landscape = placeLandscape(site, plates[0], stalls, landscapeNeed);
    const landscapeArea = landscape.reduce((a, r) => a + area(r), 0);
    if (landscapeArea + 1e-6 < landscapeNeed) {
      limitedBy.add("조경 면적");
      if ((tweak.bcrScale ?? 1) > 0.5) next.push({ ...tweak, bcrScale: (tweak.bcrScale ?? 1) * 0.9, because: because(tweak, "조경 면적") });
    }
    const footprint = area(plates[0]);
    const farArea = gfa;
    const housingFloors = floors.filter(fl => fl.use === "주택").length;
    const housingArea = floors.filter(fl => fl.use === "주택").reduce((a, fl) => a + area(fl.outline), 0);
    const type = b.use === "근린생활시설" ? "제2종 근린생활시설" : housingFloors <= l.housing.maxFloors && housingArea <= l.housing.maxArea ? "공동주택(다세대주택)" : housingFloors <= l.housing.maxFloors ? "공동주택(연립주택)" : "공동주택(아파트)";
    const warnings: string[] = [];
    if (stalls.length > 8) warnings.push(`주차 ${stalls.length}대 — 도로를 차로로 쓰는 배치는 소규모(8대 이하)에서만 쓰는 것이 일반적이어서 별도 차로 검토가 필요합니다(내부 기준).`);
    if (stalls.length < required) warnings.push(`법정 주차 ${required}대 중 ${stalls.length}대만 배치했습니다.`);
    if (landscapeArea + 1e-6 < landscapeNeed) warnings.push(`조경 ${round(landscapeNeed, 1)}㎡ 중 ${round(landscapeArea, 1)}㎡만 배치했습니다.`);
    if (floors.length >= 6) warnings.push("6층 이상은 승강기 설치 대상인지 확인하세요(건축법 제64조, 연면적 2천㎡ 이상).");
    const metrics: DesignVariant["metrics"] = {
      footprint: round(footprint, 1), bcr: round((footprint / site.area) * 100, 1), gfa: round(gfa, 1), farArea: round(farArea, 1), far: round((farArea / site.area) * 100, 1),
      height: round(roofZ, 2), floorsAbove: floors.length, housingFloors, units: unitSpaces.length, exclusiveTotal: round(units.reduce((a, u) => a + u.exclusive, 0), 1),
      parkingRequired: required, parkingProvided: stalls.length, landscapeRequired: round(landscapeNeed, 1), landscapeProvided: round(landscapeArea, 1), type,
    };
    const by = [...limitedBy];
    const variant: DesignVariant = {
      id: strategy, strategy, label: STRATEGY_LABEL[strategy],
      summary: `지상 ${floors.length}층${b.ground === "필로티주차" && b.use === "다세대주택" ? "(1층 필로티 주차)" : b.ground === "근린생활시설" && b.use === "다세대주택" ? "(1층 근린생활시설)" : ""} · ${unitSpaces.length ? `${unitSpaces.length}세대 · ` : ""}연면적 ${round(gfa, 0)}㎡ · 용적률 ${metrics.far}% · 건폐율 ${metrics.bcr}%`,
      floors, core, stalls, landscape, roofZ, metrics, limitedBy: by, warnings,
    };
    return next.length ? { ok: false, next, partial: variant } : { ok: true, variant };
  }
}

/** One variant: search over stricter tweaks (fewer floors / smaller plates) and keep the feasible one with the most floor area. */
export function generateVariant(site: DesignSite, l: DesignLimits, b: DesignBrief, strategy: Strategy, t: Tweak = {}): DesignVariant | { error: string; limitedBy: string[] } {
  const f = siteFrame(ccw(site.polygon));
  const queue: Tweak[] = [{ ...t }];
  const seen = new Set<string>();
  let best: DesignVariant | null = null, partial: DesignVariant | null = null, err: { error: string; limitedBy: string[] } | null = null;
  for (let evals = 0; queue.length && evals < 40;) {
    const tw = queue.shift()!;
    const key = JSON.stringify({ ...tw, because: undefined, capReason: undefined, bcrScale: tw.bcrScale ? Math.round(tw.bcrScale * 1000) : undefined });
    if (seen.has(key)) continue;
    seen.add(key); evals++;
    const r = buildOnce(site, l, b, f, strategy, tw);
    if ("error" in r) { err ??= r; continue; }
    if (r.ok) { if (!best || r.variant.metrics.gfa > best.metrics.gfa + 0.5) best = r.variant; continue; }
    if (r.partial && (!partial || r.partial.metrics.gfa > partial.metrics.gfa)) partial = r.partial;
    queue.push(...r.next);
  }
  return best || partial || err || { error: "주차·조경을 맞추며 줄여도 배치되지 않습니다.", limitedBy: [] };
}

export function generateAll(site: DesignSite, l: DesignLimits, b: DesignBrief, tweaks: Partial<Record<Strategy, Tweak>> = {}) {
  return (["max", "box", "relaxed"] as Strategy[]).map(s => ({ strategy: s, result: generateVariant(site, l, b, s, tweaks[s]) }));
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
