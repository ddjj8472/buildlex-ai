import assert from "node:assert/strict";
import { test } from "node:test";
import { changedSpan, similarity, substantive, tagDates } from "../lib/article-history.ts";
import { focusTargets } from "../lib/legislative.ts";
import { loadNational } from "../lib/corpus.ts";

test("조문 연혁: amendment tags in every format give ISO dates", () => {
  assert.deepEqual(tagDates("… 설치하여야 한다.<개정 1995ㆍ12ㆍ30, 1997ㆍ9ㆍ9>"), ["1995-12-30", "1997-09-09"]);
  assert.deepEqual(tagDates("② … <신설 2015.7.6, 2016.5.17> [전문개정 2008.3.21]"), ["2008-03-21", "2015-07-06", "2016-05-17"]);
  assert.deepEqual(tagDates("…한다. <개정 2014. 11. 11.>"), ["2014-11-11"]);
});

test("조문 연혁: ministry renames and wording modernisation are not changes; a changed rule is", () => {
  assert.equal(substantive("건설교통부령이 정하는 기준에 따라 설치하여야 한다.", "국토교통부령으로 정하는 기준에 따라 설치해야 한다."), false);
  const before = "②건축물의 피난층외의 층이 다음 각호의 1에 해당하는 경우에는 그 층으로부터 피난층 또는 지상으로 통하는 직통계단을 2개소이상 설치하여야 한다.";
  const after = "②법 제39조제1항의 규정에 의하여 피난층외의 층이 다음 각호의 1에 해당하는 용도 및 규모의 건축물에는 건설교통부령이 정하는 기준에 따라 피난층 또는 지상으로 통하는 직통계단을 2개소이상 설치하여야 한다. <개정 1999.4.30>";
  assert.equal(substantive(before, after), true);
  const span = changedSpan(before, after);
  assert.match(span.before, /그 층으로부터/);
  assert.match(span.after, /건축물에는/);
  assert.doesNotMatch(span.after, /<개정/);
  assert.ok(similarity("abc", "abc") === 1 && similarity("", "abc") === 0);
});

test("조문 연혁: the focus unit is the 항·호 the question names", () => {
  const nat = loadNational();
  const chunk = nat.byId.get("건축법시행령#86")!;
  const t = focusTargets([{ n: 1, chunk, score: 1, via: "search", reason: "질문에 인용된 조문", focus: { paras: [2], items: [1] } }], []);
  assert.deepEqual(t.map(x => x.unitKey), ["p2i1"]);
  const t2 = focusTargets([{ n: 1, chunk: nat.byId.get("건축법시행령#34")!, score: 1, via: "search", reason: "질문에 인용된 조문", focus: { paras: [2], items: [] } }], []);
  assert.deepEqual(t2.map(x => x.unitKey), ["p2"]);
});

test("조문 연혁: the corpus tags of a 호 include its 항's lead line", async () => {
  const { corpusTags } = await import("../lib/article-history.ts");
  const nat = loadNational();
  assert.match(corpusTags(nat.byId.get("건축법시행령#86")!.text, "p2i1"), /신설 2015\.7\.6/);
  assert.match(corpusTags(nat.byId.get("건축법시행령#34")!.text, "p2"), /2009\.7\.16/);
});

test("개정이유 발췌: the purpose follows its heading, and an item naming the article brings its sub-items", async () => {
  const { excerptReasons } = await import("../lib/legislative.ts");
  const old = ["[일부개정]", "◇개정이유", "용도변경허가제를 신고제로 전환하는 등 행정규제기본법에 의한 규제정비계획에 따라 국민에게 불편을 주고 있는 건축규제를 폐지 또는 완화하려는 것임.", "◇주요골자", "가. 미관심의제도를 폐지함(現行 第5條第3項第7號 削除)."];
  assert.match(excerptReasons(old, "제34조", []), /규제를 폐지 또는 완화/);
  const r = ["[일부개정]", "◇ 개정이유", "일부 미비점을 개선ㆍ보완하려는 것임.", "◇ 주요내용", "다. 높이 제한 기준 적용 제외 등(제86조제1항 및 제5항) 1) 너비 20미터 이상의 도로로서 건축조례로 정하는 도로에 접한 대지 상호간의 경우에만 적용하지 아니하고 있으나, 범위를 확대함. 2) 반대편의 대지경계선 요건을 추가함.", "라. 기숙사 기준 완화(별표 1)"];
  const x = excerptReasons(r, "제86조", []);
  assert.match(x, /미비점/);
  assert.match(x, /확대함/);
  assert.doesNotMatch(x, /기숙사/);
});

test("조문 연혁: with 제1항 and 제2항제1호 both cited, the unit sharing the question's terms is chosen", () => {
  const nat = loadNational();
  const chunk = nat.byId.get("건축법시행령#86")!;
  const t = focusTargets([{ n: 1, chunk, score: 1, via: "search", reason: "질문에 인용된 조문", focus: { paras: [1, 2], items: [1] } }], ["지구단위계획구역", "대지 상호간"]);
  assert.deepEqual(t.map(x => x.unitKey), ["p2i1"]);
});

test("조문 연혁: a citation down to the 호 comes before a bare article cited in passing", () => {
  const nat = loadNational();
  const t = focusTargets([
    { n: 1, chunk: nat.byId.get("건축법#2")!, score: 1, via: "search", reason: "질문에 인용된 조문", focus: { paras: [1], items: [] } },
    { n: 2, chunk: nat.byId.get("건축법#5")!, score: 1, via: "search", reason: "질문에 인용된 조문" },
    { n: 3, chunk: nat.byId.get("건축법시행령#6")!, score: 1, via: "search", reason: "질문에 인용된 조문", focus: { paras: [1], items: [6] } },
  ], [], 2);
  assert.equal(t[0].chunk.id, "건축법시행령#6");
  assert.equal(t[0].unitKey, "p1i6");
});

test("미수록 법령: the articles cited right after the law's name", async () => {
  const { citedArticles } = await import("../lib/live-law.ts");
  const q = "「담배사업법」 제16조제1항 및 제2항에 따라 … 「건축법」 제79조제1항에 따른 처분 … 「담배사업법 시행규칙」 제7조의3제2항제2호의 기준";
  assert.deepEqual(citedArticles(q, "담배사업법"), ["제16조"]);
  assert.deepEqual(citedArticles(q, "담배사업법 시행규칙"), ["제7조의3"]);
});
