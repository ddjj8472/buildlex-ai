// 개략 사업성 — 대안끼리 같은 단가로 비교하기 위한 계산(감정·분양 가격이 아니다).
// 매출 = 주거(오피스텔) 전용면적 × 분양 단가 + 근생 전용면적 × 근생 단가
// 비용 = 토지비 + 공사비(지상 연면적 × 단가, 지하 × 단가 × 가산) + 설계·감리 + 기타(인허가·세금·분양) + 금융
// 단가는 모두 사용자가 바꿀 수 있는 가정값이고, 화면에 그대로 보여 준다.
import type { DesignVariant } from "./types.ts";

export type FeasibilityInput = {
  /** 주거·오피스텔 분양 단가, 만원/전용㎡. */
  salePerM2: number;
  /** 근린생활시설 분양 단가, 만원/전용㎡. */
  retailPerM2: number;
  /** 공사비, 만원/연면적㎡ (지상). */
  buildPerM2: number;
  /** 지하층 공사비 가산 배수. */
  basementFactor: number;
  /** 토지비 총액, 만원 (0이면 미입력). */
  land: number;
  /** 설계·감리비, 공사비의 %. */
  designPct: number;
  /** 기타(인허가·세금·분양 비용), 매출의 %. */
  otherPct: number;
  /** 금융비, (토지비 + 공사비)의 %. */
  financePct: number;
};

export const DEFAULT_FEASIBILITY: FeasibilityInput = { salePerM2: 1000, retailPerM2: 1300, buildPerM2: 280, basementFactor: 1.4, land: 0, designPct: 5, otherPct: 6, financePct: 5 };

export type Feasibility = {
  revenue: number; housingRevenue: number; retailRevenue: number;
  land: number; build: number; design: number; other: number; finance: number; cost: number;
  profit: number; margin: number; perUnitCost: number | null;
};

const r0 = (x: number) => Math.round(x);

export function feasibility(v: DesignVariant, p: FeasibilityInput = DEFAULT_FEASIBILITY): Feasibility {
  const m = v.metrics;
  const retailExclusive = v.floors.filter(f => f.use === "근린생활시설").flatMap(f => f.spaces).filter(s => s.use === "거실").reduce((a, s) => a + (s.exclusive || 0), 0);
  const housingRevenue = m.exclusiveTotal * p.salePerM2;
  const retailRevenue = retailExclusive * p.retailPerM2;
  const revenue = housingRevenue + retailRevenue;
  const basementArea = m.gfa - m.farArea;
  const build = m.farArea * p.buildPerM2 + Math.max(0, basementArea) * p.buildPerM2 * p.basementFactor;
  const design = build * (p.designPct / 100);
  const other = revenue * (p.otherPct / 100);
  const finance = (p.land + build) * (p.financePct / 100);
  const cost = p.land + build + design + other + finance;
  const profit = revenue - cost;
  return {
    revenue: r0(revenue), housingRevenue: r0(housingRevenue), retailRevenue: r0(retailRevenue),
    land: r0(p.land), build: r0(build), design: r0(design), other: r0(other), finance: r0(finance), cost: r0(cost),
    profit: r0(profit), margin: cost > 0 ? Math.round((profit / cost) * 1000) / 10 : 0,
    perUnitCost: m.units ? r0(cost / m.units) : null,
  };
}

/** 만원 → "12.3억" / "4,500만" */
export function won(manwon: number): string {
  const sign = manwon < 0 ? "−" : "";
  const x = Math.abs(manwon);
  if (x >= 10000) return `${sign}${(x / 10000).toFixed(x >= 100000 ? 0 : 1)}억`;
  return `${sign}${Math.round(x).toLocaleString("ko-KR")}만`;
}
