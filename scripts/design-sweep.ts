// 자동설계 견고성 점검: 대지 6종 × 요구 5종 → 형태별 안을 IFC로 쓰고 다시 읽어 BIM 검토(부적합·확인 필요 집계).
// 실행: npx tsx scripts/design-sweep.ts
import * as WebIFC from "web-ifc";
import { analyze } from "../lib/bim/analyze.ts";
import { readIfc } from "../lib/bim/ifc-read.ts";
import { reviewBim } from "../lib/bim/rules.ts";
import { generateCandidates } from "../lib/design/generate.ts";
import { designToIfc } from "../lib/design/ifc-write.ts";
import { designLimits } from "../lib/design/limits.ts";
import { area, ccw } from "../lib/design/geom2d.ts";
const api = new WebIFC.IfcAPI(); await api.Init();
const B = (o: any) => ({ use: "다세대주택", ground: "필로티주차", unitArea: 49, storeyHeight: 2.9, notes: [], source: "form", ...o });
const sites: [string, number[][], number[], string, string | undefined][] = [
  ["rect12x18", [[0,0],[12,0],[12,18],[0,18]], [0], "제2종일반주거지역", "서울특별시/마포구"],
  ["rect25x15", [[0,0],[25,0],[25,15],[0,15]], [0], "제2종일반주거지역", "서울특별시/강남구"],
  ["trap", [[0,0],[28,0],[24,20],[3,18]], [0,1], "제3종일반주거지역", "경기도/수원시"],
  ["flag", [[0,0],[5,0],[5,8],[20,8],[20,26],[0,26]], [0], "제2종일반주거지역", "서울특별시/강남구"],
  ["rot", [[0,0],[20,6],[14,26],[-6,20]], [0], "제2종일반주거지역", "서울특별시/강남구"],
  ["big", [[0,0],[40,0],[40,30],[0,30]], [0,3], "준주거지역", "서울특별시/강남구"],
];
const briefs = [B({ unitArea: 59 }), B({ ground: "근린생활시설", unitTypes: [{ area: 45, share: 1 }, { area: 59, share: 1 }], unitArea: 52 }), B({ use: "오피스텔", ground: "근린생활시설", unitArea: 28, retailUpper: 1 }), B({ use: "근린생활시설", ground: "근린생활시설", storeyHeight: 3.6 }), B({ use: "오피스텔", ground: "근린생활시설", unitArea: 30, parking: "지하" })];
let bad = 0, total = 0;
for (const [name, poly, roads, zone, region] of sites) for (const [bi, b] of briefs.entries()) {
  if (b.use === "오피스텔" && !/준주거|상업|3종/.test(zone) && bi > 2) continue;
  const p = ccw(poly as any);
  const site: any = { zone, region, polygon: p, area: Math.round(area(p) * 100) / 100, roads: roads.map(e => ({ edge: e, width: 8 })) };
  const l = await designLimits({ zone, region, siteArea: site.area, use: b.use });
  const t = performance.now();
  const { candidates, failed } = generateCandidates(site, l, b);
  const ms = Math.round(performance.now() - t);
  const seen = new Set();
  const issues: string[] = [];
  for (const c of candidates) {
    if (seen.has(c.form)) continue; seen.add(c.form); total++;
    try {
      const facts = analyze(readIfc(api, new Uint8Array(Buffer.from(designToIfc(site, b, c.variant)))), { file: "g.ifc" }).facts;
      const r = await reviewBim({ facts, region });
      const f = r.rules.filter(x => x.status === "FAIL" || (x.status === "UNCLEAR" && /B-/.test(x.check_id)));
      if (f.length) { bad++; issues.push(`${c.id}: ${f.map(x => `${x.check_id}:${x.status}:${(x.issues[0]?.title || "").slice(0, 60)}`).join(" | ")}`); }
    } catch (e) { bad++; issues.push(`${c.id}: THROW ${(e as Error).message}`); }
  }
  console.log(`${name} b${bi} ${ms}ms cands=${candidates.length} forms=${[...seen].join(",")} failed=${failed.map(f => f.form).join(",")}`);
  for (const i of issues) console.log("   ", i);
}
console.log("bad", bad, "/", total);
