// Robust polygon booleans for any lot shape (concave, ㄱ자, 깃발형) — Clipper (Angus Johnson, Boost licence),
// integer coordinates at 0.1 mm so collinear edges and shared vertices never break the sweep.
// Half-plane clipping in geom2d.ts is exact only for convex regions; these replace it where the lot or the
// plate may be concave: 대지 안의 공지(inset), 정북 사선(north erosion), 세대 구획, 주차·조경 충돌.
import ClipperLib from "clipper-lib";
import { area, ccw, dot, len, perp, sub, unit } from "./geom2d.ts";
import type { Vec2 } from "./types.ts";

const SCALE = 1e4;
type IPath = { X: number; Y: number }[];
const toPath = (r: Vec2[]): IPath => ccw(r).map(p => ({ X: Math.round(p[0] * SCALE), Y: Math.round(p[1] * SCALE) }));
const fromPath = (p: IPath): Vec2[] => p.map(q => [q.X / SCALE, q.Y / SCALE] as Vec2);
const signed = (p: IPath) => { let a = 0; for (let i = 0; i < p.length; i++) { const q = p[i], r = p[(i + 1) % p.length]; a += q.X * r.Y - r.X * q.Y; } return a / 2; };

function run(type: number, subj: Vec2[][], clip: Vec2[][]): Vec2[][] {
  const c = new ClipperLib.Clipper();
  c.AddPaths(subj.filter(r => r.length >= 3).map(toPath), ClipperLib.PolyType.ptSubject, true);
  if (clip.length) c.AddPaths(clip.filter(r => r.length >= 3).map(toPath), ClipperLib.PolyType.ptClip, true);
  const out: IPath[] = [];
  c.Execute(type, out, ClipperLib.PolyFillType.pftNonZero, ClipperLib.PolyFillType.pftNonZero);
  return pieces(out);
}

/** Outer rings, largest first, tiny slivers dropped. Holes are dropped (plates have none). */
function pieces(m: IPath[], min = 0.05): Vec2[][] {
  return m.filter(p => p.length >= 3 && signed(p) > 0).map(p => ccw(ClipperLib.Clipper.CleanPolygon(p, 2).length >= 3 ? fromPath(ClipperLib.Clipper.CleanPolygon(p, 2)) : fromPath(p))).filter(r => r.length >= 3 && area(r) > min).sort((a, b) => area(b) - area(a));
}

export function intersectAll(a: Vec2[], b: Vec2[]): Vec2[][] {
  if (a.length < 3 || b.length < 3) return [];
  return run(ClipperLib.ClipType.ctIntersection, [a], [b]);
}
export const intersect = (a: Vec2[], b: Vec2[]): Vec2[] => intersectAll(a, b)[0] || [];
export function differenceAll(a: Vec2[], ...bs: Vec2[][]): Vec2[][] {
  if (a.length < 3) return [];
  return run(ClipperLib.ClipType.ctDifference, [a], bs.filter(b => b.length >= 3));
}
export function unionAll(...rs: Vec2[][]): Vec2[][] {
  const ps = rs.filter(r => r.length >= 3);
  if (!ps.length) return [];
  return run(ClipperLib.ClipType.ctUnion, ps, []);
}
/** Area of a minus b (0 when a lies inside b). */
export const outsideArea = (a: Vec2[], b: Vec2[]) => differenceAll(a, b).reduce((s, r) => s + area(r), 0);
export const overlapArea = (a: Vec2[], b: Vec2[]) => intersectAll(a, b).reduce((s, r) => s + area(r), 0);

/** Uniform offset (delta > 0 grows, < 0 shrinks) with round joins — exact distance offset, all pieces. */
export function offsetAll(poly: Vec2[], delta: number): Vec2[][] {
  if (poly.length < 3) return [];
  if (Math.abs(delta) < 1e-9) return [ccw(poly)];
  const co = new ClipperLib.ClipperOffset(2, 0.02 * SCALE);
  co.AddPath(toPath(poly), ClipperLib.JoinType.jtRound, ClipperLib.EndType.etClosedPolygon);
  const out: IPath[] = [];
  co.Execute(out, delta * SCALE);
  return pieces(out);
}

/** Regular n-gon around c (corner disc for offsets). */
const disc = (c: Vec2, r: number, n = 12): Vec2[] => Array.from({ length: n }, (_, i) => [c[0] + r * Math.cos((2 * Math.PI * i) / n), c[1] + r * Math.sin((2 * Math.PI * i) / n)] as Vec2);

/**
 * Each edge i moved inward by d[i], exact for concave polygons: the polygon minus a strip along every
 * edge (width d[i] on the inside) and a disc at every vertex (points closer than d to a re-entrant corner).
 */
export function insetEdgesExact(poly: Vec2[], d: number[]): Vec2[] {
  const p = ccw(poly);
  const cut: Vec2[][] = [];
  for (let i = 0; i < p.length; i++) {
    const a = p[i], b = p[(i + 1) % p.length], di = d[i];
    if (di <= 0 || len(sub(b, a)) < 1e-6) continue;
    const n = perp(unit(sub(b, a))); // left normal = inward for CCW
    const e = unit(sub(b, a));
    // Strip slightly longer than the edge so neighbouring strips overlap at convex corners.
    const a0: Vec2 = [a[0] - e[0] * 0.01, a[1] - e[1] * 0.01], b0: Vec2 = [b[0] + e[0] * 0.01, b[1] + e[1] * 0.01];
    cut.push([[a0[0] - n[0] * 0.01, a0[1] - n[1] * 0.01], [b0[0] - n[0] * 0.01, b0[1] - n[1] * 0.01], [b0[0] + n[0] * di, b0[1] + n[1] * di], [a0[0] + n[0] * di, a0[1] + n[1] * di]]);
  }
  for (let i = 0; i < p.length; i++) {
    const r = Math.max(d[i], d[(i - 1 + p.length) % p.length]);
    if (r > 0) cut.push(disc(p[i], r));
  }
  return differenceAll(p, ...cut)[0] || [];
}
export const insetExact = (poly: Vec2[], d: number) => insetEdgesExact(poly, poly.map(() => d));

/**
 * Points of `site` from which the segment going due north for `d` metres stays inside the site —
 * 정북 방향 대지경계선까지 d 이상 (시행령 제86조①), exact for any lot shape: a point fails exactly when its
 * northward segment crosses a boundary edge, i.e. when it lies in that edge swept south by d.
 */
export function northErosion(site: Vec2[], d: number): Vec2[][] {
  const s = ccw(site);
  if (d <= 0) return [s];
  const quads: Vec2[][] = [];
  for (let i = 0; i < s.length; i++) {
    const a = s[i], b = s[(i + 1) % s.length];
    if (Math.abs(b[0] - a[0]) < 1e-9) continue; // vertical edge: no area
    quads.push([a, b, [b[0], b[1] - d], [a[0], a[1] - d]]);
  }
  return differenceAll(s, ...quads);
}

/** Largest u-aligned rectangle inside any polygon (raster + maximal-rectangle histogram). Local bounds in frame (o, u, v). */
const rectCache = new Map<string, { u0: number; u1: number; v0: number; v1: number; area: number } | null>();
export function largestRectAny(poly: Vec2[], o: Vec2, u: Vec2, v: Vec2, cell = 0.25): { u0: number; u1: number; v0: number; v1: number; area: number } | null {
  if (poly.length < 3) return null;
  const key = `${cell}|${o.map(x => x.toFixed(3))}|${u.map(x => x.toFixed(5))}|${poly.map(p => `${p[0].toFixed(3)},${p[1].toFixed(3)}`).join(";")}`;
  if (rectCache.has(key)) return rectCache.get(key)!;
  const r = largestRectRaw(poly, o, u, v, cell);
  if (rectCache.size > 400) rectCache.clear();
  rectCache.set(key, r);
  return r;
}
function largestRectRaw(poly: Vec2[], o: Vec2, u: Vec2, v: Vec2, cell: number): { u0: number; u1: number; v0: number; v1: number; area: number } | null {
  const loc = poly.map(p => [dot(sub(p, o), u), dot(sub(p, o), v)] as Vec2);
  const us = loc.map(p => p[0]), vs = loc.map(p => p[1]);
  const u0 = Math.min(...us), v0 = Math.min(...vs);
  const nu = Math.max(1, Math.ceil((Math.max(...us) - u0) / cell)), nv = Math.max(1, Math.ceil((Math.max(...vs) - v0) / cell));
  if (nu * nv > 400000) return largestRectRaw(poly, o, u, v, cell * 2);
  // Cell (i, j) is inside when its four corners are inside (point-in-polygon on the local ring).
  const inside = (x: number, y: number) => {
    let c = false;
    for (let i = 0, j = loc.length - 1; i < loc.length; j = i++) {
      const [xi, yi] = loc[i], [xj, yj] = loc[j];
      if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) c = !c;
    }
    return c;
  };
  const corner = new Uint8Array((nu + 1) * (nv + 1));
  for (let j = 0; j <= nv; j++) for (let i = 0; i <= nu; i++) corner[j * (nu + 1) + i] = inside(u0 + i * cell + 1e-7, v0 + j * cell + 1e-7) ? 1 : 0;
  const h = new Int32Array(nu);
  let best: { i0: number; i1: number; j0: number; j1: number; a: number } | null = null;
  for (let j = 0; j < nv; j++) {
    for (let i = 0; i < nu; i++) {
      const ok = corner[j * (nu + 1) + i] && corner[j * (nu + 1) + i + 1] && corner[(j + 1) * (nu + 1) + i] && corner[(j + 1) * (nu + 1) + i + 1];
      h[i] = ok ? h[i] + 1 : 0;
    }
    // Largest rectangle in histogram h (stack).
    const st: number[] = [];
    for (let i = 0; i <= nu; i++) {
      const hi = i < nu ? h[i] : 0;
      while (st.length && h[st[st.length - 1]] >= hi) {
        const top = st.pop()!;
        const height = h[top];
        const left = st.length ? st[st.length - 1] + 1 : 0;
        const a = height * (i - left);
        if (height > 0 && (!best || a > best.a)) best = { i0: left, i1: i, j0: j - height + 1, j1: j + 1, a };
      }
      st.push(i);
    }
  }
  if (!best) return null;
  return { u0: u0 + best.i0 * cell, u1: u0 + best.i1 * cell, v0: v0 + best.j0 * cell, v1: v0 + best.j1 * cell, area: best.a * cell * cell };
}
