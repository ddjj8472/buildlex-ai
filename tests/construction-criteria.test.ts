// 시공 점검 기준(lib/bim/construction-criteria.ts) — PJ#2 피드백 "시공단계도 기준이 있어야 한다"
//  1. 경계값: 기준마다 경계 바로 아래·위
//  2. 데모 3(고층 아파트 IFC): 적합안은 부적합·확인 필요 0건(오탐 0), 위반안은 정답표와 부적합 목록이 정확히 일치
import assert from "node:assert/strict";
import fs from "node:fs";
import { before, test } from "node:test";
import * as WebIFC from "web-ifc";
import { analyze } from "../lib/bim/analyze.ts";
import { reviewConstruction, type ConstructionInput } from "../lib/bim/construction.ts";
import {
  freshTestsNeeded, gradeOf, guardrailIssues, horizontalRemovalMPa, inspectConstruction, isCold, isHot,
  placementLimit, safetyThresholds, sanitizeInspection, strengthVerdict, type InspectionInput,
} from "../lib/bim/construction-criteria.ts";
import { readIfc } from "../lib/bim/ifc-read.ts";
import type { BimFacts } from "../lib/bim/types.ts";

// ─── 1. 경계값 ──────────────────────────────────────────────

test("기준값은 조문에서 읽는다: 추락 등급 2·10·31m, 안전난간 90·120·60·25·10cm", () => {
  const s = safetyThresholds();
  assert.deepEqual(s.bands, { low: 2, mid: 10, high: 31 });
  const { cites, ...rail } = s.rail;
  assert.deepEqual(rail, { top: 90, split: 120, gap: 60, post: 25, toe: 10 });
  assert.ok(cites.length >= 2 && cites.every(c => c.verified), "안전난간 인용이 원문과 일치");
  assert.ok(s.bandCites.length === 3 && s.bandCites.every(c => c.verified), "등급 경계 인용이 원문과 일치");
});

test("추락 등급 경계: 1.99 제외 · 2 주의 · 9.99 주의 · 10 위험 · 30.99 위험 · 31 고위험", () => {
  const b = { low: 2, mid: 10, high: 31 };
  assert.equal(gradeOf(1.99, b), null);
  assert.equal(gradeOf(2, b), "주의");
  assert.equal(gradeOf(9.99, b), "주의");
  assert.equal(gradeOf(10, b), "위험");
  assert.equal(gradeOf(30.99, b), "위험");
  assert.equal(gradeOf(31, b), "고위험");
});

test("안전난간 규격 (산업안전보건기준에 관한 규칙 제13조)", () => {
  const rail = safetyThresholds().rail;
  assert.deepEqual(guardrailIssues({ location: "a", topCm: 100, midCm: [50], toeCm: 12 }, rail), []);
  assert.match(guardrailIssues({ location: "a", topCm: 85, midCm: [42], toeCm: 10 }, rail)[0], /85cm < 90cm/);
  assert.equal(guardrailIssues({ location: "a", topCm: 100, midCm: [75], toeCm: 10 }, rail).length, 1); // 중간이 아님
  assert.match(guardrailIssues({ location: "a", topCm: 130, midCm: [65], toeCm: 10 }, rail).join(), /2단/);
  assert.deepEqual(guardrailIssues({ location: "a", topCm: 130, midCm: [45, 90], toeCm: 10 }, rail), []);
  assert.match(guardrailIssues({ location: "a", topCm: 100, midCm: [50], toeCm: 9 }, rail)[0], /발끝막이판/);
  assert.deepEqual(guardrailIssues({ location: "a", topCm: 100, midCm: [], toeCm: 10, postGapCm: 25 }, rail), []); // 난간기둥 25cm 이하
});

test("KCS 수치 기준 경계", () => {
  assert.equal(placementLimit(24.9), 120);
  assert.equal(placementLimit(25), 90);
  assert.equal(horizontalRemovalMPa(18), 14);
  assert.ok(Math.abs(horizontalRemovalMPa(24)! - 16) < 1e-9);
  assert.equal(horizontalRemovalMPa(undefined), undefined);
  assert.equal(freshTestsNeeded(120), 1);
  assert.equal(freshTestsNeeded(121), 2);
  assert.equal(isCold({ id: "p", dailyMean: 4.1, min24: 0.1 }), false);
  assert.equal(isCold({ id: "p", dailyMean: 4 }), true);
  assert.equal(isCold({ id: "p", dailyMean: 10, min24: 0 }), true);
  assert.equal(isHot({ id: "p", dailyMean: 25, max24: 30 }), false);
  assert.equal(isHot({ id: "p", dailyMean: 25.1 }), true);
  assert.equal(strengthVerdict(24, [25.1, 24.3, 26.0]).v, "적합");
  assert.equal(strengthVerdict(24, [23.0, 22.5, 24.0]).v, "부적합"); // 평균 23.17
  assert.equal(strengthVerdict(24, [20.4, 30, 30]).v, "부적합"); // 1회 값 < 20.5
  assert.equal(strengthVerdict(24, [25, 25]).v, "확인 필요"); // 3회 미만
  assert.equal(strengthVerdict(40, [35.9, 45, 45]).v, "부적합"); // 40 × 0.9 = 36
});

test("요청 값 거르기: 모르는 키·잘못된 날짜·범위 밖 숫자는 버린다", () => {
  const x = sanitizeInspection({
    dates: { "C-SAFETY-PLAN": "2027-03-02", "C-NOPE": "2027-03-02", "C-PSM": "3월 2일" },
    temp: { scaffold: { review: "2027-05-10", install: "x" }, evil: { review: "2027-01-01" } },
    fallInstalled: { "open:1:0": true, bad: "yes" },
    guardrails: [{ location: "a", topCm: 95, midCm: [47, "x"], toeCm: 10 }, { location: "b", topCm: "90" }],
    formwork: [{ location: "a", element: "slab", strength: 20 }, { location: "b", element: "vertical", strength: 6 }],
    pours: [{ id: "p", ambient: 999, mixToPlaceMin: 80, rain: "yes" }],
    strength: [{ lot: "l", nominal: 24, results: [25, -1, "a", 26] }, { lot: "m" }],
  });
  assert.deepEqual(x.dates, { "C-SAFETY-PLAN": "2027-03-02" });
  assert.deepEqual(x.temp, { scaffold: { review: "2027-05-10", install: undefined } });
  assert.deepEqual(x.fallInstalled, { "open:1:0": true });
  assert.deepEqual(x.guardrails, [{ location: "a", topCm: 95, midCm: [47], toeCm: 10, postGapCm: undefined }]);
  assert.deepEqual(x.formwork?.map(r => r.location), ["b"]);
  assert.equal(x.pours?.[0].ambient, undefined);
  assert.equal(x.pours?.[0].rain, undefined);
  assert.equal(x.pours?.[0].mixToPlaceMin, 80);
  assert.deepEqual(x.strength, [{ lot: "l", nominal: 24, results: [25, 26] }]);
});

// ─── 2. 데모 3 ──────────────────────────────────────────────

let f: BimFacts;
const START = "2027-03-15";
const plan: ConstructionInput = { publicClient: "no", ownerBuild: "no", towerCrane: "yes", piling: "no", drill: "no", gangForm: "yes", noisyEquip: "yes", costEok: 180, startDate: START };

before(async () => {
  const api = new WebIFC.IfcAPI();
  await api.Init();
  f = analyze(readIfc(api, new Uint8Array(fs.readFileSync("public/bim/demo-3-highrise.ifc"))), { file: "demo-3-highrise.ifc" }).facts;
});

/** 모든 점검 값을 기준대로 채운 적합안 */
function okInspection(fallKeys: string[]): InspectionInput {
  const before = "2027-03-02";
  return {
    dates: Object.fromEntries(["C-HOUSING", "C-UNDERGROUND", "C-SAFETY-PLAN", "C-PSM", "C-QUALITY", "C-NOISE", "C-DUST", "C-SAFETY-HEAD", "C-START"].map(id => [id, before])),
    temp: { scaffold: { review: "2027-05-10", install: "2027-05-20" }, shore: { review: "2027-03-05", install: "2027-03-20" }, deck: { review: "2027-04-01", install: "2027-04-10" } },
    fallInstalled: Object.fromEntries(fallKeys.map(k => [k, true])),
    guardrails: [{ location: "5층 슬래브 단부", topCm: 100, midCm: [50], toeCm: 12 }, { location: "옥상 단부", topCm: 130, midCm: [45, 90], toeCm: 10 }],
    formwork: [{ location: "3층 벽 측면", element: "vertical", strength: 6.2 }, { location: "3층 슬래브 밑면", element: "horizontal", strength: 17, fck: 24 }],
    pours: [{ id: "P-3F", date: "2027-05-12", ambient: 18, dailyMean: 17, min24: 11, max24: 23, rain: false, mixToPlaceMin: 100, jointMin: [40, 55], volume: 230, tests: 2 }],
    strength: [{ lot: "3층 슬래브", nominal: 24, results: [25.1, 24.3, 26.0] }],
  };
}

test("데모 3: 추락 지점 43곳이 기존 3D 이슈와 하나씩 연결되고, 등급은 고위험 12 · 위험 24 · 주의 7", () => {
  const r = reviewConstruction(f, {}, plan);
  const out = inspectConstruction(f, r, START, {});
  const issues = r.items.find(i => i.id === "C-FALL")!.issues;
  assert.equal(out.fall.length, issues.length);
  assert.equal(new Set(out.fall.map(p => p.issueId)).size, issues.length);
  const n = (g: string) => out.fall.filter(p => p.grade === g).length;
  assert.deepEqual([n("고위험"), n("위험"), n("주의")], [12, 24, 7]);
  // 승강로는 덮개가 없을 때 최하층까지 떨어지는 높이로 등급을 매긴다 (기존 표시: 항상 "위험")
  const shaft12 = out.fall.find(p => p.storey === "12층" && p.kind === "승강로")!;
  assert.equal(shaft12.grade, "고위험");
  assert.ok(Math.abs(shaft12.drop - 42.4) < 0.1, `12층 승강로 ${shaft12.drop}m`);
  assert.equal(out.fall.find(p => p.kind === "굴착")!.grade, "위험"); // 11.5m
  assert.equal(out.fall.find(p => p.storey === "2층" && p.kind === "단부")!.grade, "주의");
});

test("데모 3: 점검 값을 넣기 전에는 부적합이 없고 대상 항목은 '입력 전'", () => {
  const r = reviewConstruction(f, {}, plan);
  const out = inspectConstruction(f, r, START, {});
  assert.equal(out.counts["부적합"], 0);
  const v = (id: string) => out.items.find(i => i.id === id)!.verdict;
  assert.equal(v("K-C-SAFETY-PLAN"), "입력 전");
  assert.equal(v("K-C-SMALL-PLAN"), "해당 없음");
  assert.equal(v("K-TEMP-form"), "해당 없음"); // 층고 5m 미만
  assert.equal(v("K-FALL"), "입력 전");
});

test("데모 3: 착공일을 모르면 승인일이 있어도 확인 필요, 착공 당일 승인은 부적합", () => {
  const noStart = reviewConstruction(f, {}, { ...plan, startDate: undefined });
  assert.equal(inspectConstruction(f, noStart, undefined, { dates: { "C-SAFETY-PLAN": "2027-03-02" } }).items.find(i => i.id === "K-C-SAFETY-PLAN")!.verdict, "확인 필요");
  const r = reviewConstruction(f, {}, plan);
  const at = (d: string) => inspectConstruction(f, r, START, { dates: { "C-PSM": d } }).items.find(i => i.id === "K-C-PSM")!.verdict;
  assert.equal(at("2027-03-14"), "적합"); // 착공 전날
  assert.equal(at("2027-03-15"), "부적합"); // 착공 당일
});

test("데모 3 적합안: 부적합·확인 필요·입력 전 0건 (오탐 0)", () => {
  const r = reviewConstruction(f, {}, plan);
  const keys = inspectConstruction(f, r, START, {}).fall.map(p => p.key);
  const out = inspectConstruction(f, r, START, okInspection(keys));
  const bad = out.items.filter(i => ["부적합", "확인 필요", "입력 전"].includes(i.verdict)).map(i => `${i.id}: ${i.verdict} ${i.measured}`);
  assert.deepEqual(bad, []);
  assert.deepEqual(out.requests, []);
});

test("데모 3 위반안: 정답표 11건과 부적합 목록이 정확히 일치 (오탐·미탐 0)", () => {
  const r = reviewConstruction(f, {}, plan);
  const pre = inspectConstruction(f, r, START, {});
  const x = okInspection(pre.fall.map(p => p.key));
  x.dates!["C-QUALITY"] = "2027-03-20"; // 착공 후 승인
  x.temp!.scaffold = { review: "2027-06-01", install: "2027-05-20" }; // 설치 후 구조안전 확인
  x.fallInstalled![pre.fall.find(p => p.storey === "12층" && p.kind === "승강로")!.key] = false; // 덮개 미설치
  x.guardrails!.push({ location: "8층 슬래브 단부", topCm: 85, midCm: [42], toeCm: 10 }); // 90cm 미만
  x.formwork!.push({ location: "4층 슬래브 밑면", element: "horizontal", strength: 15, fck: 27 }); // 18MPa 필요
  x.pours!.push(
    { id: "P-6F", date: "2027-12-20", ambient: 1, dailyMean: 2, min24: -3, max24: 5, rain: false, mixToPlaceMin: 90, jointMin: [60], volume: 150, tests: 2, coldPlan: false }, // 한중 계획 없음
    { id: "P-7F", date: "2027-07-15", ambient: 27, dailyMean: 26, min24: 22, max24: 31, rain: true, mixToPlaceMin: 100, jointMin: [130], volume: 250, tests: 2, hotPlan: true }, // 강우, 100분>90, 130분>120, 시험 2<3
  );
  x.strength!.push({ lot: "6층 슬래브", nominal: 24, results: [23.0, 22.5, 24.0] }); // 평균 23.17
  const out = inspectConstruction(f, r, START, x);
  const answerKey = ["K-C-QUALITY", "K-TEMP-scaffold", "K-FALL", "K-GUARDRAIL", "K-FORM-H", "K-PLACE-TIME", "K-JOINT", "K-RAIN", "K-COLD", "K-FRESH", "K-STRENGTH"].sort();
  assert.deepEqual(out.items.filter(i => i.verdict === "부적합").map(i => i.id).sort(), answerKey);
  assert.equal(out.counts["확인 필요"], 0);
  assert.equal(out.requests.length, 11);
  assert.match(out.items.find(i => i.id === "K-FALL")!.measured, /12층 승강로 개구부/);
});
