// 문장 → 설계 조건(DesignBrief).
// Gemini 키가 있으면 AI가 읽고, 없거나 실패하면 규칙으로 읽는다. 두 결과 모두 같은 검증을 거친다:
// AI가 지어낸 숫자는 범위를 벗어나면 버리고, 법규 한도는 언제나 코퍼스 조문에서 다시 계산한다.
import { listRegions } from "../corpus.ts";
import { generateJSON, hasLLM } from "../llm.ts";
import { normZone, ZONE_RE } from "../review/utils/read-text.ts";
import type { Concept, DesignBrief, LegalEnvelope } from "./types.ts";

const PYEONG = 3.305785;
const numOf = (s: string) => Number(s.replace(/,/g, ""));

/** "2종일반주거", "2종 주거", "일반상업" 같은 줄임말까지 정식 용도지역명으로. */
export function readZone(text: string): string | undefined {
  const full = text.match(ZONE_RE);
  if (full) return normZone(full[1]);
  const t = text.replace(/\s+/g, "");
  let m = t.match(/제?([123])종(전용|일반)?주거/);
  if (m) return `제${m[1]}종${m[2] || "일반"}주거지역`;
  if (/준주거/.test(t)) return "준주거지역";
  m = t.match(/(중심|일반|근린|유통)상업/);
  if (m) return `${m[1]}상업지역`;
  m = t.match(/(전용|일반|준)공업/);
  if (m) return `${m[1]}공업지역`;
  m = t.match(/(보전|생산|자연)녹지/);
  if (m) return `${m[1]}녹지지역`;
  m = t.match(/(보전|생산|계획)관리/);
  if (m) return `${m[1]}관리지역`;
  return undefined;
}

/** 본문에 나온 시·군·구 중 가장 구체적인 것. "강남구"만 써도 서울특별시 강남구로. */
export function readLocation(text: string): string | undefined {
  const t = text.replace(/\s+/g, "");
  const hits = listRegions().filter(r => r.city && (t.includes(r.city) || t.includes(r.label.replace(/\s+/g, ""))));
  if (!hits.length) {
    const m = text.match(/([가-힣]{1,6}(?:특별시|광역시|특별자치시|도))?\s*([가-힣]{1,6}(?:시|군|구))/);
    return m ? m[0].trim() : undefined;
  }
  // 광역시 본청 이름(예: "서울특별시")보다 구 이름이 함께 맞는 쪽을 고른다.
  const best = hits.sort((a, b) => Number(t.includes(b.province.replace(/\s/g, ""))) - Number(t.includes(a.province.replace(/\s/g, ""))) || b.city.length - a.city.length)[0];
  return best.label;
}

export function readUse(text: string): string {
  const t = text.replace(/\s+/g, "");
  if (/오피스텔/.test(t)) return "업무시설(오피스텔)";
  if (/아파트/.test(t)) return "공동주택(아파트)";
  if (/연립/.test(t)) return "공동주택(연립주택)";
  if (/다세대|빌라/.test(t)) return "공동주택(다세대주택)";
  if (/다가구/.test(t)) return "단독주택(다가구주택)";
  if (/단독주택|전원주택|주택한채|우리집/.test(t)) return "단독주택";
  if (/사옥|오피스|업무시설|사무실빌딩/.test(t)) return "업무시설(사무소)";
  if (/근린|근생|상가|카페|음식점|사무소|의원|학원/.test(t)) return "제2종 근린생활시설(사무소)";
  if (/세대|가구|주택|원룸|투룸|임대/.test(t)) return "공동주택(다세대주택)";
  return "공동주택(다세대주택)";
}

const WISHES: [RegExp, string][] = [
  [/필로티/, "필로티"], [/옥상\s*(정원|녹화|텃밭)/, "옥상정원"], [/테라스|계단식|셋백/, "테라스"], [/남향/, "남향"],
  [/조경|녹지|정원|숲/, "조경 여유"], [/주차/, "주차"], [/타워|슬림|높게/, "타워"], [/최대|최대한|꽉|넓게/, "최대 연면적"],
];

export function parseBriefRules(text: string): DesignBrief {
  const notes: string[] = [];
  const b: DesignBrief = { text, use: readUse(text), wishes: [], source: "rules", notes };
  b.location = readLocation(text);
  b.zone = readZone(text);
  const dims = text.match(/(\d+(?:\.\d+)?)\s*(?:m|미터)?\s*[x×X*]\s*(\d+(?:\.\d+)?)\s*(?:m|미터)?/);
  if (dims) { b.siteWidth = Number(dims[1]); b.siteDepth = Number(dims[2]); }
  const area = text.match(/(?:대지|땅|부지|필지)[^\d\n]{0,10}?([\d,]+(?:\.\d+)?)\s*(㎡|m2|m²|제곱미터|평)/) || text.match(/([\d,]+(?:\.\d+)?)\s*(㎡|m2|m²|제곱미터|평)\s*(?:규모의?\s*)?(?:대지|땅|부지|필지)/) || text.match(/([\d,]+(?:\.\d+)?)\s*(평|㎡|m2|m²|제곱미터)/);
  if (area) b.siteArea = Math.round(numOf(area[1]) * (area[2] === "평" ? PYEONG : 1) * 100) / 100;
  if (!b.siteArea && b.siteWidth && b.siteDepth) b.siteArea = Math.round(b.siteWidth * b.siteDepth * 100) / 100;
  // "1층 필로티", "1층은 주차"는 층수가 아니다 — 가장 큰 'N층'(지상 N층)을 층수로.
  const floors = [...text.matchAll(/(?:지상\s*)?(\d{1,2})\s*층(?!\s*(?:은|에|만|을|필로티|주차|상가|근생))/g)].map(m => Number(m[1])).filter(n => n >= 1 && n <= 40);
  if (floors.length) b.floors = Math.max(...floors);
  const units = text.match(/(\d{1,3})\s*(?:세대|가구|호실|호)/);
  if (units) b.units = Number(units[1]);
  const road = text.match(/(\d+(?:\.\d+)?)\s*(?:m|미터)\s*(?:폭\s*)?도로/) || text.match(/도로\s*(?:폭|너비)?\s*(\d+(?:\.\d+)?)\s*(?:m|미터)/);
  if (road) b.roadWidth = Number(road[1]);
  for (const [re, w] of WISHES) if (re.test(text)) b.wishes.push(w);
  return clean(b);
}

/** 범위를 벗어난 값은 버린다(AI가 단위를 잘못 읽은 경우 포함). */
function clean(b: DesignBrief): DesignBrief {
  const ok = (x: number | undefined, lo: number, hi: number) => (x !== undefined && Number.isFinite(x) && x >= lo && x <= hi ? x : undefined);
  b.siteArea = ok(b.siteArea, 60, 50000);
  b.siteWidth = ok(b.siteWidth, 6, 300);
  b.siteDepth = ok(b.siteDepth, 6, 300);
  b.floors = ok(b.floors, 1, 30);
  b.units = ok(b.units, 1, 300);
  b.roadWidth = ok(b.roadWidth, 2, 60);
  if (b.zone && !ZONE_RE.test(b.zone)) b.zone = readZone(b.zone);
  return b;
}

type AiBrief = Partial<Pick<DesignBrief, "location" | "zone" | "siteArea" | "siteWidth" | "siteDepth" | "use" | "floors" | "units" | "roadWidth" | "wishes">>;

const BRIEF_PROMPT = (text: string) => `너는 한국 건축 기획 보조다. 아래 요청 문장에서 설계 조건만 JSON으로 뽑아라. 문장에 없는 값은 넣지 마라(추측 금지).
필드: location(시·군·구, 예 "서울특별시 강남구"), zone(정식 용도지역명, 예 "제2종일반주거지역"), siteArea(㎡, 평이면 ㎡로 환산), siteWidth/siteDepth(m, 도로 쪽 가로 × 안쪽 세로),
use(「건축법 시행령」 별표 1 용도명, 예 "공동주택(다세대주택)", "제2종 근린생활시설(사무소)", "업무시설(사무소)"), floors(지상 층수), units(세대수), roadWidth(m), wishes(원하는 특징 짧은 단어 배열: 필로티, 옥상정원, 테라스, 남향, 조경 여유, 타워, 최대 연면적 등).
요청: """${text.slice(0, 1500)}"""`;

export async function parseBrief(text: string, opts: { ai?: boolean } = {}): Promise<DesignBrief> {
  const rules = parseBriefRules(text);
  if (opts.ai === false || !hasLLM() || process.env.MOCK_LLM === "1") return rules;
  try {
    const ai = await generateJSON<AiBrief>(BRIEF_PROMPT(text), { timeoutMs: 9000, maxTokens: 800 });
    const merged: DesignBrief = clean({
      ...rules,
      location: typeof ai.location === "string" && ai.location ? ai.location : rules.location,
      zone: typeof ai.zone === "string" ? readZone(ai.zone) ?? rules.zone : rules.zone,
      siteArea: typeof ai.siteArea === "number" ? ai.siteArea : rules.siteArea,
      siteWidth: typeof ai.siteWidth === "number" ? ai.siteWidth : rules.siteWidth,
      siteDepth: typeof ai.siteDepth === "number" ? ai.siteDepth : rules.siteDepth,
      use: typeof ai.use === "string" && ai.use ? ai.use : rules.use,
      floors: typeof ai.floors === "number" ? ai.floors : rules.floors,
      units: typeof ai.units === "number" ? ai.units : rules.units,
      roadWidth: typeof ai.roadWidth === "number" ? ai.roadWidth : rules.roadWidth,
      wishes: [...new Set([...(Array.isArray(ai.wishes) ? ai.wishes.filter(w => typeof w === "string").slice(0, 8) : []), ...rules.wishes])],
      source: "ai",
    });
    return merged;
  } catch (e) {
    rules.notes.push(`AI로 문장을 읽지 못해 규칙으로 읽었습니다(${e instanceof Error ? e.message.slice(0, 60) : "오류"}).`);
    return rules;
  }
}

// ───────────────────────────── 설계 개념 ─────────────────────────────

/** 기본 3안: 같은 법규 한도 안에서 서로 다른 우선순위. */
export function defaultConcepts(b: DesignBrief, env: LegalEnvelope): Concept[] {
  const housing = env.useKind === "housing";
  const smallSite = env.site.area < 700;
  const pil = housing && (smallSite || b.wishes.includes("필로티"));
  const cap = b.floors;
  return [
    { key: "slab", name: "남향 판상형", idea: "대지 폭을 가득 쓰는 남향 판상 매스. 정북 사선 안에서 연면적을 최대로 확보합니다.", lengthRatio: 1, maxDepth: 15, pilotis: pil, terraces: false, maxFloors: cap, greenBoost: 1.05, source: "default" },
    { key: "terrace", name: housing ? "필로티 + 계단식 테라스" : "계단식 테라스형", idea: housing ? "1층을 필로티 주차로 비우고, 정북 일조 사선을 따라 위층을 계단식으로 물려 각 층에 옥외 테라스를 만듭니다." : "깊은 바닥판으로 저층부 면적을 확보하고, 위층을 물려 옥외 테라스를 만듭니다.", lengthRatio: 0.92, maxDepth: 18, pilotis: housing, terraces: true, maxFloors: cap, greenBoost: 1.1, source: "default" },
    { key: "tower", name: "슬림 타워 · 조경 최대", idea: "바닥판을 줄여 높이 올리고, 남은 대지를 조경·공지로 크게 남기는 개방형 배치입니다.", lengthRatio: 0.62, maxDepth: 13, pilotis: pil, terraces: true, maxFloors: cap, greenBoost: 1.6, source: "default" },
  ];
}

type AiConcept = { name?: string; idea?: string; lengthRatio?: number; maxDepth?: number; pilotis?: boolean; terraces?: boolean; greenBoost?: number };

/** AI가 요청 문장의 분위기에 맞춘 개념을 1~2개 더 제안한다. 숫자는 범위로 잘라 쓰고, 법규 판정은 엔진이 한다. */
export async function aiConcepts(b: DesignBrief, env: LegalEnvelope): Promise<Concept[]> {
  if (!hasLLM() || process.env.MOCK_LLM === "1") return [];
  const prompt = `너는 창의적인 건축가다. 아래 조건에서 기본안(남향 판상형, 필로티+계단식 테라스, 슬림 타워)과 다른 설계 개념을 2개 제안하라.
법규 한도는 프로그램이 자동으로 지키므로, 너는 매스 전략만 정한다. JSON {"concepts":[{name(12자 이내), idea(한 문장), lengthRatio(0.4~1, 대지 폭 대비 건물 길이), maxDepth(8~20 m), pilotis(bool), terraces(bool), greenBoost(1~2, 조경 여유)}]}
조건: ${env.region?.label || "지역 미상"}, ${env.zone}, 대지 ${env.site.width}×${env.site.depth}m(${env.site.area}㎡), 용도 ${env.use}, 건폐율 ${env.bcr.value}%, 용적률 ${env.far.value}%, 정북 일조 ${env.north ? "적용" : "미적용"}.
요청 원문: """${b.text.slice(0, 600)}"""`;
  try {
    const r = await generateJSON<{ concepts?: AiConcept[] }>(prompt, { timeoutMs: 9000, maxTokens: 900, temperature: 0.7 });
    const clamp = (x: unknown, lo: number, hi: number, d: number) => (typeof x === "number" && Number.isFinite(x) ? Math.min(hi, Math.max(lo, x)) : d);
    return (r.concepts || []).slice(0, 2).filter(c => c && typeof c.name === "string").map((c, i) => ({
      key: `ai${i + 1}`, name: c.name!.slice(0, 16), idea: String(c.idea || "").slice(0, 160),
      lengthRatio: clamp(c.lengthRatio, 0.4, 1, 0.8), maxDepth: clamp(c.maxDepth, 8, 20, 13),
      pilotis: env.useKind === "housing" ? !!c.pilotis : false, terraces: c.terraces !== false, maxFloors: b.floors,
      greenBoost: clamp(c.greenBoost, 1, 2, 1.2), source: "ai" as const,
    }));
  } catch { return []; }
}
