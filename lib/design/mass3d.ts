// 자동설계 매스 3D — 대안 하나를 three.js 장면으로 만든다(카드 썸네일과 상세 뷰어가 같이 쓴다).
// 평면 좌표(x=동, y=북, z=위)를 그룹 안에서 그대로 쓰고, 그룹을 X축으로 −90° 돌려 three의 Y-up에 맞춘다.
import * as THREE from "three";
import { groundArea, northClip } from "./generate.ts";
import { area } from "./geom2d.ts";
import type { DesignLimits, DesignSite, DesignVariant, Vec2 } from "./types.ts";

export type ColorMode = "use" | "type" | "floor";

export const USE_COLOR: Record<string, string> = {
  주택: "#7aa6cf", 오피스텔: "#8f9be0", 근린생활시설: "#e8a463", 코어: "#5d636b", 공용: "#d7d3ca", 주차: "#3f454c", 조경: "#79b26a", 지하주차: "#a597d6",
};
export const TYPE_PALETTE = ["#4f8ff0", "#f0a13b", "#3fb68e", "#e8668f", "#8d6bd1", "#3fb1d8", "#c9a227", "#6b8e23"];

export function typeColors(v: DesignVariant): Map<string, string> {
  const types = [...new Set(v.units.map(u => u.type))].sort((a, b) => parseFloat(a) - parseFloat(b));
  return new Map(types.map((t, i) => [t, TYPE_PALETTE[i % TYPE_PALETTE.length]]));
}
const floorColor = (k: number, n: number) => new THREE.Color().setHSL(0.58, 0.45, 0.78 - (0.38 * k) / Math.max(1, n - 1));

function shapeOf(pts: Vec2[]): THREE.Shape {
  const s = new THREE.Shape();
  pts.forEach((p, i) => (i ? s.lineTo(p[0], p[1]) : s.moveTo(p[0], p[1])));
  s.closePath();
  return s;
}
function prism(pts: Vec2[], z0: number, h: number, mat: THREE.Material, edges?: THREE.LineBasicMaterial): THREE.Object3D {
  const g = new THREE.ExtrudeGeometry(shapeOf(pts), { depth: h, bevelEnabled: false });
  g.translate(0, 0, z0);
  const m = new THREE.Mesh(g, mat);
  m.castShadow = true; m.receiveShadow = true;
  if (!edges) return m;
  const grp = new THREE.Group();
  grp.add(m, new THREE.LineSegments(new THREE.EdgesGeometry(g, 25), edges));
  return grp;
}
function ring(pts: Vec2[], z: number, mat: THREE.LineBasicMaterial | THREE.LineDashedMaterial): THREE.Line {
  const g = new THREE.BufferGeometry().setFromPoints([...pts, pts[0]].map(p => new THREE.Vector3(p[0], p[1], z)));
  const l = new THREE.Line(g, mat);
  if (mat instanceof THREE.LineDashedMaterial) l.computeLineDistances();
  return l;
}
const centroid = (pts: Vec2[]): Vec2 => { const a = area(pts) || 1; let x = 0, y = 0; for (let i = 0; i < pts.length; i++) { const p = pts[i], q = pts[(i + 1) % pts.length], c = p[0] * q[1] - q[0] * p[1]; x += (p[0] + q[0]) * c; y += (p[1] + q[1]) * c; } const s = 6 * a * (pts.reduce((acc, p, i) => { const q = pts[(i + 1) % pts.length]; return acc + p[0] * q[1] - q[0] * p[1]; }, 0) > 0 ? 1 : -1); return [x / s, y / s]; };

export type Label = { text: string; at: THREE.Vector3; color: string };

/** Building group (Z-up inside; rotate −90° about X for display) + label anchors in display coordinates. */
export function buildMass(site: DesignSite, v: DesignVariant, mode: ColorMode, opts: { limits?: DesignLimits | null; envelope?: boolean; dark?: boolean } = {}): { group: THREE.Group; labels: Label[]; radius: number; center: THREE.Vector3 } {
  const group = new THREE.Group();
  const dark = !!opts.dark;
  const edge = new THREE.LineBasicMaterial({ color: dark ? 0x0d0f12 : 0xffffff, transparent: true, opacity: dark ? 0.5 : 0.85 });
  const mats = new Map<string, THREE.MeshStandardMaterial>();
  const mat = (c: string | THREE.Color, o = 1) => {
    const key = `${typeof c === "string" ? c : c.getHexString()}|${o}`;
    if (!mats.has(key)) mats.set(key, new THREE.MeshStandardMaterial({ color: c, roughness: 0.75, metalness: 0.02, transparent: o < 1, opacity: o, depthWrite: o >= 1 }));
    return mats.get(key)!;
  };
  const tc = typeColors(v);
  const n = v.floors.length;
  const SL = 0.18;

  // Ground: site, roads, parking, landscape.
  const sp = site.polygon;
  const xs = sp.map(p => p[0]), ys = sp.map(p => p[1]);
  const cx = (Math.min(...xs) + Math.max(...xs)) / 2, cy = (Math.min(...ys) + Math.max(...ys)) / 2;
  const span = Math.max(Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys));
  const ground = new THREE.Mesh(new THREE.PlaneGeometry(span * 6, span * 6), new THREE.MeshStandardMaterial({ color: dark ? 0x22262b : 0xeeece6, roughness: 1 }));
  ground.position.set(cx, cy, -0.02);
  ground.receiveShadow = true;
  group.add(ground);
  const lot = new THREE.Mesh(new THREE.ShapeGeometry(shapeOf(sp)), new THREE.MeshStandardMaterial({ color: dark ? 0x2c3137 : 0xfaf9f6, roughness: 1 }));
  lot.position.z = -0.005; lot.receiveShadow = true;
  group.add(lot);
  const p0 = sp;
  for (const r of site.roads) {
    const a = p0[r.edge], b = p0[(r.edge + 1) % p0.length];
    const d: Vec2 = [b[0] - a[0], b[1] - a[1]], L = Math.hypot(d[0], d[1]) || 1;
    const nOut: Vec2 = [d[1] / L, -d[0] / L]; // right of a→b = outside for a CCW lot
    const ext = 3;
    const ux: Vec2 = [d[0] / L, d[1] / L];
    const q = [[a[0] - ux[0] * ext, a[1] - ux[1] * ext], [b[0] + ux[0] * ext, b[1] + ux[1] * ext], [b[0] + ux[0] * ext + nOut[0] * r.width, b[1] + ux[1] * ext + nOut[1] * r.width], [a[0] - ux[0] * ext + nOut[0] * r.width, a[1] - ux[1] * ext + nOut[1] * r.width]] as Vec2[];
    const road = new THREE.Mesh(new THREE.ShapeGeometry(shapeOf(q)), new THREE.MeshStandardMaterial({ color: dark ? 0x3a3f46 : 0xc9c6bf, roughness: 1 }));
    road.position.z = -0.01; road.receiveShadow = true;
    group.add(road);
  }
  group.add(ring(sp, 0.03, new THREE.LineDashedMaterial({ color: 0xd2473a, dashSize: 0.8, gapSize: 0.45 })));
  for (const st of v.stalls) {
    const m = prism(st, 0, 0.02, mat(USE_COLOR.주차));
    group.add(m, ring(st, 0.035, new THREE.LineBasicMaterial({ color: 0xffffff })));
  }
  for (const r of v.landscape) group.add(prism(r, 0, 0.25, mat(USE_COLOR.조경)));
  // Basement (translucent, below ground).
  if (v.basement) {
    group.add(prism(v.basement.outline, -v.basement.depth, v.basement.depth - 0.05, mat(USE_COLOR.지하주차, 0.25)));
    group.add(ring(v.basement.outline, 0.04, new THREE.LineDashedMaterial({ color: 0x7d6fc0, dashSize: 0.5, gapSize: 0.35 })));
    group.add(prism(v.basement.ramp, 0, 0.04, mat("#b9b0e3")));
  }

  // Floors.
  const labels: Label[] = [];
  const topAt = new Map<string, { z: number; text: string; color: string; c: Vec2 }>();
  v.floors.forEach((fl, k) => {
    const h = fl.height;
    // slab
    const slabOutline = k === 0 ? (fl.use === "필로티주차" ? null : fl.outline) : v.floors[k - 1].plate;
    if (slabOutline) group.add(prism(slabOutline, fl.z, SL, mat(dark ? "#4a5058" : "#f4f2ee"), edge));
    if (fl.use === "필로티주차") {
      // 필로티: 위층 바닥판 아래 기둥 + 코어만.
      const o = fl.plate;
      for (const p of o) group.add(prism([[p[0] - 0.2, p[1] - 0.2], [p[0] + 0.2, p[1] - 0.2], [p[0] + 0.2, p[1] + 0.2], [p[0] - 0.2, p[1] + 0.2]], fl.z, h, mat("#9aa0a6")));
    }
    for (const s of fl.spaces) {
      let c: string | THREE.Color;
      if (s.use === "계단실" || s.use === "승강기") c = USE_COLOR.코어;
      else if (s.use === "홀" || s.use === "복도") c = USE_COLOR.공용;
      else if (mode === "type") c = fl.use === "근린생활시설" ? USE_COLOR.근린생활시설 : tc.get(s.type || "") || USE_COLOR.주택;
      else if (mode === "floor") c = floorColor(k, n);
      else c = fl.use === "근린생활시설" ? USE_COLOR.근린생활시설 : fl.use === "오피스텔" ? USE_COLOR.오피스텔 : USE_COLOR.주택;
      const top = s.use === "계단실" || s.use === "승강기" ? h : h - SL;
      group.add(prism(s.outline, fl.z + SL, top - SL, mat(c), edge));
      if (s.use === "거실") {
        const cc = centroid(s.outline);
        const key = `${Math.round(cc[0] * 2)},${Math.round(cc[1] * 2)}`;
        const text = fl.use === "근린생활시설" ? "근생" : (s.type || "").replace("타입", "");
        const prev = topAt.get(key);
        if (!prev || prev.z < fl.z) topAt.set(key, { z: fl.z + h, text, color: typeof c === "string" ? c : `#${c.getHexString()}`, c: cc });
      }
    }
    // terrace guards & roof parapet as thin lines
    for (const [a, b] of fl.terraceEdges) group.add(ring([a, b], fl.z + 1.1, new THREE.LineBasicMaterial({ color: dark ? 0x9aa3ad : 0x6b7280 })));
  });
  const top = v.floors[n - 1];
  group.add(prism(top.outline, top.z + top.height, 0.15, mat(dark ? "#3a4047" : "#e9e6df"), edge));
  for (const t of topAt.values()) labels.push({ text: t.text, at: new THREE.Vector3(t.c[0], t.z + 0.6, t.c[1]), color: t.color });

  // Legal envelope (translucent slices): what the 정북 사선 + 대지 안의 공지 allow at each height.
  if (opts.envelope && opts.limits) {
    const l = opts.limits;
    const g0 = groundArea(site, l);
    const Hmax = Math.min(l.maxHeight ?? Infinity, Math.max(v.roofZ + 9, 15));
    const step = 1.5;
    const envMat = new THREE.MeshBasicMaterial({ color: 0x2f7fd0, transparent: true, opacity: 0.07, depthWrite: false, side: THREE.DoubleSide });
    const envEdge = new THREE.LineBasicMaterial({ color: 0x2f7fd0, transparent: true, opacity: 0.35 });
    for (let z = 0; z < Hmax - 1e-6; z += step) {
      const sl = northClip(g0, site, l, Math.min(z + step, Hmax));
      if (sl.length < 3) break;
      const g = new THREE.ExtrudeGeometry(shapeOf(sl), { depth: Math.min(step, Hmax - z), bevelEnabled: false });
      g.translate(0, 0, z);
      const m = new THREE.Mesh(g, envMat);
      m.renderOrder = 10;
      group.add(m, ring(sl, Math.min(z + step, Hmax), envEdge));
    }
  }

  group.rotation.x = -Math.PI / 2;
  // label anchors: plan (x, y, z) → display (x, z, −y)
  for (const lb of labels) lb.at.set(lb.at.x, lb.at.y, -lb.at.z);
  const radius = Math.max(span, v.roofZ) * 0.9 + 6;
  return { group, labels, radius, center: new THREE.Vector3(cx, v.roofZ * 0.35, -cy) };
}

/** Solar altitude/azimuth (degrees, azimuth clockwise from north) — NOAA approximation. */
export function sunPosition(month: number, day: number, hour: number, lat = 37.5665, lon = 126.978, tz = 9): { altitude: number; azimuth: number } {
  const rad = Math.PI / 180;
  const N = Math.floor((Date.UTC(2026, month - 1, day) - Date.UTC(2026, 0, 0)) / 86400000);
  const g = ((2 * Math.PI) / 365) * (N - 1 + (hour - 12) / 24);
  const eqt = 229.18 * (0.000075 + 0.001868 * Math.cos(g) - 0.032077 * Math.sin(g) - 0.014615 * Math.cos(2 * g) - 0.040849 * Math.sin(2 * g));
  const decl = 0.006918 - 0.399912 * Math.cos(g) + 0.070257 * Math.sin(g) - 0.006758 * Math.cos(2 * g) + 0.000907 * Math.sin(2 * g) - 0.002697 * Math.cos(3 * g) + 0.00148 * Math.sin(3 * g);
  const tst = hour * 60 + eqt + 4 * lon - 60 * tz;
  const ha = (tst / 4 - 180) * rad;
  const phi = lat * rad;
  const cosZ = Math.sin(phi) * Math.sin(decl) + Math.cos(phi) * Math.cos(decl) * Math.cos(ha);
  const zen = Math.acos(Math.max(-1, Math.min(1, cosZ)));
  const az = (Math.atan2(Math.sin(ha), Math.cos(ha) * Math.sin(phi) - Math.tan(decl) * Math.cos(phi)) / rad + 180 + 360) % 360;
  return { altitude: 90 - zen / rad, azimuth: az };
}

/** Direction towards the sun in display coordinates (x east, y up, −z north). */
export function sunVector(month: number, day: number, hour: number): THREE.Vector3 | null {
  const { altitude, azimuth } = sunPosition(month, day, hour);
  if (altitude <= 0.5) return null;
  const a = (azimuth * Math.PI) / 180, h = (altitude * Math.PI) / 180;
  return new THREE.Vector3(Math.sin(a) * Math.cos(h), Math.sin(h), -Math.cos(a) * Math.cos(h));
}

/** Standard lights for the mass scene; returns the sun so callers can move it. */
export function addLights(scene: THREE.Scene, radius: number, center: THREE.Vector3): THREE.DirectionalLight {
  scene.add(new THREE.HemisphereLight(0xffffff, 0xb9b4a8, 1.25));
  const sun = new THREE.DirectionalLight(0xffffff, 1.6);
  sun.castShadow = true;
  sun.shadow.mapSize.set(2048, 2048);
  const c = sun.shadow.camera;
  c.left = -radius * 1.6; c.right = radius * 1.6; c.top = radius * 1.6; c.bottom = -radius * 1.6; c.near = 0.5; c.far = radius * 8;
  sun.shadow.bias = -0.0004;
  sun.target.position.copy(center);
  scene.add(sun, sun.target);
  sun.position.copy(center).add(new THREE.Vector3(0.45, 0.8, 0.5).normalize().multiplyScalar(radius * 3));
  return sun;
}

let thumbRenderer: THREE.WebGLRenderer | null = null;
/** Small isometric picture of a variant for the cards (one shared renderer). */
export function renderThumbnail(site: DesignSite, v: DesignVariant, w = 360, h = 220, dark = false): string {
  if (typeof document === "undefined") return "";
  try {
    thumbRenderer ??= new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true, alpha: true });
    const r = thumbRenderer;
    r.setPixelRatio(Math.min(2, window.devicePixelRatio || 1));
    r.setSize(w, h, false);
    r.shadowMap.enabled = true;
    r.shadowMap.type = THREE.PCFSoftShadowMap;
    const scene = new THREE.Scene();
    const { group, radius, center } = buildMass(site, v, "use", { dark });
    scene.add(group);
    const sun = addLights(scene, radius, center);
    const sv = sunVector(3, 21, 14);
    if (sv) sun.position.copy(center).add(sv.multiplyScalar(radius * 3));
    const cam = new THREE.PerspectiveCamera(30, w / h, 0.5, radius * 20);
    cam.position.copy(center).add(new THREE.Vector3(0.9, 0.85, 1.05).normalize().multiplyScalar(radius * 2.5));
    cam.lookAt(center);
    r.setClearColor(0x000000, 0);
    r.render(scene, cam);
    const url = r.domElement.toDataURL("image/png");
    scene.traverse(o => { const m = o as THREE.Mesh; if (m.geometry) m.geometry.dispose(); });
    return url;
  } catch { return ""; }
}
