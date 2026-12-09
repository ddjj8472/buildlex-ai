// 층별 평면을 DXF(R12, ENTITIES만)로 — CAD에서 바로 열어 실시설계 바탕도로 쓰게.
// 층마다 대지·바닥판·코어·실(세대)·주차·조경을 레이어로 나누고, 층을 오른쪽으로 나란히 놓는다(단위 m).
import { area } from "./geom2d.ts";
import type { DesignSite, DesignVariant, Vec2 } from "./types.ts";

const LAYERS: Record<string, number> = { SITE: 1, ROAD: 8, PLATE: 7, CORE: 5, UNIT: 4, RETAIL: 30, HALL: 9, PARKING: 2, LANDSCAPE: 3, TEXT: 7, BASEMENT: 6 };

export function designToDxf(site: DesignSite, v: DesignVariant): string {
  const out: string[] = [];
  const g = (code: number, val: string | number) => out.push(String(code), typeof val === "number" ? (Number.isInteger(val) ? `${val}` : val.toFixed(4)) : val);
  const xs = site.polygon.map(p => p[0]), ys = site.polygon.map(p => p[1]);
  const x0 = Math.min(...xs), x1 = Math.max(...xs), y0 = Math.min(...ys);
  const gap = (x1 - x0) + 8;
  const poly = (pts: Vec2[], layer: string, dx: number) => {
    g(0, "POLYLINE"); g(8, layer); g(62, LAYERS[layer] ?? 7); g(66, 1); g(70, 1);
    for (const p of pts) { g(0, "VERTEX"); g(8, layer); g(10, p[0] + dx); g(20, p[1]); g(30, 0); }
    g(0, "SEQEND"); g(8, layer);
  };
  const text = (s: string, at: Vec2, h: number, dx: number) => { g(0, "TEXT"); g(8, "TEXT"); g(10, at[0] + dx); g(20, at[1]); g(30, 0); g(40, h); g(1, ascii(s)); };
  const mid = (pts: Vec2[]): Vec2 => [pts.reduce((a, p) => a + p[0], 0) / pts.length, pts.reduce((a, p) => a + p[1], 0) / pts.length];

  g(0, "SECTION"); g(2, "ENTITIES");
  const sheets: { label: string; draw: (dx: number) => void }[] = [];
  if (v.basement) sheets.push({ label: "B1", draw: dx => { poly(site.polygon, "SITE", dx); poly(v.basement!.outline, "BASEMENT", dx); poly(v.basement!.ramp, "BASEMENT", dx); v.basement!.stalls.forEach(s => poly(s, "PARKING", dx)); poly(v.core.rect, "CORE", dx); } });
  v.floors.forEach(fl => sheets.push({ label: `${fl.level}F`, draw: dx => {
    poly(site.polygon, "SITE", dx);
    poly(fl.plate, "PLATE", dx);
    if (fl.level === 1) { v.stalls.forEach(s => poly(s, "PARKING", dx)); v.landscape.forEach(r => poly(r, "LANDSCAPE", dx)); }
    for (const s of fl.spaces) {
      const layer = s.use === "계단실" || s.use === "승강기" ? "CORE" : s.use === "거실" ? (fl.use === "근린생활시설" ? "RETAIL" : "UNIT") : "HALL";
      poly(s.outline, layer, dx);
      if (s.use === "거실") {
        const c = mid(s.outline);
        text(`${s.name} ${s.type || ""}`.trim(), [c[0] - 1.6, c[1] + 0.3], 0.45, dx);
        text(`${area(s.outline).toFixed(1)}m2`, [c[0] - 1.2, c[1] - 0.5], 0.35, dx);
      }
    }
  } }));
  sheets.forEach((s, i) => { const dx = i * gap - x0; s.draw(dx); text(s.label, [x0, y0 - 3], 1.2, dx); });
  g(0, "ENDSEC"); g(0, "EOF");
  return out.join("\r\n");
}

/** R12 TEXT is single-byte: keep ASCII, map common Korean words. */
function ascii(s: string): string {
  return s.replace(/타입/g, "T").replace(/근린생활시설/g, "RETAIL").replace(/[^\x20-\x7e]/g, "");
}
