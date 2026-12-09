// 동지 일조시간(판례 기준, 참고 분석) — 대상 건물이 인접 대지에 드리우는 그림자를 광선 추적으로 센다.
// 판례(대법원 2004. 9. 13. 선고 2003다64602 등): 동지 진태양시 09~15시 중 연속 2시간 이상 또는 08~16시 중
// 통틀어 4시간 이상 일조가 있으면 수인한도 안. 법(건축법)이 아니라 판례 기준이라 결과는 '참고'로 낸다.
import type { Mesh } from "./geometry.ts";
import type { Vec2, Vec3 } from "./types.ts";

const RAD = Math.PI / 180;

/** Sun altitude/azimuth (deg, azimuth clockwise from north) at true solar time `hour` on the winter solstice. */
export function solsticeSun(hour: number, lat = 37.5): { alt: number; az: number } {
  const d = -23.44 * RAD, phi = lat * RAD, H = (hour - 12) * 15 * RAD;
  const sinAlt = Math.sin(phi) * Math.sin(d) + Math.cos(phi) * Math.cos(d) * Math.cos(H);
  const az = Math.atan2(Math.sin(H), Math.cos(H) * Math.sin(phi) - Math.tan(d) * Math.cos(phi)) / RAD + 180;
  return { alt: Math.asin(sinAlt) / RAD, az: (az + 360) % 360 };
}

export type Occluder = { min: Vec3; max: Vec3; mesh: Mesh };

function rayHitsBox(o: Vec3, d: Vec3, min: Vec3, max: Vec3): boolean {
  let t0 = 1e-4, t1 = Infinity;
  for (let i = 0; i < 3; i++) {
    if (Math.abs(d[i]) < 1e-12) { if (o[i] < min[i] || o[i] > max[i]) return false; continue; }
    let a = (min[i] - o[i]) / d[i], b = (max[i] - o[i]) / d[i];
    if (a > b) [a, b] = [b, a];
    t0 = Math.max(t0, a); t1 = Math.min(t1, b);
    if (t0 > t1) return false;
  }
  return true;
}

function rayHitsMesh(o: Vec3, d: Vec3, m: Mesh): boolean {
  const p = m.positions, ix = m.indices;
  for (let k = 0; k < ix.length; k += 3) {
    const a = ix[k] * 3, b = ix[k + 1] * 3, c = ix[k + 2] * 3;
    const e1x = p[b] - p[a], e1y = p[b + 1] - p[a + 1], e1z = p[b + 2] - p[a + 2];
    const e2x = p[c] - p[a], e2y = p[c + 1] - p[a + 1], e2z = p[c + 2] - p[a + 2];
    const px = d[1] * e2z - d[2] * e2y, py = d[2] * e2x - d[0] * e2z, pz = d[0] * e2y - d[1] * e2x;
    const det = e1x * px + e1y * py + e1z * pz;
    if (Math.abs(det) < 1e-12) continue;
    const inv = 1 / det;
    const tx = o[0] - p[a], ty = o[1] - p[a + 1], tz = o[2] - p[a + 2];
    const u = (tx * px + ty * py + tz * pz) * inv;
    if (u < 0 || u > 1) continue;
    const qx = ty * e1z - tz * e1y, qy = tz * e1x - tx * e1z, qz = tx * e1y - ty * e1x;
    const v = (d[0] * qx + d[1] * qy + d[2] * qz) * inv;
    if (v < 0 || u + v > 1) continue;
    if ((e2x * qx + e2y * qy + e2z * qz) * inv > 1e-3) return true;
  }
  return false;
}

export type SunPoint = { at: Vec3; continuous: number; total: number; shadedFrom?: number; shadedTo?: number };

/**
 * Sun hours on the winter solstice at each point (true solar time, 10-minute steps): longest unbroken
 * sunlit run between 09–15 h and total sunlit time between 08–16 h, with only `occluders` casting shade.
 */
export function solsticeHours(points: Vec3[], occluders: Occluder[], north: Vec2, lat = 37.5): SunPoint[] {
  const east: Vec2 = [north[1], -north[0]];
  const step = 1 / 6;
  const times: number[] = [];
  for (let t = 8; t <= 16 + 1e-9; t += step) times.push(Math.round(t * 600) / 600);
  const dirs = times.map(t => {
    const { alt, az } = solsticeSun(t, lat);
    if (alt <= 0) return null;
    const h = Math.cos(alt * RAD), z = Math.sin(alt * RAD), s = Math.sin(az * RAD), c = Math.cos(az * RAD);
    return [(north[0] * c + east[0] * s) * h, (north[1] * c + east[1] * s) * h, z] as Vec3;
  });
  return points.map(o => {
    const lit = dirs.map(d => !!d && !occluders.some(e => rayHitsBox(o, d, e.min, e.max) && rayHitsMesh(o, d, e.mesh)));
    let run = 0, best = 0, total = 0, first = -1, last = -1;
    times.forEach((t, i) => {
      if (i < times.length - 1 && lit[i]) total += step; // interval [t, t+step)
      if (!lit[i]) { if (first < 0) first = t; last = t; }
      if (t >= 9 - 1e-9 && t <= 15 + 1e-9) { if (lit[i]) { run += t < 15 - 1e-9 ? step : 0; best = Math.max(best, run); } else run = 0; }
    });
    return { at: o, continuous: Math.round(best * 100) / 100, total: Math.round(total * 100) / 100, ...(first >= 0 ? { shadedFrom: first, shadedTo: last } : {}) };
  });
}
