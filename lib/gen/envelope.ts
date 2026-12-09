// 설계 조건 → 법규 한도(LegalEnvelope). 모든 숫자는 코퍼스의 현행 조문에서 파싱한다
// (도면 검토 lib/review/skills와 같은 파서). 조례가 있으면 조례, 시행령 상한을 넘으면 시행령.
import { loadNational, resolveRegion } from "../corpus.ts";
import { useCategory } from "../bim/convention.ts";
import { cite } from "../review/skills/common.ts";
import { findOrdinance } from "../review/skills/local-ordinance.ts";
import { parkingRuleFor } from "../review/skills/parking-table.ts";
import { daylightRule, landscapeTiers, zoneLimit } from "../review/skills/parse.ts";
import type { DesignBrief, LegalEnvelope, UseKind } from "./types.ts";

const chunk = (id: string) => loadNational().byId.get(id);
const r2 = (x: number) => Math.round(x * 100) / 100;

export function useKindOf(use: string): UseKind {
  const u = useCategory(use);
  if (u.apartment || u.detached) return "housing";
  if (/근린|판매|상가/.test(use)) return "retail";
  return "office";
}

/** 「건축법 시행령」 별표 1 주택 정의에서 오는 층수·면적 상한(설계가 다른 용도로 넘어가지 않게). */
function typologyOf(use: string): LegalEnvelope["typology"] {
  const u = use.replace(/\s/g, "");
  if (/다세대/.test(u)) return { maxHousingFloors: 4, maxHousingArea: 660, label: "다세대주택: 주택으로 쓰는 층수 4개 층 이하, 1개 동 주택 바닥면적 합계 660㎡ 이하(「건축법 시행령」 별표 1 제2호라목, 1층 필로티 주차장은 층수에서 제외)" };
  if (/연립/.test(u)) return { maxHousingFloors: 4, label: "연립주택: 주택으로 쓰는 층수 4개 층 이하, 바닥면적 합계 660㎡ 초과(「건축법 시행령」 별표 1 제2호나목)" };
  if (/다가구/.test(u)) return { maxHousingFloors: 3, maxHousingArea: 660, maxUnits: 19, label: "다가구주택: 주택으로 쓰는 층수 3개 층 이하, 바닥면적 합계 660㎡ 이하, 19세대 이하(「건축법 시행령」 별표 1 제1호다목)" };
  if (/단독주택/.test(u)) return { maxUnits: 1, label: "단독주택: 1세대" };
  return undefined;
}

export function legalEnvelope(b: DesignBrief): LegalEnvelope {
  const notes: string[] = [];
  const region = resolveRegion(b.location);
  if (!region) notes.push(b.location ? `'${b.location}'에 해당하는 지자체 조례를 찾지 못해 국가 기준(시행령 상한)으로 설계했습니다.` : "지역이 없어 국가 기준(시행령 상한)으로 설계했습니다. 시·군·구를 알려 주면 조례 기준으로 다시 맞춥니다.");
  const zone = b.zone || "제2종일반주거지역";
  if (!b.zone) notes.push("용도지역이 없어 제2종일반주거지역으로 가정했습니다.");

  // 대지: 가로(남측 도로 쪽) × 세로. 면적만 있으면 세로가 조금 긴 1 : 1.25 장방형으로 가정.
  let width = b.siteWidth, depth = b.siteDepth, assumed = false;
  let area = b.siteArea;
  if (!area && width && depth) area = width * depth;
  if (!area) { area = 330; assumed = true; notes.push("대지면적이 없어 330㎡(약 100평)로 가정했습니다."); }
  if (!width || !depth) {
    if (width && !depth) depth = area / width;
    else if (depth && !width) width = area / depth;
    else { width = Math.sqrt(area / 1.25); depth = area / width; assumed = true; notes.push(`대지 형상이 없어 남측이 도로에 접한 ${r2(width)}m × ${r2(depth)}m 장방형으로 가정했습니다.`); }
  }
  width = r2(width!); depth = r2(depth!);
  area = r2(width * depth);

  // 건폐율·용적률: 시행령 제84조·제85조 → 도시·군계획조례(시행령 상한을 넘지 않게).
  const limit = (natId: string, kind: "bcr" | "far") => {
    const nat = chunk(natId);
    const n = nat ? zoneLimit(nat.text, zone) : null;
    const ord = region ? findOrdinance(region, kind) : null;
    const o = ord ? zoneLimit(ord.text, zone) : null;
    if (o && (!n || o.value <= n.value)) return { value: o.value, label: `${ord!.lawName} ${ord!.articleNo}`, citation: cite(ord!, o.line) };
    if (n && nat) return { value: n.value, label: `「국토의 계획 및 이용에 관한 법률 시행령」 ${nat.articleNo}`, citation: cite(nat, n.line) };
    return { value: kind === "bcr" ? 60 : 200, label: "기준을 찾지 못해 가정값", citation: undefined };
  };
  const bcr = limit("국토의계획및이용에관한법률시행령#84", "bcr");
  const far = limit("국토의계획및이용에관한법률시행령#85", "far");
  if (!bcr.citation || !far.citation) notes.push(`${zone}의 건폐율·용적률 행을 조문에서 찾지 못해 가정값을 썼습니다.`);

  // 정북 일조: 전용·일반주거지역.
  let north: LegalEnvelope["north"] = null;
  if (/(전용|일반)주거지역/.test(zone)) {
    const ord = region ? findOrdinance(region, "daylight") : null;
    const or = ord ? daylightRule(ord.text) : null;
    const art = chunk("건축법시행령#86");
    const nr = art ? daylightRule(art.text) : null;
    const rule = or || nr;
    if (rule) north = { low: rule.low, ratio: rule.ratio, citation: or && ord ? cite(ord, or.highLine) : art ? cite(art, rule.highLine) : undefined };
    else north = { low: 1.5, ratio: 0.5 };
  }

  // 조경: 건축조례(연면적 구간). 연면적은 아직 모르므로 용적률 한도까지 지은 경우의 구간으로 잡는다(보수적).
  let landscape: LegalEnvelope["landscape"] = { percent: 0, label: "대지면적 200㎡ 미만 — 조경 의무 없음" };
  if (area >= 200 && !/녹지지역/.test(zone)) {
    const ord = region ? findOrdinance(region, "landscape") : null;
    const gfa = area * far.value / 100;
    const tiers = ord ? landscapeTiers(ord.text) : [];
    const commercial = ord && /상업지역/.test(zone) ? ord.text.match(/상업지역[^.\n]*?대지면적의\s*(\d+)\s*퍼센트/) : null;
    const tier = tiers.find(t => gfa >= t.minGfa && gfa < t.maxGfa);
    if (commercial && ord) landscape = { percent: Number(commercial[1]), label: `${ord.lawName} ${ord.articleNo}(상업지역)`, citation: cite(ord, commercial[0]) };
    else if (tier && ord) landscape = { percent: tier.percent, label: `${ord.lawName} ${ord.articleNo}(연면적 ${tier.minGfa}㎡ 이상 구간)`, citation: cite(ord, tier.line) };
    else { landscape = { percent: 15, label: "조례 기준을 찾지 못해 대지면적의 15%로 설계(보수적)" }; notes.push("조경 기준 조례를 찾지 못해 15%로 잡았습니다."); }
  }

  const useKind = useKindOf(b.use);
  const parking = parkingRule(b.use, region?.province, region?.city);

  const typology = typologyOf(b.use);
  if (typology) notes.push(typology.label);
  const firstFloorHeight = useKind === "housing" ? 3.0 : 3.9;
  const floorHeight = useKind === "housing" ? 3.0 : 3.6;
  return {
    region: region ? { key: region.key, label: region.label } : undefined,
    zone, site: { width, depth, area, assumed }, use: b.use, useKind,
    bcr, far, north, landscape, parking, typology, floorHeight, firstFloorHeight, notes,
  };
}

/** 주차: 근생·업무 등은 「주차장법 시행령」 별표 1(시설면적당), 공동주택·다가구는 「주택건설기준 등에 관한 규정」 제27조①
 *  (전용면적 합계 ÷ 지역별 면적당 대수, 세대당 1대·전용 60㎡ 이하 0.7대 하한)을 조문 표에서 읽는다. */
export function parkingRule(use: string, province = "", city = ""): LegalEnvelope["parking"] {
  const pr = parkingRuleFor(use);
  if (pr.per) return { label: `${pr.label}: 시설면적 ${pr.per}㎡당 1대(「주차장법 시행령」 별표 1)`, per: pr.per };
  const art = chunk("주택건설기준등에관한규정#27");
  const text = art?.text || "";
  const unit = text.match(/세대당\s*주차대수가\s*([\d.]+)대\(세대당\s*전용면적이\s*60제곱미터\s*이하인\s*경우에는\s*([\d.]+)대\)/);
  const row = (label: string) => { const m = text.match(new RegExp(`${label}[^\\n]*?1/(\\d+)[^\\n]*?1/(\\d+)[^\\n]*?1/(\\d+)[^\\n]*?1/(\\d+)`)); return m ? m.slice(1, 5).map(Number) : null; };
  const small = row("85\\s*이하") || [75, 85, 95, 110], large = row("85\\s*초과") || [65, 70, 75, 85];
  // 열: 가 특별시 / 나 광역시·특별자치시·수도권 시 / 다 그 밖의 시 / 라 그 밖의 지역
  const p = province.replace(/\s/g, "");
  const col = /특별시$/.test(p) ? 0 : /광역시|특별자치시/.test(p) || (/경기도/.test(p) && /시$/.test(city)) ? 1 : /시$/.test(city) ? 2 : 3;
  const colName = ["특별시", "광역시·특별자치시·수도권 시", "그 밖의 시", "그 밖의 지역"][col];
  const perUnit = unit ? Number(unit[1]) : 1, perUnitSmall = unit ? Number(unit[2]) : 0.7;
  return {
    label: `${pr.label}: 전용면적 합계 ÷ ${small[col]}㎡(전용 85㎡ 이하, ${colName}), 세대당 ${perUnit}대(전용 60㎡ 이하 ${perUnitSmall}대) 이상 — 조례로 강화될 수 있음`,
    housing: { perUnit, perUnitSmall, areaSmall: small[col], areaLarge: large[col] },
    citation: art && unit ? cite(art, unit[0]) : undefined,
  };
}

/** 정북 일조: 높이 h(m) 지점이 정북 대지경계선에서 떨어져야 하는 거리. */
export function northSetback(env: LegalEnvelope, h: number): number {
  if (!env.north) return 0;
  return h <= 10 + 1e-9 ? env.north.low : h * env.north.ratio;
}
