import { ANSWER_METHOD } from "@/lib/engine-method";
import { runPipeline } from "@/lib/pipeline";
import type { EvidenceView, Interpretation, QueryAnalysis, SiteFacts, StreamEvent } from "@/lib/types";

export const runtime = "nodejs";
export const maxDuration = 60;
export const dynamic = "force-dynamic";

// 엔진 모드: AI 호출 없이 웹 답변과 같은 근거 묶음(검색·연결 조문·법령 구조·조문 연혁·입법 취지·해석례·법리 노트)과
// 작성 방법을 돌려준다. MCP를 통해 사용자의 AI(Claude·ChatGPT·Gemini 구독 등)가 이것으로 답을 쓴다 — 서버 AI 비용 0.
export async function POST(request: Request) {
  let body: { query?: unknown; region?: unknown; facts?: unknown; maxChars?: unknown };
  try { body = await request.json(); } catch { return Response.json({ ok: false, error: "잘못된 요청입니다." }, { status: 400 }); }
  const query = typeof body.query === "string" ? body.query.trim() : "";
  if (query.length < 2 || query.length > 1500) return Response.json({ ok: false, error: "질문은 2자 이상 1,500자 이하로 입력해 주세요." }, { status: 400 });
  const region = typeof body.region === "string" ? body.region.slice(0, 40) : "";
  const facts = (body.facts && typeof body.facts === "object" ? Object.fromEntries(Object.entries(body.facts as Record<string, unknown>).filter(([, v]) => typeof v === "string" && v.length < 120)) : {}) as SiteFacts;
  const maxChars = Math.min(120000, Math.max(8000, Number(body.maxChars) || 48000));

  let analysis: QueryAnalysis | undefined, evidence: EvidenceView[] = [], interpretations: Interpretation[] = [], notes: { title: string; text: string }[] = [];
  const warnings: string[] = [];
  let error = "";
  await runPipeline({ query, region, facts, engineOnly: true, signal: request.signal }, (e: StreamEvent) => {
    if (e.type === "analysis") analysis = e.analysis;
    else if (e.type === "evidence") { evidence = e.evidence; interpretations = e.interpretations; notes = e.notes; }
    else if (e.type === "warning") warnings.push(e.message);
    else if (e.type === "error") error = e.message;
  }).catch(e => { error = e instanceof Error ? e.message : String(e); });
  if (error && !evidence.length) return Response.json({ ok: false, error }, { status: 500 });

  // Budget: evidence text in rank order until maxChars (each article up to 4,000 chars).
  let used = 0;
  const items = evidence.map(v => {
    const text = v.text.length > 4000 ? `${v.text.slice(0, 4000)}…(이하 생략: get_article로 전문)` : v.text;
    const keep = used + text.length <= maxChars;
    if (keep) used += text.length;
    return { n: v.n, id: v.id, label: `「${v.lawName}」 ${v.articleNo}${v.heading ? `(${v.heading})` : ""}`, level: v.level, via: v.via, effectiveDate: v.effectiveDate, upcoming: v.upcoming, url: v.sourceUrl, text: keep ? text : "(분량 한도로 생략: get_article로 전문)", related: v.related.slice(0, 5) };
  });
  return Response.json({
    ok: true,
    result: {
      query, region: analysis?.facts.지역 || region || null,
      analysis: analysis ? { standalone: analysis.standalone, legalTerms: analysis.legalTerms, laws: analysis.laws, missing: analysis.missing.filter(m => !((region || analysis?.facts.지역) && m.includes("지역"))) } : null,
      evidence: items,
      interpretations: interpretations.slice(0, 5).map(i => ({ title: i.title, agency: i.agency, date: i.date, question: i.question.slice(0, 600), answer: i.answer.slice(0, 800), reason: i.reason?.slice(0, 1500), url: i.url })),
      notes: notes.map(n => ({ title: n.title, text: n.text.slice(0, 4000) })),
      warnings,
      method: ANSWER_METHOD,
    },
  });
}
