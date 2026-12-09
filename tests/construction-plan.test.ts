// 시공 점검계획(lib/bim/construction-plan.ts) — PJ#2 피드백 "시공단계 검토도 법규 검토처럼 기준이 있어야 한다".
// 기준값은 KCS 원문(lib/bim/kcs.ts)과 법령 코퍼스에서 오고, 물량은 데모 3(고층 아파트) 모델에서 잰다.
import assert from "node:assert/strict";
import fs from "node:fs";
import { before, test } from "node:test";
import * as WebIFC from "web-ifc";
import { analyze } from "../lib/bim/analyze.ts";
import { planConstruction, regimeOf, singleMin, type PlanResult } from "../lib/bim/construction-plan.ts";
import { readIfc } from "../lib/bim/ifc-read.ts";
import { coldCureDays, KCS, KCS_VALUES as K, kcsCite, sideFormAgeDays, wetCureDays } from "../lib/bim/kcs.ts";
import type { BimFacts } from "../lib/bim/types.ts";

let facts: BimFacts;
before(async () => {
  const api = new WebIFC.IfcAPI();
  await api.Init();
  facts = analyze(readIfc(api, new Uint8Array(fs.readFileSync("public/bim/demo-3-highrise.ifc"))), { file: "demo-3-highrise.ifc" }).facts;
});

test("KCS 수치는 조항 원문에 그대로 있다", () => {
  const has = (key: keyof typeof KCS, s: string) => assert.ok(KCS[key].text.includes(s), `${KCS[key].code} ${KCS[key].clause}: "${s}"`);
  has("formTable", `${K.sideMPa} MPa 이상`); has("formSide", `${K.sideDurableMPa} MPa 이상`);
  has("formTable", `최소강도 ${K.bottomMinMPa}MPa 이상`); has("formTable", "2/3배"); has("formTable", "다층구조: 설계기준 압축강도 이상");
  has("shores", `최소 ${K.shoreFloors}개 층`);
  has("mixTime", `${K.mixSplitC} ℃ 이상일 때는 1.5시간`); has("mixTime", "2시간을 넘어서는 안 된다");
  has("strength", `${K.testEveryM3}㎥ 마다 1회`); has("strength", "(호칭강도-3.5MPa)"); has("strength", "90%"); has("strength", `${K.strengthSplit} MPa 이하`);
  has("coldScope", `${K.coldMeanC} ℃ 이하`); has("coldScope", `${K.coldMin24C} ℃ 이하`);
  has("coldPlace", `(${K.coldPlaceLo} ~ ${K.coldPlaceHi}) ℃`); has("coldPlace", `${K.coldThinMm}mm 이하`); has("coldPlace", `${K.coldThinPlaceLo}℃ 이상`);
  has("coldCure", `${K.coldCureC} ℃ 이상`); has("coldCure", `${K.coldAfterDays}일간`);
  has("hotScope", `${K.hotMeanC}℃를 초과`); has("hotScope", `${K.hotMax24C}℃를 초과`); has("hotPlace", `${K.hotPlaceHi} ℃ 이하`); has("hotTime", "1.5시간을 넘어서는");
  // 표 함수도 표 문구와 같은 값
  assert.equal(wetCureDays(16, "보통"), 5); assert.equal(wetCureDays(12, "혼합"), 9); assert.equal(wetCureDays(6, "조강"), 5); assert.equal(wetCureDays(3, "보통"), undefined);
  assert.equal(coldCureDays(5, "보통"), 4); assert.equal(coldCureDays(10, "조강"), 2);
  assert.equal(sideFormAgeDays(22, "보통"), 4); assert.equal(sideFormAgeDays(12, "혼합"), 8); assert.equal(sideFormAgeDays(8, "보통"), undefined);
  for (const key of Object.keys(KCS) as (keyof typeof KCS)[]) { const c = kcsCite(key); assert.ok(c.verified && c.sourceUrl?.startsWith("https://www.kcsc.re.kr/standardCode/viewer/KCS%2014%2020%20")); }
});

test("적용 조건(한중·서중)과 1회 시험값 하한", () => {
  assert.equal(regimeOf({}), undefined);
  assert.equal(regimeOf({ mean: 4 }), "한중"); assert.equal(regimeOf({ mean: 4.1 }), "표준"); assert.equal(regimeOf({ mean: 10, min24: 0 }), "한중");
  assert.equal(regimeOf({ mean: 25 }), "표준"); assert.equal(regimeOf({ mean: 25.1 }), "서중"); assert.equal(regimeOf({ mean: 22, max24: 31 }), "서중");
  assert.equal(singleMin(24), 20.5); assert.equal(singleMin(40), 36);
});

test("데모 3: 모델에서 층별 타설과 물량을 읽는다", () => {
  const pours = facts.construction?.pours ?? [];
  assert.equal(pours.length, 16, "기초 + 지하 2개 층 + 지상 12개 층 + 지붕층");
  assert.equal(pours[0].key, "기초");
  assert.ok(pours.every(p => p.total > 0));
  const typical = pours.find(p => p.storey === "5층")!;
  assert.ok(typical.slab > 50 && typical.wall > 30, `5층 슬래브 ${typical.slab} · 벽 ${typical.wall}`);
  assert.equal(typical.slabThickness, 0.2);
  assert.ok(Math.abs(typical.shoreHeight! - 2.7) < 0.05);
  // 지하2층 슬래브는 매트(지하3층 바닥) 위 3.5m — 동바리가 매트에 선다.
  assert.equal(pours[1].storey, "지하2층");
  assert.ok(Math.abs(pours[1].shoreHeight! - 3.25) < 0.05, `지하2층 동바리 ${pours[1].shoreHeight}`);
});

test("데모 3: 기준값 생성 — 다층구조 밑면 해체는 설계기준강도, 시험 횟수는 120㎥마다", () => {
  const r = planConstruction(facts, {}, { fck: 27 });
  for (const p of r.pours.filter(p => p.key !== "기초")) assert.equal(p.bottom, 27, p.label);
  for (const p of r.pours) assert.equal(p.tests, Math.max(1, Math.ceil(p.volume.total / 120)), p.label);
  const fifth = r.pours.find(p => p.storey === "5층")!;
  assert.deepEqual(fifth.shoresKeep, ["3층", "4층", "5층"]);
  assert.deepEqual(r.pours.find(p => p.storey === "지하1층")!.shoresKeep, ["지하2층", "지하1층"]);
  assert.equal(r.totals.specimens, r.totals.tests * 3);
  // 가설구조물: 건물 높이 34.8m ≥ 31m 비계, 굴착 11.5m ≥ 2m 흙막이 (건설기술 진흥법 시행령 제101조의2)
  const temp = r.site.find(c => c.id === "S-TEMP")!;
  assert.equal(temp.verdict, "대상");
  assert.match(temp.measured, /외부 비계/); assert.match(temp.measured, /흙막이/);
  assert.ok(temp.citations.every(c => c.verified));
  // 추락 방호: 슬래브 단부·개구부·굴착 단부 43곳, 3D 이슈와 연결
  assert.equal(r.fall.issues.length, 43);
  assert.ok(r.fall.issues.every(i => i.at));
  // 기록이 없으면 판정은 모두 입력 전·대상
  assert.equal(r.counts["부적합"], 0); assert.equal(r.counts["확인 필요"], 0);
  assert.ok(r.sources.length >= 15 && r.sources.every(c => c.verified));
});

test("데모 3: 현장 기록 판정 — 넣은 위반만 부적합", () => {
  const key = (s: string) => facts.construction!.pours!.find(p => p.storey === s)!.key;
  const ok: PlanResult = planConstruction(facts, {}, { fck: 24 }, {
    pours: {
      [key("2층")]: { mean: 2, place: 12, mix: 100, rain: "없음", side: 5, bottom: 24, shores: true, tests: [24, 25, 23] },
      [key("3층")]: { mean: 27, place: 34, mix: 90, rain: "보호·승인", side: 6, bottom: 25, shores: true, tests: [26, 24.5] },
    },
    guard: { top: 90, toe: 10 },
  });
  assert.equal(ok.counts["부적합"], 0, ok.md);
  const bad = planConstruction(facts, {}, { fck: 24 }, {
    pours: {
      [key("2층")]: { mean: 2, place: 9, mix: 125, rain: "조치 없음", side: 4.9, bottom: 23.9, shores: false, tests: [24, 25, 20] },
      [key("3층")]: { mean: 27, place: 36, mix: 91, rain: "없음", side: 6, bottom: 25, shores: true, tests: [26, 24.5] },
    },
    guard: { top: 85, toe: 10 },
  });
  const failed = [...bad.pours.flatMap(p => p.checks), ...bad.site, ...bad.fall.checks].filter(c => c.verdict === "부적합").map(c => c.id.replace(/^P-L\d+-/, "")).sort();
  // 2층: 한중 타설온도(두께 200mm → 10℃), 비비기 125분, 강우 무조치, 측면 4.9, 밑면 23.9(다층 fck), 동바리, 1회값 20 < 20.5
  // 3층: 서중 타설온도 36℃, 서중 운반 91분 · 난간 85cm · 연속 3회 평균(24·25·20 → 23 < 24)
  assert.deepEqual(failed, ["BOTTOM", "F-GUARD", "MIX", "MIX", "PLACE", "PLACE", "RAIN", "S-AVG3", "SHORE", "SIDE", "STRENGTH"].sort());
  assert.match(bad.md, /\| P-L\d+-BOTTOM \| 2층 슬래브 — 슬래브·보 밑면 거푸집 해체 \| 부적합 \|/);
});
