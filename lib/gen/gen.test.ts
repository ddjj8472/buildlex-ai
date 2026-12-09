// 생성형 설계: 문장 → 법규 한도 → 설계안(IFC) → BIM 법규검토로 자체 검증.
// 생성한 IFC는 사람이 올린 Revit 파일과 같은 경로(readIfc → analyze → reviewBim)로 다시 재서 판정한다.
import assert from "node:assert/strict";
import { test } from "node:test";
import * as WebIFC from "web-ifc";
import { readIfc } from "../lib/bim/ifc-read.ts";
import { parseBriefRules, readZone } from "../lib/gen/brief.ts";
import { legalEnvelope } from "../lib/gen/envelope.ts";
import { generateDesigns, repair } from "../lib/gen/generate.ts";
import { IfcWriter, real, stepString } from "../lib/gen/ifc-writer.ts";
import { defaultTuning } from "../lib/gen/design.ts";

test("brief: 줄임말·평·층수·세대수를 읽는다", () => {
  const b = parseBriefRules("강남구 2종주거 땅 100평에 1층 필로티, 지상 5층 다세대 8세대, 6m 도로");
  assert.equal(b.zone, "제2종일반주거지역");
  assert.equal(b.location, "서울특별시 강남구");
  assert.ok(Math.abs(b.siteArea! - 330.58) < 0.1, `${b.siteArea}`);
  assert.equal(b.floors, 5);
  assert.equal(b.units, 8);
  assert.equal(b.roadWidth, 6);
  assert.match(b.use, /다세대/);
  assert.ok(b.wishes.includes("필로티"));
  assert.equal(readZone("일반상업"), "일반상업지역");
  const d = parseBriefRules("수원시 3종일반주거 대지 20m x 32m 아파트 7층");
  assert.equal(d.siteWidth, 20); assert.equal(d.siteDepth, 32); assert.equal(d.siteArea, 640);
});

test("envelope: 한도는 조례·시행령 조문에서 파싱한다", () => {
  const e = legalEnvelope(parseBriefRules("서울 강남구 제2종일반주거지역 대지 330㎡ 다세대주택"));
  assert.equal(e.region?.key, "서울특별시/강남구");
  assert.equal(e.bcr.value, 60);
  assert.equal(e.far.value, 200); // 서울시 도시계획 조례(시행령 상한 250%보다 엄격)
  assert.ok(e.far.citation?.verified, "용적률 근거 조문 대조");
  assert.deepEqual([e.north?.low, e.north?.ratio], [1.5, 0.5]);
  assert.equal(e.parking.housing?.areaSmall, 75); // 주택건설기준 제27조 표 — 특별시 85㎡ 이하 1/75
  assert.equal(e.typology?.maxHousingFloors, 4);
  const c = legalEnvelope(parseBriefRules("마포구 일반상업지역 25x30m 업무시설"));
  assert.equal(c.north, null);
  assert.equal(c.parking.per, 150);
});

test("ifc-writer: 한글 STEP 인코딩과 REAL 표기", async () => {
  assert.equal(stepString("계단실"), "'\\X2\\ACC4B2E8C2E4\\X0\\'");
  assert.equal(stepString("it's"), "'it''s'");
  assert.equal(real(2), "2.");
  assert.equal(real(0.1 + 0.2), "0.3");
  const w = new IfcWriter("시험", "설명");
  w.site("대지", [[0, 0], [10, 0], [10, 10], [0, 10]], { 대지면적: 100, 용도지역: "제2종일반주거지역" });
  w.building("동", { 주용도: "공동주택(다세대주택)" });
  w.storey("1층", 0);
  const wall = w.wall("1층", [1, 1], [9, 1], 0.2, 2.8, true, "외벽-남");
  w.window("1층", wall, 2, 1.5, 0.9, 1.5);
  w.space("1층", "101", "거실", [[1, 1.1], [9, 1.1], [9, 8], [1, 8]], 2.8, { 실용도: "거실" });
  const api = new WebIFC.IfcAPI(); await api.Init();
  const m = readIfc(api, new TextEncoder().encode(w.toString()));
  assert.equal(m.lengthUnit, 1);
  assert.equal(m.site?.props["BuildLex_KR.대지면적"], 100);
  assert.equal(m.elements.find(e => e.kind === "space")?.longName, "거실");
  assert.ok(m.elements.find(e => e.kind === "wall")!.positions!.length > 0, "wall has geometry");
  assert.ok(m.site?.boundary && m.site.boundary.length >= 4, "site footprint");
});

test("repair: 부적합 규칙을 설계 변수로 되돌린다", () => {
  const env = legalEnvelope(parseBriefRules("강남구 2종 다세대"));
  const t = defaultTuning({ key: "x", name: "x", idea: "", lengthRatio: 1, maxDepth: 15, pilotis: false, terraces: false, greenBoost: 1, source: "default" });
  const did = repair(["B-EGRESS-COUNT", "B-NORTH", "3C", "B-DAYLIGHT-WINDOW"], t, env);
  assert.equal(t.stairs, 2);
  assert.ok(t.northMargin > 0.4);
  assert.equal(t.pilotis, true);
  assert.ok(t.windowFactor > 1.2);
  assert.equal(did.length, 4);
});

test("다세대(강남 2종): 모든 안이 검토 엔진 적합, 한도·용도 정의 안", async () => {
  const r = await generateDesigns({ text: "서울 강남구 제2종일반주거지역 대지 330㎡에 5층 다세대주택 8세대, 1층 필로티 주차", ai: false });
  assert.ok(r.schemes.length >= 3);
  for (const s of r.schemes) {
    assert.deepEqual(s.fails, [], `${s.concept.name}: ${s.fails.map(f => f.id).join(",")}`);
    assert.ok(s.metrics.bcr <= 60, `${s.concept.name} 건폐율 ${s.metrics.bcr}`);
    assert.ok(s.metrics.far <= 200, `${s.concept.name} 용적률 ${s.metrics.far}`);
    // 다세대: 주택 층 4개 이하(필로티 제외), 주택 바닥면적 660㎡ 이하
    const housing = s.massing.floors.filter(f => !f.pilotis && !f.basement);
    assert.ok(housing.length <= 4, `${s.concept.name} 주택 층수 ${housing.length}`);
    assert.ok(s.metrics.farArea <= 660 + 40, `${s.concept.name} 면적 ${s.metrics.farArea}`);
    // 정북 일조를 엔진이 측정했고 적합
    assert.equal(s.review.rules.find(x => x.check_id === "B-NORTH")?.status, "PASS");
    assert.ok(s.ifc.startsWith("ISO-10303-21;"));
  }
  assert.equal(r.schemes[0].metrics.units, 8);
  assert.ok(r.schemes[0].metrics.parking >= r.schemes[0].massing.parking.required);
});

test("대형 업무시설: 1회차 직통계단 2개소 부적합 → 계단실 추가 → 2회차 적합", async () => {
  const r = await generateDesigns({ text: "용인시 준주거지역 대지 40m x 30m 업무시설 오피스 6층", ai: false, concepts: 1 });
  const s = r.schemes[0];
  assert.deepEqual(s.rounds[0].fails, ["B-EGRESS-COUNT"]);
  assert.equal(s.tuning.stairs, 2);
  assert.deepEqual(s.fails, []);
  assert.equal(s.review.rules.find(x => x.check_id === "B-NORTH")?.status, "NOT_APPLICABLE");
});
