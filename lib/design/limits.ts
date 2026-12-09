// 자동설계 법규 한도 — 검토 엔진(lib/review/skills)과 같은 조문·조례 파서로 계산한다.
// 같은 코드로 한도를 정하고 같은 코드로 다시 검토하므로, 생성과 검증의 기준이 어긋나지 않는다.
// 조문에 수치가 있는 항목은 원문 인용(verified), 별표 본문이 코퍼스에 없는 항목은 "원문 대조 필요"로 표시한다.
import { listRegions, loadNational, resolveRegion } from "../corpus.ts";
import { planFar } from "../land/rules.ts";
import { heightFromName } from "../land/zones.ts";
import type { SiteInfo } from "../land/types.ts";
import { checkById } from "../review/checklists/index.ts";
import { isResidentialForDaylight } from "../review/skills/common.ts";
import { nationalCompliance } from "../review/skills/korea-building.ts";
import { cityCompliance, findOrdinance } from "../review/skills/local-ordinance.ts";
import { parkingRuleFor } from "../review/skills/parking-table.ts";
import { daylightRule } from "../review/skills/parse.ts";
import type { FieldValue, ProjectValues } from "../review/types.ts";
import { finalItems } from "../review/utils/session.ts";
import type { Region } from "../types.ts";
import type { DesignLimits, DesignUse, LimitCitation } from "./types.ts";

const chunk = (id: string) => loadNational().byId.get(id);
const fv = (value: number | string, unit?: string): FieldValue => ({ value, unit, source: "user", confidence: "HIGH" });

/** 주택건설기준 등에 관한 규정 제27조①1 표: 지역 구분별 전용면적 ㎡당 1대. */
export function parkingClass(region: Region | null): { label: string; per: number; perLarge: number } {
  const p = region?.province || "", c = region?.city || "";
  if (/특별시/.test(p)) return { label: "특별시", per: 75, perLarge: 65 };
  if (/광역시|특별자치시/.test(p)) return { label: "광역시·특별자치시", per: 85, perLarge: 70 };
  if (/경기도/.test(p) && /시$/.test(c)) return { label: "수도권 내 시지역", per: 85, perLarge: 70 };
  if (/시$/.test(c) || /경기도/.test(p)) return { label: /경기도/.test(p) ? "수도권 내 군지역" : "그 밖의 시지역", per: 95, perLarge: 75 };
  return { label: "그 밖의 지역", per: 110, perLarge: 85 };
}

export async function designLimits(input: { zone: string; region?: string; siteArea: number; use: DesignUse; gfaGuess?: number; site?: SiteInfo }): Promise<DesignLimits> {
  const region = input.region ? listRegions().find(r => r.key === input.region) || resolveRegion(input.region) : null;
  const use = input.use === "다세대주택" ? "공동주택(다세대주택)" : input.use === "오피스텔" ? "업무시설(오피스텔)" : "제2종 근린생활시설";
  const gfa = input.gfaGuess ?? input.siteArea * 2;
  // Probe values: tiny 건축면적·연면적 so every limit comes back as a threshold, not a verdict.
  const v: ProjectValues = {
    용도지역: fv(input.zone), 대지면적: fv(input.siteArea, "㎡"), 주용도: fv(use),
    건축면적: fv(1, "㎡"), 연면적: fv(gfa, "㎡"), 용적률산정용연면적: fv(1, "㎡"), 지상층수: fv(4), 높이: fv(12, "m"),
  };
  const checks = ["2A", "2B", "3B", "4A"].map(id => checkById(id)!).filter(Boolean);
  const st = await nationalCompliance(checks, v, []);
  const ct = cityCompliance(checks, v, region, st);
  const items = finalItems({ scope: "state", items: st, notes: [] }, { scope: "city", items: ct, notes: [] });
  const item = (id: string) => items.find(i => i.check_id === id);
  const citations: LimitCitation[] = [];
  const notes: string[] = [];
  const take = (id: string) => { for (const c of item(id)?.citations || []) if (!citations.some(x => x.label === c.label)) citations.push({ label: c.label, quote: c.quote, verified: c.verified, sourceUrl: c.sourceUrl }); };
  ["2A", "2B", "3B", "4A"].forEach(take);

  let bcr = item("2A")?.threshold?.value ?? 60;
  let far = item("2B")?.threshold?.value ?? 200;
  if (!item("2A")?.threshold) notes.push(`${input.zone} 건폐율을 조문에서 읽지 못해 60%로 가정했습니다.`);
  if (!item("2B")?.threshold) notes.push(`${input.zone} 용적률을 조문에서 읽지 못해 200%로 가정했습니다.`);

  const l3b = item("3B");
  const landscapePercent = l3b?.status === "NOT_APPLICABLE" ? 0 : l3b?.threshold ? (l3b.threshold.value / input.siteArea) * 100 : 0;
  // 조례 조경 비율은 연면적 구간별로 달라진다(예: 1천㎡·2천㎡) — 구간 경계 근처를 찍어 표로 만든다.
  const tiers: { gfa: number; percent: number }[] = [];
  const c3b = checkById("3B");
  if (c3b) {
    for (const g of [0, 200, 500, 1000, 1500, 2000, 3000, 5000, 10000, 20000]) {
      const pv: ProjectValues = { ...v, 연면적: fv(Math.max(1, g), "㎡") };
      const pst = await nationalCompliance([c3b], pv, []);
      const pct = cityCompliance([c3b], pv, region, pst);
      const it = finalItems({ scope: "state", items: pst, notes: [] }, { scope: "city", items: pct, notes: [] }).find(i => i.check_id === "3B");
      const pc = it?.status === "NOT_APPLICABLE" ? 0 : it?.threshold ? Math.round((it.threshold.value / input.siteArea) * 10000) / 100 : landscapePercent;
      if (!tiers.length || tiers[tiers.length - 1].percent !== pc) tiers.push({ gfa: g, percent: pc });
    }
  }
  if (l3b && l3b.status !== "NOT_APPLICABLE" && !l3b.threshold) notes.push("조례 조경 비율을 읽지 못했습니다 — 조경 면적은 검토자 확인이 필요합니다.");

  // 정북 일조: ordinance wording first, else 시행령 제86조①.
  const art86 = chunk("건축법시행령#86");
  const ord = region ? findOrdinance(region, "daylight") : null;
  const rule = (ord ? daylightRule(ord.text) : null) || (art86 ? daylightRule(art86.text) : null);
  const northApplies = isResidentialForDaylight(input.zone);
  const north = { applies: northApplies && !!rule, near: rule?.low ?? 1.5, ratio: rule?.ratio ?? 0.5, threshold: 10, reason: northApplies ? undefined : `${input.zone}은 정북 일조 제한 대상이 아님(시행령 제86조①)` };

  // 공동주택 채광 일조(제86조③1): 다세대는 채광창 벽면에서 인접 대지경계선까지 1m 이상(조례 거리)이면 제외.
  const light3 = art86?.text.split("\n").find(l => /다세대주택은\s*제1호를\s*적용하지\s*않는다/.test(l));
  if (art86 && light3) citations.push({ label: "「건축법 시행령」 제86조제3항", quote: light3.trim().slice(0, 220), verified: true, sourceUrl: art86.sourceUrl });
  const lightFactor = /근린상업|준주거/.test(input.zone) ? 4 : 2;

  // 주차: 주택건설기준 등에 관한 규정 제27조①1.
  const pc = parkingClass(region);
  const art27 = chunk("주택건설기준등에관한규정#27");
  const q27 = art27?.text.split("\n").find(l => /세대당 주차대수가 1대/.test(l));
  if (art27 && q27) citations.push({ label: "「주택건설기준 등에 관한 규정」 제27조", quote: q27.trim().slice(0, 220), verified: true, sourceUrl: art27.sourceUrl });
  const retail = parkingRuleFor("제2종 근린생활시설");

  citations.push({ label: "「건축법 시행령」 별표 1(다세대주택: 주택으로 쓰는 층수 4개 층 이하, 바닥면적 합계 660㎡ 이하)", verified: false });
  citations.push({ label: "「건축법 시행령」 별표 2(대지의 공지 기준) — 조례로 정한 거리 확인 필요", verified: false });
  citations.push({ label: retail.label ? `「주차장법 시행령」 별표 1 — ${retail.label} 시설면적 ${retail.per ?? 200}㎡당 1대(원문 대조 필요)` : "「주차장법 시행령」 별표 1", verified: false });

  // 지구단위계획·고도지구 (대지 조회 결과가 있을 때).
  let maxHeight: number | undefined, maxFloors: number | undefined;
  const plan = input.site?.plan;
  if (plan?.bcr) { bcr = Math.min(bcr, plan.bcr); notes.push(`지구단위계획 건폐율 ${plan.bcr}%를 적용했습니다.`); }
  if (plan) { const pf = planFar(plan); if (pf.value) { far = Math.min(far, pf.value); notes.push(`지구단위계획 ${pf.label} ${pf.value}%를 적용했습니다.`); } }
  if (plan?.height?.maxM) maxHeight = plan.height.maxM;
  if (plan?.height?.maxFloors) maxFloors = plan.height.maxFloors;
  for (const z of input.site?.zones || []) { const h = z.height ?? heightFromName(z.name); if (h) maxHeight = Math.min(maxHeight ?? Infinity, h); }
  if (maxHeight) notes.push(`최고 높이 ${maxHeight}m(지구단위계획·고도지구)를 적용했습니다.`);

  return {
    bcr, far, north,
    light: { applies: input.use === "다세대주택", factor: lightFactor, minGap: 1 },
    setback: { road: 1.0, adjacent: 1.0 },
    landscape: { percent: Math.round(landscapePercent * 100) / 100, minSite: 200, ...(tiers.length > 1 ? { tiers } : {}) },
    housing: { maxFloors: 4, maxArea: 660 },
    parking: { per: pc.per, perLarge: pc.perLarge, minPerUnit: 1, minPerSmallUnit: 0.7, regionClass: pc.label, retailPer: retail.per ?? 200 },
    maxHeight, maxFloors,
    citations, notes: [...notes, "대지 안의 공지는 도로 쪽·인접 대지 쪽 모두 1m로 두었습니다(별표 2 범위·조례 확인 필요). 1m 이상이면 다세대주택은 채광 일조(제86조③1) 적용에서 제외됩니다."],
  };
}
