// 생성 → 검증 → 수정 루프.
// 생성한 IFC를 사람이 올린 Revit 파일과 똑같이 다룬다: web-ifc로 읽고(readIfc), 형상으로 다시 재고(analyze),
// 도면·BIM 검토와 같은 규칙(reviewBim)으로 판정한다. 부적합 항목은 설계 변수로 되돌려 고친 뒤 다시 검증한다.
import * as WebIFC from "web-ifc";
import { analyze } from "../bim/analyze.ts";
import { readIfc } from "../bim/ifc-read.ts";
import { reviewBim } from "../bim/rules.ts";
import type { BimReviewResult } from "../bim/types.ts";
import { useMatrix } from "../land/rules.ts";
import { resolveRegion } from "../corpus.ts";
import type { CheckStatus } from "../review/types.ts";
import { aiConcepts, defaultConcepts, parseBrief } from "./brief.ts";
import { buildIfc, defaultTuning, solveMassing } from "./design.ts";
import { legalEnvelope } from "./envelope.ts";
import type { Concept, DesignBrief, GenerateResult, LegalEnvelope, SchemeResult, SchemeRound, Tuning } from "./types.ts";

let apiPromise: Promise<WebIFC.IfcAPI> | null = null;
function ifcApi(): Promise<WebIFC.IfcAPI> {
  if (!apiPromise) apiPromise = (async () => {
    const api = new WebIFC.IfcAPI();
    await api.Init();
    api.SetLogLevel(WebIFC.LogLevel.LOG_LEVEL_OFF);
    return api;
  })();
  return apiPromise;
}

/** IFC 텍스트 → 측정값 → 법규 판정 (사용자 업로드와 같은 경로). */
export async function verifyIfc(ifc: string, file: string, region?: string): Promise<{ review: BimReviewResult; facts: ReturnType<typeof analyze>["facts"] }> {
  const api = await ifcApi();
  const model = readIfc(api, new TextEncoder().encode(ifc));
  const { facts } = analyze(model, { file });
  const review = await reviewBim({ facts, region });
  return { review, facts };
}

/** 부적합 규칙 → 설계 변수 조정. 바꾼 것이 없으면 빈 배열(더 고칠 수 없음). */
export function repair(fails: string[], t: Tuning, env: LegalEnvelope): string[] {
  const did: string[] = [];
  for (const id of fails) {
    switch (id) {
      case "2A": t.depthScale *= 0.93; did.push("건폐율 초과 → 건물 깊이 7% 축소"); break;
      case "2B": t.farScale *= 0.95; did.push("용적률 초과 → 층 면적 한도 5% 축소"); break;
      case "B-NORTH": case "4A": t.northMargin += 0.35; did.push("정북 일조 이격 부족 → 북측 셋백 0.35m 추가"); break;
      case "3B": t.sideMin += 0.5; did.push("조경 부족 → 측면 이격을 넓혀 조경 확보"); break;
      case "3C": if (!t.pilotis && env.useKind === "housing") { t.pilotis = true; did.push("주차 부족 → 1층 필로티 주차로 전환"); } else { t.floorCap = Math.max(1, (t.floorCap ?? 30) - 1); t.unitCap = t.unitCap !== undefined ? Math.max(1, t.unitCap - 1) : undefined; did.push("주차 부족 → 규모 축소"); } break;
      case "B-EGRESS-COUNT": case "B-EGRESS-DIST": if (t.stairs === 1) { t.stairs = 2; did.push(id === "B-EGRESS-COUNT" ? "직통계단 2개소 필요 → 계단실 추가" : "보행거리 초과 → 계단실 추가"); } else { t.depthScale *= 0.9; did.push("보행거리 초과 → 깊이 축소"); } break;
      case "B-CORRIDOR": t.corridor += 0.3; did.push("복도 너비 부족 → 복도 0.3m 확대"); break;
      case "B-DAYLIGHT-WINDOW": t.windowFactor *= 1.3; did.push("채광창 부족 → 창 면적 30% 확대"); break;
      case "B-GUARD": t.railing += 0.1; did.push("난간 높이 부족 → 0.1m 상향"); break;
      case "B-DOOR": t.mainDoor = 1.8; did.push("주출입구 폭 부족 → 1.8m"); break;
      case "B-PARKING-STALL": t.stall = [2.6, 5.2]; did.push("주차구획 크기 부족 → 확장형 치수 2.6×5.2m"); break;
      default: break;
    }
  }
  return did;
}

const STATUS0 = (): Record<CheckStatus, number> => ({ PASS: 0, FAIL: 0, UNCLEAR: 0, NOT_APPLICABLE: 0 });

async function runScheme(brief: DesignBrief, env: LegalEnvelope, concept: Concept, idx: number, maxRounds: number): Promise<SchemeResult | null> {
  const t = defaultTuning(concept);
  const rounds: SchemeRound[] = [];
  let last: { review: BimReviewResult; facts: Awaited<ReturnType<typeof verifyIfc>>["facts"]; ifc: string; massing: ReturnType<typeof solveMassing> } | null = null;
  const fileName = `buildlex-${concept.key}.ifc`;
  for (let round = 1; round <= maxRounds; round++) {
    const massing = solveMassing(env, concept, t, brief);
    if (!massing.floors.length) { rounds.push({ round, fails: [], changes: massing.log.slice(-2) }); break; }
    const ifc = buildIfc(env, massing, concept, t, brief, 1000 + idx * 97 + round);
    const { review, facts } = await verifyIfc(ifc, fileName, env.region?.key);
    last = { review, facts, ifc, massing };
    // 토지이용(Z-USE)은 형상으로 고칠 수 없다 — 따로 안내.
    const fails = review.rules.filter(r => r.status === "FAIL" && r.check_id !== "Z-USE").map(r => r.check_id);
    if (!fails.length) { rounds.push({ round, fails: [], changes: [] }); break; }
    const changes = round < maxRounds ? repair(fails, t, env) : [];
    rounds.push({ round, fails, changes });
    if (!changes.length) break;
  }
  if (!last) return null;
  const { review, facts, ifc, massing } = last;
  const status = STATUS0();
  for (const r of review.rules) status[r.status]++;
  const b = facts.building;
  const site = env.site.area;
  const units = facts.kr["세대수"] as number | undefined;
  const fails = review.rules.filter(r => r.status === "FAIL").map(r => ({ id: r.check_id, title: r.title }));
  const metrics = {
    footprint: b.footprint, gfa: b.grossFloorArea, farArea: b.farFloorArea,
    bcr: Math.round((b.footprint / site) * 1000) / 10, far: Math.round((b.farFloorArea / site) * 1000) / 10,
    height: b.height, floors: b.storeysAbove, units: typeof units === "number" ? units : 0,
    parking: facts.parking.length, landscape: b.landscapeArea ?? 0,
  };
  const passed = fails.length === 0;
  // 점수: 적합이 우선, 그다음 용적률 활용, 조경·주차 여유
  const score = (passed ? 1000 : 0) - fails.length * 100 + metrics.far + Math.min(20, (metrics.landscape / site) * 100) + (metrics.parking >= massing.parking.required ? 5 : 0);
  return { concept, massing, tuning: t, rounds, review, metrics, status, fails, passed, ifc, fileName, score: Math.round(score * 10) / 10 };
}

export type GenerateInput = { text: string; ai?: boolean; maxRounds?: number; concepts?: number };

export async function generateDesigns(input: GenerateInput): Promise<GenerateResult> {
  const t0 = Date.now();
  const text = (input.text || "").trim();
  if (text.length < 4) throw new Error("어떤 건물을 원하는지 한두 문장으로 적어 주세요. 예: 강남구 2종일반주거 대지 330㎡에 5층 다세대 8세대, 1층 필로티 주차");
  const brief = await parseBrief(text, { ai: input.ai });
  const env = legalEnvelope(brief);
  const concepts = [...defaultConcepts(brief, env), ...(input.ai === false ? [] : await aiConcepts(brief, env))].slice(0, input.concepts ?? 5);
  const schemes: SchemeResult[] = [];
  for (let i = 0; i < concepts.length; i++) {
    const s = await runScheme(brief, env, concepts[i], i, input.maxRounds ?? 5);
    if (s) schemes.push(s);
  }
  schemes.sort((a, b) => b.score - a.score);

  // 용도 자체가 용도지역에서 안 되면 — 형상으로는 못 피한다. 허용 용도를 제안.
  let useAdvice: string[] | undefined;
  const zu = schemes[0]?.review.rules.find(r => r.check_id === "Z-USE");
  if (zu && zu.status === "FAIL") {
    try {
      const um = await useMatrix(env.zone, { region: resolveRegion(env.region?.key) });
      useAdvice = um.rows.filter(r => r.verdict === "허용").map(r => r.name).slice(0, 12);
    } catch { useAdvice = []; }
  }
  return { brief, envelope: env, schemes, useAdvice, ms: Date.now() - t0 };
}
