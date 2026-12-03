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
