// Plane polygon helpers for the design generator. Polygons are arrays of [x, y] in metres.
// Clipping is Sutherland–Hodgman against half-planes, which is exact for convex clip regions
// (every region here is an intersection of half-planes: site edges, setbacks, 정북 사선).
import type { Vec2 } from "./types.ts";

export const EPS = 1e-6;

export function signedArea(p: Vec2[]): number {
  let a = 0;
  for (let i = 0; i < p.length; i++) { const [x0, y0] = p[i], [x1, y1] = p[(i + 1) % p.length]; a += x0 * y1 - x1 * y0; }
  return a / 2;
}
export const area = (p: Vec2[]) => Math.abs(signedArea(p));
export const ccw = (p: Vec2[]): Vec2[] => (signedArea(p) < 0 ? [...p].reverse() : p);

export const dot = (a: Vec2, b: Vec2) => a[0] * b[0] + a[1] * b[1];
export const sub = (a: Vec2, b: Vec2): Vec2 => [a[0] - b[0], a[1] - b[1]];
export const add = (a: Vec2, b: Vec2): Vec2 => [a[0] + b[0], a[1] + b[1]];
export const mul = (a: Vec2, s: number): Vec2 => [a[0] * s, a[1] * s];
export const len = (a: Vec2) => Math.hypot(a[0], a[1]);
export const unit = (a: Vec2): Vec2 => { const l = len(a) || 1; return [a[0] / l, a[1] / l]; };
/** Left normal (rotate +90°). */
export const perp = (a: Vec2): Vec2 => [-a[1], a[0]];

/** Outward unit normal of edge i of a CCW polygon. */
export function outward(p: Vec2[], i: number): Vec2 {
  const a = p[i], b = p[(i + 1) % p.length];
  return unit([b[1] - a[1], -(b[0] - a[0])]);
}

/** Keep the part of `poly` where n·x ≤ c. */
export function clipHalfPlane(poly: Vec2[], n: Vec2, c: number): Vec2[] {
  const out: Vec2[] = [];
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i], b = poly[(i + 1) % poly.length];
    const da = dot(n, a) - c, db = dot(n, b) - c;
    if (da <= EPS) out.push(a);
    if ((da < -EPS && db > EPS) || (da > EPS && db < -EPS)) {
      const t = da / (da - db);
      out.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]);
    }
  }
  return dedupe(out);
}

export function dedupe(p: Vec2[]): Vec2[] {
  const out: Vec2[] = [];
  for (const q of p) if (!out.length || Math.hypot(q[0] - out[out.length - 1][0], q[1] - out[out.length - 1][1]) > 1e-4) out.push(q);
  if (out.length > 1 && Math.hypot(out[0][0] - out[out.length - 1][0], out[0][1] - out[out.length - 1][1]) <= 1e-4) out.pop();
  return out.length >= 3 && area(out) > 1e-4 ? out : [];
}

/** Intersection with a convex polygon (CCW). */
export function clipConvex(poly: Vec2[], convex: Vec2[]): Vec2[] {
  let out = poly;
  for (let i = 0; i < convex.length && out.length; i++) {
    const n = outward(convex, i);
    out = clipHalfPlane(out, n, dot(n, convex[i]));
  }
  return out;
}

/** Each edge i moved inward by d[i] (half-plane intersection; exact for convex polygons). */
export function insetEdges(poly: Vec2[], d: number[]): Vec2[] {
  let out = poly;
  for (let i = 0; i < poly.length && out.length; i++) {
    const n = outward(poly, i);
    out = clipHalfPlane(out, n, dot(n, poly[i]) - d[i]);
  }
  return out;
}

export const inset = (poly: Vec2[], d: number) => insetEdges(poly, poly.map(() => d));

export function contains(poly: Vec2[], p: Vec2, margin = 0): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i], [xj, yj] = poly[j];
    if ((yi > p[1]) !== (yj > p[1]) && p[0] < ((xj - xi) * (p[1] - yi)) / (yj - yi) + xi) inside = !inside;
  }
  if (!inside || margin <= 0) return inside;
  for (let i = 0; i < poly.length; i++) if (distToSegment(p, poly[i], poly[(i + 1) % poly.length]) < margin) return false;
  return true;
}

export function distToSegment(p: Vec2, a: Vec2, b: Vec2): number {
  const ab = sub(b, a), t = Math.max(0, Math.min(1, dot(sub(p, a), ab) / Math.max(EPS, dot(ab, ab))));
  return len(sub(p, add(a, mul(ab, t))));
}

export function convexHull(pts: Vec2[]): Vec2[] {
  const p = [...pts].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  if (p.length < 3) return p;
  const cross = (o: Vec2, a: Vec2, b: Vec2) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const lower: Vec2[] = [], upper: Vec2[] = [];
  for (const q of p) { while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], q) <= 0) lower.pop(); lower.push(q); }
  for (const q of [...p].reverse()) { while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], q) <= 0) upper.pop(); upper.push(q); }
  return [...lower.slice(0, -1), ...upper.slice(0, -1)];
}

/** Local frame (origin o, axes u, v) ↔ world. */
export type Frame = { o: Vec2; u: Vec2; v: Vec2 };
export const toLocal = (f: Frame, p: Vec2): Vec2 => [dot(sub(p, f.o), f.u), dot(sub(p, f.o), f.v)];
export const toWorld = (f: Frame, q: Vec2): Vec2 => add(f.o, add(mul(f.u, q[0]), mul(f.v, q[1])));
export const rectIn = (f: Frame, u0: number, v0: number, u1: number, v1: number): Vec2[] => [toWorld(f, [u0, v0]), toWorld(f, [u1, v0]), toWorld(f, [u1, v1]), toWorld(f, [u0, v1])];

export function extent(f: Frame, poly: Vec2[]): { u0: number; u1: number; v0: number; v1: number } {
  let u0 = Infinity, u1 = -Infinity, v0 = Infinity, v1 = -Infinity;
  for (const p of poly) { const [a, b] = toLocal(f, p); u0 = Math.min(u0, a); u1 = Math.max(u1, a); v0 = Math.min(v0, b); v1 = Math.max(v1, b); }
  return { u0, u1, v0, v1 };
}

/** Part of `poly` with u0 ≤ u ≤ u1 (and optionally v0 ≤ v ≤ v1) in frame f. */
export function clipBox(poly: Vec2[], f: Frame, u0: number, u1: number, v0 = -Infinity, v1 = Infinity): Vec2[] {
  let out = clipHalfPlane(poly, mul(f.u, -1), -(u0 + dot(f.o, f.u)));
  out = clipHalfPlane(out, f.u, u1 + dot(f.o, f.u));
  if (Number.isFinite(v0)) out = clipHalfPlane(out, mul(f.v, -1), -(v0 + dot(f.o, f.v)));
  if (Number.isFinite(v1)) out = clipHalfPlane(out, f.v, v1 + dot(f.o, f.v));
  return out;
}

/**
 * Largest u-aligned rectangle inside a convex polygon (grid search over v-bands; good to ~0.25 m).
 * Returns local bounds.
 */
export function largestRect(poly: Vec2[], f: Frame, step = 0.25): { u0: number; u1: number; v0: number; v1: number; area: number } | null {
  if (poly.length < 3) return null;
  const e = extent(f, poly);
  const span = (v: number): [number, number] | null => {
    // u-interval of the polygon at height v (convex → one interval).
    const xs: number[] = [];
    for (let i = 0; i < poly.length; i++) {
      const a = toLocal(f, poly[i]), b = toLocal(f, poly[(i + 1) % poly.length]);
      if ((a[1] - v) * (b[1] - v) <= 0 && Math.abs(b[1] - a[1]) > EPS) xs.push(a[0] + ((v - a[1]) / (b[1] - a[1])) * (b[0] - a[0]));
      else if (Math.abs(a[1] - v) < EPS) xs.push(a[0]);
    }
    return xs.length >= 2 ? [Math.min(...xs), Math.max(...xs)] : null;
  };
  const vs: number[] = [];
  for (let v = e.v0; v <= e.v1 + EPS; v += step) vs.push(Math.min(v, e.v1));
  const spans = vs.map(v => span(Math.min(Math.max(v, e.v0 + 1e-4), e.v1 - 1e-4)));
  let best: { u0: number; u1: number; v0: number; v1: number; area: number } | null = null;
  for (let i = 0; i < vs.length; i++) {
    let lo = -Infinity, hi = Infinity;
    for (let j = i; j < vs.length; j++) {
      const s = spans[j];
      if (!s) break;
      lo = Math.max(lo, s[0]); hi = Math.min(hi, s[1]);
      if (hi - lo <= 0) break;
      const a = (hi - lo) * (vs[j] - vs[i]);
      if (!best || a > best.area) best = { u0: lo, u1: hi, v0: vs[i], v1: vs[j], area: a };
    }
  }
  return best;
}

/** Parts of the outline of `outer` that are not inside `inner` (sampled every `step` m). */
export function exposedEdges(outer: Vec2[], inner: Vec2[] | null, step = 0.25): [Vec2, Vec2][] {
  const out: [Vec2, Vec2][] = [];
  for (let i = 0; i < outer.length; i++) {
    const a = outer[i], b = outer[(i + 1) % outer.length];
    const L = len(sub(b, a));
    const n = Math.max(1, Math.round(L / step));
    let start: Vec2 | null = null;
    for (let k = 0; k <= n; k++) {
      const t = k / n;
      const p: Vec2 = [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
      const covered = inner ? contains(inner, p) || inner.some((_, j) => distToSegment(p, inner[j], inner[(j + 1) % inner.length]) < 0.05) : false;
      if (!covered && !start) start = p;
      if ((covered || k === n) && start) {
        const end: Vec2 = covered ? [a[0] + (b[0] - a[0]) * ((k - 1) / n), a[1] + (b[1] - a[1]) * ((k - 1) / n)] : p;
        if (len(sub(end, start)) > 0.3) out.push([start, end]);
        start = null;
      }
    }
  }
  return out;
}

export const round = (x: number, d = 2) => Math.round(x * 10 ** d) / 10 ** d;
