// Minimal IFC4 (STEP, ISO-10303-21) writer — no dependencies, runs in Node and the browser.
//
// Writes the same structure scripts/make-test-ifc.py produces with IfcOpenShell (and Revit exports):
// Project → Site → Building → Storey, IfcSpace aggregated under the storey, walls with openings
// filled by doors/windows, IfcStair aggregating flights/landing/railing, Pset_*Common and the
// BuildLex_KR property set (lib/bim/convention.ts). Length unit is the metre, so coordinates are
// written as given. lib/bim/ifc-read.ts reads it back like any Revit file, and Revit / Solibri /
// BIMcollab open it directly.

type Id = number;
export type P2 = [number, number];
export type KrValue = string | number | boolean;

const B64 = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz_$";

/** IFC GlobalId (22 chars, IFC base64) from a deterministic counter + seed — same input, same file. */
function guid(seed: number, n: number): string {
  let a = (seed ^ 0x9e3779b9) >>> 0, b = (n * 2654435761) >>> 0, c = ((seed + n) * 40503) >>> 0, d = (a ^ b ^ c ^ 0x85ebca6b) >>> 0;
  const words = [a, b, c, d];
  let bits = "";
  for (const w of words) bits += w.toString(2).padStart(32, "0");
  bits = bits.slice(0, 128).padStart(132, "0");
  let s = "";
  for (let i = 0; i < 22; i++) s += B64[parseInt(bits.slice(i * 6, i * 6 + 6) || "0", 2) & 63];
  return s;
}

/** STEP string with \X2\ encoding for non-ASCII (Korean names). */
export function stepString(s: string): string {
  let out = "";
  let wide = "";
  const flush = () => { if (wide) { out += `\\X2\\${wide}\\X0\\`; wide = ""; } };
  for (const ch of s) {
    const code = ch.codePointAt(0)!;
    if (code >= 0x20 && code < 0x7f) {
      flush();
      out += ch === "'" ? "''" : ch === "\\" ? "\\\\" : ch;
    } else if (code > 0xffff) {
      const v = code - 0x10000;
      wide += ((0xd800 + (v >> 10)).toString(16) + (0xdc00 + (v & 0x3ff)).toString(16)).toUpperCase();
    } else wide += code.toString(16).toUpperCase().padStart(4, "0");
  }
  flush();
  return `'${out}'`;
}

/** STEP REAL: always with a decimal point, no exponent for building-scale numbers. */
export function real(x: number): string {
  if (!Number.isFinite(x)) return "0.";
  const r = Math.round(x * 1e6) / 1e6;
  const s = String(Math.abs(r) < 1e-12 ? 0 : r);
  if (/e/i.test(s)) return r.toFixed(6);
  return s.includes(".") ? s : `${s}.`;
}

const str = (s: string | undefined) => (s === undefined || s === null ? "$" : stepString(s));
const ref = (id: Id | undefined) => (id === undefined ? "$" : `#${id}`);
const list = (ids: Id[]) => `(${ids.map(i => `#${i}`).join(",")})`;

export type WallAxis = { p0: P2; p1: P2; t: number };

export class IfcWriter {
  private lines: string[] = [];
  private n = 0;
  private g = 0;
  private seed: number;
  readonly axes = new Map<Id, WallAxis>();
  private contained = new Map<Id, Id[]>();
  private aggregates = new Map<Id, Id[]>();
  private psetTargets = new Map<string, { name: string; props: Record<string, KrValue>; types: Record<string, string>; ids: Id[] }>();
  private body!: Id;
  private footprint!: Id;
  private zUp!: Id;
  private xDir!: Id;
  private origin3!: Id;
  project!: Id;
  siteId!: Id;
  buildingId!: Id;
  private sitePl!: Id;
  private buildingPl!: Id;
  readonly storeys = new Map<string, { id: Id; pl: Id; elev: number }>();

  constructor(name: string, description: string, seed = 1) {
    this.seed = seed;
    const units = [this.add("IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.)"), this.add("IFCSIUNIT(*,.AREAUNIT.,$,.SQUARE_METRE.)"), this.add("IFCSIUNIT(*,.VOLUMEUNIT.,$,.CUBIC_METRE.)"), this.add("IFCSIUNIT(*,.PLANEANGLEUNIT.,$,.RADIAN.)")];
    const ua = this.add(`IFCUNITASSIGNMENT(${list(units)})`);
    this.origin3 = this.add("IFCCARTESIANPOINT((0.,0.,0.))");
    this.zUp = this.add("IFCDIRECTION((0.,0.,1.))");
    this.xDir = this.add("IFCDIRECTION((1.,0.,0.))");
    const wcs = this.add(`IFCAXIS2PLACEMENT3D(#${this.origin3},#${this.zUp},#${this.xDir})`);
    const north = this.add("IFCDIRECTION((0.,1.))");
    const model = this.add(`IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-05,#${wcs},#${north})`);
    this.body = this.add(`IFCGEOMETRICREPRESENTATIONSUBCONTEXT('Body','Model',*,*,*,*,#${model},$,.MODEL_VIEW.,$)`);
    const o2 = this.add("IFCCARTESIANPOINT((0.,0.))");
    const wcs2 = this.add(`IFCAXIS2PLACEMENT2D(#${o2},$)`);
    const plan = this.add(`IFCGEOMETRICREPRESENTATIONCONTEXT($,'Plan',2,1.E-05,#${wcs2},$)`);
    this.footprint = this.add(`IFCGEOMETRICREPRESENTATIONSUBCONTEXT('FootPrint','Plan',*,*,*,*,#${plan},$,.PLAN_VIEW.,$)`);
    this.project = this.add(`IFCPROJECT('${this.guid()}',$,${str(name)},${str(description)},$,$,$,(#${model},#${plan}),#${ua})`);
  }

  private add(body: string): Id {
    const id = ++this.n;
    this.lines.push(`#${id}=${body};`);
    return id;
  }
  private guid() { return guid(this.seed, ++this.g); }

  // ── geometry ──
  pt3(x: number, y: number, z: number): Id { return this.add(`IFCCARTESIANPOINT((${real(x)},${real(y)},${real(z)}))`); }
  pt2(x: number, y: number): Id { return this.add(`IFCCARTESIANPOINT((${real(x)},${real(y)}))`); }
  dir3(x: number, y: number, z: number): Id { return this.add(`IFCDIRECTION((${real(x)},${real(y)},${real(z)}))`); }
  axis(o: [number, number, number] = [0, 0, 0], z?: [number, number, number], x?: [number, number, number]): Id {
    const p = o[0] === 0 && o[1] === 0 && o[2] === 0 ? this.origin3 : this.pt3(...o);
    return this.add(`IFCAXIS2PLACEMENT3D(#${p},${z ? `#${this.dir3(...z)}` : `#${this.zUp}`},${x ? `#${this.dir3(...x)}` : `#${this.xDir}`})`);
  }
  placement(relTo: Id | undefined, o: [number, number, number] = [0, 0, 0]): Id { return this.add(`IFCLOCALPLACEMENT(${ref(relTo)},#${this.axis(o)})`); }
  polyline(pts: P2[]): Id { return this.add(`IFCPOLYLINE(${list([...pts, pts[0]].map(([x, y]) => this.pt2(x, y)))})`); }
  extrude(pts: P2[], z0: number, dz: number, holes: P2[][] = []): Id {
    const prof = holes.length
      ? this.add(`IFCARBITRARYPROFILEDEFWITHVOIDS(.AREA.,$,#${this.polyline(pts)},${list(holes.map(h => this.polyline(h)))})`)
      : this.add(`IFCARBITRARYCLOSEDPROFILEDEF(.AREA.,$,#${this.polyline(pts)})`);
    return this.add(`IFCEXTRUDEDAREASOLID(#${prof},#${this.axis([0, 0, z0])},#${this.zUp},${real(dz)})`);
  }
  shape(items: Id[]): Id {
    const rep = this.add(`IFCSHAPEREPRESENTATION(#${this.body},'Body','SweptSolid',${list(items)})`);
    return this.add(`IFCPRODUCTDEFINITIONSHAPE($,$,(#${rep}))`);
  }

  // ── properties ──
  /** Property set; equal sets on many objects share one IfcPropertySet. */
  pset(target: Id, name: string, props: Record<string, KrValue>, types: Record<string, string> = {}) {
    const key = `${name}|${JSON.stringify(props)}|${JSON.stringify(types)}`;
    const hit = this.psetTargets.get(key);
    if (hit) hit.ids.push(target);
    else this.psetTargets.set(key, { name, props, types, ids: [target] });
  }
  kr(target: Id, props: Record<string, KrValue>) {
    const types: Record<string, string> = { 대지면적: "IFCAREAMEASURE", 전면도로폭: "IFCLENGTHMEASURE", 접도길이: "IFCLENGTHMEASURE", 세대수: "IFCCOUNTMEASURE", 유효폭: "IFCLENGTHMEASURE" };
    this.pset(target, "BuildLex_KR", props, types);
  }
  private value(v: KrValue, type?: string): string {
    if (typeof v === "boolean") return `IFCBOOLEAN(${v ? ".T." : ".F."})`;
    if (typeof v === "number") return type === "IFCCOUNTMEASURE" ? `IFCCOUNTMEASURE(${Math.round(v)})` : `${type || "IFCREAL"}(${real(v)})`;
    return `IFCLABEL(${stepString(v)})`;
  }

  // ── spatial structure ──
  site(name: string, boundary: P2[], kr: Record<string, KrValue>) {
    this.sitePl = this.placement(undefined);
    const fp = this.add(`IFCSHAPEREPRESENTATION(#${this.footprint},'FootPrint','Curve2D',(#${this.polyline(boundary)}))`);
    const shape = this.add(`IFCPRODUCTDEFINITIONSHAPE($,$,(#${fp}))`);
    this.siteId = this.add(`IFCSITE('${this.guid()}',$,${str(name)},$,$,#${this.sitePl},#${shape},$,.ELEMENT.,$,$,$,$,$)`);
    this.agg(this.project, this.siteId);
    this.kr(this.siteId, kr);
  }
  building(name: string, kr: Record<string, KrValue>) {
    this.buildingPl = this.placement(this.sitePl);
    this.buildingId = this.add(`IFCBUILDING('${this.guid()}',$,${str(name)},$,$,#${this.buildingPl},$,$,.ELEMENT.,$,$,$)`);
    this.agg(this.siteId, this.buildingId);
    this.kr(this.buildingId, kr);
  }
  storey(name: string, elev: number, kr?: Record<string, KrValue>) {
    const pl = this.placement(this.buildingPl, [0, 0, elev]);
    const id = this.add(`IFCBUILDINGSTOREY('${this.guid()}',$,${str(name)},$,$,#${pl},$,$,.ELEMENT.,${real(elev)})`);
    this.agg(this.buildingId, id);
    if (kr) this.kr(id, kr);
    this.storeys.set(name, { id, pl, elev });
    return name;
  }
  private agg(parent: Id, child: Id) { this.aggregates.set(parent, [...(this.aggregates.get(parent) || []), child]); }
  private contain(storey: string, el: Id) { const s = this.storeys.get(storey)!; this.contained.set(s.id, [...(this.contained.get(s.id) || []), el]); }
  private pl(storey: string) { return this.placement(this.storeys.get(storey)!.pl); }

  // ── elements (building XY, z relative to the storey) ──
  wall(st: string, p0: P2, p1: P2, t: number, h: number, external = false, name?: string, z0 = 0): Id {
    const [x0, y0] = p0, [x1, y1] = p1;
    const L = Math.hypot(x1 - x0, y1 - y0);
    const ux = (x1 - x0) / L, uy = (y1 - y0) / L;
    const nx = -uy * t / 2, ny = ux * t / 2;
    const pts: P2[] = [[x0 + nx, y0 + ny], [x1 + nx, y1 + ny], [x1 - nx, y1 - ny], [x0 - nx, y0 - ny]];
    const id = this.add(`IFCWALL('${this.guid()}',$,${str(name || (external ? "외벽" : "내벽"))},$,$,#${this.pl(st)},#${this.shape([this.extrude(pts, z0, h)])},$,.STANDARD.)`);
    this.contain(st, id);
    this.pset(id, "Pset_WallCommon", { IsExternal: external, LoadBearing: external });
    this.axes.set(id, { p0, p1, t });
    return id;
  }

  private opening(st: string, wall: Id, a0: number, a1: number, z0: number, z1: number) {
    const { p0: [x0, y0], p1: [x1, y1], t } = this.axes.get(wall)!;
    const L = Math.hypot(x1 - x0, y1 - y0);
    const ux = (x1 - x0) / L, uy = (y1 - y0) / L, nx = -uy, ny = ux;
    const e = t / 2 + 0.05;
    const corners: P2[] = ([[a0, -e], [a1, -e], [a1, e], [a0, e]] as P2[]).map(([a, s]) => [x0 + ux * a + nx * s, y0 + uy * a + ny * s]);
    const o = this.add(`IFCOPENINGELEMENT('${this.guid()}',$,${str("개구부")},$,$,#${this.pl(st)},#${this.shape([this.extrude(corners, z0, z1 - z0)])},$,.OPENING.)`);
    this.add(`IFCRELVOIDSELEMENT('${this.guid()}',$,$,$,#${wall},#${o})`);
    return { o, ux, uy, nx, ny, x0, y0 };
  }

  door(st: string, wall: Id, a0: number, width: number, opts: { height?: number; external?: boolean; main?: boolean; name?: string } = {}): Id {
    const height = opts.height ?? 2.1;
    const { o, ux, uy, nx, ny, x0, y0 } = this.opening(st, wall, a0, a0 + width, 0, height);
    const ft = 0.05;
    const panel: P2[] = ([[a0, -ft], [a0 + width, -ft], [a0 + width, ft], [a0, ft]] as P2[]).map(([a, s]) => [x0 + ux * a + nx * s, y0 + uy * a + ny * s]);
    const id = this.add(`IFCDOOR('${this.guid()}',$,${str(opts.name || (opts.external ? "출입문" : "문"))},$,$,#${this.pl(st)},#${this.shape([this.extrude(panel, 0, height)])},$,${real(height)},${real(width)},.DOOR.,$,$)`);
    this.add(`IFCRELFILLSELEMENT('${this.guid()}',$,$,$,#${o},#${id})`);
    this.contain(st, id);
    this.pset(id, "Pset_DoorCommon", { IsExternal: !!opts.external });
    if (opts.main) this.kr(id, { 주출입구: true, 유효폭: width - 0.1 });
    return id;
  }

  window(st: string, wall: Id, a0: number, width: number, sill: number, height: number, name = "창"): Id {
    const { o, ux, uy, nx, ny, x0, y0 } = this.opening(st, wall, a0, a0 + width, sill, sill + height);
    const ft = 0.04;
    const pane: P2[] = ([[a0, -ft], [a0 + width, -ft], [a0 + width, ft], [a0, ft]] as P2[]).map(([a, s]) => [x0 + ux * a + nx * s, y0 + uy * a + ny * s]);
    const id = this.add(`IFCWINDOW('${this.guid()}',$,${str(name)},$,$,#${this.pl(st)},#${this.shape([this.extrude(pane, sill, height)])},$,${real(height)},${real(width)},.WINDOW.,$,$)`);
    this.add(`IFCRELFILLSELEMENT('${this.guid()}',$,$,$,#${o},#${id})`);
    this.contain(st, id);
    this.pset(id, "Pset_WindowCommon", { IsExternal: true });
    return id;
  }

  slab(st: string, pts: P2[], top: number, thick = 0.2, holes: P2[][] = [], name = "바닥", predefined = "FLOOR", contain = true): Id {
    const id = this.add(`IFCSLAB('${this.guid()}',$,${str(name)},$,$,#${this.pl(st)},#${this.shape([this.extrude(pts, top - thick, thick, holes)])},$,.${predefined}.)`);
    if (contain) this.contain(st, id);
    return id;
  }

  column(st: string, cx: number, cy: number, size: number, h: number, name = "기둥"): Id {
    const s = size / 2;
    const id = this.add(`IFCCOLUMN('${this.guid()}',$,${str(name)},$,$,#${this.pl(st)},#${this.shape([this.extrude([[cx - s, cy - s], [cx + s, cy - s], [cx + s, cy + s], [cx - s, cy + s]], 0, h)])},$,.COLUMN.)`);
    this.contain(st, id);
    this.pset(id, "Pset_ColumnCommon", { LoadBearing: true, IsExternal: true });
    return id;
  }

  space(st: string, number: string, longName: string, pts: P2[], height: number, kr: Record<string, KrValue> = {}): Id {
    const id = this.add(`IFCSPACE('${this.guid()}',$,${str(number)},$,$,#${this.pl(st)},#${this.shape([this.extrude(pts, 0, height)])},${str(longName)},.ELEMENT.,.SPACE.,$)`);
    this.agg(this.storeys.get(st)!.id, id);
    if (Object.keys(kr).length) this.kr(id, kr);
    return id;
  }

  proxy(st: string, name: string, x0: number, y0: number, x1: number, y1: number, z0: number, z1: number, objectType: string, kr: Record<string, KrValue> = {}): Id {
    const id = this.add(`IFCBUILDINGELEMENTPROXY('${this.guid()}',$,${str(name)},$,${str(objectType)},#${this.pl(st)},#${this.shape([this.extrude([[x0, y0], [x1, y0], [x1, y1], [x0, y1]], z0, z1 - z0)])},$,.USERDEFINED.)`);
    this.contain(st, id);
    if (Object.keys(kr).length) this.kr(id, kr);
    return id;
  }

  /** Straight flight (sawtooth side profile extruded across the width — like Revit monolithic stairs).
   *  `start` = corner of the first riser on the left of the run direction (looking up). */
  flight(st: string, start: P2, dir: P2, width: number, risers: number, riser: number, tread: number, z0: number, name = "계단 경간"): Id {
    const [ux, uy] = dir;
    const prof: P2[] = [[0, 0], [0, riser]];
    for (let i = 1; i < risers; i++) prof.push([i * tread, i * riser], [i * tread, (i + 1) * riser]);
    prof.push([(risers - 1) * tread, risers * riser - 0.3]);
    const area = this.add(`IFCARBITRARYCLOSEDPROFILEDEF(.AREA.,$,#${this.polyline(prof)})`);
    const pos = this.add(`IFCAXIS2PLACEMENT3D(#${this.pt3(start[0], start[1], z0)},#${this.dir3(uy, -ux, 0)},#${this.dir3(ux, uy, 0)})`);
    const solid = this.add(`IFCEXTRUDEDAREASOLID(#${area},#${pos},#${this.zUp},${real(width)})`);
    const id = this.add(`IFCSTAIRFLIGHT('${this.guid()}',$,${str(name)},$,$,#${this.pl(st)},#${this.shape([solid])},$,${risers},${risers - 1},${real(riser)},${real(tread)},.STRAIGHT.)`);
    this.pset(id, "Pset_StairFlightCommon", { NumberOfRiser: risers, NumberOfTreads: risers - 1, RiserHeight: riser, TreadLength: tread }, { NumberOfRiser: "IFCCOUNTMEASURE", NumberOfTreads: "IFCCOUNTMEASURE", RiserHeight: "IFCPOSITIVELENGTHMEASURE", TreadLength: "IFCPOSITIVELENGTHMEASURE" });
    return id;
  }

  railing(st: string, x0: number, y0: number, x1: number, y1: number, z0: number, z1: number, height: number, where?: string, name = "난간", contain = true): Id {
    const id = this.add(`IFCRAILING('${this.guid()}',$,${str(name)},$,$,#${this.pl(st)},#${this.shape([this.extrude([[x0, y0], [x1, y0], [x1, y1], [x0, y1]], z0, z1 - z0)])},$,.GUARDRAIL.)`);
    if (contain) this.contain(st, id);
    this.pset(id, "Pset_RailingCommon", { Height: height, IsExternal: where === "옥상" || where === "노대" }, { Height: "IFCPOSITIVELENGTHMEASURE" });
    if (where) this.kr(id, { 난간위치: where });
    return id;
  }

  stair(st: string, parts: Id[], name = "계단"): Id {
    const id = this.add(`IFCSTAIR('${this.guid()}',$,${str(name)},$,$,#${this.pl(st)},$,$,.HALF_TURN_STAIR.)`);
    this.contain(st, id);
    for (const p of parts) this.agg(id, p);
    return id;
  }

  toString(): string {
    const tail: string[] = [];
    const extra = (body: string) => { const id = ++this.n; tail.push(`#${id}=${body};`); return id; };
    for (const [parent, kids] of this.aggregates) extra(`IFCRELAGGREGATES('${this.guid()}',$,$,$,#${parent},${list(kids)})`);
    for (const [st, els] of this.contained) extra(`IFCRELCONTAINEDINSPATIALSTRUCTURE('${this.guid()}',$,$,$,${list(els)},#${st})`);
    for (const { name, props, types, ids } of this.psetTargets.values()) {
      const vals = Object.entries(props).map(([k, v]) => extra(`IFCPROPERTYSINGLEVALUE(${stepString(k)},$,${this.value(v, types[k])},$)`));
      const ps = extra(`IFCPROPERTYSET('${this.guid()}',$,${stepString(name)},$,${list(vals)})`);
      extra(`IFCRELDEFINESBYPROPERTIES('${this.guid()}',$,$,$,${list(ids)},#${ps})`);
    }
    const stamp = new Date().toISOString().slice(0, 19);
    return [
      "ISO-10303-21;", "HEADER;",
      "FILE_DESCRIPTION(('ViewDefinition [DesignTransferView]'),'2;1');",
      `FILE_NAME('buildlex-generated.ifc','${stamp}',('BuildLex AI'),('BuildLex AI'),'BuildLex AI generative design','BuildLex AI','');`,
      "FILE_SCHEMA(('IFC4'));", "ENDSEC;", "DATA;",
      ...this.lines, ...tail,
      "ENDSEC;", "END-ISO-10303-21;", "",
    ].join("\n");
  }
}
