// Six-agent pipeline: 질의분석 → 법령검색 → 연결확장 → 답변생성 → 인용검증 → 품질평가(자동 재검색)
import fs from "node:fs";
import path from "node:path";
import { ruleAnalysis } from "./analyze-rules.ts";
import { findChunk, loadNational, resolveRegion } from "./corpus.ts";
import { fetchAppendix, lawApiEnabled, searchInterpretations } from "./law-api.ts";
import { FALLBACK_MODELS, FAST_MODEL, MODEL, STRONG_MODELS, generateJSON, hasLLM, isMock, streamText, strongOnly, withStrongModels } from "./llm.ts";
import { parseCitations, missingLaws } from "./cite.ts";
import { formatDoctrines, matchDoctrines } from "./doctrine.ts";
import { consolidate, contestedIssues, arbiterPrompt, formatAnalysis, ground, isContested, judgePrompt, mergeJudgments, parseJudgment, type Judgment, needsReasoning, parseAnalysis, reasonPrompt, type Consolidated } from "./reason.ts";
import { analyzeStructure } from "./structure.ts";
import { findPrecedents } from "./precedent.ts";
import { loadPrecedentIndex } from "./precedent-index.ts";
import { legislativePurpose } from "./legislative.ts";
import { articleHistory } from "./article-history.ts";
import { liveLawEvidence } from "./live-law.ts";
import { answerPrompt, analysisPrompt, formatEvidence, evaluationPrompt, rerankPrompt, type Note, type Turn } from "./prompts.ts";
import { hybridSearch, type Reranker } from "./search.ts";

/** BUILDLEX_RAG_LEAN=1: rely on hybrid (BM25+vector) ranking, skip the LLM rerank call, pass fewer provisions. */
const LEAN = process.env.BUILDLEX_RAG_LEAN === "1";
/** Stronger models that adjudicate contested issues (split votes or 반대해석), tried in order. */
// Free-tier keys differ in which larger models they may call (in testing: gemini-flash-latest → 429 quota,
// gemini-2.5-flash → 404 for new users), so several are tried and the main model is the labelled last resort:
// the adjudication prompt itself (explicit a-contrario check against the structure analysis) still runs.
const JUDGE_MODELS = [...new Set([...(process.env.GEMINI_JUDGE_MODELS || "gemini-3-flash-preview,gemini-flash-latest,gemini-pro-latest").split(",").map(s => s.trim()).filter(Boolean), MODEL])];
/** Extra time a contested question may take for adjudication (route maxDuration is 120 s). */
const JUDGE_BUDGET_MS = Number(process.env.BUILDLEX_JUDGE_BUDGET_MS || 30000);
/** The arbiter for split verdicts runs after the two judges (its time is added to the answer deadlines). */
const ARBITER_BUDGET_MS = Number(process.env.BUILDLEX_ARBITER_BUDGET_MS || 20000);
/** Independent judge calls per contested question (2 = vote; 1 = single judge, half the quota). */
const JUDGE_REPEAT = Math.max(1, Math.min(2, Number(process.env.BUILDLEX_JUDGE_REPEAT || 2)));

/** One judge call down a list of models: the first that answers in the expected shape. */
async function judgeLane(prompt: string, models: string[], deadline: number, c: Consolidated, ctx: { query: string; structure: string }, signal: AbortSignal | undefined, errors: string[]) {
  for (const model of models) {
    const left = deadline - Date.now();
    if (left < 5000) break;
    try {
      const raw = await generateJSON<unknown>(prompt, { model, only: true, thinking: "low", timeoutMs: left, signal, maxTokens: 4096 });
      const j = parseJudgment(c, raw, model, ctx);
      if (j.size) return j;
      errors.push(`${model}: 판정 형식 불일치`);
    } catch (e) { errors.push(`${model}: ${(e instanceof Error ? e.message : String(e)).slice(0, 90)}`); }
  }
  return null;
}

/**
 * Contested issues are judged by two judges in parallel with different roles — one argues from the text, one
 * from system, purpose and consequences — because two judges given the same prompt tend to fail together (LLM
 * errors are strongly correlated, even across providers). Agreement confirms the verdict. Where they split, an
 * arbiter decides by the Supreme Court's order of method (문언 → 그 범위 안에서 체계·목적), and the losing view
 * is kept as "견해 대립". With one judge only (JUDGE_REPEAT=1) the text judge's role is dropped.
 */
async function adjudicate(query: string, c: Consolidated, evidence: Evidence[], structure: string, doctrine: string, interpretations: Interpretation[], signal: AbortSignal | undefined): Promise<{ model?: string; changed: number; errors: string[]; second?: string; split: number; arbiter?: string }> {
  const evidenceText = formatEvidence(evidence, 20000, query);
  const base = { query, c, structure, doctrine, interpretations, evidenceText };
  const errors: string[] = [];
  const deadline = Date.now() + JUDGE_BUDGET_MS;
  const ctx = { query, structure };
  // Evaluation with strong models only: no lite model judges.
  const pool = strongOnly() ? JUDGE_MODELS.filter(m => !/lite/i.test(m)) : JUDGE_MODELS;
  const two = JUDGE_REPEAT > 1;
  // Lane B prefers another strong model, then the first again — never the answer model, whose sub-analysis is
  // what is being checked.
  const laneB = two ? [...pool.filter(m => m !== MODEL).slice(1), pool[0]] : [];
  const [a, b] = await Promise.all([
    judgeLane(judgePrompt(two ? { ...base, role: "text" } : base), pool, deadline, c, ctx, signal, errors),
    two ? judgeLane(judgePrompt({ ...base, role: "system" }), laneB, deadline, c, ctx, signal, errors) : Promise.resolve(null),
  ]);
  const first = a ?? b;
  if (!first) return { changed: 0, errors, split: 0 };
  let arb: Map<string, Judgment> | null = null;
  let arbiter: string | undefined;
  if (a && b) {
    const split = [...a.values()].filter(x => b.get(x.label) && b.get(x.label)!.conclusion !== x.conclusion).map(x => ({ label: x.label, text: x, system: b.get(x.label)! }));
    if (split.length) {
      const prompt = arbiterPrompt({ query, c, split, structure, interpretations, evidenceText: formatEvidence(evidence, 14000, query) });
      arb = await judgeLane(prompt, pool, Date.now() + ARBITER_BUDGET_MS, c, ctx, signal, errors);
      if (arb) arbiter = [...arb.values()][0].model;
    }
  }
  const { changed, split } = mergeJudgments(c, first, a && b ? b : null, arb);
  const model = [...first.values()][0].model;
  const second = a && b ? [...b.values()][0].model : undefined;
  return { model, changed, errors, second, split, arbiter };
}
import { lawKeyOf, formatDate } from "./text.ts";
import type { EvalMode, Evidence, EvidenceView, Interpretation, QueryAnalysis, SiteFacts, StageId, StreamEvent } from "./types.ts";
import { verifyAnswer } from "./verify.ts";

export type AskInput = {
  query: string;
  region?: string;
  facts?: SiteFacts;
  history?: Turn[];
  evalMode?: EvalMode;
  /** Evaluation only: 법령해석례 whose 안건명 matches one of these are never used as evidence (held-out test cases). */
  holdout?: string[];
  /** Evaluation only: skip the 법리 노트 (lib/doctrine.ts), to measure the pipeline without them. */
  noDoctrine?: boolean;
  /** Evaluation only: use only 법령해석례 dated before this date (no look-ahead past the test case). */
  asOf?: string;
  /** Evaluation only: 안건번호 of held-out 해석례 (blocked in the precedent index). */
  holdoutNos?: string[];
  /** Evaluation only: every model call goes to the larger models (no lite fallback; a failure stays a failure). */
  strongOnly?: boolean;
  /** 도면·BIM 검토 화면의 채팅: 화면에 떠 있는 검토 결과 (lib/review/chat-context.ts). */
  review?: string;
  /**
   * 엔진 모드(MCP·사용자 AI용): AI를 한 번도 부르지 않고 근거 묶음(검색·연결 조문·법령 구조·조문 연혁·입법 취지·
   * 해석례·법리 노트)까지만 만든다. 질의 분석은 규칙, 재순위는 하이브리드 순위 그대로. 답은 사용자의 AI가 쓴다.
   */
  engineOnly?: boolean;
  signal?: AbortSignal;
};

type Emit = (e: StreamEvent) => void;

let notesCache: (Note & { tags: string })[] | null = null;
function loadNotes() {
  if (!notesCache) {
    const file = path.join(process.cwd(), "data", "knowledge", "notes.json");
    notesCache = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")) : [];
  }
  return notesCache!;
}

export function matchNotes(text: string, evidenceIds: string[]): Note[] {
  return loadNotes().filter(n => new RegExp(n.tags).test(text) || n.refs.some(r => evidenceIds.includes(r))).slice(0, 3);
}

/** 법령해석례: search with the leading legal term, keep items whose title shares the query's terms. */
const normTitle = (t: string) => t.replace(/^[^-]{1,40}\s-\s/, "").replace(/[^가-힣A-Za-z0-9]/g, "").slice(0, 40);
export const isHeldOut = (title: string, holdout: string[] = []) => {
  const t = normTitle(title);
  return t.length >= 8 && holdout.some(h => { const n = normTitle(h); return n.length >= 8 && (t.startsWith(n.slice(0, 30)) || n.startsWith(t.slice(0, 30))); });
};

async function relevantInterpretations(a: QueryAnalysis, holdout: string[] = []): Promise<Interpretation[]> {
  const terms = [...new Set([...a.legalTerms, ...a.standalone.split(/\s+/)])].map(t => t.replace(/\s+/g, "")).filter(t => t.length >= 2).slice(0, 14);
  const key = a.legalTerms[0] || a.standalone.slice(0, 20);
  const list = (await searchInterpretations(key, 8)).filter(x => !isHeldOut(x.title, holdout));
  const scored = list
    .map(x => ({ x, s: terms.filter(t => x.title.replace(/\s+/g, "").includes(t)).length + terms.filter(t => (x.question || "").replace(/\s+/g, "").includes(t)).length * 0.5 }))
    .filter(v => v.s >= 1.5)
    .sort((p, q) => q.s - p.s);
  return scored.slice(0, 3).map(v => v.x);
}

/** Reasoning models: a stronger model and the default one run in parallel; a third breaks a tie. */
// Voters for the legal analysis: "model" or "model@temperature". Default = main model, fast model, and a
// second sample of the main model at temperature 0.7 (self-consistency). The slower flash alias timed out
// at the 22 s budget in most runs, so it is not a default voter.
const REASON_VOTERS = (process.env.GEMINI_REASON_MODELS || `${MODEL},${FAST_MODEL},${MODEL}@0.7`).split(",").map(x => x.trim()).filter(Boolean)
  .map(x => { const [model, t] = x.split("@"); return { model, temperature: t ? Number(t) : 0 }; });

async function runReasoning(query: string, evidence: Evidence[], interpretations: Interpretation[], doctrine: string, structure: string, signal: AbortSignal | undefined, elapsed: () => number): Promise<{ c: Consolidated | null; errors: string[] }> {
  const prompt = reasonPrompt({ query, evidenceText: formatEvidence(evidence, 24000, query), interpretations, doctrine, structure });
  const budget = Math.min(22000, 40000 - elapsed());
  const errors: string[] = [];
  if (budget < 6000) return { c: null, errors: ["시간 부족"] };
  const run = (model: string, temperature: number, timeoutMs: number) => generateJSON<unknown>(prompt, { model, temperature, timeoutMs, signal, maxTokens: 8192, thinking: "low", allowLite: true })
    .then(raw => {
      const a = ground(parseAnalysis(raw), evidence);
      if (!a.issues.length) {
        const keys = (o: unknown) => (o && typeof o === "object" ? Object.keys(o).slice(0, 6).join("/") : typeof o);
        const first = raw && typeof raw === "object" ? Object.values(raw as object)[0] : undefined;
        errors.push(`${model}: 분석 형식 불일치(${keys(raw)} → ${Array.isArray(first) ? keys(first[0]) : keys(first)})`);
      }
      return { model, a };
    })
    .catch(e => { errors.push(`${model}: ${(e instanceof Error ? e.message : String(e)).slice(0, 80)}`); throw e; });
  // Self-consistency: independent analyses in parallel, majority vote per issue. These stay on the lite
  // models even in strong-model evaluation (the larger model was too slow for three analyses within the
  // function limit); the judges and the answer writer, which decide the conclusion, are the larger models.
  const settled = await Promise.allSettled(REASON_VOTERS.slice(0, 3).map(v => run(v.model, v.temperature, budget)));
  const runs = settled.flatMap(r => (r.status === "fulfilled" ? [r.value] : []));
  return { c: consolidate(runs), errors };
}

async function stage<T>(emit: Emit, id: StageId, fn: () => Promise<T>, detail?: (r: T) => string): Promise<T> {
  const t = Date.now();
  emit({ type: "stage", id, status: "running" });
  try {
    const r = await fn();
    emit({ type: "stage", id, status: "done", ms: Date.now() - t, detail: detail?.(r) });
    return r;
  } catch (e) {
    emit({ type: "stage", id, status: "error", ms: Date.now() - t, detail: e instanceof Error ? e.message : String(e) });
    throw e;
  }
}

async function analyze(input: AskInput): Promise<QueryAnalysis> {
  const base = ruleAnalysis(input.query, input.history, input.facts);
  if (!hasLLM() || isMock() || input.engineOnly) return base;
  const national = loadNational();
  const names = [...new Set(national.corpus.laws.map(l => l.lawName))];
  try {
    const raw = await generateJSON<Partial<QueryAnalysis>>(analysisPrompt(input.query, input.history || [], input.facts || {}, names, input.review), { timeoutMs: 12000, signal: input.signal, allowLite: true });
    const validLaws = (raw.laws || []).filter(n => typeof n === "string" && national.laws.has(lawKeyOf(n)));
    const cleanFacts = Object.fromEntries(Object.entries(raw.facts || {}).filter(([, v]) => typeof v === "string" && v.trim())) as SiteFacts;
    return {
      standalone: typeof raw.standalone === "string" && raw.standalone.length > 3 ? raw.standalone : base.standalone,
      intent: typeof raw.intent === "string" ? raw.intent : "",
      legalTerms: [...new Set([...(raw.legalTerms || []).filter(t => typeof t === "string").slice(0, 10), ...base.legalTerms])].slice(0, 16),
      laws: [...new Set([...validLaws, ...base.laws])],
      subQueries: (raw.subQueries || []).filter(q => typeof q === "string").slice(0, 3),
      facts: { ...base.facts, ...cleanFacts },
      missing: (raw.missing || base.missing).filter(x => typeof x === "string").slice(0, 3),
      offTopic: raw.offTopic === true,
      source: "llm",
    };
  } catch (e) {
    return { ...base, note: (e instanceof Error ? e.message : String(e)).slice(0, 120) };
  }
}

const llmReranker = (signal?: AbortSignal, onError?: (m: string) => void): Reranker => async (query, candidates) => {
  try { return await rerankOnce(query, candidates, signal); }
  catch (e) { onError?.((e instanceof Error ? e.message : String(e)).slice(0, 120)); return null; }
};

async function rerankOnce(query: string, candidates: Parameters<Reranker>[1], signal?: AbortSignal) {
  const items = candidates.map(c => ({ id: c.id, label: `${c.lawName} ${c.articleNo}(${c.heading})`, text: c.text.slice(0, 380).replace(/\s+/g, " ") }));
  const res = await generateJSON<{ scores: Record<string, number> }>(rerankPrompt(query, items), { model: FAST_MODEL, timeoutMs: 12000, signal, allowLite: true });
  const m = new Map<string, number>();
  for (const [id, s] of Object.entries(res.scores || {})) if (typeof s === "number") m.set(id, Math.max(0, Math.min(3, s)));
  return m;
}

export function toView(e: Evidence, region?: string): EvidenceView {
  const c = e.chunk;
  const related = c.refs.slice(0, 8).map(id => {
    const r = findChunk(id, region);
    return r ? { id, label: `${r.lawName} ${r.articleNo}${r.heading ? `(${r.heading})` : ""}` } : null;
  }).filter((x): x is { id: string; label: string } => !!x);
  return {
    n: e.n, id: c.id, lawName: c.lawName, level: c.level, articleNo: c.articleNo, heading: c.heading, path: c.path,
    text: c.text, effectiveDate: c.effectiveDate, sourceUrl: c.sourceUrl, via: e.via, kind: c.kind, attachment: c.attachment, related,
    upcoming: loadNational().laws.get(c.lawKey)?.upcoming,
  };
}

function extractiveAnswer(evidence: Evidence[], analysis: QueryAnalysis, reason = "AI 답변 생성이 설정되지 않아(GEMINI_API_KEY 없음) 검색된 관련 조문만 제시합니다. 아래 근거 조문의 원문을 확인해 주십시오."): string {
  const top = evidence.slice(0, 6);
  const lines = top.map(e => `- ${e.chunk.lawName} ${e.chunk.articleNo}${e.chunk.heading ? `(${e.chunk.heading})` : ""}: ${e.chunk.text.replace(/\s+/g, " ").slice(0, 160)}… [${e.n}]`);
  return [
    "## 결론",
    reason,
    "## 근거 법령",
    ...lines,
    "## 추가 확인 사항",
    ...(analysis.missing.length ? analysis.missing.map((m, i) => `${i + 1}. ${m}`) : ["1. 대상지의 용도지역·건축물 용도·규모를 확인하십시오."]),
  ].join("\n");
}

function* mockAnswer(evidence: Evidence[], analysis: QueryAnalysis): Generator<string> {
  const e = evidence.slice(0, 4);
  const text = [
    "## 결론",
    `(모의 응답) 질문하신 사항은 ${e[0] ? `${e[0].chunk.lawName} ${e[0].chunk.articleNo}` : "관련 조문"}을 중심으로 판단합니다 [1]. 세부 기준은 연결된 시행령·조례에 따라 달라질 수 있습니다${e[1] ? " [2]" : ""}.`,
    "## 근거 법령",
    ...e.map(x => `- 「${x.chunk.lawName}」 ${x.chunk.articleNo}(${x.chunk.heading || "조문"}): ${x.chunk.text.replace(/\s+/g, " ").slice(0, 90)}… [${x.n}]`),
    "## 세부 해석",
    "1. 모의 모드에서는 실제 해석을 생성하지 않습니다. 인터페이스 확인용 문장입니다 [1].",
    "## 추가 확인 사항",
    ...(analysis.missing.length ? analysis.missing : ["대상지 용도지역"]).map((m, i) => `${i + 1}. ${m}`),
  ].join("\n");
  for (const piece of text.match(/[\s\S]{1,24}/g) || []) yield piece;
}

/** Words of the phrases a question quotes (“지구단위계획구역 안의 대지 상호간”): the wording it turns on. */
const quotedWords = (q: string) => [...new Set([...q.matchAll(/[“"']([^”"']{2,60})[”"']/g)].flatMap(m => [m[1], ...m[1].split(/\s+/)]).filter(w => w.length >= 2))];

export function runPipeline(input: AskInput, emit: Emit): Promise<void> {
  return withStrongModels(!!input.strongOnly, () => runPipelineInner(input, emit));
}

async function runPipelineInner(input: AskInput, emit: Emit): Promise<void> {
  const startedAt = Date.now();
  const elapsed = () => Date.now() - startedAt;
  const evalMode = input.evalMode || "none";
  const region = resolveRegion(input.facts?.지역 || input.region);

  // 1. 질의 분석
  const analysis = await stage(emit, "analyze", () => analyze(input), a => `${a.source === "llm" ? "AI" : "규칙"} 분석 · 검색어 ${a.legalTerms.length}개 · 관련 법령 ${a.laws.length}개`);
  const effRegion = region || resolveRegion(analysis.facts.지역);
  if (effRegion) analysis.facts.지역 = effRegion.label;
  emit({ type: "analysis", analysis });
  if (analysis.note) emit({ type: "warning", message: `AI 질의 분석 대신 규칙 분석을 사용했습니다: ${analysis.note}` });
  if (analysis.offTopic) {
    for (const s of ["건축 행정 및 법령과 관련된 질문에 답변할 수 있습니다. ", "건축허가, 용도변경, 건폐율, 주차, 피난 기준처럼 구체적으로 질문해 주세요."]) emit({ type: "delta", text: s });
    for (const id of ["retrieve", "expand", "answer", "verify", "evaluate"] as StageId[]) emit({ type: "stage", id, status: "skipped" });
    emit({ type: "done", answer: "", llm: hasLLM() });
    return;
  }
  // 검토 화면 채팅: "3번 어떻게 고쳐?"처럼 화면의 항목을 가리키는 질문은 분석이 풀어 쓴 단독 질문으로 검색·분석한다.
  if (input.review && analysis.source === "llm" && analysis.standalone.trim().length > 3) input = { ...input, query: analysis.standalone.slice(0, 1500) };

  const warnings: string[] = [];
  let interpretations: Interpretation[] = [];

  // Provisions the asker cites by number are pinned into the evidence; laws the corpus
  // lacks are flagged so the answer does not fill them in from model memory.
  const lawKeys = new Set(loadNational().laws.keys());
  const cited = parseCitations(input.query, lawKeys);
  // Laws outside the index: their cited provisions (and the 시행령·시행규칙 articles implementing them) are fetched
  // from law.go.kr during the expand stage; only those that could not be read keep the "원문 없음" warning.
  let absent = missingLaws(input.query, lawKeys);
  const live = absent.length ? liveLawEvidence(input.query, absent) : Promise.resolve({ chunks: [], found: [] as string[] });

  const retrieve = async (a: QueryAnalysis) => {
    const [{ evidence, debug }, interp] = await Promise.all([
      hybridSearch(a, LEAN
        // 절약 모드: 하이브리드 검색 순위를 그대로 쓰고(AI 재순위 호출 없음) 근거를 상위 5건 + 연결 2건으로 줄인다.
        // scripts/eval-rag.ts 기준 AI가 읽는 근거 분량 약 48% 감소, 정답 조문 포함률은 BM25 전체 설정과 같은 수준.
        ? { region: effRegion, cited, limit: 5, maxExpansions: 2 }
        : { region: effRegion, cited, rerank: hasLLM() && !isMock() && !input.engineOnly && elapsed() < 18000 ? llmReranker(input.signal, m => warnings.push(`AI 재순위 생략: ${m}`)) : undefined }),
      lawApiEnabled() && !needsReasoning(input.query) ? relevantInterpretations(a, input.holdout).catch(() => []) : Promise.resolve([]),
    ]);
    interpretations = interp;
    if (debug.dense === "unavailable") warnings.push("의미 검색(임베딩) 색인이 없어 키워드·법률용어 확장 검색만 사용했습니다.");
    return { evidence, debug };
  };

  // 2. 법령 검색
  let { evidence, debug } = await stage(emit, "retrieve", () => retrieve(analysis),
    r => `${r.debug.lists.length}개 검색 목록 RRF 융합${r.debug.reranked ? " · AI 재순위" : ""} · ${r.evidence.filter(e => e.via === "search").length}건`);

  // 3. 연결 확장 (위임 조문, 별표 본문, 조례)
  const expandStage = async () => {
    let fetched = 0;
    for (const e of evidence.filter(x => x.chunk.kind === "appendix" && x.chunk.text.length < x.chunk.heading.length + 40)) {
      const body = await fetchAppendix(e.chunk.mst || "", e.chunk.articleNo).catch(() => null);
      if (body) { e.chunk = { ...e.chunk, text: `[${e.chunk.articleNo}] ${e.chunk.heading}\n${body}` }; fetched++; }
      else warnings.push(`${e.chunk.lawName} ${e.chunk.articleNo} 본문은 원문(첨부) 확인이 필요합니다.`);
    }
    const fromApi = await live;
    if (fromApi.chunks.length) {
      let n = Math.max(0, ...evidence.map(e => e.n));
      for (const chunk of fromApi.chunks) if (!evidence.some(e => e.chunk.id === chunk.id)) evidence.push({ n: ++n, chunk, score: 0, via: "expand", reason: "질문에 나온 미수록 법령(법제처 실시간 조회)" });
      warnings.push(`${fromApi.found.slice(0, 3).map(x => `「${x}」`).join(", ")}은(는) 검색 색인에 없어 법제처에서 실시간으로 조회한 조문을 근거로 썼습니다.`);
      absent = absent.filter(a => !fromApi.found.includes(a));
    }
    if (absent.length) warnings.push(`질문에 나온 ${absent.slice(0, 3).map(n => `「${n}」`).join(", ")}은(는) 검색 색인에 원문이 없어 해당 내용은 원문 확인이 필요합니다.`);
    if (!effRegion && analysis.missing.some(m => m.includes("지역"))) warnings.push("지역이 지정되지 않아 조례를 검색하지 않았습니다.");
    const laws = loadNational().laws;
    const pending = [...new Set(evidence.map(e => laws.get(e.chunk.lawKey)).filter(l => l?.upcoming).map(l => `${l!.lawName}(${formatDate(l!.upcoming!)} 시행)`))];
    if (pending.length) warnings.push(`시행 예정 개정이 있습니다: ${pending.slice(0, 4).join(", ")}. 답변은 현재 시행 중인 조문 기준입니다.`);
    return { fetched };
  };
  await stage(emit, "expand", expandStage, r => {
    const exp = evidence.filter(e => e.via === "expand").length;
    const ord = evidence.filter(e => e.via === "ordinance").length;
    return `위임·연결 조문 ${exp}건 · 조례 ${ord}건 · 별표 본문 ${r.fetched}건`;
  });
  // 법령 구조 분석: 준용·적용 제외·용어 정의·부칙 relations computed from the text (lib/structure.ts);
  // the provisions they point to are added to the evidence so the analysis can quote them.
  let structureLines: string[] = [];
  const applyStructure = () => {
    const s = analyzeStructure(evidence, input.query);
    let n = Math.max(0, ...evidence.map(e => e.n));
    for (const a of s.add) evidence.push({ n: ++n, chunk: a.chunk, score: 0, via: "expand", reason: `구조 분석: ${a.reason}` });
    structureLines = s.lines;
  };
  applyStructure();
  const structure = () => structureLines.join("\n");
  // Time spent on precedent search and adjudication; later stage deadlines move by this much (maxDuration 120 s).
  // Larger models are slower: evaluation runs on them get 40 s more at each later deadline (maxDuration 120 s).
  let shift = input.strongOnly ? 40000 : 0;
  // 입법 취지: the 제·개정이유 of the amendment behind the provisions the question turns on (lib/legislative.ts),
  // fetched alongside the precedent search and appended to the structure block.
  const t0 = Date.now();
  const purpose = needsReasoning(input.query)
    ? legislativePurpose(evidence, analysis.legalTerms, input.asOf).catch(e => { warnings.push(`입법 취지 조회 실패: ${(e instanceof Error ? e.message : String(e)).slice(0, 80)}`); return [] as string[]; })
    : Promise.resolve([] as string[]);
  // 조문 연혁: how the focus provision read before each amendment that changed it, and why (lib/article-history.ts).
  const history = needsReasoning(input.query)
    ? articleHistory(evidence, [...analysis.legalTerms, ...quotedWords(input.query)], { asOf: input.asOf }).catch(e => { warnings.push(`조문 연혁 조회 실패: ${(e instanceof Error ? e.message : String(e)).slice(0, 80)}`); return { lines: [] as string[], covered: [] as string[] }; })
    : Promise.resolve({ lines: [] as string[], covered: [] as string[] });
  // 해석례: for judgment questions, similar precedents by meaning (lib/precedent.ts), with their 이유.
  if ((lawApiEnabled() || loadPrecedentIndex()) && needsReasoning(input.query)) {
    interpretations = await findPrecedents({ query: input.query, analysis, structureLines, holdout: input.holdout, holdoutNos: input.holdoutNos, asOf: input.asOf }).catch(e => { warnings.push(`해석례 검색 실패: ${(e instanceof Error ? e.message : String(e)).slice(0, 80)}`); return []; });
  }
  const [purposeLines, hist] = await Promise.all([purpose, history]);
  // A provision with its 조문 연혁 already carries the reason of the change that matters: no second [입법 취지].
  const purposeKept = purposeLines.filter(l => !hist.covered.some(c => l.startsWith(`[입법 취지] ${c}`)));
  if (purposeKept.length || hist.lines.length) structureLines = [...structureLines, ...hist.lines, ...purposeKept];
  shift += Math.min(15000, Date.now() - t0);
  let notes = matchNotes(`${analysis.standalone} ${analysis.legalTerms.join(" ")}`, evidence.map(e => e.chunk.id));
  // 법리 노트: general interpretation principles matched on the question itself (lib/doctrine.ts).
  const doctrines = input.noDoctrine ? [] : matchDoctrines(`${input.query} ${analysis.standalone}`);
  const doctrine = formatDoctrines(doctrines);
  const shownNotes = () => [
    ...(structureLines.length ? [{ title: "법령 구조 분석 (원문에서 자동 계산)", text: structureLines.join("\n") }] : []),
    ...doctrines.map(d => ({ title: `법리 노트 · ${d.title}`, text: d.text })),
    ...notes.map(n => ({ title: n.title, text: n.text })),
  ];
  emit({ type: "evidence", evidence: evidence.map(e => toView(e, effRegion?.key)), interpretations, notes: shownNotes() });
  for (const w of warnings) emit({ type: "warning", message: w });
  if (input.engineOnly) { emit({ type: "done", answer: "", llm: false }); return; }

  // 4. 법리 분석 — independent syllogistic analyses vote; ungrounded conditions are dropped (lib/reason.ts).
  //    Contested issues are then adjudicated by a stronger model, which may take up to JUDGE_BUDGET_MS more.
  let reasoning: Consolidated | null = null;
  if (hasLLM() && !isMock() && needsReasoning(input.query) && elapsed() < 24000 + shift) {
    const r = await stage(emit, "reason", () => runReasoning(input.query, evidence, interpretations, doctrine, structure(), input.signal, () => elapsed() - shift),
      ({ c, errors }) => [c ? `독립 분석 ${c.runs}개 · ${c.issues.every(i => i.agree) ? "결론 일치" : "엇갈림"}${c.issues.some(i => /반대해석/.test(i.basis || "")) ? " · 반대해석 근거" : ""}${isContested(c, { query: input.query, structure: structure() }) ? " → 판정 모델로 검토" : ""}${c.issues.some(i => i.dropped.length) ? " · 근거 없는 조건 제외" : ""}` : "분석 실패", errors.length ? `(${errors.join(" | ")})` : ""].filter(Boolean).join(" ")).catch(() => null);
    reasoning = r?.c ?? null;
    if (reasoning && isContested(reasoning, { query: input.query, structure: structure() }) && elapsed() < 40000 + shift) {
      const t = Date.now();
      const j = await stage(emit, "reason", () => adjudicate(input.query, reasoning!, evidence, structure(), doctrine, interpretations, input.signal),
        x => x.model ? `판정(${x.model}${x.second ? ` + ${x.second}` : ""}): 쟁점 ${contestedIssues(reasoning!, { query: input.query, structure: structure() }).length}개 검토 · 결론 변경 ${x.changed}개${x.second ? x.split ? ` · 문언/체계 판정 엇갈림 ${x.split}개 → ${x.arbiter ? `조정(${x.arbiter})` : "견해 대립"}` : " · 문언/체계 판정 일치" : ""}` : `판정 실패 (${x.errors.join(" | ")})`).catch(() => null);
      shift += Date.now() - t;
      if (j && !j.model) { const m = `결론 판정 모델을 호출하지 못했습니다: ${j.errors.join(" | ").slice(0, 200)}`; warnings.push(m); emit({ type: "warning", message: m }); }
    }
  } else emit({ type: "stage", id: "reason", status: "skipped", detail: needsReasoning(input.query) ? "시간 부족" : "판단형 질문 아님" });

  const generate = async (): Promise<string> => {
    let answer = "";
    if (isMock()) {
      for (const d of mockAnswer(evidence, analysis)) { answer += d; emit({ type: "delta", text: d }); await new Promise(r => setTimeout(r, 12)); }
    } else if (!hasLLM()) {
      answer = extractiveAnswer(evidence, analysis);
      emit({ type: "delta", text: answer });
    } else {
      const contested = isContested(reasoning, { query: input.query, structure: structure() });
      const prompt = answerPrompt({ query: input.query, analysis, region: effRegion?.label || "", evidence, interpretations, notes, warnings, history: input.history || [], missingLaws: absent, doctrine, reasoning: reasoning ? formatAnalysis(reasoning) : undefined, structure: structure(), contested, review: input.review });
      // Retry transient overload (429/503) with backoff, then fall back to other models,
      // and finally to an extractive answer so the retrieved evidence is never lost.
      // When a larger model has ruled on a contested issue, it also writes the answer, so the verdict is not
      // overridden by a smaller writer that sees "3 analyses agree" (observed in testing).
      const judgeModel = reasoning?.issues.find(i => i.judged && i.judged.model !== MODEL)?.judged?.model;
      const models = strongOnly()
        ? [...new Set([...(judgeModel ? [judgeModel] : []), ...STRONG_MODELS])]
        : [...new Set([...(judgeModel ? [judgeModel] : []), MODEL, ...FALLBACK_MODELS])];
      let lastError = "";
      const stalled = new Set<string>();
      for (const [i, model] of models.flatMap(m => [m, m]).entries()) {
        if (elapsed() > 44000 + shift) break;
        // A model that produced nothing within the first-token window is queued, not
        // rate-limited: retrying it burns the remaining budget, so go to the next model.
        if (stalled.has(model)) continue;
        if (i > 0) await new Promise(r => setTimeout(r, 600 * Math.min(i, 2)));
        try {
          if (answer) { emit({ type: "reset" }); answer = ""; }
          // A stalled first attempt must not consume the whole 60 s function budget.
          const left = 52000 + shift - elapsed();
          const isJudge = model === judgeModel;
          for await (const d of streamText(prompt, { model, signal: input.signal, timeoutMs: Math.max(10000, left), firstTokenMs: isJudge || strongOnly() ? Math.min(25000, Math.max(strongOnly() ? 18000 : 8000, left - 25000)) : Math.min(15000, Math.max(6000, left - 20000)), thinking: isJudge && /gemini-3/.test(model) ? "low" : undefined })) { answer += d; emit({ type: "delta", text: d }); }
          if (answer.trim()) {
            if (isJudge) emit({ type: "warning", message: `해석이 갈릴 수 있는 쟁점이라 ${model} 모델이 판정하고 답변을 작성했습니다.` });
            else if (strongOnly()) emit({ type: "warning", message: `평가 모드: ${model} 모델로 답변했습니다.` });
            else if (model !== MODEL) emit({ type: "warning", message: `기본 모델이 혼잡해 ${model} 모델로 답변했습니다.` });
            return answer;
          }
        } catch (e) {
          lastError = e instanceof Error ? e.message : String(e);
          if (/첫 응답 지연/.test(lastError)) stalled.add(model);
          if (input.signal?.aborted || !/\b(404|429|500|502|503|504)\b|NOT_FOUND|UNAVAILABLE|overloaded|high demand|RESOURCE_EXHAUSTED|fetch failed/i.test(lastError)) break;
        }
      }
      if (answer) emit({ type: "reset" });
      answer = extractiveAnswer(evidence, analysis, `AI 모델이 일시적으로 응답하지 않아(${/429|RESOURCE_EXHAUSTED/.test(lastError) ? "이용량 제한" : "서버 혼잡"}) 검색된 근거 조문만 먼저 제시합니다. 잠시 후 다시 질문해 주세요.`);
      emit({ type: "delta", text: answer });
      emit({ type: "warning", message: "AI 답변 생성에 실패해 근거 조문 목록으로 대신했습니다." });
    }
    return answer;
  };

  // 4. 답변 생성
  let answer = await stage(emit, "answer", generate, a => `${a.length.toLocaleString()}자`);

  // 5. 인용 검증
  let check = await stage(emit, "verify", async () => verifyAnswer(answer, evidence), v => v.ok ? "인용 번호·조문 실존 확인" : `확인 필요 ${v.issues.length}건`);
  emit({ type: "verify", ok: check.ok, issues: check.issues });

  // 6. 품질 평가 / 자동 재검색
  if (evalMode === "none" || !hasLLM() || elapsed() > 42000 + shift) {
    emit({ type: "stage", id: "evaluate", status: "skipped", detail: evalMode === "none" ? "평가 없음 모드" : !hasLLM() ? "AI 키 없음" : "응답 시간 제한으로 생략" });
  } else try {
    const judge = async () => isMock()
      ? { score: 82, verdict: "모의 평가", issues: [], retryQueries: [] as string[] }
      : await generateJSON<{ score: number; verdict: string; issues: string[]; retryQueries: string[] }>(evaluationPrompt(input.query, answer, evidence), { timeoutMs: Math.max(5000, Math.min(15000, 52000 - elapsed())), signal: input.signal });
    let ev = await stage(emit, "evaluate", judge, r => `${r.score}점`);
    let retried = false;
    if (evalMode === "auto" && elapsed() < 26000 && (ev.score < 70 || !check.ok) && (ev.retryQueries?.length || !check.ok)) {
      retried = true;
      emit({ type: "warning", message: `품질 점수 ${ev.score}점 — 추가 검색 후 답변을 다시 작성합니다.` });
      const a2: QueryAnalysis = { ...analysis, subQueries: [...(ev.retryQueries || []), ...analysis.subQueries].slice(0, 3) };
      ({ evidence, debug } = await stage(emit, "retrieve", () => retrieve(a2), r => `재검색 · ${r.evidence.length}건`));
      await stage(emit, "expand", expandStage, () => "재확장");
      applyStructure();
      notes = matchNotes(`${a2.standalone} ${a2.legalTerms.join(" ")}`, evidence.map(e => e.chunk.id));
      emit({ type: "evidence", evidence: evidence.map(e => toView(e, effRegion?.key)), interpretations, notes: shownNotes() });
      emit({ type: "reset" });
      answer = await stage(emit, "answer", generate, a => `재작성 ${a.length.toLocaleString()}자`);
      check = await stage(emit, "verify", async () => verifyAnswer(answer, evidence), v => v.ok ? "재검증 통과" : `확인 필요 ${v.issues.length}건`);
      emit({ type: "verify", ok: check.ok, issues: check.issues });
      ev = await stage(emit, "evaluate", judge, r => `재평가 ${r.score}점`);
    }
    emit({ type: "evaluation", score: ev.score, verdict: ev.verdict, notes: ev.issues || [], retried });
  } catch {
    // Evaluation is advisory: a failure here must not discard the answer.
  }
  void debug;
  // A precedent citation must name a listed 해석례 ("(해석례2)"); a bare "(법제처 해석례 참고)" points at nothing.
  answer = answer.replace(/\s*\((?:법제처\s*)?해석례\s*(?:참고|참조)\)/g, "");
  emit({ type: "done", answer, llm: hasLLM() });
}
