// 시공 점검계획 — BIM 모델에서 생성하는 골조 공사 검측 계획과 판정.
//
// PJ#2 피드백 "시공단계 검토도 법규 검토와 같이 기준이 있어야 한다 · 설계 시 법규와 시방서 준수사항도
// 참조해 근거를 채우라"에 대한 답. 법규 검토와 같은 구조로 만든다:
//   모델에서 잰 값(층·타설 물량·슬래브 두께·동바리 높이·단부·개구부·굴착 깊이)
//   + 공사 조건(골조 착공일·층당 일수·설계기준강도·시멘트·거푸집 형식)
//   → 층별 타설마다 지켜야 할 기준값을 KCS 표준시방서(lib/bim/kcs.ts)와 산업안전보건기준에 관한 규칙·
//     건설기술 진흥법 시행령(법령 코퍼스 원문)에서 읽어 생성
//   → 현장 기록(타설일 기온·타설 온도·운반 시간·강우·해체 강도·압축강도)을 넣으면 적합·부적합 판정.
// 연구 배경: BIM 기반 검측 체크리스트 자동 생성(아주대 학위논문), 모바일 BIM 감리(KJCEM 2020),
// BIM 추락 위험 자동 검토(Zhang·Teizer·Eastman 2013/2015), 국토부 건설기준 디지털화(KDS·KCS 온톨로지).
import { loadNational } from "../corpus.ts";
import { cite, fmt, str } from "../review/skills/common.ts";
import type { Citation, ProjectValues } from "../review/types.ts";
import type { Chunk } from "../types.ts";
import { CEMENT_LABEL, coldCureDays, kcsCite, KCS_VALUES as K, sideFormAgeDays, wetCureDays, type Cement, type KcsKey } from "./kcs.ts";
import type { BimFacts, BimIssue, FallLevelFact, PourFact, Vec3 } from "./types.ts";

export type Verdict = "적합" | "부적합" | "확인 필요" | "입력 전" | "대상" | "해당 없음";
export type Regime = "표준" | "한중" | "서중";

export type PlanInput = {
  /** 골조 착공일(첫 타설일) YYYY-MM-DD */
  start?: string;
  /** 층당 골조 일수 */
  cycle?: number;
  /** 설계기준압축강도 fck (MPa) */
  fck?: number;
  /** 호칭강도 fcn = fck + 기온보정 (MPa); 없으면 fck */
  fcn?: number;
  cement?: Cement;
  /** 갱폼·ACS 등 작업발판 일체형 거푸집 */
  gangForm?: boolean;
  /** 내구성이 중요한 구조물(측면 해체 10 MPa) */
  durable?: boolean;
};

/** 현장 기록 — 타설 하나. 넣은 값만 판정한다. */
export type PourRecord = {
  /** 타설일 일평균기온(예보·실측, ℃) */
  mean?: number;
  /** 타설 후 24시간 일최저기온(℃) */
  min24?: number;
  /** 타설 후 24시간 일최고기온(℃) */
  max24?: number;
  /** 타설 시 콘크리트 온도(℃) */
  place?: number;
  /** 비비기~타설 종료(분) */
  mix?: number;
  rain?: "없음" | "보호·승인" | "조치 없음";
  /** 측면 거푸집 해체 시 현장양생공시체 압축강도(MPa) */
  side?: number;
  /** 슬래브·보 밑면 거푸집 해체 시 압축강도(MPa) */
  bottom?: number;
  /** 타설층 포함 3개 층 동바리 존치 */
  shores?: boolean;
  /** 압축강도 1회 시험값들(공시체 3개 평균, MPa) */
  tests?: number[];
};

export type PlanRecords = { pours?: Record<string, PourRecord>; guard?: { top?: number; toe?: number } };

export type PlanCheck = {
  id: string;
  title: string;
  verdict: Verdict;
  criterion: string;
  measured: string;
  citations: Citation[];
  notes?: string[];
};

export type PourPlan = {
  key: string;
  label: string;
  storey: string;
  date?: string;
  volume: PourFact;
  regime?: Regime;
  /** 압축강도 시험 횟수(1일 1회 타설 가정) */
  tests: number;
  /** 측면·밑면 거푸집 해체 강도(MPa) */
  side: number;
  bottom?: number;
  /** 이 타설을 할 때 동바리를 남겨야 하는 층 */
  shoresKeep: string[];
  /** 이 층 동바리를 가장 빨리 해체할 수 있는 때(다음 3번째 타설 직전) */
  shoreUntil?: string;
  checks: PlanCheck[];
};

export type PlanResult = {
  pours: PourPlan[];
  site: PlanCheck[];
  fall: { checks: PlanCheck[]; issues: BimIssue[]; edge: number; openings: number; openingArea: number; dig: number };
  counts: Record<Verdict, number>;
  totals: { volume: number; tests: number; specimens: number };
  sources: Citation[];
  md: string;
};

const chunk = (id: string): Chunk | undefined => loadNational().byId.get(id);
const lines = (t: string) => t.split("\n").map(l => l.trim()).filter(Boolean);
/** Line of an article matching re, cited verbatim. */
function law(id: string, re: RegExp): { cite: Citation; m: RegExpMatchArray } | null {
  const c = chunk(id);
  if (!c) return null;
  for (const l of lines(c.text)) { const m = l.match(re); if (m) return { cite: cite(c, l), m }; }
  return null;
}
const k = (...keys: KcsKey[]) => keys.map(kcsCite);
const r1 = (x: number) => Math.round(x * 10) / 10;

function addDays(date: string, n: number): string | undefined {
  const d = new Date(`${date}T00:00:00Z`);
  if (Number.isNaN(d.getTime())) return undefined;
  d.setUTCDate(d.getUTCDate() + Math.round(n));
  return d.toISOString().slice(0, 10);
}

/** 적용 조건(일평균·24시간 최저·최고기온)으로 한중·서중·표준을 가른다. 아무 값도 없으면 undefined. */
export function regimeOf(r: PourRecord): Regime | undefined {
  if (r.mean === undefined && r.min24 === undefined && r.max24 === undefined) return undefined;
  if ((r.mean !== undefined && r.mean <= K.coldMeanC) || (r.min24 !== undefined && r.min24 <= K.coldMin24C)) return "한중";
  if ((r.mean !== undefined && r.mean > K.hotMeanC) || (r.max24 !== undefined && r.max24 > K.hotMax24C)) return "서중";
  return "표준";
}

/** KCS 14 20 10 표 3.5-3 ② — 1회 시험값 하한. */
export const singleMin = (fcn: number) => (fcn <= K.strengthSplit ? fcn - K.strengthMinus : fcn * K.strengthRatio);

const isRC = (v: ProjectValues) => { const s = str(v, "구조"); return !s || /콘크리트|RC|라멘|벽식/i.test(s) || !/철골|목구조|조적|steel/i.test(s); };

export function planConstruction(f: BimFacts, v: ProjectValues, input: PlanInput = {}, rec: PlanRecords = {}): PlanResult {
  const fck = input.fck && input.fck > 0 ? input.fck : 24;
  const fcn = input.fcn && input.fcn > 0 ? input.fcn : fck;
  const cement: Cement = input.cement ?? "보통";
  const cycle = input.cycle && input.cycle > 0 ? input.cycle : 7;
  const cf = f.construction;
  const pourFacts = (cf?.pours ?? []).filter(p => p.total >= 0.1);
  const shored = pourFacts.filter(p => p.shoreHeight !== undefined);
  const multi = shored.length >= 2;
  const bottomReq = multi ? Math.max(fck, K.bottomMinMPa) : Math.max(r1(fck * K.bottomSingleRatio), K.bottomMinMPa);
  const sideReq = input.durable ? K.sideDurableMPa : K.sideMPa;
  const rc = isRC(v);

  // ── 층별 타설 ──
  const pours: PourPlan[] = pourFacts.map((p, i) => {
    const r = rec.pours?.[p.key] ?? {};
    const date = input.start ? addDays(input.start, i * cycle) : undefined;
    const label = p.key === "기초" ? "기초" : `${p.storey} 슬래브`;
    const tests = Math.max(1, Math.ceil(p.total / K.testEveryM3));
    const sIdx = shored.indexOf(p);
    const keep = sIdx >= 0 ? shored.slice(Math.max(0, sIdx - (K.shoreFloors - 1)), sIdx + 1).map(x => x.storey) : [];
    const until = sIdx >= 0 ? shored[sIdx + K.shoreFloors] : undefined;
    const untilIdx = until ? pourFacts.indexOf(until) : -1;
    const regime = regimeOf(r);
    const checks: PlanCheck[] = [];
    const id = (s: string) => `P-${p.key}-${s}`;

    // 1. 기상 조건
    checks.push({
      id: id("WEATHER"), title: "타설일 기상 조건",
      verdict: regime ? (regime === "표준" ? "적합" : "대상") : "입력 전",
      criterion: `일평균 ${K.coldMeanC}℃ 이하 또는 24시간 최저 ${K.coldMin24C}℃ 이하 → 한중 콘크리트 · 일평균 ${K.hotMeanC}℃ 초과 또는 24시간 최고 ${K.hotMax24C}℃ 초과 → 서중 콘크리트`,
      measured: regime ? `${[r.mean !== undefined ? `일평균 ${fmt(r.mean)}℃` : "", r.min24 !== undefined ? `최저 ${fmt(r.min24)}℃` : "", r.max24 !== undefined ? `최고 ${fmt(r.max24)}℃` : ""].filter(Boolean).join(", ")} → ${regime === "표준" ? "일반 콘크리트" : `${regime} 콘크리트`}` : `타설일 기온 예보를 넣으세요${date ? ` (예정 ${date})` : ""}`,
      citations: k("coldScope", "hotScope", "weatherPlan"),
      notes: regime === "한중" ? [`초기양생: ${K.coldCureMPa} MPa(보통 노출)까지 콘크리트 온도 ${K.coldCureC}℃ 이상, 그 뒤 ${K.coldAfterDays}일간 ${K.coldMin24C}℃ 이상 — ${CEMENT_LABEL[cement]} 기준 5℃ 양생 ${coldCureDays(5, cement)}일 · 10℃ 양생 ${coldCureDays(10, cement)}일`]
        : regime === "서중" ? ["서중 콘크리트 시공계획서(재료·배합·운반·양생)를 책임기술자 승인 후 시행"] : undefined,
    });

    // 2. 타설 온도
    const thin = p.slabThickness !== undefined && p.slabThickness * 1000 <= K.coldThinMm;
    if (regime === "한중") {
      const lo = thin ? K.coldThinPlaceLo : K.coldPlaceLo;
      checks.push({
        id: id("PLACE"), title: "타설 온도(한중)", verdict: r.place === undefined ? "입력 전" : r.place >= lo && r.place <= K.coldPlaceHi ? "적합" : "부적합",
        criterion: `${lo}~${K.coldPlaceHi}℃${thin ? ` (슬래브 두께 ${fmt(Math.round(p.slabThickness! * 1000))}mm ≤ ${K.coldThinMm}mm → 최저 ${K.coldThinPlaceLo}℃)` : ""}`,
        measured: r.place === undefined ? "타설 온도를 넣으세요" : `${fmt(r.place)}℃`, citations: k("coldPlace"),
      });
    } else if (regime === "서중") {
      checks.push({
        id: id("PLACE"), title: "타설 온도(서중)", verdict: r.place === undefined ? "입력 전" : r.place <= K.hotPlaceHi ? "적합" : "부적합",
        criterion: `${K.hotPlaceHi}℃ 이하`, measured: r.place === undefined ? "타설 온도를 넣으세요" : `${fmt(r.place)}℃`, citations: k("hotPlace"),
      });
    }

    // 3. 비비기~타설 시간
    const hot = regime === "서중" || (r.mean !== undefined && r.mean >= K.mixSplitC);
    const lim = hot ? K.mixHotMin : r.mean === undefined && regime === undefined ? undefined : K.mixMin;
    checks.push({
      id: id("MIX"), title: "비비기~타설 종료 시간",
      verdict: r.mix === undefined ? "입력 전" : r.mix <= K.mixHotMin ? "적합" : r.mix > K.mixMin ? "부적합" : lim === undefined ? "확인 필요" : r.mix <= lim ? "적합" : "부적합",
      criterion: regime === "서중" ? `${K.hotMixMin}분(1.5시간) 이내` : `외기 ${K.mixSplitC}℃ 이상 ${K.mixHotMin}분 · 미만 ${K.mixMin}분 이내${lim !== undefined ? ` → 이 타설 ${lim}분` : ""}`,
      measured: r.mix === undefined ? "운반 기록(송장 출발~타설 종료)을 넣으세요" : `${fmt(r.mix)}분${lim === undefined && r.mix > K.mixHotMin ? " — 기온을 넣어야 판정" : ""}`,
      citations: k(regime === "서중" ? "hotTime" : "mixTime"),
      notes: ["지연제 등 특별 조치 시 책임기술자 승인으로 시간 변경 가능(같은 조항 단서)", "외기온도 대신 타설일 일평균기온으로 판단합니다."],
    });

    // 4. 강우·강설
    checks.push({
      id: id("RAIN"), title: "강우·강설 시 타설",
      verdict: r.rain === undefined ? "입력 전" : r.rain === "조치 없음" ? "부적합" : "적합",
      criterion: "원칙적으로 타설 금지 · 수분 유입 방지 조치 + 책임기술자 승인 시 가능",
      measured: r.rain === undefined ? "타설 중 강우·강설 여부를 넣으세요" : r.rain === "없음" ? "강우·강설 없음" : r.rain === "보호·승인" ? "보호 조치·승인 후 타설" : "조치 없이 타설",
      citations: k("rain"),
    });

    // 5. 거푸집 해체 — 측면
    const age = r.mean !== undefined ? sideFormAgeDays(r.mean, cement) : undefined;
    checks.push({
      id: id("SIDE"), title: "측면 거푸집 해체(벽·기둥·보 옆)",
      verdict: r.side === undefined ? "입력 전" : r.side >= sideReq ? "적합" : "부적합",
      criterion: `현장양생공시체 압축강도 ${sideReq} MPa 이상${input.durable ? " (내구성 중요 구조물)" : ""}`,
      measured: r.side === undefined ? "해체 직전 현장양생공시체 강도를 넣으세요" : `${fmt(r.side)} MPa`,
      citations: k("formSide", "formTable", ...(age ? (["formAge"] as const) : [])),
      notes: age ? [`평균기온 ${fmt(r.mean!)}℃(10℃ 이상)이면 ${CEMENT_LABEL[cement]} 재령 ${age}일 경과 후 시험 없이 해체 가능`] : undefined,
    });

    // 6. 거푸집 해체 — 밑면
    if (p.slab > 0 && p.key !== "기초") {
      checks.push({
        id: id("BOTTOM"), title: "슬래브·보 밑면 거푸집 해체",
        verdict: r.bottom === undefined ? "입력 전" : r.bottom >= bottomReq ? "적합" : "부적합",
        criterion: multi ? `다층구조: 설계기준압축강도 ${fmt(fck)} MPa 이상(최소 ${K.bottomMinMPa} MPa)` : `단층구조: 설계기준압축강도의 2/3(${fmt(r1(fck * K.bottomSingleRatio))} MPa) 이상이면서 ${K.bottomMinMPa} MPa 이상`,
        measured: r.bottom === undefined ? "해체 직전 현장양생공시체 강도를 넣으세요" : `${fmt(r.bottom)} MPa`,
        citations: k("formBottom", "formTable", "formHold"),
        notes: multi ? ["필러 동바리 구조는 구조계산으로 기간 단축 가능(최소 14 MPa) — 같은 표"] : undefined,
      });
    }

    // 7. 동바리 존치(다층)
    if (multi && sIdx >= 1) {
      checks.push({
        id: id("SHORE"), title: "동바리 존치(타설층 포함 3개 층)",
        verdict: r.shores === undefined ? "입력 전" : r.shores ? "적합" : "부적합",
        criterion: `${keep.join(" · ")} 동바리를 남기거나 재설치`,
        measured: r.shores === undefined ? "타설 시 동바리 존치 여부를 넣으세요" : r.shores ? "존치 확인" : "존치하지 않음",
        citations: k("shores"),
      });
    }

    // 8. 압축강도 — 횟수와 1회 값
    const t = r.tests ?? [];
    const lo1 = singleMin(fcn);
    const bad = t.filter(x => x < lo1);
    checks.push({
      id: id("STRENGTH"), title: "압축강도 시험(받아들이기)",
      verdict: !t.length ? "입력 전" : bad.length ? "부적합" : t.length < tests ? "부적합" : "적합",
      criterion: `${fmt(p.total)}㎥ → ${tests}회 이상(1일 1회, ${K.testEveryM3}㎥마다 1회) · 1회 시험값 ${fmt(r1(lo1))} MPa 이상(호칭강도 ${fmt(fcn)} MPa ${fcn <= K.strengthSplit ? `− ${K.strengthMinus}` : "× 90%"})`,
      measured: !t.length ? `공시체 ${tests * 3}개(3개 × ${tests}회)를 채취해 결과를 넣으세요` : `${t.length}회: ${t.map(fmt).join(", ")} MPa${bad.length ? ` — 하한 미달 ${bad.length}회` : ""}${t.length < tests ? ` — 횟수 부족(${tests}회 필요)` : ""}`,
      citations: k("strength"),
    });

    // 양생 계획(판정 없음)
    const wet = r.mean !== undefined && regime !== "한중" ? wetCureDays(r.mean, cement) : undefined;
    if (wet) checks.push({ id: id("CURE"), title: "습윤 양생 기간", verdict: "대상", criterion: `${CEMENT_LABEL[cement]}, 일평균 ${fmt(r.mean!)}℃ → ${wet}일 이상`, measured: date ? `${addDays(date, wet)}까지` : "타설일부터", citations: k("wetCure") });

    return {
      key: p.key, label, storey: p.storey, date, volume: p, regime, tests,
      side: sideReq, bottom: p.slab > 0 && p.key !== "기초" ? bottomReq : undefined,
      shoresKeep: keep, shoreUntil: until ? `${until.storey} 슬래브 타설 전${untilIdx >= 0 && input.start ? `(${addDays(input.start, untilIdx * cycle)})` : ""}, 강도 확인 후` : sIdx >= 0 ? "상부 타설 끝난 뒤 강도 확인 후" : undefined,
      checks,
    };
  });

  // 연속 3회 평균(타설 순서로 이어서)
  const seq = pours.flatMap(p => (rec.pours?.[p.key]?.tests ?? []).map(x => ({ x, p: p.label })));
  const avgFail: string[] = [];
  for (let i = 2; i < seq.length; i++) { const a = (seq[i].x + seq[i - 1].x + seq[i - 2].x) / 3; if (a < fcn) avgFail.push(`${seq[i - 2].p === seq[i].p ? seq[i].p : `${seq[i - 2].p}~${seq[i].p}`} 평균 ${fmt(r1(a))} MPa`); }

  // ── 가설구조물·동바리 (모델에서 대상 판정) ──
  const site: PlanCheck[] = [];
  const art = "건설기술진흥법시행령#101의2";
  const sc = law(art, /^1\.\s*높이가\s*(\d+)미터\s*이상인\s*비계/);
  const fw = law(art, /^2\.\s*작업발판\s*일체형\s*거푸집\s*또는\s*높이가\s*(\d+)미터\s*이상인\s*거푸집/);
  const ex = law(art, /^3\.\s*터널의\s*지보공[^\n]*?높이가\s*(\d+)미터\s*이상인\s*흙막이/);
  const head = law(art, /^①/);
  const H = f.building.height, dig = cf?.dig ?? 0;
  const tall = pourFacts.filter(p => p.shoreHeight !== undefined && fw && p.shoreHeight >= Number(fw.m[1]));
  const temp: string[] = [];
  if (sc && H >= Number(sc.m[1])) temp.push(`외부 비계(건물 높이 ${fmt(r1(H))}m ≥ ${sc.m[1]}m)`);
  if (fw && input.gangForm) temp.push("작업발판 일체형 거푸집(갱폼·ACS)");
  if (fw && tall.length) temp.push(`높이 ${fw.m[1]}m 이상 거푸집·동바리(${tall.map(p => `${p.storey} ${fmt(p.shoreHeight!)}m`).join(", ")})`);
  if (ex && dig >= Number(ex.m[1])) temp.push(`흙막이 지보공(굴착 ${fmt(r1(dig))}m ≥ ${ex.m[1]}m)`);
  site.push({
    id: "S-TEMP", title: "가설구조물 구조안전 확인(관계전문가)",
    verdict: temp.length ? "대상" : "해당 없음",
    criterion: "시공 전 관계전문가(기술사)가 서명한 구조계산서와 시공상세도면을 공사감독자·건설사업관리기술인에게 제출",
    measured: temp.length ? temp.join(" · ") : `비계 높이 ${fmt(r1(H))}m, 최고 동바리 ${fmt(Math.max(0, ...pourFacts.map(p => p.shoreHeight ?? 0)))}m, 굴착 ${fmt(r1(dig))}m — 대상 아님`,
    citations: [head?.cite, sc?.cite, fw?.cite, ex?.cite].filter((x): x is Citation => !!x),
  });
  const ps = law("산업안전보건기준에관한규칙#332의2", /높이가\s*(\d+(?:\.\d+)?)미터를\s*초과하는\s*경우에는\s*높이\s*(\d+)미터\s*이내마다\s*수평연결재/);
  if (ps) {
    const over = pourFacts.filter(p => p.shoreHeight !== undefined && p.shoreHeight > Number(ps.m[1]));
    site.push({
      id: "S-PIPE", title: "파이프 서포트 수평연결재",
      verdict: over.length ? "대상" : shored.length ? "해당 없음" : "해당 없음",
      criterion: `동바리 높이 ${ps.m[1]}m 초과 시 ${ps.m[2]}m 이내마다 2방향 수평연결재`,
      measured: over.length ? over.map(p => `${p.storey} ${fmt(p.shoreHeight!)}m`).join(", ") : `층별 동바리 높이 최대 ${fmt(Math.max(0, ...pourFacts.map(p => p.shoreHeight ?? 0)))}m`,
      citations: [ps.cite],
    });
  }
  const pour = law("산업안전보건기준에관한규칙#334", /^4\.\s*설계도서상의\s*콘크리트\s*양생기간/);
  const watch = law("산업안전보건기준에관한규칙#334", /^2\.\s*작업\s*중에는\s*감시자/);
  if (pourFacts.length) site.push({
    id: "S-POUR", title: "콘크리트 타설작업 안전", verdict: "대상",
    criterion: "타설 전 거푸집·동바리 변형·침하 점검, 타설 중 감시자 배치, 편심 없이 분산 타설, 설계도서 양생기간 준수 후 해체",
    measured: `${pourFacts.length}회 타설 전체`, citations: [watch?.cite, pour?.cite].filter((x): x is Citation => !!x),
  });
  if (avgFail.length || seq.length >= 3) site.push({
    id: "S-AVG3", title: "압축강도 연속 3회 평균",
    verdict: avgFail.length ? "부적합" : "적합",
    criterion: `연속 3회 시험값 평균 ≥ 호칭강도 ${fmt(fcn)} MPa`,
    measured: avgFail.length ? avgFail.join(" · ") : `${seq.length}회 모두 적합`, citations: k("strength"),
  });
  if (!rc) site.push({ id: "S-RC", title: "구조 형식", verdict: "확인 필요", criterion: "현장타설 콘크리트 골조에 적용", measured: `구조: ${str(v, "구조")} — 슬래브·기초 타설에만 적용하세요`, citations: [] });

  // ── 추락 방호 ──
  const fall = fallPlan(f, rec.guard ?? {});

  const all = [...pours.flatMap(p => p.checks), ...site, ...fall.checks];
  const counts = { "적합": 0, "부적합": 0, "확인 필요": 0, "입력 전": 0, "대상": 0, "해당 없음": 0 } as Record<Verdict, number>;
  for (const c of all) counts[c.verdict]++;
  const seen = new Map<string, Citation>();
  for (const c of all) for (const x of c.citations) if (!seen.has(x.label)) seen.set(x.label, x);
  const volume = pours.reduce((a, p) => a + p.volume.total, 0);
  const tests = pours.reduce((a, p) => a + p.tests, 0);
  const result: PlanResult = { pours, site, fall, counts, totals: { volume: Math.round(volume * 10) / 10, tests, specimens: tests * 3 }, sources: [...seen.values()], md: "" };
  result.md = planMarkdown(result, { fck, fcn, cement, cycle, start: input.start });
  return result;
}

// ───────────────────────────── 추락 방호 ─────────────────────────────

function fallPlan(f: BimFacts, g: { top?: number; toe?: number }): PlanResult["fall"] {
  const minDrop = law("산업안전보건기준에관한규칙#44", /추락할\s*위험이\s*있는\s*높이\s*(\d+)미터\s*이상의\s*장소/);
  const open = law("산업안전보건기준에관한규칙#43", /^①/);
  const net = law("산업안전보건기준에관한규칙#42", /^②/);
  const top = law("산업안전보건기준에관한규칙#13", /상부\s*난간대는[^\n]*?(\d+)센티미터\s*이상/);
  const toe = law("산업안전보건기준에관한규칙#13", /발끝막이판은[^\n]*?(\d+)센티미터\s*이상/);
  const h = minDrop ? Number(minDrop.m[1]) : 2;
  const cf = f.construction;
  const issues: BimIssue[] = [];
  let n = 0, edge = 0, openings = 0, openingArea = 0;
  const rnd = (x: number) => Math.round(x * 10) / 10;
  if (cf?.levels.length) {
    const last = cf.levels.at(-1);
    for (const L of cf.levels) {
      const roof = L === last && cf.levels.length > 1;
      if (L.edgeDrop >= h) {
        edge += L.edgeLength;
        issues.push({ id: `C-FALL-${++n}`, rule_id: "C-FALL", status: "UNCLEAR", severity: L.edgeDrop >= 10 ? "critical" : "major", title: `${L.storey} ${roof ? "옥상" : "슬래브"} 단부`, detail: `바닥 높이 ${fmt(rnd(L.edgeDrop))}m, 단부 ${fmt(Math.round(L.edgeLength))}m — ${roof ? "옥상 난간 설치 전" : "골조 공사 중"} 안전난간 또는 추락방호망`, refs: [], at: edgePoint(L), storey: L.storey, measured: `${fmt(Math.round(L.edgeLength))}m` });
      }
      for (const o of L.openings.filter(o => o.drop >= h)) {
        openings++; openingArea += o.area;
        const label = o.kind === "승강로" ? "승강로 개구부" : o.kind === "계단" ? "계단실 개구부" : "바닥 개구부";
        issues.push({ id: `C-FALL-${++n}`, rule_id: "C-FALL", status: "UNCLEAR", severity: o.kind === "승강로" || o.drop >= 6 ? "critical" : "major", title: `${L.storey} ${label}`, detail: `${fmt(o.width)}×${fmt(o.length)}m, 아래로 ${fmt(rnd(o.drop))}m — 덮개(고정) 또는 안전난간, 개구부 표시`, refs: o.ref ? [o.ref] : [], at: [o.center[0], o.center[1], L.z], storey: L.storey, measured: `${fmt(o.area)}㎡` });
      }
    }
    if (cf.dig >= h && f.building.storeysBelow > 0) issues.unshift({ id: "C-FALL-0", rule_id: "C-FALL", status: "UNCLEAR", severity: "critical", title: "굴착 단부(흙막이 상부)", detail: `굴착 ${fmt(cf.dig)}m, 둘레 약 ${fmt(Math.round(f.building.perimeter))}m — 안전난간·추락방호망`, refs: cf.digRef ? [cf.digRef] : [], at: [...edgePoint(cf.levels[0]).slice(0, 2), f.building.groundZ] as Vec3, storey: cf.levels[0].storey });
  }
  const checks: PlanCheck[] = [{
    id: "F-PROTECT", title: "단부·개구부 추락 방호",
    verdict: issues.length ? "대상" : cf ? "해당 없음" : "확인 필요",
    criterion: `높이 ${h}m 이상 단부·개구부에 안전난간·울타리·수직형 추락방망 또는 덮개, 개구부 표시 · 곤란하면 추락방호망`,
    measured: !cf ? "모델에서 슬래브 형상을 읽지 못했습니다(다시 불러오기)" : issues.length ? `안전난간 약 ${fmt(Math.round(edge))}m · 개구부 ${openings}곳(덮개 ${fmt(Math.round(openingArea * 10) / 10)}㎡)${cf.dig >= h && f.building.storeysBelow > 0 ? ` · 굴착 단부 ${fmt(cf.dig)}m` : ""}` : `높이 ${h}m 이상 단부가 없습니다`,
    citations: [minDrop?.cite, open?.cite, net?.cite].filter((x): x is Citation => !!x),
  }];
  if (issues.length && top) {
    const tmin = Number(top.m[1]), emin = toe ? Number(toe.m[1]) : 10;
    const bad = (g.top !== undefined && g.top < tmin) || (g.toe !== undefined && g.toe < emin);
    checks.push({
      id: "F-GUARD", title: "안전난간 구조",
      verdict: g.top === undefined && g.toe === undefined ? "입력 전" : bad ? "부적합" : g.top !== undefined && g.toe !== undefined ? "적합" : "확인 필요",
      criterion: `상부 난간대 ${tmin}cm 이상(120cm 이하면 중간 난간대를 중간에, 초과면 2단 이상·간격 60cm 이하) · 발끝막이판 ${emin}cm 이상 · 100kg 하중`,
      measured: g.top === undefined && g.toe === undefined ? "설치한 난간의 높이를 넣으세요" : `상부 ${g.top !== undefined ? `${fmt(g.top)}cm` : "?"} · 발끝막이판 ${g.toe !== undefined ? `${fmt(g.toe)}cm` : "?"}`,
      citations: [top.cite, ...(toe ? [toe.cite] : [])],
    });
  }
  return { checks, issues, edge: Math.round(edge), openings, openingArea: Math.round(openingArea * 10) / 10, dig: cf?.dig ?? 0 };
}

function edgePoint(L: FallLevelFact): Vec3 {
  let best = -1, at: Vec3 = [0, 0, L.z];
  for (let i = 0; i + 3 < L.edges.length; i += 4) {
    const [x0, y0, x1, y1] = L.edges.slice(i, i + 4);
    const len = Math.hypot(x1 - x0, y1 - y0);
    if (len > best) { best = len; at = [(x0 + x1) / 2, (y0 + y1) / 2, L.z]; }
  }
  return at;
}

// ───────────────────────────── Markdown (보완요구서·질문 탭 맥락) ─────────────────────────────

function planMarkdown(r: PlanResult, o: { fck: number; fcn: number; cement: Cement; cycle: number; start?: string }): string {
  const all = [...r.pours.flatMap(p => p.checks.map(c => ({ c, where: p.label }))), ...r.site.map(c => ({ c, where: "" })), ...r.fall.checks.map(c => ({ c, where: "" }))];
  const flagged = all.filter(x => x.c.verdict === "부적합" || x.c.verdict === "확인 필요");
  const out = [
    "## 시공 점검계획 (KCS 표준시방서 · 산업안전보건기준)",
    "",
    `- 조건: fck ${fmt(o.fck)} MPa · 호칭강도 ${fmt(o.fcn)} MPa · ${CEMENT_LABEL[o.cement]}${o.start ? ` · 골조 착공 ${o.start}, 층당 ${o.cycle}일` : ""}`,
    `- 모델 물량: 타설 ${r.pours.length}회 · 콘크리트 ${fmt(r.totals.volume)}㎥ · 압축강도 시험 ${r.totals.tests}회(공시체 ${r.totals.specimens}개) · 안전난간 약 ${fmt(r.fall.edge)}m · 개구부 ${r.fall.openings}곳`,
    `- 판정: 부적합 ${r.counts["부적합"]} · 확인 필요 ${r.counts["확인 필요"]} · 적합 ${r.counts["적합"]} · 입력 전 ${r.counts["입력 전"]}`,
    "",
  ];
  if (flagged.length) {
    out.push("### 보완 요청");
    for (const { c, where } of flagged) out.push(`- [${c.verdict}] ${where ? `${where} — ` : ""}${c.title}: ${c.measured} (기준: ${c.criterion}; 근거: ${[...new Set(c.citations.map(x => x.label))].join(", ") || "-"})`);
    out.push("", "| 항목 | 대상 | 판정 | 기준 | 현황 |", "|---|---|---|---|---|");
    for (const { c, where } of flagged) out.push(`| ${c.id} | ${where ? `${where} — ` : ""}${c.title} | ${c.verdict} | ${c.criterion.replace(/\|/g, "/")} | ${c.measured.replace(/\|/g, "/")} |`);
    out.push("");
  }
  out.push("### 층별 타설 계획", "", "| 타설 | 예정일 | 콘크리트(㎥) | 시험 | 밑면 해체 | 동바리 존치 |", "|---|---|---|---|---|---|");
  for (const p of r.pours) out.push(`| ${p.label} | ${p.date ?? "-"} | ${fmt(p.volume.total)} | ${p.tests}회 | ${p.bottom !== undefined ? `${fmt(p.bottom)} MPa` : "-"} | ${p.shoresKeep.length > 1 ? p.shoresKeep.join("·") : "-"} |`);
  return out.join("\n");
}

