import { runPipeline } from "@/lib/pipeline";
import { REVIEW_CONTEXT_MAX } from "@/lib/review/chat-context";
import type { EvalMode, SiteFacts, StreamEvent } from "@/lib/types";

export const runtime = "nodejs";
// 120 s: a contested question may spend up to BUILDLEX_JUDGE_BUDGET_MS (30 s) more on adjudication.
export const maxDuration = 120;
export const dynamic = "force-dynamic";

type Body = { query?: unknown; region?: unknown; facts?: unknown; history?: unknown; evalMode?: unknown; holdout?: unknown; noDoctrine?: unknown; asOf?: unknown; holdoutNos?: unknown; review?: unknown };

export async function POST(request: Request) {
  let body: Body;
  try { body = await request.json(); } catch { return Response.json({ error: "잘못된 요청입니다." }, { status: 400 }); }
  const query = typeof body.query === "string" ? body.query.trim() : "";
  if (query.length < 2 || query.length > 1500) return Response.json({ error: "질문은 2자 이상 1,500자 이하로 입력해 주세요." }, { status: 400 });
  const region = typeof body.region === "string" ? body.region.slice(0, 40) : "";
  const facts = (body.facts && typeof body.facts === "object" ? Object.fromEntries(Object.entries(body.facts as Record<string, unknown>).filter(([, v]) => typeof v === "string" && v.length < 120)) : {}) as SiteFacts;
  const history = Array.isArray(body.history)
    ? (body.history as { q?: unknown; a?: unknown }[]).slice(-4).filter(t => typeof t?.q === "string").map(t => ({ q: String(t.q).slice(0, 800), a: typeof t.a === "string" ? t.a.slice(0, 1200) : undefined }))
    : [];
  const holdout = Array.isArray(body.holdout) ? (body.holdout as unknown[]).filter((x): x is string => typeof x === "string").slice(0, 5).map(x => x.slice(0, 300)) : [];
  const noDoctrine = body.noDoctrine === true;
  const asOf = typeof body.asOf === "string" ? body.asOf.slice(0, 20) : undefined;
  const holdoutNos = Array.isArray(body.holdoutNos) ? (body.holdoutNos as unknown[]).filter((x): x is string => typeof x === "string").slice(0, 5).map(x => x.slice(0, 20)) : [];
  const review = typeof body.review === "string" && body.review.trim() ? body.review.slice(0, REVIEW_CONTEXT_MAX + 100) : undefined;
  const evalMode = (["none", "check", "auto"].includes(body.evalMode as string) ? body.evalMode : "none") as EvalMode;

  const encoder = new TextEncoder();
  const stream = new ReadableStream({
    async start(controller) {
      const emit = (e: StreamEvent) => controller.enqueue(encoder.encode(`data: ${JSON.stringify(e)}\n\n`));
      try {
        await runPipeline({ query, region, facts, history, evalMode, holdout, holdoutNos, noDoctrine, asOf, review, signal: request.signal }, emit);
      } catch (e) {
        emit({ type: "error", message: e instanceof Error ? e.message : "처리 중 오류가 발생했습니다." });
      } finally {
        controller.close();
      }
    },
  });
  return new Response(stream, { headers: { "Content-Type": "text/event-stream; charset=utf-8", "Cache-Control": "no-cache, no-transform", Connection: "keep-alive" } });
}
