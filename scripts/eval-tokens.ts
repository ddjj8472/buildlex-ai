// 토큰 절감 평가 — PJ#2 피드백 "LLM이 모든 것을 소화해서 토큰 소모가 심하다, 벡터화(RAG)로 더 정확·저렴하게".
//
// 정확도 평가와 같은 해석례 60건(scripts/eval-minwon/README.md의 보고용 집계)으로, 질문 1건에 AI가 읽어야
// 하는 법령 문맥을 방식별로 잰다. AI는 부르지 않는다(문맥 분량과 정답 조문 포함 여부만).
//   A. 전문 투입 — 건축법·시행령·시행규칙 전문
//   B. 전문 투입 — 질문에 나온 법령 전부 + 각 시행령·시행규칙 전문
//   C. 전문 투입 — 코퍼스 전체(국가법령)
//   D. 키워드 검색(BM25)만
//   E. 하이브리드 RAG(BM25 + 벡터, RRF) — 운영 설정
//   F. 하이브리드 RAG 절약 설정(근거 5+2건, 재순위 생략)
// 토큰은 Gemini와 같은 계열의 공개 토크나이저(Gemma 3)로 센다:
//   npm i --no-save @lenml/tokenizer-gemma3 && npx tsx scripts/eval-tokens.ts [--out /tmp/eval-tokens.json]
import fs from "node:fs";
import { ruleAnalysis } from "../lib/analyze-rules.ts";
import { loadNational } from "../lib/corpus.ts";
import { evaluationPrompt, formatEvidence, rerankPrompt } from "../lib/prompts.ts";
import { hybridSearch, type SearchOptions } from "../lib/search.ts";
import type { Chunk, Evidence } from "../lib/types.ts";

/** 보고용 집계에서 뺀 문항(법령 개정 4 · 국회 자료 인용 13 · 45) — scripts/eval-minwon/README.md */
const EXCLUDED = new Set([3, 4, 15, 31, 0, 10, 13, 14, 24, 27, 28, 33, 36, 46, 53, 54, 59, 45]);
/** Gemini 3.1 Flash-Lite 입력 단가(USD / 1M 토큰)와 컨텍스트 한도 */
const PRICE = 0.25, WINDOW = 1_048_576, KRW = 1450;
/** 판단형 질문 1건의 파이프라인: 법리 분석 3회 + 답변 1회 + 품질 평가 1회가 문맥을 다시 읽는다. */
const READS = 5;

// 242MB짜리 토크나이저라 의존성에 넣지 않고 실행할 때만 설치한다(타입 검사도 건너뛰게 이름을 변수로).
type Tok = { encode(s: string, o: { add_special_tokens: boolean }): number[] };
let tok: Tok;
async function loadTokenizer() {
  const name = "@lenml/tokenizer-gemma3";
  try { tok = ((await import(name)) as { fromPreTrained: () => Tok }).fromPreTrained(); }
  catch { throw new Error(`토크나이저가 없습니다: npm i --no-save ${name}`); }
}
const cache = new Map<string, number>();
const count = (s: string) => { let n = cache.get(s); if (n === undefined) { n = tok.encode(s, { add_special_tokens: false }).length; if (s.length > 2000) cache.set(s, n); } return n; };

const nat = loadNational();
const byLaw = new Map<string, Chunk[]>();
for (const c of nat.chunks) { const l = byLaw.get(c.lawKey); if (l) l.push(c); else byLaw.set(c.lawKey, [c]); }
const fullText = (cs: Chunk[]) => cs.map(c => `[${c.lawName} ${c.articleNo}${c.heading ? `(${c.heading})` : ""}]\n${c.text}`).join("\n\n");
/** 법령 하나의 토큰 수(조문마다 세어 합침 — 긴 문자열 한 번보다 빠르고 결과는 거의 같다). */
const lawTokens = new Map<string, number>();
const tokensOfLaw = (key: string) => {
  let n = lawTokens.get(key);
  if (n === undefined) { n = (byLaw.get(key) ?? []).reduce((a, c) => a + count(`[${c.lawName} ${c.articleNo}(${c.heading})]\n${c.text}\n\n`), 0); lawTokens.set(key, n); }
  return n;
};
const norm = (s: string) => s.replace(/\s+/g, "");
const keyByName = new Map([...byLaw.values()].map(cs => [norm(cs[0].lawName), cs[0].lawKey]));
/** 질문에 「」로 나온 법령과 그 시행령·시행규칙 */
function namedLaws(q: string): string[] {
  const out = new Set<string>();
  for (const m of q.matchAll(/「([^」]+)」/g)) {
    const k = keyByName.get(norm(m[1]));
    if (!k) continue;
    const base = k.replace(/(시행령|시행규칙)$/, "");
    for (const x of [base, `${base}시행령`, `${base}시행규칙`]) if (byLaw.has(x)) out.add(x);
  }
  return [...out];
}

type Row = { no: string; gold: string[]; A: number; B: number; Bgold: boolean; Agold: boolean; D: number; Dgold: boolean; E: number; Epipe: number; Egold: boolean; F: number; Fpipe: number; Fgold: boolean };

async function main() {
  await loadTokenizer();
  const all = JSON.parse(fs.readFileSync("tests/minwon.json", "utf8")) as { no: string; question: string; gold_title?: string[] | string }[];
  const items = all.map((x, i) => ({ ...x, i })).filter(x => !EXCLUDED.has(x.i));
  const core = ["건축법", "건축법시행령", "건축법시행규칙"].filter(k => byLaw.has(k));
  const A = core.reduce((a, k) => a + tokensOfLaw(k), 0);
  const coreSet = new Set(core);
  const C = [...byLaw.keys()].reduce((a, k) => a + tokensOfLaw(k), 0);
  console.log(`items ${items.length}(정답 조문 표시 ${items.filter(x => x.gold_title?.length).length}) · 법령 ${byLaw.size}종 · 조문 ${nat.chunks.length}개`);
  console.log(`A 건축법 3종 ${A.toLocaleString()} tok · C 코퍼스 전체 ${C.toLocaleString()} tok (컨텍스트 한도 ${WINDOW.toLocaleString()})`);

  const has = (ev: Evidence[], gold: string[]) => ev.some(e => gold.includes(e.chunk.id));
  const rows: Row[] = [];
  for (const it of items) {
    // gold_title은 배열이거나 "['건축법#57']" 같은 문자열 — 조문 id만 뽑고, "110-3"은 코퍼스 표기 "110의3"으로.
    const gold = [...(Array.isArray(it.gold_title) ? it.gold_title.join(" ") : it.gold_title ?? "").matchAll(/[가-힣A-Za-z0-9·]+#[0-9]+(?:[-의][0-9]+)?/g)].map(m => m[0].replace(/-(\d+)$/, "의$1"));
    const q = it.question.slice(0, 600);
    const a = ruleAnalysis(q);
    const named = namedLaws(it.question);
    const B = named.reduce((s, k) => s + tokensOfLaw(k), 0);
    const goldLaw = (set: Set<string>) => gold.some(g => set.has(g.split("#")[0]));
    let rerankChars = "";
    const capture = async (query: string, pool: Parameters<NonNullable<SearchOptions["rerank"]>>[1]) => {
      rerankChars = rerankPrompt(query, pool.map(c => ({ id: c.id, label: `${c.lawName} ${c.articleNo}(${c.heading})`, text: c.text.slice(0, 380).replace(/\s+/g, " ") })));
      return null;
    };
    const bm = await hybridSearch(a, { dense: false, cited: [] });
    const hy = await hybridSearch(a, { dense: true, cited: [], rerank: capture });
    const lean = await hybridSearch(a, { dense: true, cited: [], limit: 5, maxExpansions: 2 });
    const ctx = (ev: Evidence[], budget: number) => count(formatEvidence(ev, budget, q));
    const pipe = (ev: Evidence[], rr: string) => (rr ? count(rr) : 0) + 3 * ctx(ev, 24000) + ctx(ev, 48000) + count(evaluationPrompt(q, "", ev));
    rows.push({
      no: it.no, gold,
      A, Agold: goldLaw(coreSet),
      B, Bgold: goldLaw(new Set(named)),
      D: ctx(bm.evidence, 48000), Dgold: has(bm.evidence, gold),
      E: ctx(hy.evidence, 48000), Epipe: pipe(hy.evidence, rerankChars), Egold: has(hy.evidence, gold),
      F: ctx(lean.evidence, 48000), Fpipe: pipe(lean.evidence, ""), Fgold: has(lean.evidence, gold),
    });
    process.stdout.write(".");
  }
  console.log();
  const n = rows.length;
  const avg = (f: (r: Row) => number) => rows.reduce((s, r) => s + f(r), 0) / n;
  const graded = rows.filter(r => r.gold.length);
  const rate = (f: (r: Row) => boolean) => graded.filter(f).length / graded.length;
  const usd = (t: number) => (t / 1e6) * PRICE;
  const line = (name: string, one: number, gold: number | null, pipeTok: number, note = "") => ({
    name, oneCall: Math.round(one), perQuestion: Math.round(pipeTok), goldRate: gold, usdPerQuestion: usd(pipeTok), krwPer1000: Math.round(usd(pipeTok) * 1000 * KRW), fitsWindow: one <= WINDOW, note,
  });
  const res = [
    line("A. 전문 투입: 건축법·시행령·시행규칙", A, rate(r => r.Agold), A * READS, "정답 조문이 세 법령 안에 있는 문항 비율"),
    line("B. 전문 투입: 질문에 나온 법령 + 시행령·시행규칙", avg(r => r.B), rate(r => r.Bgold), avg(r => r.B) * READS, "정답 조문이 그 법령들 안에 있는 문항 비율"),
    line("C. 전문 투입: 코퍼스 전체", C, 1, C * READS, "컨텍스트 한도 초과"),
    line("D. 키워드 검색(BM25)만", avg(r => r.D), rate(r => r.Dgold), avg(r => r.D) * READS, "검색 근거에 정답 조문 포함"),
    line("E. 하이브리드 RAG(운영)", avg(r => r.E), rate(r => r.Egold), avg(r => r.Epipe), "AI 재순위 포함, 정답률 57/60(95.0%)"),
    line("F. 하이브리드 RAG 절약 설정", avg(r => r.F), rate(r => r.Fgold), avg(r => r.Fpipe), "재순위 생략, 근거 5+2건"),
  ];
  console.table(res.map(r => ({ 방식: r.name, "답변 1회 문맥(tok)": r.oneCall, "질문 1건(tok)": r.perQuestion, "정답 조문 포함": r.goldRate === null ? "-" : r.goldRate.toFixed(2), "1,000건(원)": r.krwPer1000, "한도 안": r.fitsWindow })));
  const E = res[4];
  for (const r of res.slice(0, 3)) console.log(`${r.name}: RAG 대비 ${(r.perQuestion / E.perQuestion).toFixed(1)}배`);
  fs.writeFileSync(process.argv.includes("--out") ? process.argv[process.argv.indexOf("--out") + 1] : "/tmp/eval-tokens.json", JSON.stringify({ price: PRICE, krw: KRW, window: WINDOW, reads: READS, res, rows }, null, 1));
}
main();
