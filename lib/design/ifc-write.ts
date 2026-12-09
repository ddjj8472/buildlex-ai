// IFC4 STEP writer for generated designs — written the way Revit exports (millimetre units,
// Site → Building → Storey placements, IfcSpace + BuildLex_KR properties, IfcStair aggregating
// flights and landings, openings filled by doors and windows), so the generated model goes through
// exactly the same reader and rules as an uploaded one. No dependency: plain text output.
import { CORE } from "./generate.ts";
import { area, ccw, contains as pointIn, dot, len, mul, perp, sub, unit } from "./geom2d.ts";
import type { DesignBrief, DesignSite, DesignVariant, Floor, Vec2 } from "./types.ts";

const MM = 1000;
const SLAB = 0.2;
const WALL = 0.2;

/** STEP string literal with ISO-10303-21 \X2\ encoding for non-ASCII text. */
export function stepString(s: string): string {
  let out = "", wide = "";
  const flush = () => { if (wide) { out += `\\X2\\${wide}\\X0\\`; wide = ""; } };
  for (const ch of s) {
    const code = ch.codePointAt(0)!;
    if (code >= 0x20 && code < 0x7f) { flush(); out += ch === "'" ? "''" : ch === "\\" ? "\\\\" : ch; }
    else for (let i = 0; i < ch.length; i++) wide += ch.charCodeAt(i).toString(16).toUpperCase().padStart(4, "0");
  }
  flush();
  return `'${out}'`;
}

const B64 = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz_$";
function guidFrom(n: number, seed: number): string {
  // 128 bits from a small deterministic PRNG (mulberry32), packed the IFC way (22 chars).
  let s = (seed ^ (n * 0x9e3779b1)) >>> 0;
  const rnd = () => { s = (s + 0x6d2b79f5) >>> 0; let t = s; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0); };
  const bytes = Array.from({ length: 16 }, () => rnd() & 0xff);
  let bits = "";
  for (const b of bytes) bits += b.toString(2).padStart(8, "0");
  bits = "0000" + bits; // 132 bits → 22 × 6
  let out = "";
  for (let i = 0; i < 22; i++) out += B64[parseInt(bits.slice(i * 6, i * 6 + 6), 2)];
  return out;
}

const num = (x: number) => { const v = Math.round(x * 10) / 10; return Number.isInteger(v) ? `${v}.` : `${v}`; };

class Step {
  lines: string[] = [];
  n = 0;
  g = 0;
  constructor(private seed: number) {}
  add(body: string): number { this.n++; this.lines.push(`#${this.n}=${body};`); return this.n; }
  guid() { return stepString(guidFrom(++this.g, this.seed)); }
  pt3(x: number, y: number, z: number) { return this.add(`IFCCARTESIANPOINT((${num(x * MM)},${num(y * MM)},${num(z * MM)}))`); }
  pt2(x: number, y: number) { return this.add(`IFCCARTESIANPOINT((${num(x * MM)},${num(y * MM)}))`); }
  dir(...v: number[]) { return this.add(`IFCDIRECTION((${v.map(x => (Number.isInteger(x) ? `${x}.` : `${x}`)).join(",")}))`); }
  axis(o: [number, number, number] = [0, 0, 0], z: number[] = [0, 0, 1], x: number[] = [1, 0, 0]) { return this.add(`IFCAXIS2PLACEMENT3D(#${this.pt3(...o)},#${this.dir(...z)},#${this.dir(...x)})`); }
  placement(rel: number | null, o: [number, number, number] = [0, 0, 0]) { return this.add(`IFCLOCALPLACEMENT(${rel ? `#${rel}` : "$"},#${this.axis(o)})`); }
  polyline(pts: Vec2[]) { const ids = [...pts, pts[0]].map(p => `#${this.pt2(p[0], p[1])}`); return this.add(`IFCPOLYLINE((${ids.join(",")}))`); }
  profile(pts: Vec2[], holes: Vec2[][] = []) {
    const outer = this.polyline(ccw(pts));
    return holes.length ? this.add(`IFCARBITRARYPROFILEDEFWITHVOIDS(.AREA.,$,#${outer},(${holes.map(h => `#${this.polyline(ccw(h))}`).join(",")}))`) : this.add(`IFCARBITRARYCLOSEDPROFILEDEF(.AREA.,$,#${outer})`);
  }
  extrude(pts: Vec2[], z0: number, dz: number, holes: Vec2[][] = []) {
    return this.add(`IFCEXTRUDEDAREASOLID(#${this.profile(pts, holes)},#${this.axis([0, 0, z0])},#${this.dir(0, 0, 1)},${num(dz * MM)})`);
  }
}

export type IfcOptions = { name?: string; seed?: number };

/** Generated design → IFC4 text. */
export function designToIfc(site: DesignSite, brief: DesignBrief, v: DesignVariant, opts: IfcOptions = {}): string {
  const s = new Step(opts.seed ?? 20261209);
  const unitsLen = s.add("IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.)");
  const unitsArea = s.add("IFCSIUNIT(*,.AREAUNIT.,$,.SQUARE_METRE.)");
  const unitsVol = s.add("IFCSIUNIT(*,.VOLUMEUNIT.,$,.CUBIC_METRE.)");
  const units = s.add(`IFCUNITASSIGNMENT((#${unitsLen},#${unitsArea},#${unitsVol}))`);
  const ctx = s.add(`IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-05,#${s.axis()},#${s.dir(0, 1)})`);
  const body = s.add(`IFCGEOMETRICREPRESENTATIONSUBCONTEXT('Body','Model',*,*,*,*,#${ctx},$,.MODEL_VIEW.,$)`);
  const plan = s.add(`IFCGEOMETRICREPRESENTATIONCONTEXT($,'Plan',2,1.E-05,#${s.add(`IFCAXIS2PLACEMENT2D(#${s.pt2(0, 0)},#${s.dir(1, 0)})`)},$)`);
  const foot = s.add(`IFCGEOMETRICREPRESENTATIONSUBCONTEXT('FootPrint','Plan',*,*,*,*,#${plan},$,.PLAN_VIEW.,$)`);
  const project = s.add(`IFCPROJECT(${s.guid()},$,${stepString(opts.name || "BuildLex 자동설계")},${stepString(`${v.label} — ${v.summary}`)},$,$,$,(#${ctx},#${plan}),#${units})`);

  const shape = (items: number[]) => s.add(`IFCPRODUCTDEFINITIONSHAPE($,$,(#${s.add(`IFCSHAPEREPRESENTATION(#${body},'Body','SweptSolid',(${items.map(i => `#${i}`).join(",")}))`)}))`);
  const relDefs: string[] = [];
  const pset = (obj: number, name: string, props: [string, string][]) => {
    const ps = s.add(`IFCPROPERTYSET(${s.guid()},$,${stepString(name)},$,(${props.map(([k, val]) => `#${s.add(`IFCPROPERTYSINGLEVALUE(${stepString(k)},$,${val},$)`)}`).join(",")}))`);
    relDefs.push(`IFCRELDEFINESBYPROPERTIES(${s.guid()},$,$,$,(#${obj}),#${ps})`);
  };
  const label = (x: string) => `IFCLABEL(${stepString(x)})`;
  const bool = (x: boolean) => `IFCBOOLEAN(${x ? ".T." : ".F."})`;
  const len_ = (m: number) => `IFCLENGTHMEASURE(${num(m * MM)})`;

  // ── site / building ──
  const sitePl = s.placement(null);
  const siteRep = s.add(`IFCPRODUCTDEFINITIONSHAPE($,$,(#${s.add(`IFCSHAPEREPRESENTATION(#${foot},'FootPrint','Curve2D',(#${s.polyline(site.polygon)}))`)}))`);
  const siteE = s.add(`IFCSITE(${s.guid()},$,${stepString("대지")},$,$,#${sitePl},#${siteRep},$,.ELEMENT.,$,$,$,$,$)`);
  const road = site.roads.length ? Math.max(...site.roads.map(r => r.width)) : undefined;
  const p = ccw(site.polygon);
  const frontage = site.roads.reduce((a, r) => a + len(sub(p[(r.edge + 1) % p.length], p[r.edge])), 0);
  pset(siteE, "BuildLex_KR", [
    ["대지위치", label(site.address || site.regionLabel || "")], ["용도지역", label(site.zone)],
    ["대지면적", `IFCAREAMEASURE(${num(site.area)})`],
    ...(road ? [["전면도로폭", len_(road)] as [string, string], ["접도길이", len_(frontage)] as [string, string], ["도로접변", label(site.roads.map(r => `${r.edge}:${r.width}`).join(","))] as [string, string]] : []),
  ]);
  const bldPl = s.placement(sitePl);
  const bld = s.add(`IFCBUILDING(${s.guid()},$,${stepString(v.metrics.type)},$,$,#${bldPl},$,$,.ELEMENT.,$,$,$)`);
  pset(bld, "BuildLex_KR", [["주용도", label(v.metrics.type)], ["세대수", `IFCCOUNTMEASURE(${v.metrics.units})`], ["주요구조부내화", bool(true)], ["구조", label("철근콘크리트조")]]);
  const agg = (parent: number, kids: number[]) => kids.length && relDefs.push(`IFCRELAGGREGATES(${s.guid()},$,$,$,#${parent},(${kids.map(k => `#${k}`).join(",")}))`);
  agg(project, [siteE]);
  agg(siteE, [bld]);

  // ── storeys ──
  const storeyIds: number[] = [];
  const storeyPl: number[] = [];
  const contained: number[][] = [];
  const spacesOf: number[][] = [];
  const bs = v.basement;
  const off = bs ? 1 : 0;
  const K = (k: number) => k + off;
  if (bs) {
    const pl = s.placement(bldPl, [0, 0, -bs.depth]);
    const st = s.add(`IFCBUILDINGSTOREY(${s.guid()},$,${stepString("지하1층")},$,$,#${pl},$,$,.ELEMENT.,${num(-bs.depth * MM)})`);
    pset(st, "BuildLex_KR", [["층용도", label("주차장")]]);
    storeyIds.push(st); storeyPl.push(pl); contained.push([]); spacesOf.push([]);
  }
  v.floors.forEach(fl => {
    const pl = s.placement(bldPl, [0, 0, fl.z]);
    const st = s.add(`IFCBUILDINGSTOREY(${s.guid()},$,${stepString(`${fl.level}층`)},$,$,#${pl},$,$,.ELEMENT.,${num(fl.z * MM)})`);
    if (fl.use === "근린생활시설" && !/근린/.test(v.metrics.type)) pset(st, "BuildLex_KR", [["층용도", label("제2종 근린생활시설")]]);
    if (fl.use === "오피스텔") pset(st, "BuildLex_KR", [["층용도", label("업무시설(오피스텔)")]]);
    if (fl.level === 1) pset(st, "BuildLex_KR", [["피난층", bool(true)]]);
    storeyIds.push(st); storeyPl.push(pl); contained.push([]); spacesOf.push([]);
  });
  agg(bld, storeyIds);
  const el = (k: number, cls: string, name: string, items: number[], tail: string, opts2: { objectType?: string; contain?: boolean } = {}) => {
    const pl = s.placement(storeyPl[k]);
    const id = s.add(`${cls}(${s.guid()},$,${stepString(name)},$,${opts2.objectType ? stepString(opts2.objectType) : "$"},#${pl},${items.length ? `#${shape(items)}` : "$"},$${tail})`);
    if (opts2.contain !== false) contained[k].push(id);
    return id;
  };
  const box = (pts: Vec2[], z0: number, dz: number) => s.extrude(pts, z0, dz);
  const seg = (a: Vec2, b: Vec2, t: number, inwardOffset = 0): Vec2[] => {
    const d = unit(sub(b, a)), n = perp(d); // left normal = inward for a CCW outline
    const o0 = inwardOffset - t / 2, o1 = inwardOffset + t / 2;
    return [[a[0] + n[0] * o0, a[1] + n[1] * o0], [b[0] + n[0] * o0, b[1] + n[1] * o0], [b[0] + n[0] * o1, b[1] + n[1] * o1], [a[0] + n[0] * o1, a[1] + n[1] * o1]];
  };

  // Openings through a wall that runs a→b (outline, CCW), at distances a0..a1 along it.
  const fill = (k: number, wall: number, a: Vec2, b: Vec2, a0: number, a1: number, z0: number, z1: number, kind: "window" | "door", name: string, extra?: (id: number) => void, external = true, wallOff = 0) => {
    const d = unit(sub(b, a));
    const A: Vec2 = [a[0] + d[0] * a0, a[1] + d[1] * a0], Bp: Vec2 = [a[0] + d[0] * a1, a[1] + d[1] * a1];
    const op = s.add(`IFCOPENINGELEMENT(${s.guid()},$,${stepString("개구부")},$,$,#${s.placement(storeyPl[K(k)])},#${shape([box(seg(A, Bp, WALL + 0.1, wallOff), z0, z1 - z0)])},$,.OPENING.)`);
    relDefs.push(`IFCRELVOIDSELEMENT(${s.guid()},$,$,$,#${wall},#${op})`);
    const pane = box(seg(A, Bp, kind === "door" ? 0.1 : 0.08, wallOff), z0, z1 - z0);
    const w = a1 - a0, h = z1 - z0;
    const id = kind === "door"
      ? el(K(k), "IFCDOOR", name, [pane], `,${num(h * MM)},${num(w * MM)},.DOOR.,$,$`)
      : el(K(k), "IFCWINDOW", name, [pane], `,${num(h * MM)},${num(w * MM)},.WINDOW.,$,$`);
    relDefs.push(`IFCRELFILLSELEMENT(${s.guid()},$,$,$,#${op},#${id})`);
    pset(id, kind === "door" ? "Pset_DoorCommon" : "Pset_WindowCommon", [["IsExternal", bool(external)]]);
    extra?.(id);
  };

  const core = v.core;
  const cu = (pt: Vec2) => dot(sub(pt, core.origin), core.u);
  const cv = (pt: Vec2) => dot(sub(pt, core.origin), core.v);
  const at = (u: number, vv: number): Vec2 => [core.origin[0] + core.u[0] * u + core.v[0] * vv, core.origin[1] + core.u[1] * u + core.v[1] * vv];
  const coreRect = (u0: number, v0: number, u1: number, v1: number): Vec2[] => [at(u0, v0), at(u1, v0), at(u1, v1), at(u0, v1)];
  const L = CORE.landing, W = CORE.wall;
  const sw = CORE.width, cw = core.width, cd = core.depth, lv0 = cd - CORE.liftDepth;
  const stairOpening = coreRect(W, L, sw - W, cd - W);
  const shaftOpening = core.lift ? coreRect(sw, lv0 + W, cw - W, cd - W) : null;
  const holes = [stairOpening, ...(shaftOpening ? [shaftOpening] : [])];

  /** Core walls on one storey: stair (west, east, north) and, with a lift, the shaft (north, east, south with a door). */
  const coreWalls = (k: number, coreH: number) => {
    el(K(k), "IFCWALL", "계단실 벽", [box(coreRect(0, 0, W, cd), 0, coreH)], ",.STANDARD.");
    el(K(k), "IFCWALL", "계단실 벽", [box(coreRect(sw - W, 0, sw, cd), 0, coreH)], ",.STANDARD.");
    el(K(k), "IFCWALL", "계단실 벽", [box(coreRect(W, cd - W, sw - W, cd), 0, coreH)], ",.STANDARD.");
    if (!core.lift) return;
    el(K(k), "IFCWALL", "승강로 벽", [box(coreRect(sw, cd - W, cw, cd), 0, coreH)], ",.STANDARD.");
    el(K(k), "IFCWALL", "승강로 벽", [box(coreRect(cw - W, lv0, cw, cd - W), 0, coreH)], ",.STANDARD.");
    const south = el(K(k), "IFCWALL", "승강로 벽", [box(coreRect(sw, lv0, cw - W, lv0 + W), 0, coreH)], ",.STANDARD.");
    const c = (cw - W - sw) / 2;
    fill(k, south, at(sw, lv0), at(cw - W, lv0), c - 0.45, c + 0.45, 0, 2.1, "door", "승강기 문", undefined, false, W / 2);
  };

  /** Half-turn stair from storey index si (absolute) up to the next one, floor-to-floor H. */
  const makeStair = (si: number, H: number) => {
    const risers = Math.max(2, 2 * Math.ceil(H / CORE.maxRiser / 2));
    const half = risers / 2, riser = H / risers, tread = CORE.tread;
    const run = (half - 1) * tread;
    const stairPl = s.placement(storeyPl[si]);
    const stair = s.add(`IFCSTAIR(${s.guid()},$,${stepString("계단")},$,$,#${stairPl},$,$,.HALF_TURN_STAIR.)`);
    contained[si].push(stair);
    const kids: number[] = [];
    const flight = (start: Vec2, dirv: Vec2, z0: number, name: string) => {
      const prof: [number, number][] = [[0, 0], [0, riser]];
      for (let i = 1; i < half; i++) prof.push([i * tread, i * riser], [i * tread, (i + 1) * riser]);
      prof.push([run, half * riser - 0.3]);
      const pts = [...prof, prof[0]].map(([x, y]) => `#${s.pt2(x, y)}`);
      const prf = s.add(`IFCARBITRARYCLOSEDPROFILEDEF(.AREA.,$,#${s.add(`IFCPOLYLINE((${pts.join(",")}))`)})`);
      const right: Vec2 = [dirv[1], -dirv[0]];
      const pos = s.add(`IFCAXIS2PLACEMENT3D(#${s.pt3(start[0], start[1], z0)},#${s.dir(right[0], right[1], 0)},#${s.dir(dirv[0], dirv[1], 0)})`);
      const solid = s.add(`IFCEXTRUDEDAREASOLID(#${prf},#${pos},#${s.dir(0, 0, 1)},${num(CORE.flight * MM)})`);
      const id = s.add(`IFCSTAIRFLIGHT(${s.guid()},$,${stepString(name)},$,$,#${s.placement(storeyPl[si])},#${shape([solid])},$,${half},${half - 1},${num(riser * MM)},${num(tread * MM)},.STRAIGHT.)`);
      pset(id, "Pset_StairFlightCommon", [["NumberOfRiser", `IFCCOUNTMEASURE(${half})`], ["NumberOfTreads", `IFCCOUNTMEASURE(${half - 1})`], ["RiserHeight", `IFCPOSITIVELENGTHMEASURE(${num(riser * MM)})`], ["TreadLength", `IFCPOSITIVELENGTHMEASURE(${num(tread * MM)})`]]);
      kids.push(id);
    };
    flight(at(W, L), core.v, 0, "계단 경간 1");
    flight(at(sw - W, L + run), mul(core.v, -1), H / 2, "계단 경간 2");
    const landing = s.add(`IFCSLAB(${s.guid()},$,${stepString("계단참")},$,$,#${s.placement(storeyPl[si])},#${shape([s.extrude(coreRect(W, L + run, sw - W, cd - W), H / 2 - 0.15, 0.15)])},$,.LANDING.)`);
    kids.push(landing);
    const rail = s.add(`IFCRAILING(${s.guid()},$,${stepString("계단 난간")},$,$,#${s.placement(storeyPl[si])},#${shape([box(coreRect(sw / 2 - 0.025, L, sw / 2 + 0.025, L + run), 0, H)])},$,.GUARDRAIL.)`);
    pset(rail, "Pset_RailingCommon", [["Height", `IFCPOSITIVELENGTHMEASURE(${num(900)})`]]);
    pset(rail, "BuildLex_KR", [["난간위치", label("계단")]]);
    kids.push(rail);
    agg(stair, kids);
  };

  // ── 지하 1층 주차장 ──
  if (bs) {
    const h = bs.depth;
    el(0, "IFCSLAB", "기초 슬래브", [s.extrude(bs.outline, -SLAB, SLAB)], ",.FLOOR.");
    const o = ccw(bs.outline);
    for (let i = 0; i < o.length; i++) {
      const a = o[i], b = o[(i + 1) % o.length];
      if (len(sub(b, a)) < 0.3) continue;
      const wall = el(0, "IFCWALL", "지하 외벽", [box(seg(a, b, 0.3, 0.15), 0, h - SLAB)], ",.STANDARD.");
      pset(wall, "Pset_WallCommon", [["IsExternal", bool(true)], ["LoadBearing", bool(true)]]);
    }
    coreWalls(-1, h - SLAB);
    const sp = s.add(`IFCSPACE(${s.guid()},$,${stepString("B1-주차장")},$,$,#${s.placement(storeyPl[0])},#${shape([s.extrude(bs.outline, 0, h - SLAB)])},${stepString("주차장")},.ELEMENT.,.SPACE.,$)`);
    spacesOf[0].push(sp);
    pset(sp, "BuildLex_KR", [["실용도", label("주차")], ["용적률제외", bool(true)]]);
    bs.stalls.forEach((st, i) => {
      const id = el(0, "IFCBUILDINGELEMENTPROXY", `지하 주차구획 ${i + 1}`, [box(st, 0, 0.02)], ",.USERDEFINED.", { objectType: "주차구획" });
      pset(id, "BuildLex_KR", [["실용도", label("주차구획")]]);
    });
    // 램프: 도로 쪽에서 지하 바닥까지 내려가는 경사판(단면 = 사다리꼴, 폭 방향으로 압출).
    const r0 = bs.ramp[0], r1 = bs.ramp[1], r3 = bs.ramp[3];
    const du = unit(sub(r1, r0)), Lr = len(sub(r1, r0)), Wr = len(sub(r3, r0));
    const prof: [number, number][] = [[0, h], [Lr, 0], [Lr, -0.2], [0, h - 0.2]];
    const prf = s.add(`IFCARBITRARYCLOSEDPROFILEDEF(.AREA.,$,#${s.add(`IFCPOLYLINE((${[...prof, prof[0]].map(([x, y]) => `#${s.pt2(x, y)}`).join(",")}))`)})`);
    const right: Vec2 = [du[1], -du[0]];
    const start: Vec2 = dot(sub(r3, r0), right) > 0 ? r0 : r3;
    const pos = s.add(`IFCAXIS2PLACEMENT3D(#${s.pt3(start[0], start[1], 0)},#${s.dir(right[0], right[1], 0)},#${s.dir(du[0], du[1], 0)})`);
    const solid = s.add(`IFCEXTRUDEDAREASOLID(#${prf},#${pos},#${s.dir(0, 0, 1)},${num(Wr * MM)})`);
    const ramp = el(0, "IFCBUILDINGELEMENTPROXY", "차량 램프", [solid], ",.USERDEFINED.", { objectType: "램프" });
    pset(ramp, "BuildLex_KR", [["실용도", label("램프")]]);
    makeStair(0, h);
  }

  v.floors.forEach((fl, k) => {
    const h = fl.height;
    // Floor slab: the plate below (terraces included); 1층은 지면 슬래브. Stair opening above the first floor.
    const slabOutline = k === 0 ? fl.plate : v.floors[k - 1].plate;
    el(K(k), "IFCSLAB", k === 0 && !bs ? "기초 슬래브" : "바닥", [s.extrude(slabOutline, -SLAB, SLAB, k === 0 && !bs ? [] : holes)], ",.FLOOR.");

    // Exterior walls (필로티: none); windows per room so each 거실 gets ≥ 1/10 of its floor area in glazing
    // (건축법 시행령 제51조 — the 채광 rule the review applies), placed on the room's own stretch of facade.
    if (fl.use !== "필로티주차") {
      const o = ccw(fl.outline);
      const walls: { id: number; a: Vec2; b: Vec2; L: number }[] = [];
      for (let i = 0; i < o.length; i++) {
        const a = o[i], b = o[(i + 1) % o.length];
        const Lw = len(sub(b, a));
        if (Lw < 0.3) continue;
        const wall = el(K(k), "IFCWALL", "외벽", [box(seg(a, b, WALL, 0), 0, h - SLAB)], ",.STANDARD.");
        pset(wall, "Pset_WallCommon", [["IsExternal", bool(true)], ["LoadBearing", bool(true)]]);
        walls.push({ id: wall, a, b, L: Lw });
      }
      const retail = fl.use === "근린생활시설";
      for (const sp of fl.spaces.filter(x => x.use === "거실")) {
        const need = area(sp.outline) * 0.1 * 1.2;
        const runs: { w: (typeof walls)[number]; s0: number; s1: number }[] = [];
        for (const w of walls) {
          const d = unit(sub(w.b, w.a)), n = perp(d);
          let s0 = -1;
          for (let t = 0.25; t <= w.L - 0.25 + 1e-9; t += 0.25) {
            const q: Vec2 = [w.a[0] + d[0] * t + n[0] * 0.4, w.a[1] + d[1] * t + n[1] * 0.4];
            const nearCore = cu(q) > -0.6 && cu(q) < core.width + 0.6 && cv(q) > -0.6 && cv(q) < core.depth + 0.6;
            const inRoom = pointIn(sp.outline, q) && !nearCore;
            if (inRoom && s0 < 0) s0 = t;
            if ((!inRoom || t + 0.25 > w.L - 0.25 + 1e-9) && s0 >= 0) { const s1 = inRoom ? t : t - 0.25; if (s1 - s0 > 1.2) runs.push({ w, s0: s0 + 0.3, s1: s1 - 0.3 }); s0 = -1; }
          }
        }
        runs.sort((x, y) => (y.s1 - y.s0) - (x.s1 - x.s0));
        const total = runs.reduce((acc, r) => acc + (r.s1 - r.s0), 0);
        const [z0, z1] = retail ? [0.3, 2.7] : total * 1.6 >= need ? [0.7, 2.3] : [0.2, 2.3];
        let got = 0;
        for (const r of runs) {
          if (got >= need) break;
          const L = r.s1 - r.s0;
          const n = Math.max(1, Math.ceil(L / 2.8));
          const ww = Math.min(2.4, (L - (n - 1) * 0.4) / n);
          if (ww < 0.6) continue;
          for (let j = 0; j < n && got < need; j++) {
            const c = r.s0 + (L / n) * (j + 0.5);
            fill(k, r.w.id, r.w.a, r.w.b, c - ww / 2, c + ww / 2, z0, z1, "window", "창");
            got += ww * (z1 - z0);
          }
        }
      }
    }
    if (k === 0 && (fl.use === "필로티주차" || area(fl.plate) > area(fl.outline) + 1)) {
      // 필로티 기둥: 위층 바닥판 꼭짓점과 긴 변의 6 m 간격(실내 부분 제외).
      const o = ccw(fl.plate);
      const enclosed = fl.use === "필로티주차" ? null : ccw(fl.outline);
      for (let i = 0; i < o.length; i++) {
        const a = o[i], b = o[(i + 1) % o.length];
        const Lw = len(sub(b, a));
        const n = Math.max(1, Math.ceil(Lw / 6));
        for (let j = 0; j < n; j++) {
          const t = j / n;
          const c: Vec2 = [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
          const inward = unit(perp(unit(sub(b, a))));
          const prev = o[(i - 1 + o.length) % o.length];
          const inward2 = unit(perp(unit(sub(a, prev))));
          const ctr: Vec2 = j === 0 ? [c[0] + (inward[0] + inward2[0]) * 0.25, c[1] + (inward[1] + inward2[1]) * 0.25] : [c[0] + inward[0] * 0.25, c[1] + inward[1] * 0.25];
          if (cu(ctr) > -0.4 && cu(ctr) < core.width + 0.4 && cv(ctr) > -0.4 && cv(ctr) < core.depth + 0.4) continue;
          if (v.stalls.some(st => insideRect(st, ctr, 0.25))) continue;
          if (enclosed && insideRect(enclosed, ctr, -0.3) && pointIn(enclosed, ctr)) continue;
          const sq: Vec2[] = [[ctr[0] - 0.2, ctr[1] - 0.2], [ctr[0] + 0.2, ctr[1] - 0.2], [ctr[0] + 0.2, ctr[1] + 0.2], [ctr[0] - 0.2, ctr[1] + 0.2]];
          el(K(k), "IFCCOLUMN", "기둥", [box(sq, 0, h - SLAB)], ",.COLUMN.");
        }
      }
    }

    // Core walls (south stays open to the hall; 1층에는 계단실 앞 공동현관 문).
    const coreH = h - SLAB;
    coreWalls(k, coreH);
    if (k === 0) {
      const a = at(0, 0), b = at(sw, 0);
      const front = el(K(k), "IFCWALL", "공동현관 벽", [box(coreRect(W, 0, sw - W, W), 0, coreH)], ",.STANDARD.");
      const dWidth = 1.2, c = sw / 2;
      fill(k, front, a, b, c - dWidth / 2, c + dWidth / 2, 0, 2.1, "door", "공동현관", id => pset(id, "BuildLex_KR", [["주출입구", bool(true)], ["유효폭", len_(1.1)]]), true, W / 2);
    }

    // Spaces.
    for (const sp of fl.spaces) {
      const pl = s.placement(storeyPl[K(k)]);
      const long = sp.use === "거실" ? (fl.use === "근린생활시설" ? "근린생활시설" : `${fl.use === "오피스텔" ? "오피스텔" : "세대"}${sp.type ? ` ${sp.type}` : ""}`) : sp.use;
      const id = s.add(`IFCSPACE(${s.guid()},$,${stepString(sp.name)},$,$,#${pl},#${shape([s.extrude(sp.outline, 0, h - SLAB)])},${stepString(long)},.ELEMENT.,.SPACE.,$)`);
      spacesOf[K(k)].push(id);
      const isUnit = sp.unit && (fl.use === "주택" || fl.use === "오피스텔");
      pset(id, "BuildLex_KR", [["실용도", label(sp.use)], ...(isUnit ? [["세대번호", label(sp.unit!)] as [string, string]] : []), ...(sp.exclusive && sp.use === "거실" ? [["전용면적", `IFCAREAMEASURE(${num(sp.exclusive)})`] as [string, string]] : [])]);
    }

    // Stair from this floor to the next.
    if (k < v.floors.length - 1) makeStair(K(k), h);

    // Terrace guards on this floor (roof of the floor below).
    for (const [a, b] of fl.terraceEdges) {
      const r = el(K(k), "IFCRAILING", "노대 난간", [box(seg(a, b, 0.05, 0.1), 0, 1.2)], ",.GUARDRAIL.");
      pset(r, "Pset_RailingCommon", [["Height", `IFCPOSITIVELENGTHMEASURE(${num(1200)})`], ["IsExternal", bool(true)]]);
      pset(r, "BuildLex_KR", [["난간위치", label("노대")]]);
    }
  });

  // Roof slab + roof guard on the top storey.
  const top = v.floors.length - 1, tf = v.floors[top];
  el(K(top), "IFCSLAB", "지붕", [s.extrude(tf.outline, tf.height - SLAB, SLAB)], ",.ROOF.");
  const o = ccw(tf.outline);
  for (let i = 0; i < o.length; i++) {
    const a = o[i], b = o[(i + 1) % o.length];
    if (len(sub(b, a)) < 0.3) continue;
    const r = el(K(top), "IFCRAILING", "옥상 난간", [box(seg(a, b, 0.05, 0.1), tf.height, 1.2)], ",.GUARDRAIL.");
    pset(r, "Pset_RailingCommon", [["Height", `IFCPOSITIVELENGTHMEASURE(${num(1200)})`], ["IsExternal", bool(true)]]);
    pset(r, "BuildLex_KR", [["난간위치", label("옥상")]]);
  }

  // Ground: parking stalls and landscape (not part of the building mass).
  v.stalls.forEach((st, i) => {
    const id = el(K(0), "IFCBUILDINGELEMENTPROXY", `주차구획 ${i + 1}`, [box(st, 0, 0.02)], ",.USERDEFINED.", { objectType: "주차구획" });
    pset(id, "BuildLex_KR", [["실용도", label("주차구획")]]);
  });
  v.landscape.forEach(r => {
    const id = el(K(0), "IFCBUILDINGELEMENTPROXY", "조경", [box(r, 0, 0.3)], ",.USERDEFINED.", { objectType: "조경" });
    pset(id, "BuildLex_KR", [["실용도", label("조경")]]);
  });

  storeyIds.forEach((st, k) => {
    if (contained[k].length) relDefs.push(`IFCRELCONTAINEDINSPATIALSTRUCTURE(${s.guid()},$,$,$,(${contained[k].map(x => `#${x}`).join(",")}),#${st})`);
    if (spacesOf[k].length) relDefs.push(`IFCRELAGGREGATES(${s.guid()},$,$,$,#${st},(${spacesOf[k].map(x => `#${x}`).join(",")}))`);
  });
  for (const r of relDefs) s.add(r);

  const now = new Date().toISOString().slice(0, 19);
  return [
    "ISO-10303-21;", "HEADER;", "FILE_DESCRIPTION(('ViewDefinition [DesignTransferView]'),'2;1');",
    `FILE_NAME(${stepString(`${opts.name || "auto-design"}.ifc`)},'${now}',(''),(''),'BuildLex AI','BuildLex AI design generator','');`,
    "FILE_SCHEMA(('IFC4'));", "ENDSEC;", "DATA;", ...s.lines, "ENDSEC;", "END-ISO-10303-21;", "",
  ].join("\n");
}

function insideRect(poly: Vec2[], p: Vec2, margin: number): boolean {
  const xs = poly.map(q => q[0]), ys = poly.map(q => q[1]);
  if (area(poly) < 1e-6) return false;
  return p[0] > Math.min(...xs) - margin && p[0] < Math.max(...xs) + margin && p[1] > Math.min(...ys) - margin && p[1] < Math.max(...ys) + margin;
}

export type { Floor };
