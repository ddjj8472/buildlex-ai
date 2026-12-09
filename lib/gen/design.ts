// 매스(층별 바닥판) 결정 + 평면·IFC 생성.
//
// 좌표: 대지 왼쪽 아래 (0,0), x = 동쪽(도로와 나란히), y = 정북. 도로는 남측(y = 0)에 접한다고 본다.
// 모든 판단은 "법규를 넘지 않는 쪽"으로 내린다:
//   • 층별 바닥판 북측 끝 = 정북 대지경계선 − 그 층 최고 높이의 일조 이격(10m 이하 1.5m, 초과 h/2) → 자동 계단식 셋백
//   • 1층 바닥판 면적 ≤ 건폐율 한도, 층 면적 합계 ≤ 용적률 한도(산정 오차만큼 여유)
//   • 주택 정의(다세대 4개 층·660㎡ 등)를 넘는 층·면적은 만들지 않음
//   • 조경 면적이 모자라면 건물 폭을 줄이고, 주차가 모자라면 세대수(주택)·층수(그 밖)를 줄임
//   • 계단 단높이·단너비·계단참, 복도 유효너비, 창 면적, 난간 높이, 주출입구 폭은 처음부터 기준 이상 치수
import { northSetback } from "./envelope.ts";
import { IfcWriter, type P2 } from "./ifc-writer.ts";
import type { Concept, DesignBrief, FloorPlate, LegalEnvelope, Massing, Rect, Tuning } from "./types.ts";

export const T = 0.2;          // 벽 두께
export const STAIR_W = 3.2;    // 계단실 안목 폭(경간 1.25m × 2 + 사이 0.5m + 여유)
const FLIGHT_W = 1.25;
const TREAD = 0.27;
const FLOOR_ZONE = 1.3;        // 계단실 안 층 레벨 영역(출입문 앞)
const MIN_NORTH = 4.0;         // 북측 세대 최소 안목 깊이
const MAX_NORTH = 7.0;
const MIN_UNIT = 4.0;          // 세대·실 최소 폭

const r2 = (x: number) => Math.round(x * 100) / 100;
const snap = (x: number, s = 0.05) => Math.round(x / s) * s;
const rect = (x0: number, y0: number, x1: number, y1: number): P2[] => [[x0, y0], [x1, y0], [x1, y1], [x0, y1]];
const roundParking = (x: number) => (x - Math.floor(x) >= 0.5 ? Math.ceil(x) : Math.floor(x));

export function defaultTuning(c: Concept): Tuning {
  return { depthScale: 1, farScale: 1, northMargin: 0.1, sideMin: 1.0, corridor: 2.4, windowFactor: 1, stairs: 1, railing: 1.2, mainDoor: 1.5, stall: [2.5, 5.0], pilotis: c.pilotis };
}

/** 남측 세대 밴드 안목 깊이(계단실 길이) */
const southDepth = (env: LegalEnvelope) => (env.useKind === "housing" ? 6.6 : 7.2);
const corridorSingle = (t: Tuning) => Math.max(1.6, t.corridor - 0.8);
const depthSingle = (sd: number, t: Tuning) => T + sd + T + corridorSingle(t) + T;
const depthDouble = (sd: number, t: Tuning, n: number) => T + sd + T + t.corridor + T + n + T;

/** 허용 깊이 → 실제 평면이 되는 깊이(편복도 또는 중복도+북측 세대). */
function snapDepth(d: number, sd: number, t: Tuning): { depth: number; double: boolean } | null {
  if (d >= depthDouble(sd, t, MIN_NORTH)) return { depth: snap(Math.min(d, depthDouble(sd, t, MAX_NORTH)) - 0.025, 0.05), double: true };
  if (d >= depthSingle(sd, t)) return { depth: depthSingle(sd, t), double: false };
  return null;
}

/** 계단실 위치. 필로티는 전면 주차 폭을 넓히려고 코어를 동측 끝에 붙인다. */
function stairPositions(x0: number, x1: number, n: number, atEnd: boolean): number[] {
  const L = x1 - x0;
  if (n === 1 && atEnd) return [r2(x1 - T - STAIR_W)];
  const centres = n === 1 ? [x0 + L / 2] : [x0 + L * 0.25, x0 + L * 0.75];
  return centres.map(c => snap(c - STAIR_W / 2));
}

/** 계단실을 뺀 남측 밴드 구간들(안목). */
function southSegments(x0: number, x1: number, stairX: number[]): [number, number][] {
  const out: [number, number][] = [];
  let a = x0 + T;
  for (const sx of [...stairX].sort((p, q) => p - q)) { out.push([a, sx - T]); a = sx + STAIR_W + T; }
  out.push([a, x1 - T]);
  return out.filter(([p, q]) => q - p >= 1.0);
}

/** 전용률(세대 실면적 → 전용면적) — 벽체·발코니 제외 근사 */
const EXCLUSIVE = 0.85;

/** 법정 주차대수. 주택: 전용면적 합계 ÷ 면적당 대수와 세대당 하한 중 큰 값(끝수는 1대). */
export function parkingRequired(env: LegalEnvelope, gfa: number, units: number, unitFloorArea = 0): number {
  if (env.parking.per) return roundParking(gfa / env.parking.per);
  const h = env.parking.housing;
  if (!h || units <= 0) return 0;
  const excl = unitFloorArea * EXCLUSIVE;
  const per = excl / units <= 60 ? h.perUnitSmall : h.perUnit;
  const byArea = excl / (excl / units <= 85 ? h.areaSmall : h.areaLarge);
  return Math.ceil(Math.max(units * per, byArea) - 1e-9);
}

type Stall = Massing["stalls"][number];

/** 한 줄 주차: [xa, xb] 구간을 막힌 구간을 피해 구획으로 채운다. */
function fillRow(xa: number, xb: number, y: number, blocked: [number, number][], size: [number, number], level: number, wantDisabled: boolean): Stall[] {
  const [sw, sl] = size;
  const free: [number, number][] = [];
  let a = xa;
  for (const [p, q] of [...blocked].sort((u, v) => u[0] - v[0])) { if (q <= xa || p >= xb) continue; if (p - a > 0) free.push([a, p]); a = Math.max(a, q); }
  if (xb - a > 0) free.push([a, xb]);
  const out: Stall[] = [];
  let disabled = wantDisabled;
  for (const [p, q] of free) {
    let x = p;
    for (;;) {
      const w = disabled ? 3.3 : sw;
      if (x + w > q + 1e-6) break;
      out.push({ x0: r2(x), y0: r2(y), x1: r2(x + w), y1: r2(y + sl), kind: disabled ? "장애인전용" : "일반형", level });
      disabled = false;
      x += w;
    }
  }
  return out;
}

export const BASEMENT_H = 3.3;
const LIFT: Rect = { x0: 0.8, y0: 0.8, x1: 3.8, y1: 6.8 };

type ParkingPlan = { stalls: Stall[]; basements: number; carLift?: Rect; where: string };

/**
 * 주차 배치: ① 전면 한 줄(도로에서 바로 진입) → ② 필로티면 건물 밑 안쪽 줄 + 차로 6m → ③ 그래도 모자라면
 * 카리프트로 잇는 지하주차장(층마다 주차 줄 + 차로 6m 모듈)을 최대 3개 층까지. 필요한 대수만 만든다.
 */
function planParking(W: number, D: number, required: number, core: { x0: number; x1: number; y0: number; y1: number }[], plate: Rect | null, pilotis: boolean, size: [number, number]): ParkingPlan {
  const [, sl] = size;
  const coreX = core.map(c => [c.x0 - 0.3, c.x1 + 0.3] as [number, number]);
  const disabled = required >= 10;
  const surface = (withLift: boolean): Stall[] => {
    const xa = withLift ? LIFT.x1 + 0.2 : 0.5;
    const front = fillRow(xa, W - 0.5, 0.6, pilotis ? coreX : [], size, 0, disabled);
    if (!pilotis || !plate) return front;
    // 필로티 안쪽 줄: 차로(6m) 뒤, 건물 밑, 코어 서측까지. 진입 차로는 서측 끝 3m(전면 줄에서 비움).
    const yb = 0.6 + sl + 6.0;
    if (yb + sl > plate.y1 - 0.2) return front;
    const coreW = Math.min(...core.map(c => c.x0)) - 0.4;
    const driveway: [number, number] = [0.5, 3.6];
    const front2 = withLift ? front : fillRow(0.5, W - 0.5, 0.6, [...coreX, driveway], size, 0, disabled);
    const back = fillRow(Math.max(plate.x0 + 0.6, 0.5), Math.min(coreW, plate.x1 - 0.6), yb, [], size, 0, false);
    return [...front2, ...back];
  };
  let stalls = surface(false);
  if (stalls.length >= required) return { stalls: stalls.slice(0, required), basements: 0, where: pilotis ? "필로티 하부·전면 주차" : "전면 주차" };
  // 지하주차장
  stalls = surface(true);
  const yi0 = 0.8, yi1 = D - 0.8;
  const level = (lv: number): Stall[] => {
    const out: Stall[] = [];
    const block = (y: number) => core.filter(c => y < c.y1 + 1.5 && y + sl > c.y0 - 0.3).map(c => [c.x0 - 0.3, c.x1 + 0.3] as [number, number]);
    let y = yi0, row = 0;
    while (y + sl <= yi1 + 1e-6) {
      const xa = row === 0 ? LIFT.x1 + 0.2 : 0.8;
      out.push(...fillRow(xa, W - 0.8, y, block(y), size, lv, lv === -1 && row === 0 && disabled));
      y += sl;
      // 줄 사이 차로: 줄 2개마다 차로 1개(양쪽 주차)
      if (row % 2 === 0) y += 6.0;
      row++;
    }
    return out;
  };
  let basements = 0;
  while (stalls.length < required && basements < 3) { basements++; stalls.push(...level(-basements)); }
  return { stalls: stalls.slice(0, Math.max(required, 0)), basements, carLift: LIFT, where: `${pilotis ? "필로티·" : ""}전면 + 지하 ${basements}개 층(카리프트)` };
}

// ───────────────────────────── 매스 ─────────────────────────────

type Candidate = { m: Massing; ok: boolean; greenNeed: number };

export function solveMassing(env: LegalEnvelope, concept: Concept, t: Tuning, brief: DesignBrief): Massing {
  const log: string[] = [];
  const roadWidth = brief.roadWidth ?? 6;
  const base = southDepth(env);
  let side = t.sideMin;
  let fallback: Massing | null = null;
  for (let attempt = 0; attempt < 14; attempt++, side += 0.5) {
    if (env.site.width - 2 * side < 8.6) { log.push(`대지 폭 ${r2(env.site.width)}m에서 측면 이격 ${r2(side)}m를 두면 평면(최소 8.6m)이 들어가지 않습니다.`); break; }
    // 남측 세대 깊이(=계단실 길이)를 몇 가지로 바꿔 보고 연면적이 가장 큰 안을 고른다(생성형 탐색).
    const cands = [0, 0.8, 1.6, 2.4].map(d => massingFor(env, concept, t, brief, side, base + d, roadWidth)).filter((c): c is Candidate => !!c);
    const ok = cands.filter(c => c.ok).sort((a, b) => b.m.estGfa - a.m.estGfa || b.m.landscape.provided - a.m.landscape.provided);
    if (ok.length) { ok[0].m.log.unshift(...log); return ok[0].m; }
    const any = cands.sort((a, b) => b.m.estGfa - a.m.estGfa)[0];
    if (any) {
      log.push(`조경 ${r2(any.m.landscape.provided)}㎡ < 필요 ${r2(any.greenNeed)}㎡ → 측면 이격을 ${r2(side + 0.5)}m로 늘려 다시 배치`);
      fallback = { ...any.m, log: [...log, ...any.m.log] };
    }
  }
  return fallback || emptyMassing(log, roadWidth);
}

function massingFor(env: LegalEnvelope, concept: Concept, t: Tuning, brief: DesignBrief, side: number, sd: number, roadWidth: number): Candidate | null {
  const log: string[] = [];
  const { width: W, depth: D, area } = env.site;
  const housing = env.useKind === "housing";
  const pilotis = t.pilotis && housing;
  const H = env.floorHeight, H1 = pilotis ? 3.0 : env.firstFloorHeight;
  const elev = (k: number) => (k <= 1 ? 0 : H1 + (k - 2) * H);
  const cap = Math.min(concept.maxFloors ?? 30, t.floorCap ?? 30);
  const farLimit = (env.far.value / 100) * area * 0.97 * t.farScale;
  const bcrLimit = (env.bcr.value / 100) * area * 0.985;
  const ty = env.typology;

  const avail = W - 2 * side;
  const Lx = snap(Math.max(8.6, Math.min(avail, avail * concept.lengthRatio)));
  const x0 = snap((W - Lx) / 2), x1 = r2(x0 + Lx);
  const stairs = t.stairs === 2 && Lx >= 2 * (STAIR_W + T * 2) + 2 * MIN_UNIT + 2 ? 2 : 1;
  const stairX = stairPositions(x0, x1, stairs, pilotis);
  const y0 = pilotis ? 1.5 : 6.5;

  // 층별 바닥판 — 각 층에서 가장 엄격한 한도를 기록한다.
  const floors: FloorPlate[] = [];
  const coreArea = stairs * ((STAIR_W + 2 * T) * (sd + 2 * T) + (STAIR_W + 2 * T) * 3.0);
  let farSum = pilotis ? coreArea : 0, housingArea = 0, housingFloors = 0, prevDepth = Infinity;
  const first = pilotis ? 2 : 1;
  if (pilotis) floors.push({ index: 1, name: "1층", elevation: 0, height: H1, plate: { x0, y0, x1, y1: y0 }, pilotis: true, doubleLoaded: false, units: 0 });
  for (let k = first; k <= cap; k++) {
    if (housing && ty?.maxHousingFloors && housingFloors >= ty.maxHousingFloors) { log.push(`${ty.label.split(":")[0]} 정의(주택 층수 ${ty.maxHousingFloors}개 층 이하)에서 멈춤`); break; }
    const top = elev(k + 1);
    const limits: [string, number][] = [
      [top > 10 && env.north ? `정북 일조(높이 ${r2(top)}m → 이격 ${r2(northSetback(env, top))}m)` : "북측 이격", D - Math.max(northSetback(env, top), 1.0) - t.northMargin - y0],
      [`건폐율 ${env.bcr.value}%`, bcrLimit / Lx],
      ["개념 최대 깊이", concept.maxDepth * t.depthScale],
      ["아래층 바닥판", prevDepth],
      [`용적률 ${env.far.value}%`, (farLimit - farSum) / Lx],
    ];
    if (housing && ty?.maxHousingArea) limits.push([`주택 바닥면적 ${ty.maxHousingArea}㎡`, (ty.maxHousingArea * 0.98 - housingArea) / Lx]);
    const [why, want] = limits.reduce((a, b) => (b[1] < a[1] ? b : a));
    const s = snapDepth(want, sd, t);
    if (!s) { log.push(`${k}층: ${why} 한도로 더 올릴 수 없음`); break; }
    floors.push({ index: k, name: `${k}층`, elevation: r2(elev(k)), height: k === 1 ? H1 : H, plate: { x0, y0, x1, y1: r2(y0 + s.depth) }, pilotis: false, doubleLoaded: s.double, units: 0 });
    farSum += Lx * s.depth; prevDepth = s.depth;
    if (housing) { housingArea += Lx * s.depth; housingFloors++; }
    if (k === cap && concept.maxFloors) log.push(`요청 층수 ${concept.maxFloors}층`);
  }
  if (pilotis && floors.length > 1) floors[0].plate = { ...floors[1].plate };
  const occupied = floors.filter(f => !f.pilotis);
  if (!occupied.length) return null;

  // 세대·실 용량
  const segs = southSegments(x0, x1, stairX);
  const capacityOf = (f: FloorPlate) => segs.reduce((a, [p, q]) => a + Math.max(1, Math.floor((q - p) / MIN_UNIT)), 0) + (f.doubleLoaded ? Math.floor((Lx - 2 * T) / MIN_UNIT) : 0);
  const autoOf = (f: FloorPlate) => segs.reduce((a, [p, q]) => a + Math.max(1, Math.round((q - p) / 7)), 0) + (f.doubleLoaded ? Math.max(1, Math.round((Lx - 2 * T) / 7.5)) : 0);
  const caps = occupied.map(capacityOf);
  const totalCap = caps.reduce((a, b) => a + b, 0);
  const gfaOf = (fs: FloorPlate[]) => fs.reduce((a, f) => a + (f.pilotis ? coreArea : (f.plate.x1 - f.plate.x0) * (f.plate.y1 - f.plate.y0)), 0);
  // 세대 실면적 합계 ≈ 바닥판 − 복도·계단실
  const unitAreaOf = (fs: FloorPlate[]) => fs.filter(f => !f.pilotis).reduce((a, f) => a + (f.plate.x1 - f.plate.x0 - 2 * T) * (f.plate.y1 - f.plate.y0 - 3 * T - (f.doubleLoaded ? T + t.corridor : corridorSingle(t))) - stairs * STAIR_W * sd, 0);

  // 주차: 전면 → 필로티 안쪽 줄 → 지하(카리프트). 주택은 그래도 모자라면 세대수, 그 밖은 층수를 줄인다.
  const yA = y0 + T + sd + T / 2;
  const core = stairX.map(sx => ({ x0: sx - T, x1: sx + STAIR_W + T, y0, y1: yA + T / 2 }));
  const platePk = occupied[0].plate;
  const park = (req: number) => planParking(W, D, req, core, platePk, pilotis, t.stall);
  let target = housing ? (brief.units ?? occupied.reduce((a, f) => a + autoOf(f), 0)) : 0;
  if (housing) {
    if (ty?.maxUnits && target > ty.maxUnits) { log.push(`${ty.label.split(":")[0]} 정의로 ${ty.maxUnits}세대 이하`); target = ty.maxUnits; }
    if (t.unitCap !== undefined) target = Math.min(target, t.unitCap);
    if (target > totalCap) { log.push(`평면에 들어가는 세대가 ${totalCap}세대라 ${target} → ${totalCap}세대`); target = totalCap; }
    const ua = unitAreaOf(floors);
    let n = target;
    while (n > 1 && park(parkingRequired(env, 0, n, ua)).stalls.length < parkingRequired(env, 0, n, ua)) n--;
    if (n < target) log.push(`주차(지하 3개 층까지) 안에서 법정 대수를 맞추려고 ${target} → ${n}세대`);
    target = Math.max(1, n);
  } else {
    while (occupied.length > 1 && park(parkingRequired(env, gfaOf(floors), 0)).stalls.length < parkingRequired(env, gfaOf(floors), 0)) { const cut = floors.pop()!; occupied.pop(); log.push(`주차 한도로 ${cut.name} 제외`); }
  }
  if (housing) {
    let left = target;
    occupied.forEach((f, i) => { const rest = occupied.length - i; const n = Math.min(caps[i], Math.max(1, Math.round(left / rest))); f.units = n; left -= n; });
    for (let i = 0; left > 0 && i < occupied.length * 6; i++) { const j = i % occupied.length; if (occupied[j].units < caps[j]) { occupied[j].units++; left--; } }
  } else occupied.forEach((f, i) => { f.units = Math.min(caps[i], autoOf(f)); });
  const units = housing ? occupied.reduce((a, f) => a + f.units, 0) : 0;

  const gfa = gfaOf(floors);
  const required = parkingRequired(env, gfa, units, unitAreaOf(floors));
  const pk = park(required);
  const stalls = pk.stalls;
  if (pk.basements) {
    log.push(`법정 주차 ${required}대 → 지하주차장 ${pk.basements}개 층(카리프트) 추가`);
    for (let b = pk.basements; b >= 1; b--) floors.unshift({ index: -b, name: `지하${b}층`, elevation: r2(-BASEMENT_H * b), height: BASEMENT_H, plate: { x0: 0.5, y0: 0.5, x1: r2(W - 0.5), y1: r2(D - 0.5) }, pilotis: false, basement: true, doubleLoaded: false, units: 0 });
  }

  // 조경: 북측·동서측 남는 땅(주차·건물과 겹치지 않게)
  const y1max = Math.max(...occupied.map(f => f.plate.y1));
  const surfaceStalls = stalls.filter(x => x.level === 0);
  const sideStart = Math.max(y0, surfaceStalls.length || pk.carLift ? 0.6 + t.stall[1] + 0.3 : y0);
  const greens: Rect[] = [];
  if (D - 0.2 - (y1max + 0.3) >= 0.8) greens.push({ x0: 0.2, y0: r2(y1max + 0.3), x1: r2(W - 0.2), y1: r2(D - 0.2) });
  if (x0 - 0.5 >= 0.8 && y1max + 0.3 - sideStart >= 1) {
    greens.push({ x0: 0.2, y0: r2(sideStart), x1: r2(x0 - 0.3), y1: r2(y1max + 0.3) });
    greens.push({ x0: r2(x1 + 0.3), y0: r2(sideStart), x1: r2(W - 0.2), y1: r2(y1max + 0.3) });
  }
  const greenArea = greens.reduce((a, g) => a + (g.x1 - g.x0) * (g.y1 - g.y0), 0);
  const greenNeed = (env.landscape.percent / 100) * area * concept.greenBoost;
  const topF = floors[floors.length - 1];
  const m: Massing = {
    floors, stairs, x0, x1, y0, southDepth: r2(sd), corridor: t.corridor, height: r2(topF.elevation + topF.height), basements: pk.basements, carLift: pk.carLift,
    estFootprint: r2(Lx * (y1max - y0)), estGfa: r2(gfa), estFarArea: r2(gfa),
    stairX, stalls, greens,
    parking: { required, provided: stalls.length, where: pk.where },
    landscape: { required: r2((env.landscape.percent / 100) * area), provided: r2(greenArea) },
    roadWidth, log,
  };
  return { m, ok: greenArea + 1e-6 >= greenNeed, greenNeed };
}

function emptyMassing(log: string[], roadWidth: number): Massing {
  return { floors: [], stairs: 1, x0: 0, x1: 0, y0: 0, southDepth: 0, corridor: 0, height: 0, basements: 0, estFootprint: 0, estGfa: 0, estFarArea: 0, stairX: [], stalls: [], greens: [], parking: { required: 0, provided: 0, where: "" }, landscape: { required: 0, provided: 0 }, roadWidth, log };
}

// ───────────────────────────── 평면 + IFC ─────────────────────────────

type Unit = { x0: number; x1: number; y0: number; y1: number; band: "S" | "N" };

/** 구간 [p,q]를 n개 실로 나눈 경계(벽 중심선) */
function splitSegment(p: number, q: number, n: number): number[] {
  const out = [p];
  for (let i = 1; i < n; i++) out.push(snap(p + ((q - p) * i) / n));
  out.push(q);
  return out;
}

export function buildIfc(env: LegalEnvelope, m: Massing, concept: Concept, t: Tuning, brief: DesignBrief, seed = 7): string {
  const { width: W, depth: D, area } = env.site;
  const housing = env.useKind === "housing";
  const units = m.floors.reduce((a, f) => a + (housing ? f.units : 0), 0);
  const w = new IfcWriter(`생성 설계안 · ${concept.name}`, `BuildLex AI 생성형 설계 — ${brief.text.slice(0, 120)}`, seed);
  w.site("대지", rect(0, 0, W, D), {
    대지위치: env.region?.label || brief.location || "미상", 용도지역: env.zone, 대지면적: area,
    전면도로폭: m.roadWidth, 접도길이: W,
  });
  w.building(`${concept.name}`, {
    주용도: env.use, ...(housing ? { 세대수: units, 사업계획승인대상: units >= 30 } : {}),
    주요구조부내화: true, 구조: "철근콘크리트조",
  });
  const c = T / 2;
  const top = m.floors[m.floors.length - 1];
  // 슬래브 구멍: 계단실(아래층이 있는 모든 층), 카리프트(그 구멍을 실제로 품는 슬래브만 — 지하층·1층 바닥)
  const inside = (h: Rect, r: Rect) => h.x0 > r.x0 + 0.05 && h.x1 < r.x1 - 0.05 && h.y0 > r.y0 + 0.05 && h.y1 < r.y1 - 0.05;
  const holesFor = (i: number, slab: Rect) => (i > 0 ? [
    ...m.stairX.map(sx => ({ x0: sx, y0: m.y0 + T, x1: sx + STAIR_W, y1: m.y0 + T + m.southDepth })),
    ...(m.carLift ? [m.carLift] : []),
  ].filter(h => inside(h, slab)).map(h => rect(h.x0, h.y0, h.x1, h.y1)) : []);
  const storeyOfLevel = (lv: number) => (lv === 0 ? "1층" : `지하${-lv}층`);

  for (let i = 0; i < m.floors.length; i++) {
    const f = m.floors[i];
    const st = w.storey(f.name, f.elevation, { 층용도: f.pilotis ? "필로티(주차장)" : f.basement ? "주차장" : env.use });
    const { x0, y0, x1, y1 } = f.plate;
    const wh = f.height - 0.2;
    // 바닥: 아래층 바닥판까지 덮는다(셋백된 아래층의 지붕 = 이 층 레벨의 테라스).
    const below = i > 0 ? m.floors[i - 1].plate : f.plate;
    const slabRect = i > 0 && !m.floors[i - 1].pilotis ? below : f.plate;
    w.slab(st, rect(slabRect.x0, slabRect.y0, slabRect.x1, slabRect.y1), 0, i ? 0.2 : 0.4, holesFor(i, slabRect), i ? "바닥 슬래브" : "기초 슬래브", i ? "FLOOR" : "BASESLAB");
    const yA = m.y0 + T + m.southDepth + c;        // 복도 남측 벽 중심(모든 층 같은 코어)
    const corrW = f.doubleLoaded ? t.corridor : corridorSingle(t);
    const corrY0 = yA + c, corrY1 = f.doubleLoaded ? corrY0 + corrW : y1 - T;
    const yB = corrY1 + c;                          // 복도 북측 벽 중심(중복도)

    // 테라스 난간(아래층 지붕 북측 가장자리)
    if (i > 0 && !m.floors[i - 1].pilotis && !m.floors[i - 1].basement && !f.basement && below.y1 > y1 + 0.5) {
      w.railing(st, below.x0 + 0.05, below.y1 - 0.15, below.x1 - 0.05, below.y1 - 0.05, 0, t.railing, t.railing, "옥상", concept.terraces ? "테라스 난간" : "옥상 난간");
      w.railing(st, below.x0 + 0.05, y1, below.x0 + 0.15, below.y1 - 0.15, 0, t.railing, t.railing, "옥상", "테라스 난간");
      w.railing(st, below.x1 - 0.15, y1, below.x1 - 0.05, below.y1 - 0.15, 0, t.railing, t.railing, "옥상", "테라스 난간");
    }

    if (f.basement) {
      basementFloor(w, st, f, m, wh, yA);
    } else if (f.pilotis) {
      pilotisFloor(w, st, f, m, t, wh, yA);
    } else {
      // 외벽
      const S = w.wall(st, [x0, y0 + c], [x1, y0 + c], T, wh, true, "외벽-남");
      w.wall(st, [x1 - c, y0 + T], [x1 - c, y1 - T], T, wh, true, "외벽-동");
      const N = w.wall(st, [x1, y1 - c], [x0, y1 - c], T, wh, true, "외벽-북");
      const Ww = w.wall(st, [x0 + c, y1 - T], [x0 + c, y0 + T], T, wh, true, "외벽-서");
      // 복도 벽
      const A = w.wall(st, [x0 + T, yA], [x1 - T, yA], T, wh, false, "복도 벽(남)");
      const B = f.doubleLoaded ? w.wall(st, [x0 + T, yB], [x1 - T, yB], T, wh, false, "복도 벽(북)") : undefined;
      w.space(st, `${f.index}00`, "복도", rect(x0 + T, corrY0, x1 - T, corrY1), wh, { 실용도: "복도" });
      // 계단실
      for (const sx of m.stairX) {
        w.wall(st, [sx - c, y0 + T], [sx - c, yA - c], T, wh, false, "계단실 벽");
        w.wall(st, [sx + STAIR_W + c, y0 + T], [sx + STAIR_W + c, yA - c], T, wh, false, "계단실 벽");
        w.door(st, A, sx + STAIR_W / 2 - 0.5 - (x0 + T), 1.0, { name: "계단실 출입문" });
        w.space(st, `${f.index}S${m.stairX.indexOf(sx) + 1}`, "계단실", rect(sx, y0 + T, sx + STAIR_W, yA - c), wh, { 실용도: "계단실" });
      }
      // 세대·실
      const segs = southSegments(x0, x1, m.stairX);
      const southLen = segs.reduce((a, [p, q]) => a + q - p, 0);
      const northLen = f.doubleLoaded ? x1 - x0 - 2 * T : 0;
      let nN = f.doubleLoaded ? Math.min(Math.floor(northLen / MIN_UNIT), Math.round(f.units * northLen / (southLen + northLen))) : 0;
      let nS = f.units - nN;
      const capS = segs.reduce((a, [p, q]) => a + Math.max(1, Math.floor((q - p) / MIN_UNIT)), 0);
      if (nS > capS) { nN += nS - capS; nS = capS; }
      if (nS < segs.length) nS = segs.length; // 구간마다 최소 1실
      const unitsList: Unit[] = [];
      // 남측: 구간 길이 비례로 배분
      const shares = segs.map(([p, q]) => ((q - p) / southLen) * nS);
      const counts = shares.map(s => Math.max(1, Math.floor(s)));
      while (counts.reduce((a, b) => a + b, 0) < nS) { const k = shares.map((s, j) => s - counts[j]).reduce((bi, v, j, arr) => (v > arr[bi] ? j : bi), 0); counts[k]++; shares[k] = -1; }
      segs.forEach(([p, q], j) => {
        const cuts = splitSegment(p - c, q + c, counts[j]);
        for (let u = 0; u < counts[j]; u++) unitsList.push({ x0: cuts[u] + c, x1: cuts[u + 1] - c, y0: y0 + T, y1: yA - c, band: "S" });
        for (let u = 1; u < counts[j]; u++) w.wall(st, [cuts[u], y0 + T], [cuts[u], yA - c], T, wh, false, housing ? "세대 경계벽" : "칸막이벽");
      });
      if (f.doubleLoaded && nN > 0) {
        const cuts = splitSegment(x0 + c, x1 - c, nN);
        for (let u = 0; u < nN; u++) unitsList.push({ x0: cuts[u] + c, x1: cuts[u + 1] - c, y0: yB + c, y1: y1 - T, band: "N" });
        for (let u = 1; u < nN; u++) w.wall(st, [cuts[u], yB + c], [cuts[u], y1 - T], T, wh, false, housing ? "세대 경계벽" : "칸막이벽");
      } else if (f.doubleLoaded) {
        unitsList.push({ x0: x0 + T, x1: x1 - T, y0: yB + c, y1: y1 - T, band: "N" });
      }
      unitsList.forEach((u, n) => {
        const no = `${f.index}${String(n + 1).padStart(2, "0")}`;
        const roomName = housing ? "거실" : env.useKind === "retail" ? (f.index === 1 ? "근린생활시설" : "사무실") : "사무실";
        w.space(st, no, roomName, rect(u.x0, u.y0, u.x1, u.y1), wh, { 실용도: "거실", ...(housing ? { 세대번호: `${no}호` } : {}) });
        // 출입문: 복도 쪽 벽
        const doorW = housing ? 0.9 : 1.0;
        const dx = Math.min(u.x0 + 0.5, u.x1 - doorW - 0.3);
        if (u.band === "S") {
          // 계단실 출입문과 겹치지 않게
          w.door(st, A, dx - (x0 + T), doorW, { name: housing ? "세대 현관문" : "출입문" });
        } else if (B) w.door(st, B, dx - (x0 + T), doorW, { name: housing ? "세대 현관문" : "출입문" });
        // 창: 바닥면적 × 1/10 × 여유
        const roomArea = (u.x1 - u.x0) * (u.y1 - u.y0);
        const need = roomArea * 0.1 * 1.25 * t.windowFactor;
        const maxW = Math.max(0.6, u.x1 - u.x0 - 0.8);
        let hgt = 1.5, sill = 0.9;
        let ww = need / hgt;
        if (ww > maxW) { hgt = Math.min(wh - 0.5, 1.9); sill = 0.5; ww = Math.min(maxW, need / hgt); }
        ww = snap(Math.max(0.9, ww));
        const cx = (u.x0 + u.x1) / 2;
        if (u.band === "S") w.window(st, S, cx - ww / 2 - x0, ww, sill, hgt);
        else w.window(st, N, x1 - (cx + ww / 2), ww, sill, hgt);
      });
      // 주출입구(1층): 서측 외벽, 복도 끝
      if (f.index === 1) {
        const dw = Math.min(t.mainDoor, corrW - 0.1);
        w.door(st, Ww, (y1 - T) - corrY1 + (corrY1 - corrY0 - dw) / 2, dw, { height: 2.4, external: true, main: true, name: "주출입구" });
      }
    }

    // 계단(최상층 제외)
    if (f !== top) {
      for (const sx of m.stairX) addStair(w, st, sx, m.y0 + T, yA - c, f.height, t);
    }
  }

  // 지붕
  const roofElev = top.elevation + top.height;
  const roof = w.storey("지붕", roofElev);
  const p = top.plate;
  w.slab(roof, rect(p.x0, p.y0, p.x1, p.y1), 0, 0.2, [], "지붕 슬래브", "ROOF");
  const rh = t.railing;
  w.railing(roof, p.x0 + 0.05, p.y0 + 0.05, p.x1 - 0.05, p.y0 + 0.15, 0, rh, rh, "옥상", "옥상 난간");
  w.railing(roof, p.x0 + 0.05, p.y1 - 0.15, p.x1 - 0.05, p.y1 - 0.05, 0, rh, rh, "옥상", "옥상 난간");
  w.railing(roof, p.x0 + 0.05, p.y0 + 0.15, p.x0 + 0.15, p.y1 - 0.15, 0, rh, rh, "옥상", "옥상 난간");
  w.railing(roof, p.x1 - 0.15, p.y0 + 0.15, p.x1 - 0.05, p.y1 - 0.15, 0, rh, rh, "옥상", "옥상 난간");

  // 주차(층별)·카리프트·조경(1층 소속)
  m.stalls.forEach((s, k) => w.proxy(storeyOfLevel(s.level), `주차구획 ${k + 1}`, s.x0, s.y0, s.x1, s.y1, 0, 0.02, `주차구획(${s.kind})`, { 실용도: "주차구획", 주차형식: s.kind }));
  if (m.carLift) { const L = m.carLift; w.proxy("1층", "카리프트 승강장", L.x0, L.y0, L.x1, L.y1, 0, 0.02, "카리프트(자동차용 승강기)"); }
  m.greens.forEach((r, k) => w.proxy("1층", `조경 ${k + 1}`, r.x0, r.y0, r.x1, r.y1, -0.3, 0, "조경", { 실용도: "조경" }));
  return w.toString();
}

/** 반계단: 서쪽 경간이 남쪽으로 오르고 계단참에서 돌아 동쪽 경간이 북쪽(출입문 쪽)으로 오른다. */
function addStair(w: IfcWriter, st: string, sx: number, ry0: number, ry1: number, h: number, t: Tuning) {
  const half = h / 2;
  const riserMax = 0.175;
  const r = Math.ceil(half / riserMax - 1e-9);
  const riser = half / r;
  const run = (r - 1) * TREAD;
  const yl = ry1 - FLOOR_ZONE - run;               // 계단참 북측 끝
  const f1 = w.flight(st, [sx + 0.1 + FLIGHT_W, ry1 - FLOOR_ZONE], [0, -1], FLIGHT_W, r, riser, TREAD, 0, "계단 경간 1");
  const land = w.slab(st, rect(sx, ry0, sx + STAIR_W, yl), half, 0.2, [], "계단참", "LANDING", false);
  const f2 = w.flight(st, [sx + STAIR_W - 0.1 - FLIGHT_W, yl], [0, 1], FLIGHT_W, r, riser, TREAD, half, "계단 경간 2");
  const xm = sx + STAIR_W / 2;
  const rail = w.railing(st, xm - 0.05, yl, xm + 0.05, ry1 - FLOOR_ZONE, 0, h, 1.0, "계단", "계단 난간", false);
  w.stair(st, [f1, land, f2, rail]);
}

/** 지하주차장 층: 외벽(0.3m) + 계단실 + 카리프트 + 주차장 실. */
function basementFloor(w: IfcWriter, st: string, f: FloorPlate, m: Massing, wh: number, yA: number) {
  const { x0, y0, x1, y1 } = f.plate;
  const t3 = 0.3, c3 = t3 / 2, c = T / 2;
  w.wall(st, [x0, y0 + c3], [x1, y0 + c3], t3, wh, true, "지하 외벽-남");
  w.wall(st, [x1 - c3, y0 + t3], [x1 - c3, y1 - t3], t3, wh, true, "지하 외벽-동");
  w.wall(st, [x1, y1 - c3], [x0, y1 - c3], t3, wh, true, "지하 외벽-북");
  w.wall(st, [x0 + c3, y1 - t3], [x0 + c3, y0 + t3], t3, wh, true, "지하 외벽-서");
  m.stairX.forEach((sx, k) => {
    w.wall(st, [sx - T, m.y0 + c], [sx + STAIR_W + T, m.y0 + c], T, wh, false, "계단실 벽(남)");
    w.wall(st, [sx - c, m.y0 + T], [sx - c, yA + c], T, wh, false, "계단실 벽(서)");
    w.wall(st, [sx + STAIR_W + c, m.y0 + T], [sx + STAIR_W + c, yA + c], T, wh, false, "계단실 벽(동)");
    const A = w.wall(st, [sx, yA], [sx + STAIR_W, yA], T, wh, false, "계단실 벽(북)");
    w.door(st, A, STAIR_W / 2 - 0.5, 1.0, { name: "계단실 출입문(방화문)" });
    w.space(st, `${f.name}S${k + 1}`, "계단실", rect(sx, m.y0 + T, sx + STAIR_W, yA - c), wh, { 실용도: "계단실" });
  });
  if (m.carLift) { const L = m.carLift; w.space(st, `${f.name}L`, "카리프트", rect(L.x0, L.y0, L.x1, L.y1), wh, { 실용도: "승강기" }); }
  w.space(st, `${f.name}P`, "지하주차장", rect(x0 + t3, y0 + t3, x1 - t3, y1 - t3), wh, { 실용도: "주차", 용적률제외: true });
}

/** 필로티 1층: 계단실 + 현관홀 + 기둥만, 나머지는 주차. */
function pilotisFloor(w: IfcWriter, st: string, f: FloorPlate, m: Massing, t: Tuning, wh: number, yA: number) {
  const c = T / 2;
  const { x0, y0, x1, y1 } = f.plate;
  const hallD = 2.6;
  m.stairX.forEach((sx, k) => {
    const xa = sx - c, xb = sx + STAIR_W + c;
    w.wall(st, [xa - c, y0 + c], [xb + c, y0 + c], T, wh, true, "계단실 외벽");
    const west = w.wall(st, [xa, y0 + T], [xa, yA + c + hallD + c], T, wh, true, "계단실·홀 벽(서)");
    w.wall(st, [xb, y0 + T], [xb, yA + c + hallD + c], T, wh, true, "계단실·홀 벽(동)");
    const A = w.wall(st, [sx, yA], [sx + STAIR_W, yA], T, wh, false, "계단실 벽(북)");
    w.wall(st, [xa - c, yA + T + hallD], [xb + c, yA + T + hallD], T, wh, true, "현관홀 외벽");
    w.door(st, A, STAIR_W / 2 - 0.5, 1.0, { name: "계단실 출입문" });
    w.space(st, `1S${k + 1}`, "계단실", rect(sx, y0 + T, sx + STAIR_W, yA - c), wh, { 실용도: "계단실" });
    w.space(st, `1H${k + 1}`, "현관홀", rect(sx, yA + c, sx + STAIR_W, yA + c + hallD), wh, { 실용도: "홀" });
    // 주출입구: 홀 서측 벽(홀 쪽 축 길이 안)
    const westAxisLen = (yA + c + hallD + c) - (y0 + T);
    const dw = Math.min(t.mainDoor, hallD - 0.4);
    if (k === 0) {
      // 서측 벽 축은 남→북: 홀 구간 시작은 yA + c 부근
      const a = (yA + c) - (y0 + T) + (hallD - dw) / 2;
      if (a + dw < westAxisLen) w.door(st, west, a, dw, { height: 2.4, external: true, main: true, name: "주출입구" });
    }
  });
  // 기둥: 네 모서리 + 북측 열(≤ 6.5m 간격)
  const s = 0.5, h = wh + 0.2;
  const cols: P2[] = [[x0 + s / 2, y0 + s / 2], [x1 - s / 2, y0 + s / 2]];
  const nN = Math.max(1, Math.ceil((x1 - x0) / 6.5));
  for (let i = 0; i <= nN; i++) cols.push([x0 + s / 2 + ((x1 - x0 - s) * i) / nN, y1 - s / 2]);
  const inCore = ([cx, cy]: P2) => m.stairX.some(sx => cx > sx - T - 0.6 && cx < sx + STAIR_W + T + 0.6 && cy < yA + T + hallD + 0.6);
  const onStall = ([cx, cy]: P2) => m.stalls.some(r => cx + s / 2 > r.x0 && cx - s / 2 < r.x1 && cy + s / 2 > r.y0 && cy - s / 2 < r.y1);
  cols.filter(p => !inCore(p) && !onStall(p)).forEach(([cx, cy]) => w.column(st, cx, cy, s, h));
}
