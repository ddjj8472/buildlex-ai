// AI 설계 개념(lib/design/concepts.ts) — AI가 고른 파라미터만 쓰고, 코드가 만들고, 규칙이 검토한다.
import assert from "node:assert/strict";
import { test } from "node:test";
import { applyConcept, conceptContext, conceptPrompt, critiquePrompt, fallbackConcepts, fallbackCritique, parseConcepts, parseCritique, repairActions, scorecard, type CritiqueItem } from "../lib/design/concepts.ts";
import { generateCandidates, generateVariant, rectSite } from "../lib/design/generate.ts";
import { designLimits } from "../lib/design/limits.ts";
import type { DesignBrief } from "../lib/design/types.ts";

const brief: DesignBrief = { use: "다세대주택", ground: "필로티주차", unitArea: 49, storeyHeight: 2.9, notes: [], source: "form" };

async function setup() {
  const site = rectSite(18, 22, { side: "남", width: 6 }, { zone: "제2종일반주거지역" });
  const l = await designLimits({ zone: site.zone, siteArea: site.area, use: "다세대주택" });
  const { candidates, failed } = generateCandidates(site, l, brief);
  const forms = [...new Set(candidates.map(c => c.form))];
  const baseline = forms.map(f => candidates.filter(c => c.form === f)[0]).map(c => ({ form: c.form, gfa: Math.round(c.variant.metrics.gfa), far: c.variant.metrics.far, bcr: c.variant.metrics.bcr, floors: c.variant.metrics.floorsAbove, units: c.variant.metrics.units, parking: `${c.variant.metrics.parkingProvided}/${c.variant.metrics.parkingRequired}`, limitedBy: c.variant.limitedBy }));
  const ctx = conceptContext(site, l, brief, baseline, failed, ["step", "box", "L", "U", "chamfer"]);
  return { site, l, ctx };
}

test("개념 요약: 대지 크기·도로 방향·기본 대안 제약을 AI가 읽을 수 있게 — 좌표는 보내지 않는다", async () => {
  const { ctx } = await setup();
  assert.equal(ctx.site.width, 18); assert.equal(ctx.site.depth, 22);
  assert.deepEqual(ctx.site.roads, ["남측 6m 도로"]);
  assert.ok(ctx.baseline.length >= 3);
  const p = conceptPrompt(ctx);
  assert.match(p, /성향이 서로 다른 설계 개념 3개/);
  assert.doesNotMatch(p, /"polygon"/);
});

test("AI 출력 검증: 허용 형태·범위만 받고, 실패한 형태와 중복은 버린다", async () => {
  const { ctx } = await setup();
  const raw = { concepts: [
    { title: "계단형 테라스", strategy: "주거 품질", idea: "정북 사선을 테라스로", why: ["정북 사선"], tradeoff: "면적 −", form: "step", bcrScale: 0.9, floorsCap: null, ground: "필로티주차", parking: null, unitTypes: [{ area: 59, share: 0.5 }, { area: 49, share: 0.5 }] },
    { title: "중복", form: "step", bcrScale: 0.92 },
    { title: "탑상형", form: "tower", bcrScale: 1 },              // 다세대에 허용 안 됨
    { title: "넓게", form: "box", bcrScale: 3, floorsCap: 99, ground: "옥상정원", parking: "헬기장" },
    { title: "모서리", form: "chamfer", bcrScale: 0.8, unitTypes: [{ area: 500, share: 1 }] },
  ] };
  const list = parseConcepts(raw, ctx);
  assert.deepEqual(list.map(c => c.form), ["step", "box", "chamfer"]);
  assert.equal(list[1].bcrScale, 1); assert.equal(list[1].floorsCap, 30); assert.equal(list[1].ground, undefined); assert.equal(list[1].parking, undefined);
  assert.equal(list[2].unitTypes?.[0].area, 120);
  assert.ok(list.every(c => c.source === "ai"));
  assert.deepEqual(parseConcepts("not json", ctx), []);
});

test("규칙 개념(모델 없을 때): 성향이 다른 3개, 형태가 겹치지 않는다", async () => {
  const { ctx } = await setup();
  const list = fallbackConcepts(ctx);
  assert.equal(list.length, 3);
  assert.equal(new Set(list.map(c => c.form)).size, 3);
  assert.equal(list[0].strategy, "규모·사업성");
  assert.ok(list.some(c => c.form === "step"), "정북 사선 대지 → 계단형 테라스안");
});

test("개념 → 생성기 파라미터 → 법규 안의 안(코드가 만든다)", async () => {
  const { site, l, ctx } = await setup();
  for (const c of fallbackConcepts(ctx)) {
    const a = applyConcept(brief, { ...c, unitTypes: [{ area: 59, share: 1 }, { area: 39, share: 1 }] });
    assert.equal(a.brief.unitTypes?.length, 2); assert.equal(a.brief.unitArea, 49);
    const v = generateVariant(site, l, a.brief, a.form, a.tweak);
    assert.ok(!("error" in v), `${c.title}: ${"error" in v ? v.error : ""}`);
    if (!("error" in v)) {
      assert.ok(v.metrics.bcr <= l.bcr + 0.01 && v.metrics.far <= l.far + 0.01, `${c.title} 건폐 ${v.metrics.bcr} 용적 ${v.metrics.far}`);
      assert.ok(v.metrics.parkingProvided >= v.metrics.parkingRequired);
    }
  }
});

test("수정 회차 설명·평가표·크리틱", () => {
  assert.equal(repairActions(["B-NORTH", "4A", "2A", "X"]), "정북 이격 +0.5m, 건폐율 사용 −5%");
  const sc = scorecard([
    { id: "a", gfa: 1000, units: 10, profit: 5e8, parkingRequired: 8, parkingProvided: 8, fail: 0, unclear: 1, checked: true },
    { id: "b", gfa: 800, units: 8, profit: -1e8, parkingRequired: 8, parkingProvided: 9, fail: 1, unclear: 0, checked: true },
    { id: "c", gfa: 900, units: 9, profit: 2e8, parkingRequired: 8, parkingProvided: 8, checked: false },
  ]);
  assert.deepEqual(sc.a, { scale: 100, money: 100, parking: 80, law: 92 });
  assert.equal(sc.b.law, 0); assert.equal(sc.b.money, 0); assert.equal(sc.b.parking, 100); assert.equal(sc.c.law, null);
  const items: CritiqueItem[] = ["a", "b", "c"].map(id => ({ id, label: id, metrics: { gfa: 1, far: 1, floors: 1, units: 1, parking: "", profit: "" }, check: id === "c" ? undefined : { fail: id === "b" ? 1 : 0, unclear: 0, fails: [] }, score: sc[id] }));
  assert.match(critiquePrompt(items, { use: "다세대주택", ground: "필로티주차", unitArea: 49 }), /부적합이 있으면 추천하지 않는다/);
  assert.equal(parseCritique({ pick: "zzz" }, items), null);
  assert.deepEqual(parseCritique({ pick: "a", summary: "좋음", comments: { a: "넓다", q: "없는 안" } }, items), { pick: "a", summary: "좋음", comments: { a: "넓다" }, source: "ai" });
  assert.equal(fallbackCritique(items)?.pick, "a", "부적합 없는 안 중 점수 합 최고");
});
