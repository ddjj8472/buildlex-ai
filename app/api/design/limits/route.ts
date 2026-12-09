import { designLimits } from "@/lib/design/limits";
import type { DesignUse } from "@/lib/design/types";
import type { SiteInfo } from "@/lib/land/types";
import { phaseHandler } from "@/lib/review/routes/handler";

export const runtime = "nodejs";
export const maxDuration = 30;
export const dynamic = "force-dynamic";

// 자동설계 법규 한도: 검토 엔진과 같은 조문·조례 파서로 건폐율·용적률·정북 일조·조경·주차 기준을 정한다.
export const POST = phaseHandler<{ zone?: string; region?: string; siteArea?: number; use?: string; gfaGuess?: number; site?: SiteInfo }, unknown>("법규 한도", async body => {
  const zone = typeof body.zone === "string" ? body.zone.trim().slice(0, 30) : "";
  const siteArea = Number(body.siteArea);
  if (!zone) throw new Error("용도지역이 필요합니다.");
  if (!Number.isFinite(siteArea) || siteArea < 30 || siteArea > 100000) throw new Error("대지면적이 올바르지 않습니다.");
  const use: DesignUse = body.use === "근린생활시설" ? "근린생활시설" : "다세대주택";
  const site = body.site && Array.isArray(body.site.zones) ? { ...body.site, parcel: undefined } : undefined;
  return designLimits({ zone, region: typeof body.region === "string" ? body.region.slice(0, 60) : undefined, siteArea, use, gfaGuess: Number(body.gfaGuess) > 0 ? Number(body.gfaGuess) : undefined, site });
});
