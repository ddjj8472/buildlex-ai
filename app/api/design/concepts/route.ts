import { conceptPrompt, critiquePrompt, fallbackConcepts, fallbackCritique, parseConcepts, parseCritique, type ConceptContext, type CritiqueItem } from "@/lib/design/concepts";
import { generateJSON, hasLLM, isMock } from "@/lib/llm";
import { phaseHandler } from "@/lib/review/routes/handler";

export const runtime = "nodejs";
export const maxDuration = 30;
export const dynamic = "force-dynamic";

// 자동설계의 생성형 단계 — mode "concepts": 기본 대안 요약 → AI 설계 개념 3개(생성기 파라미터로),
// mode "critique": 검토가 끝난 대안들 → AI 추천과 한 줄 평. 모델이 없거나 실패하면 규칙 기반 결과.
export const POST = phaseHandler<{ mode?: "concepts" | "critique"; context?: ConceptContext; items?: CritiqueItem[]; brief?: ConceptContext["brief"] }, unknown>("AI 설계 개념", async (body, signal) => {
  const ai = hasLLM() && !isMock();
  if (body.mode === "critique") {
    const items = (body.items ?? []).slice(0, 12);
    if (!items.length) throw new Error("비교할 대안이 없습니다.");
    if (ai && body.brief) {
      try {
        const raw = await generateJSON<unknown>(critiquePrompt(items, body.brief), { timeoutMs: 15000, signal, allowLite: true, maxTokens: 900 });
        const c = parseCritique(raw, items);
        if (c) return c;
      } catch { /* fall back */ }
    }
    return fallbackCritique(items);
  }
  const ctx = body.context;
  if (!ctx || !Array.isArray(ctx.baseline) || !Array.isArray(ctx.allowedForms)) throw new Error("기본 대안 요약이 없습니다.");
  if (ai) {
    try {
      const raw = await generateJSON<unknown>(conceptPrompt(ctx), { timeoutMs: 18000, signal, allowLite: true, maxTokens: 1600, temperature: 0.7 });
      const list = parseConcepts(raw, ctx);
      if (list.length >= 2) return { concepts: list, source: "ai" };
    } catch { /* fall back */ }
  }
  return { concepts: fallbackConcepts(ctx), source: "rules" };
});
