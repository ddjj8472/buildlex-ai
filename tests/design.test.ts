// 자동설계(lib/design) — 생성한 모델을 우리 BIM 검토(같은 IFC 리더·규칙)로 다시 판정한다.
//  1. 법규 가능 영역: 정북 사선·대지 안의 공지·주차 산식
//  2. 세 가지 대지(정형·북측 도로·부정형+1층 근생, 준주거 근생 6층)에서 대안 3개 모두 부적합 0건
//  3. 요구사항 규칙 해석
import assert from "node:assert/strict";
import { before, test } from "node:test";
import * as WebIFC from "web-ifc";
import { analyze } from "../lib/bim/analyze.ts";
import { readIfc } from "../lib/bim/ifc-read.ts";
import { reviewBim } from "../lib/bim/rules.ts";
import { parseBriefRules } from "../lib/design/brief.ts";
import { area } from "../lib/design/geom2d.ts";
import { generateCandidates, generateVariant, groundArea, northClip, parkingRequired, rectSite, repairTweak } from "../lib/design/generate.ts";
import { designToIfc, stepString } from "../lib/design/ifc-write.ts";
import { designLimits } from "../lib/design/limits.ts";
import type { DesignBrief, DesignLimits, DesignSite } from "../lib/design/types.ts";

const api = new WebIFC.IfcAPI();
before(async () => { await api.Init(); });

const brief = (over: Partial<DesignBrief> = {}): DesignBrief => ({ use: "다세대주택", ground: "필로티주차", unitArea: 49, storeyHeight: 2.9, notes: [], source: "form", ...over });

test("정북 사선: 높이 10m 이하 1.5m, 초과 부분 높이의 1/2 — 북측 변에서 그만큼 잘린다", async () => {
  const site = rectSite(18, 20, { side: "남", width: 6 }, { zone: "제2종일반주거지역" });
  const l = await designLimits({ zone: site.zone, siteArea: site.area, use: "다세대주택" });
  assert.equal(l.north.applies, true);
  const g = groundArea(site, l);
  assert.equal(Math.round(area(g)), 16 * 18); // 사방 1m
  const at9 = northClip(g, site, l, 9);
  const at14 = northClip(g, site, l, 14);
  // 9m: 북측 경계(y=20)에서 1.5m → y ≤ 18.5 (공지 1m보다 0.5m 더), 14m: 7m → y ≤ 13.
  // 바닥판 외곽선은 외벽 중심선이라 벽 바깥면(+0.1m)까지 들어가도록 0.15m를 더 띄운다.
  assert.equal(Math.round(area(at9)), Math.round(16 * (17.5 - 0.15)));
  assert.ok(Math.abs(Math.max(...at9.map(p => p[1])) - (18.5 - 0.15)) < 1e-3);
  assert.ok(Math.abs(Math.max(...at14.map(p => p[1])) - (20 - 7 - 0.15)) < 1e-3);
});

test("주차: 전용면적 합계 ÷ 지역 기준과 세대당 최소(60㎡ 이하 0.7대) 중 큰 값, 끝수는 1대", () => {
  const l = { parking: { per: 75, perLarge: 65, minPerUnit: 1, minPerSmallUnit: 0.7, regionClass: "특별시", retailPer: 200 } } as DesignLimits;
  assert.equal(parkingRequired(l, Array.from({ length: 6 }, () => ({ exclusive: 59 })), 0), 5); // 354/75=4.72, 6×0.7=4.2 → 5
  assert.equal(parkingRequired(l, Array.from({ length: 4 }, () => ({ exclusive: 84 })), 0), 5); // 336/75=4.48, 4×1=4 → 5
  assert.equal(parkingRequired(l, [], 230), 2); // 근생 230㎡ / 200 → 2
});

test("요구사항 규칙 해석", () => {
  const b = parseBriefRules("다세대 5층, 1층은 카페, 25평 투룸 위주로 8세대, 층고 3m");
  assert.equal(b.use, "다세대주택");
  assert.equal(b.ground, "근린생활시설");
  assert.equal(b.floors, 5);
  assert.equal(b.unitArea, 82.6);
  assert.equal(b.units, 8);
  assert.equal(b.storeyHeight, 3);
  assert.equal(parseBriefRules("2종 일반주거 4층 사무실 건물").use, "근린생활시설");
  assert.equal(parseBriefRules("필로티 주차 원룸 빌라").unitArea, 30);
});

test("STEP 문자열: 한글은 \\X2\\ 인코딩, 작은따옴표는 두 번", () => {
  assert.equal(stepString("대지 A's"), "'\\X2\\B300C9C0\\X0\\ A''s'");
});

test("검증 루프: 실패 규칙 → 더 엄격한 조정값", () => {
  assert.deepEqual(repairTweak({}, ["B-NORTH"]), { northMargin: 0.5 });
  assert.equal(repairTweak({}, ["Z-USE"]), null);
});

const CASES: { name: string; site: DesignSite; brief: DesignBrief }[] = [
  { name: "18×20 남측 도로, 서울 강남구, 1층 필로티", site: rectSite(18, 20, { side: "남", width: 6 }, { zone: "제2종일반주거지역", region: "서울특별시/강남구", regionLabel: "서울특별시 강남구" }), brief: brief({ unitArea: 59 }) },
  { name: "15×22 북측 도로, 용인시", site: rectSite(15, 22, { side: "북", width: 8 }, { zone: "제2종일반주거지역", region: "경기도/용인시", regionLabel: "경기도 용인시" }), brief: brief() },
  { name: "부정형 두 면 도로, 1층 근생", site: { zone: "제2종일반주거지역", region: "서울특별시/강남구", polygon: [[0, 0], [24, 2], [22, 21], [3, 19]], area: 407.5, roads: [{ edge: 0, width: 6 }, { edge: 1, width: 4 }] }, brief: brief({ ground: "근린생활시설", unitArea: 59 }) },
  { name: "18×20 지역 미지정, 5층 요청, 투룸 45㎡(작은 세대 → 채광창·주차가 빡빡함)", site: rectSite(18, 20, { side: "남", width: 6 }, { zone: "제2종일반주거지역" }), brief: brief({ floors: 5, unitArea: 45 }) },
  { name: "준주거 근생 6층", site: rectSite(20, 25, { side: "동", width: 10 }, { zone: "준주거지역", region: "서울특별시/강남구" }), brief: brief({ use: "근린생활시설", ground: "근린생활시설", storeyHeight: 3.6, floors: 6 }) },
  { name: "ㄱ자(오목) 대지, 59/49㎡ 타입 6:4", site: { zone: "제2종일반주거지역", region: "서울특별시/강남구", polygon: [[0, 0], [30, 0], [30, 12], [14, 12], [14, 26], [0, 26]], area: 556, roads: [{ edge: 0, width: 8 }] }, brief: brief({ unitArea: 55, unitTypes: [{ area: 59, share: 0.6 }, { area: 49, share: 0.4 }] }) },
  { name: "준주거 오피스텔 8층(승강기·중복도·1~2층 근생)", site: rectSite(22, 28, { side: "남", width: 12 }, { zone: "준주거지역", region: "서울특별시/강남구" }), brief: brief({ use: "오피스텔", ground: "근린생활시설", retailUpper: 1, floors: 8, unitArea: 28, unitTypes: [{ area: 25, share: 0.6 }, { area: 35, share: 0.4 }], storeyHeight: 3.0 }) },
  { name: "지하 주차장 오피스텔 30×26", site: rectSite(30, 26, { side: "남", width: 10 }, { zone: "준주거지역", region: "서울특별시/강남구" }), brief: brief({ use: "오피스텔", ground: "근린생활시설", floors: 7, unitArea: 30, parking: "지하", forms: ["step", "box"], storeyHeight: 3.0 }) },
];
// Rules the generator is responsible for: these must PASS (or be not applicable), never FAIL/UNCLEAR.
const OWNED = ["2A", "2B", "3A", "3B", "B-NORTH", "B-LIGHT", "B-EGRESS-DIST", "B-EGRESS-COUNT", "B-STAIR-WIDTH", "B-STAIR-STEP", "B-STAIR-LANDING", "B-STAIR-GUARD", "B-CORRIDOR", "B-CEILING", "B-DAYLIGHT-WINDOW", "B-GUARD", "B-DOOR", "B-PARKING-STALL"];

for (const c of CASES) {
  test(`생성 → IFC → BIM 검토: ${c.name}`, async () => {
    const l = await designLimits({ zone: c.site.zone, region: c.site.region, siteArea: c.site.area, use: c.brief.use });
    const { candidates, failed } = generateCandidates(c.site, l, c.brief);
    assert.ok(candidates.length >= 2, `후보 ${candidates.length}개, 실패: ${failed.map(f => `${f.form} ${f.error}`).join("; ")}`);
    // 형태마다 가장 큰 안 하나씩 판정한다.
    const seen = new Set<string>();
    for (const cand of candidates) {
      if (seen.has(cand.form)) continue;
      seen.add(cand.form);
      const result = cand.variant, tag = cand.id;
      const m = result.metrics;
      assert.ok(m.bcr <= l.bcr && m.far <= l.far, `${tag} 건폐율 ${m.bcr} 용적률 ${m.far}`);
      assert.ok(m.parkingProvided >= m.parkingRequired, `${tag} 주차 ${m.parkingProvided}/${m.parkingRequired}`);
      if (c.brief.use === "다세대주택") assert.ok(m.housingFloors <= 4, `${tag} 주택 층수 ${m.housingFloors}`);
      const facts = analyze(readIfc(api, new Uint8Array(Buffer.from(designToIfc(c.site, c.brief, result)))), { file: "gen.ifc" }).facts;
      assert.equal(facts.storeys.length, result.floors.length + (result.basement ? 1 : 0));
      assert.equal(facts.parking.length, result.stalls.length + (result.basement?.stalls.length ?? 0));
      assert.equal(facts.stairs.length, result.floors.length - 1 + (result.basement ? 1 : 0));
      const r = await reviewBim({ facts, region: c.site.region });
      // 지역이 없으면 조경 비율(조례 위임)은 정할 수 없어 3B는 '확인 필요'가 맞다.
      const owned = c.site.region ? OWNED : OWNED.filter(x => x !== "3B");
      const bad = r.rules.filter(x => owned.includes(x.check_id) && (x.status === "FAIL" || x.status === "UNCLEAR"));
      assert.deepEqual(bad.map(x => `${x.check_id} ${x.status} ${x.issues[0]?.title || ""}`), [], `${tag}`);
      assert.equal(r.rules.filter(x => x.status === "FAIL").length, 0, `${tag} FAIL: ${r.rules.filter(x => x.status === "FAIL").map(x => x.check_id).join(",")}`);
      // 생성기가 계산한 면적과 리더가 다시 잰 면적이 맞는다(±3%).
      assert.ok(Math.abs(facts.building.footprint - m.footprint) / m.footprint < 0.03, `${tag} 건축면적 ${facts.building.footprint} vs ${m.footprint}`);
    }
  });
}

test("세대 타입 믹스: 요청 비율에 가깝게 나눈다", async () => {
  const c = CASES.find(x => x.name.startsWith("ㄱ자"))!;
  const l = await designLimits({ zone: c.site.zone, region: c.site.region, siteArea: c.site.area, use: c.brief.use });
  const v = generateVariant(c.site, l, c.brief, "step");
  assert.ok(!("error" in v));
  if ("error" in v) return;
  const n59 = v.units.filter(u => u.type === "59타입").length, n = v.units.length;
  assert.ok(n >= 4, `세대 ${n}`);
  assert.ok(Math.abs(n59 / n - 0.6) <= 0.25, `59타입 ${n59}/${n}`);
});

test("오목 대지: 건축면적이 대지 밖으로 나가지 않는다", async () => {
  const c = CASES.find(x => x.name.startsWith("ㄱ자"))!;
  const l = await designLimits({ zone: c.site.zone, region: c.site.region, siteArea: c.site.area, use: c.brief.use });
  const g = groundArea(c.site, l);
  // 오목 꼭짓점 주변까지 정확히 1m씩 띄운다: 556 − 둘레×1 + 모서리 보정 ≈ 450㎡ 안팎
  assert.ok(area(g) > 430 && area(g) < 470, `${area(g)}`);
  // 오목 꼭짓점(14,12)에서는 경계선까지 거리 1m → 모서리가 둥글게 남는다.
  for (const p of g) if (p[0] > 13 && p[1] > 11) assert.ok(Math.hypot(p[0] - 14, p[1] - 12) >= 0.97, `오목 모서리 침범 ${p}`);
});

test("동지 태양 위치(진태양시): 정오 고도 = 90 − 위도 − 23.44°, 정남", async () => {
  const { solsticeSun } = await import("../lib/bim/sun.ts");
  const noon = solsticeSun(12, 37.5);
  assert.ok(Math.abs(noon.alt - (90 - 37.5 - 23.44)) < 0.05, `${noon.alt}`);
  assert.ok(Math.abs(noon.az - 180) < 0.5, `${noon.az}`);
  const nine = solsticeSun(9, 37.5);
  assert.ok(nine.az < 180 && nine.az > 120 && nine.alt > 10 && nine.alt < 20, `${nine.az} ${nine.alt}`);
});
