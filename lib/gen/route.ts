import { generateDesigns } from "@/lib/gen/generate";
import { phaseHandler } from "@/lib/review/routes/handler";

export const runtime = "nodejs";
export const maxDuration = 60;
export const dynamic = "force-dynamic";

// 생성형 설계: 문장 → 법규 한도 → 설계안 여러 개(IFC) → BIM 법규검토로 자체 검증·수정.
export const POST = phaseHandler<{ text?: string; ai?: boolean }, unknown>("생성형 설계", async body => {
  const text = typeof body.text === "string" ? body.text.slice(0, 2000) : "";
  return generateDesigns({ text, ai: body.ai !== false });
});
