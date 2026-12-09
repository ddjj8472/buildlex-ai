// 시공 단계용 형상 측정 — slab edges, slab openings and excavation depth, measured in the
// worker from the same triangles as the design review (lib/bim/analyze.ts calls this).
//
// Method (Sulankivi·Zhang·Teizer·Eastman 2013, "BIM-based automated safety checking"): for each
// floor level, raster the slabs whose top lies at that level, flood the empty plan from the grid
// border; empty cells the flood cannot reach are holes in the slab (shafts, stair openings, voids),
// and slab cells that touch the flooded outside are the slab edge. While the frame is going up
// both are open fall hazards until walls, stairs, doors or parapets close them, which is why the
// final design's walls are deliberately not treated as protection.
import { Grid, minAreaRect, perimeter, rasterTriangles, type Mesh } from "./geometry.ts";
import type { ConstructionFacts, ElemRef, FallLevelFact, OpeningFact, ParsedElement, PourFact, SpaceFact, StoreyFact, Vec2 } from "./types.ts";

const meshOf = (e: ParsedElement): Mesh | null => (e.positions && e.indices && e.indices.length ? { positions: e.positions, indices: e.indices } : null);
const r2 = (x: number) => Math.round(x * 100) / 100;
/** Smallest opening that needs protection: KCS 21 70 10 requires a cover where the short side is 200 mm or more. */
export const MIN_OPENING = 0.2;

export type ConstructionInputs = {
  elements: ParsedElement[];
  storeys: StoreyFact[];
  groundZ: number;
  spaces: SpaceFact[];
  ref: (e: ParsedElement) => ElemRef;
};

export function isFoundation(e: ParsedElement): boolean {
  return /^IfcFooting$/i.test(e.ifcType) || (e.kind === "slab" && /BASESLAB/i.test(e.predefined || ""));
}

function isFloorSlab(e: ParsedElement, byId: Map<number, ParsedElement>): boolean {
  if (e.kind !== "slab" && e.kind !== "roof") return false;
  if (/LANDING/i.test(e.predefined || "") || /참|landing/i.test(e.name)) return false;
  if (e.parent !== undefined && byId.get(e.parent)?.kind === "stair") return false;
  return !!meshOf(e);
}

export function constructionFacts(p: ConstructionInputs): ConstructionFacts {
  const byId = new Map(p.elements.map(e => [e.id, e]));
  const slabs = p.elements.filter(e => isFloorSlab(e, byId));
  const flights = p.elements.filter(e => e.kind === "stairflight" || (e.kind === "ramp" && /FLIGHT/i.test(e.ifcType)));
  const walls = p.elements.filter(e => (e.kind === "wall" || e.kind === "column") && meshOf(e));
  const levelsSorted = [...p.storeys].sort((a, b) => a.elevation - b.elevation);

  // ── excavation depth: bottom of the largest foundation (or lowest slab); small pits excluded
  //    (집수정·엘리베이터 피트는 굴착깊이에서 제외 — 건설기술진흥법 시행령 제98조①2, 지하안전법 시행령 제13조①1).
  const footprintArea = (e: ParsedElement) => Math.max(0, e.max[0] - e.min[0]) * Math.max(0, e.max[1] - e.min[1]);
  const found = p.elements.filter(e => isFoundation(e) && meshOf(e));
  const lowest = levelsSorted[0];
  const lowSlabs = lowest ? slabs.filter(e => Math.abs(e.max[2] - lowest.elevation) <= 0.4) : [];
  const cands = (found.length ? found : lowSlabs).filter(e => e.min[2] < p.groundZ - 0.05);
  let dig = 0, digSource: ConstructionFacts["digSource"] = "none", digRef: ElemRef | undefined;
  if (cands.length) {
    const big = Math.max(...cands.map(footprintArea));
    const main = cands.filter(e => footprintArea(e) >= big * 0.25);
    const deepest = main.reduce((a, b) => (b.min[2] < a.min[2] ? b : a));
    dig = r2(Math.max(0, p.groundZ - deepest.min[2]));
    digSource = found.length ? "foundation" : "slab";
    digRef = p.ref(deepest);
  }

  const pours = pourFacts(p, slabs);
  if (!slabs.length) return { cell: 0, levels: [], dig, digSource, digRef, pours };

  // One plan grid for every level (fine enough for 0.2 m openings, bounded size).
  const lo: Vec2 = [Infinity, Infinity], hi: Vec2 = [-Infinity, -Infinity];
  for (const e of slabs) { lo[0] = Math.min(lo[0], e.min[0]); lo[1] = Math.min(lo[1], e.min[1]); hi[0] = Math.max(hi[0], e.max[0]); hi[1] = Math.max(hi[1], e.max[1]); }
  const extent = Math.max(hi[0] - lo[0], hi[1] - lo[1]);
  const cell = Math.min(0.2, Math.max(0.08, extent / 500));
  // Margin off by a fraction of a cell so cell centres never sit exactly on round model coordinates
  // (a centre on a slab edge would count for both sides and bias areas by half a cell).
  const g = Grid.around(lo, hi, 1 + cell * 0.37, cell);
  const nx = g.nx, ny = g.ny;

  const levels: FallLevelFact[] = [];
  levelsSorted.forEach((s, i) => {
    const z = s.elevation;
    const on = slabs.filter(e => e.max[2] >= z - 0.35 && e.max[2] <= z + 0.35);
    if (!on.length) return;
    const raw = new Uint8Array(g.size);
    for (const e of on) rasterTriangles(g, raw, meshOf(e)!, 1);
    // Walls and columns that pass through the slab are cast with it: where a wall is joined to cut
    // the floor the slab stops at the wall face, but the floor plate is still closed there. Only the
    // cross-section inside the slab depth counts, so walls standing on the slab are still not guards.
    for (const e of walls) if (e.min[2] < z - 0.05 && e.max[2] > z - 0.05) rasterTriangles(g, raw, meshOf(e)!, 1);
    const M = close(raw, nx, ny);
    let slabCells = 0;
    for (let k = 0; k < M.length; k++) if (M[k]) slabCells++;
    if (!slabCells) return;

    // Outside = empty cells connected to the grid border.
    const outside = new Uint8Array(g.size);
    const stack: number[] = [];
    const seed = (k: number) => { if (!M[k] && !outside[k]) { outside[k] = 1; stack.push(k); } };
    for (let a = 0; a < nx; a++) { seed(a); seed((ny - 1) * nx + a); }
    for (let b = 0; b < ny; b++) { seed(b * nx); seed(b * nx + nx - 1); }
    flood(stack, outside, k => !M[k], nx, ny);

    // Holes = empty cells the outside flood never reached.
    const holeId = new Int32Array(g.size).fill(-1);
    const holes: number[][] = [];
    for (let k = 0; k < g.size; k++) {
      if (M[k] || outside[k] || holeId[k] >= 0) continue;
      const cells: number[] = [];
      const st = [k];
      holeId[k] = holes.length;
      while (st.length) {
        const q = st.pop()!;
        cells.push(q);
        const a = q % nx, b = (q - a) / nx;
        for (const [da, db] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
          const x = a + da, y = b + db;
          if (x < 0 || y < 0 || x >= nx || y >= ny) continue;
          const t = y * nx + x;
          if (!M[t] && !outside[t] && holeId[t] < 0) { holeId[t] = holes.length; st.push(t); }
        }
      }
      holes.push(cells);
    }

    // Exterior edge: outline of the slab with its holes filled (marching squares runs through cell
    // centres, so add the half cell on each side: +4·cell for a closed outline).
    const filled = new Uint8Array(g.size);
    for (let k = 0; k < g.size; k++) filled[k] = M[k] || !outside[k] ? 1 : 0;
    const edgeLength = perimeter(g, filled) + 4 * cell;
    const edges = boundarySegments(g, k => filled[k] === 1);

    const below = levelsSorted.slice(0, i).reverse().find(x => x.elevation < z - 0.5);
    const openings: OpeningFact[] = [];
    for (const cells of holes) {
      const area = cells.length * cell * cell;
      if (area < MIN_OPENING * MIN_OPENING) continue;
      const pts: Vec2[] = [];
      for (const k of cells) { const a = k % nx, b = (k - a) / nx; pts.push([g.cx(a), g.cy(b)]); }
      const rect = minAreaRect(pts);
      const width = rect.width + cell, length = rect.length + cell;
      if (width < MIN_OPENING) continue;
      const mask = new Uint8Array(g.size);
      for (const k of cells) mask[k] = 1;
      const [cx, cy] = rect.center;
      const hw = width / 2, hl = length / 2;
      const corners = [[-1, -1], [1, -1], [1, 1], [-1, 1]].flatMap(([su, sv]) => [r2(cx + rect.u[0] * hl * su + rect.v[0] * hw * sv), r2(cy + rect.u[1] * hl * su + rect.v[1] * hw * sv)]);
      // What fills it in the finished building tells what it is.
      const inside = (x: number, y: number, pad: number) => {
        const du = (x - cx) * rect.u[0] + (y - cy) * rect.u[1], dv = (x - cx) * rect.v[0] + (y - cy) * rect.v[1];
        return Math.abs(du) <= hl + pad && Math.abs(dv) <= hw + pad;
      };
      const levelIds = new Set([s.id, below?.id].filter((x): x is number => x !== undefined));
      const sp = p.spaces.filter(x => x.storeyId !== undefined && levelIds.has(x.storeyId) && (x.use === "승강기" || x.use === "계단실") && inside(x.center[0], x.center[1], 0.3));
      const lift = sp.find(x => x.use === "승강기");
      const stairRoom = sp.find(x => x.use === "계단실");
      const flight = flights.find(f => f.min[2] < z + 0.3 && f.max[2] > z - (s.height || 3) && inside((f.min[0] + f.max[0]) / 2, (f.min[1] + f.max[1]) / 2, 0.5));
      const kind: OpeningFact["kind"] = lift ? "승강로" : stairRoom || flight ? "계단" : "기타";
      openings.push({
        center: [r2(cx), r2(cy)], corners, area: r2(area), width: r2(width), length: r2(length),
        perimeter: r2(perimeter(g, mask) + 4 * cell), kind,
        ref: lift?.ref ?? stairRoom?.ref ?? (flight ? p.ref(flight) : undefined),
        drop: r2(below ? z - below.elevation : 0),
      });
    }
    levels.push({
      storeyId: s.id, storey: s.name, z: r2(z), edgeDrop: r2(z - p.groundZ), slabArea: r2(slabCells * cell * cell),
      edgeLength: r2(edgeLength), edges, openings: openings.sort((a, b) => b.area - a.area).slice(0, 40),
    });
  });
  return { cell: r2(cell * 1000) / 1000, levels, dig, digSource, digRef, pours };
}

const NOT_CONCRETE = /partition|stud|칸막이|경량|석고|조적|벽돌|블록|block|brick|masonry|ALC|건식|유리|glass|curtain|커튼|목재|wood|마감|finish|단열|insulation/i;

/** Closed-mesh volume (divergence theorem, coordinates taken relative to the element's corner). */
export function meshVolume(e: ParsedElement): number {
  const m = meshOf(e);
  if (!m) return 0;
  const P = m.positions, I = m.indices, [ox, oy, oz] = e.min;
  let v = 0;
  for (let k = 0; k + 2 < I.length; k += 3) {
    const a = I[k] * 3, b = I[k + 1] * 3, c = I[k + 2] * 3;
    const ax = P[a] - ox, ay = P[a + 1] - oy, az = P[a + 2] - oz;
    const bx = P[b] - ox, by = P[b + 1] - oy, bz = P[b + 2] - oz;
    const cx = P[c] - ox, cy = P[c + 1] - oy, cz = P[c + 2] - oz;
    v += ax * (by * cz - bz * cy) - ay * (bx * cz - bz * cx) + az * (bx * cy - by * cx);
  }
  const box = Math.max(0, e.max[0] - e.min[0]) * Math.max(0, e.max[1] - e.min[1]) * Math.max(0, e.max[2] - e.min[2]);
  const vol = Math.abs(v) / 6;
  return Number.isFinite(vol) ? Math.min(vol, box) : 0;
}

/**
 * Concrete pours of a cast-in-place frame, one per floor level: the slab (and beams) at that level
 * together with the walls and columns standing up to it, plus a 기초 pour for footings and mat
 * slabs. Volumes come from the element meshes, so the inspection plan (압축강도 시험 횟수,
 * KCS 14 20 10 표 3.5-3) is sized from the model. Revit marks most RC walls LoadBearing=false, so
 * walls are kept unless their type name says partition, masonry, dry wall, glass or finish.
 */
function pourFacts(p: ConstructionInputs, slabs: ParsedElement[]): PourFact[] {
  const levels = [...p.storeys].sort((a, b) => a.elevation - b.elevation);
  if (!levels.length) return [];
  const near = (z: number, tol = 0.6) => {
    let best: StoreyFact | undefined, d = Infinity;
    for (const s of levels) { const x = Math.abs(s.elevation - z); if (x < d) { d = x; best = s; } }
    return d <= tol ? best : undefined;
  };
  type Acc = { storey?: StoreyFact; z: number; top: number; slab: number; wall: number; column: number; beam: number; footing: number; th: number[] };
  const acc = new Map<string, Acc>();
  const get = (key: string, storey: StoreyFact | undefined, z: number) => {
    let a = acc.get(key);
    if (!a) acc.set(key, (a = { storey, z, top: -Infinity, slab: 0, wall: 0, column: 0, beam: 0, footing: 0, th: [] }));
    return a;
  };
  const slabIds = new Set(slabs.map(e => e.id));
  for (const e of p.elements) {
    if (!meshOf(e)) continue;
    const foot = isFoundation(e);
    const kind = foot ? "footing" : slabIds.has(e.id) ? "slab" : e.kind === "wall" ? "wall" : e.kind === "column" ? "column" : e.kind === "beam" ? "beam" : null;
    if (!kind) continue;
    if (kind === "wall" && NOT_CONCRETE.test(`${e.objectType || ""} ${e.name}`)) continue;
    const v = meshVolume(e);
    if (v < 0.01) continue;
    if (kind === "footing") { const a = get("기초", undefined, e.min[2]); a.footing += v; a.z = Math.min(a.z, e.min[2]); if (e.kind === "slab") { a.th.push(e.max[2] - e.min[2]); a.top = Math.max(a.top, e.max[2]); } continue; }
    // Horizontal members belong to the level at their top; walls and columns to the slab they carry.
    let s = near(e.max[2], kind === "slab" || kind === "beam" ? 0.4 : 0.6);
    if (!s && (kind === "wall" || kind === "column")) s = [...levels].reverse().find(l => l.elevation <= e.min[2] + 0.05); // parapet on the roof slab
    if (!s) continue;
    const a = get(`L${s.id}`, s, s.elevation);
    a[kind] += v;
    if (kind === "slab") a.th.push(e.max[2] - e.min[2]);
  }
  const median = (xs: number[]) => { const s = [...xs].sort((a, b) => a - b); return s.length ? s[Math.floor(s.length / 2)] : undefined; };
  const out: PourFact[] = [];
  const keys = [...acc.keys()].sort((a, b) => (a === "기초" ? -1 : b === "기초" ? 1 : acc.get(a)!.z - acc.get(b)!.z));
  // A mat (base slab) is the floor the first shores stand on; under isolated footings the lowest slab is on grade.
  const mat = acc.get("기초")?.top;
  let prevZ: number | undefined = mat !== undefined && Number.isFinite(mat) ? mat : undefined;
  for (const k of keys) {
    const a = acc.get(k)!;
    const total = a.slab + a.wall + a.column + a.beam + a.footing;
    if (total < 0.05) continue;
    const th = median(a.th);
    // Shores stand on the slab poured before; the lowest slab level (on grade or on the mat) needs none.
    const shore = k !== "기초" && prevZ !== undefined && a.slab > 0 && a.z - prevZ > 1 ? a.z - prevZ - (th ?? 0.2) : undefined;
    out.push({
      key: k, storeyId: a.storey?.id, storey: a.storey?.name ?? "기초", z: r2(a.z),
      slab: r2(a.slab), wall: r2(a.wall), column: r2(a.column), beam: r2(a.beam), footing: r2(a.footing), total: r2(total),
      slabThickness: th !== undefined ? r2(th) : undefined, shoreHeight: shore !== undefined && shore > 0 ? r2(shore) : undefined,
    });
    if (k !== "기초" && a.slab > 0) prevZ = a.z;
  }
  return out;
}

/** Morphological close (dilate then erode, 3×3) — joins slabs that meet at a joint or a sliver gap. */
function close(m: Uint8Array, nx: number, ny: number): Uint8Array {
  const pass = (src: Uint8Array, want: number) => {
    const out = new Uint8Array(src.length);
    for (let b = 0; b < ny; b++) for (let a = 0; a < nx; a++) {
      let hit = want === 1 ? 0 : 1;
      for (let db = -1; db <= 1 && hit !== want; db++) for (let da = -1; da <= 1; da++) {
        const x = a + da, y = b + db;
        const v = x < 0 || y < 0 || x >= nx || y >= ny ? 0 : src[y * nx + x];
        if (v === want) { hit = want; break; }
      }
      out[b * nx + a] = hit;
    }
    return out;
  };
  return pass(pass(m, 1), 0);
}

function flood(stack: number[], mark: Uint8Array, ok: (k: number) => boolean, nx: number, ny: number) {
  while (stack.length) {
    const k = stack.pop()!;
    const a = k % nx, b = (k - a) / nx;
    for (const [da, db] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const x = a + da, y = b + db;
      if (x < 0 || y < 0 || x >= nx || y >= ny) continue;
      const t = y * nx + x;
      if (!mark[t] && ok(t)) { mark[t] = 1; stack.push(t); }
    }
  }
}

/**
 * Outline of a region as simplified segments [x0,y0,x1,y1,…] for drawing: cell-edge boundary
 * traced into closed loops (region on the left), then Ramer–Douglas–Peucker with a tolerance of
 * 1.5 cells so a rotated or curved slab edge becomes straight lines instead of a staircase.
 */
export function boundarySegments(g: Grid, inRegion: (k: number) => boolean, tol = g.cell * 1.5): number[] {
  const nx = g.nx, ny = g.ny;
  const at = (a: number, b: number) => a >= 0 && b >= 0 && a < nx && b < ny && inRegion(b * nx + a);
  // Directed unit edges between lattice vertices (a,b) with the region on the left.
  const next = new Map<number, number[]>();
  const vid = (a: number, b: number) => b * (nx + 1) + a;
  const add = (a0: number, b0: number, a1: number, b1: number) => { const k = vid(a0, b0); const l = next.get(k); if (l) l.push(vid(a1, b1)); else next.set(k, [vid(a1, b1)]); };
  for (let b = 0; b < ny; b++) for (let a = 0; a < nx; a++) {
    if (!at(a, b)) continue;
    if (!at(a, b - 1)) add(a, b, a + 1, b);         // bottom edge, left→right
    if (!at(a + 1, b)) add(a + 1, b, a + 1, b + 1); // right edge, upward
    if (!at(a, b + 1)) add(a + 1, b + 1, a, b + 1); // top edge, right→left
    if (!at(a - 1, b)) add(a, b + 1, a, b);         // left edge, downward
  }
  const out: number[] = [];
  const xy = (v: number): Vec2 => { const a = v % (nx + 1), b = (v - a) / (nx + 1); return [g.ox + a * g.cell, g.oy + b * g.cell]; };
  for (const start of [...next.keys()]) {
    while (next.get(start)?.length) {
      const loop: number[] = [start];
      let v = next.get(start)!.pop()!;
      let guard = 0;
      while (v !== start && guard++ < 1e6) {
        loop.push(v);
        const l = next.get(v);
        if (!l || !l.length) break;
        v = l.pop()!;
      }
      const pts = simplify(loop.map(xy), tol);
      for (let k = 0; k < pts.length; k++) { const p = pts[k], q = pts[(k + 1) % pts.length]; out.push(r2(p[0]), r2(p[1]), r2(q[0]), r2(q[1])); }
    }
  }
  return out;
}

/** RDP on a closed ring: split at the two farthest-apart vertices, simplify each half. */
function simplify(ring: Vec2[], tol: number): Vec2[] {
  if (ring.length <= 4) return ring;
  let far = 0, best = -1;
  for (let k = 1; k < ring.length; k++) { const d = Math.hypot(ring[k][0] - ring[0][0], ring[k][1] - ring[0][1]); if (d > best) { best = d; far = k; } }
  const rdp = (pts: Vec2[]): Vec2[] => {
    if (pts.length < 3) return pts;
    const [a, b] = [pts[0], pts[pts.length - 1]];
    const L = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1e-9;
    let idx = -1, dmax = 0;
    for (let k = 1; k < pts.length - 1; k++) {
      const d = Math.abs((b[0] - a[0]) * (a[1] - pts[k][1]) - (a[0] - pts[k][0]) * (b[1] - a[1])) / L;
      if (d > dmax) { dmax = d; idx = k; }
    }
    if (dmax <= tol) return [a, b];
    const l = rdp(pts.slice(0, idx + 1)), r = rdp(pts.slice(idx));
    return [...l.slice(0, -1), ...r];
  };
  const h1 = rdp(ring.slice(0, far + 1)), h2 = rdp([...ring.slice(far), ring[0]]);
  return [...h1.slice(0, -1), ...h2.slice(0, -1)];
}
