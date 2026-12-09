// 자동설계 후보 생성은 형태 × 건폐율 사용률마다 탐색을 돌려 몇 초 걸릴 수 있어 화면을 막지 않게 워커에서 한다.
import { generateCandidates, generateVariant, type Candidate, type Tweak } from "../../lib/design/generate.ts";
import type { DesignBrief, DesignLimits, DesignSite, DesignVariant, Form } from "../../lib/design/types.ts";

export type DesignIn =
  | { type: "candidates"; id: number; site: DesignSite; limits: DesignLimits; brief: DesignBrief }
  | { type: "variant"; id: number; site: DesignSite; limits: DesignLimits; brief: DesignBrief; form: Form; tweak: Tweak };
export type DesignOut =
  | { type: "candidates"; id: number; candidates: Candidate[]; failed: { form: Form; error: string }[]; ms: number }
  | { type: "variant"; id: number; variant: DesignVariant | { error: string; limitedBy: string[] } }
  | { type: "error"; id: number; message: string };

self.onmessage = (e: MessageEvent<DesignIn>) => {
  const m = e.data;
  try {
    if (m.type === "candidates") {
      const t = performance.now();
      const r = generateCandidates(m.site, m.limits, m.brief);
      (self as unknown as Worker).postMessage({ type: "candidates", id: m.id, ...r, ms: Math.round(performance.now() - t) } satisfies DesignOut);
    } else {
      (self as unknown as Worker).postMessage({ type: "variant", id: m.id, variant: generateVariant(m.site, m.limits, m.brief, m.form, m.tweak) } satisfies DesignOut);
    }
  } catch (err) {
    (self as unknown as Worker).postMessage({ type: "error", id: m.id, message: err instanceof Error ? err.message : String(err) } satisfies DesignOut);
  }
};
