// 검토 화면 채팅의 맥락(lib/review/chat-context.ts)과, 맥락이 없을 때 질의응답 프롬프트가 그대로인지.
import assert from "node:assert/strict";
import { test } from "node:test";
import { analysisPrompt, answerPrompt } from "../lib/prompts.ts";
import { reviewContext, valuesToFacts } from "../lib/review/chat-context.ts";
import type { ComplianceItem } from "../lib/review/types.ts";

const item = (check_id: string, status: ComplianceItem["status"], title: string): ComplianceItem => ({
  check_id, title, status, requirement: `${title} 기준`, code_confidence: "HIGH", notes: [],
  citations: [{ id: "c", label: "「건축법 시행령」 제34조", quote: "", verified: true }],
  provided: { value: 1, unit: "m", text: `${title} 도면값` },
});

test("review context: 부적합 → 확인 필요 → 적합 순서로 번호, 해당 없음은 개수만", () => {
  const ctx = reviewContext("2D 도면", [item("a", "PASS", "건폐율"), item("b", "NOT_APPLICABLE", "일조"), item("c", "FAIL", "보행거리"), item("d", "UNCLEAR", "주차")]);
  const lines = ctx.split("\n");
  assert.match(lines[0], /부적합 1 · 확인 필요 1 · 적합 1 · 해당 없음 1/);
  assert.match(lines[1], /^1\. \[부적합\] 보행거리 — 기준: 보행거리 기준 — 도면·모델 값: 보행거리 도면값 — 근거: 「건축법 시행령」 제34조/);
  assert.match(lines[2], /^2\. \[확인 필요\] 주차/);
  assert.match(lines[3], /^3\. \[적합\] 건폐율/);
  assert.ok(!ctx.includes("일조"));
});

test("review context: 길이 제한을 넘으면 줄 단위로 자르고 표시", () => {
  const items = Array.from({ length: 200 }, (_, i) => item(`x${i}`, "FAIL", `항목${i}`));
  const ctx = reviewContext("BIM 모델", items, [], 1000);
  assert.ok(ctx.length <= 1000 + 20);
  assert.ok(ctx.endsWith("(이하 생략)"));
});

test("values → 대지 조건: 층수 합치고 빈 값은 뺀다", () => {
  const f = valuesToFacts({ 주용도: { value: "다세대주택", source: "bim", confidence: "HIGH" }, 지상층수: { value: 5, source: "bim", confidence: "HIGH" }, 지하층수: { value: 1, source: "bim", confidence: "HIGH" }, 용도지구: { value: "", source: "text", confidence: "LOW" } }, "서울특별시 강남구");
  assert.deepEqual(f, { 지역: "서울특별시 강남구", 건축물용도: "다세대주택", 층수: "지상 5층 지하 1층" });
});

test("맥락이 없으면 질의 분석·답변 프롬프트에 검토 결과 절이 없다(평가 경로 불변)", () => {
  const a = analysisPrompt("다락 높이 기준", [], {}, ["건축법"]);
  assert.ok(!a.includes("검토 결과"));
  const analysis = { standalone: "q", intent: "", legalTerms: [], laws: [], subQueries: [], facts: {}, missing: [], offTopic: false, source: "rules" as const };
  const p = answerPrompt({ query: "q", analysis, region: "", evidence: [], interpretations: [], notes: [], warnings: [], history: [] });
  assert.ok(!p.includes("사용자가 보고 있는 검토 결과"));
  const withCtx = answerPrompt({ query: "q", analysis, region: "", evidence: [], interpretations: [], notes: [], warnings: [], history: [], review: "1. [부적합] 보행거리" });
  assert.ok(withCtx.includes("1. [부적합] 보행거리"));
});
