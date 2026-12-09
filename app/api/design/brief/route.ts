import { briefPrompt, DEFAULT_BRIEF, mergeBrief, parseBriefRules } from "@/lib/design/brief";
import { generateJSON, hasLLM, isMock } from "@/lib/llm";
import { phaseHandler } from "@/lib/review/routes/handler";

export const runtime = "nodejs";
export const maxDuration = 20;
export const dynamic = "force-dynamic";

// 요구사항 한 줄 → 설계 조건. 규칙 해석 후, 언어 모델은 한 번만(짧은 프롬프트, 경량 모델) 불러 빠진 값을 채운다.
export const POST = phaseHandler<{ text?: string; ai?: boolean }, unknown>("요구사항 해석", async (body, signal) => {
  const text = typeof body.text === "string" ? body.text.trim().slice(0, 600) : "";
  if (text.length < 2) return { ...DEFAULT_BRIEF, notes: [] };
  const rules = parseBriefRules(text);
  if (body.ai === false || !hasLLM() || isMock()) return rules;
  try {
    const raw = await generateJSON<Record<string, unknown>>(briefPrompt(text), { timeoutMs: 9000, signal, allowLite: true, maxTokens: 400 });
    return mergeBrief(rules, raw || {});
  } catch (e) {
    return { ...rules, notes: [...rules.notes, `AI 해석 대신 규칙 해석을 썼습니다(${(e instanceof Error ? e.message : String(e)).slice(0, 60)}).`] };
  }
});
