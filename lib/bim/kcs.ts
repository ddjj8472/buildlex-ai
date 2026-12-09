// KCS 표준시방서 조항 — 시공 점검계획(lib/bim/construction-plan.ts)의 근거.
//
// KCS 본문은 법령 코퍼스(data/index)에 없어서, 국가건설기준센터(KCSC) 뷰어의 현행본에서 필요한 조항만
// 원문 그대로 옮겨 두었다(2026-12-09 대조). 표는 셀 값을 그대로 옮기고 행·열 머리글만 줄여 적었다(table: true). 개정되면 version과 text를
// 함께 바꾼다. 수치는 이 문구에서만 읽고 코드에 따로 적지 않는다(아래 KCS_VALUES는 문구와 같은지 테스트로 확인).
import type { Citation } from "../review/types.ts";

export type KcsCode = "KCS 14 20 10" | "KCS 14 20 12" | "KCS 14 20 40" | "KCS 14 20 41";

export const KCS_DOCS: Record<KcsCode, { name: string; version: string; notice: string }> = {
  "KCS 14 20 10": { name: "일반콘크리트", version: "2024-12-30", notice: "국토교통부고시 제2024-879호" },
  "KCS 14 20 12": { name: "거푸집 및 동바리", version: "2024-12-30", notice: "국토교통부고시 제2024-879호" },
  "KCS 14 20 40": { name: "한중 콘크리트", version: "2024-12-30", notice: "국토교통부고시 제2024-879호" },
  "KCS 14 20 41": { name: "서중 콘크리트", version: "2025-12-24", notice: "" },
};

export type KcsClause = { code: KcsCode; clause: string; title: string; text: string; table?: boolean };

const C = (code: KcsCode, clause: string, title: string, text: string, table = false): KcsClause => ({ code, clause, title, text, table });

export const KCS = {
  // ── KCS 14 20 12 거푸집 및 동바리 ──
  formHold: C("KCS 14 20 12", "3.3.1(1)", "거푸집 및 동바리의 해체", "거푸집 및 동바리는 콘크리트가 자중 및 시공 중에 가해지는 하중을 지지할 수 있는 강도를 가질 때까지 해체할 수 없다."),
  formSide: C("KCS 14 20 12", "3.3.1(3)", "거푸집 및 동바리의 해체", "기초, 보의 측면, 기둥, 벽의 거푸집널의 해체는 시험에 의해 표 3.3-1의 값을 만족할 때 시행한다. 특히, 내구성이 중요한 구조물에서는 콘크리트의 압축강도가 10 MPa 이상일 때 거푸집널을 해체할 수 있다. 이때 콘크리트의 압축강도는 한국콘크리트학회 제규격 KCI-CT 118에 따라 양생한 현장양생공시체를 사용하여야 한다. 거푸집널 존치기간 중 평균기온이 10 ℃ 이상인 경우는 콘크리트 재령이 표 3.3-2의 재령이상 경과하면 압축강도시험을 하지 않고도 해체할 수 있다."),
  formBottom: C("KCS 14 20 12", "3.3.1(4)", "거푸집 및 동바리의 해체", "슬래브 및 보의 밑면, 아치 내면의 거푸집은 콘크리트의 압축강도가 표 3.3-1을 만족할 때 해체할 수 있다. 이때 콘크리트의 압축강도는 한국콘크리트학회 제규격 KCI-CT 118에 따라 양생한 현장양생공시체를 사용하여야 한다."),
  formTable: C("KCS 14 20 12", "표 3.3-1", "콘크리트의 압축강도를 시험할 경우 거푸집널의 해체 시기", "측면: 5 MPa 이상 · 슬래브 및 보의 밑면, 아치 내면 — 단층구조: 설계기준압축강도의 2/3배 이상 또한, 최소강도 14MPa 이상 / 다층구조: 설계기준 압축강도 이상 (필러 동바리 구조를 이용할 경우는 구조계산에 의해 기간을 단축할 수 있음. 단, 이 경우라도 최소강도는 14 MPa 이상으로 함)", true),
  formAge: C("KCS 14 20 12", "표 3.3-2", "콘크리트의 압축강도를 시험하지 않을 경우 거푸집널의 해체 시기(기초, 보, 기둥 및 벽의 측면)", "20 ℃ 이상: 조강포틀랜드 2일 · 보통포틀랜드(고로슬래그 1종·포틀랜드포졸란 1종·플라이애시 1종) 4일 · 고로슬래그 2종(포틀랜드포졸란 2종·플라이애시 2종) 5일 / 20 ℃ 미만 10 ℃ 이상: 3일 · 6일 · 8일", true),
  shores: C("KCS 14 20 12", "3.3.2(2)", "거푸집 및 동바리를 해체한 직후의 재하", "…연속하여 시공하는 다층 구조의 경우 타설층을 포함하여 최소 3개 층에 걸쳐 동바리를 존치하거나 적절하게 재설치 한다."),
  formInspect: C("KCS 14 20 12", "표 3.4-1", "거푸집 및 동바리의 품질 검사", "재료(조립 전) · 동바리 배치(조립 후) · 조임재의 위치·수량(타설 전) · 거푸집의 형상 치수·위치(타설 전 및 타설 도중) · 거푸집과 최외측 철근의 거리(철근 피복 허용오차)", true),

  // ── KCS 14 20 10 일반콘크리트 ──
  mixTime: C("KCS 14 20 10", "3.2(3)", "운반", "콘크리트는 신속하게 운반하여 즉시 타설하고, 충분히 다져야 한다. 비비기로부터 타설이 끝날 때까지의 시간은 원칙적으로 외기온도가 25 ℃ 이상일 때는 1.5시간, 25 ℃ 미만일 때에는 2시간을 넘어서는 안 된다. 다만, 양질의 지연제 등을 사용하여 응결을 지연시키는 등의 특별한 조치를 강구한 경우에는 콘크리트의 품질변동이 없는 범위 내에서 책임기술자의 승인을 받아 이 시간제한을 변경할 수 있다."),
  weatherPlan: C("KCS 14 20 10", "3.3.1(2)", "준비", "콘크리트 타설일의 기상상황을 사전에 확인하여 타설작업 가능 여부를 파악하고, 운반, 타설, 초기 양생 등의 과정에서의 강우, 강설에 대한 보호 대책과 관리방안을 수립하여 책임기술자의 승인을 받아야 한다."),
  rain: C("KCS 14 20 10", "3.3.2(12)", "타설", "강우, 강설로 인해 콘크리트의 강도, 내구성 등 콘크리트 품질에 유해한 영향을 미칠 것으로 예상되는 경우 원칙적으로 타설을 금지한다. 단, 수분의 유입을 방지할 수 있는 조치를 취하거나 …책임기술자의 승인을 받아 타설할 수 있다."),
  joint: C("KCS 14 20 10", "표 3.3-1", "허용 이어치기 시간간격의 표준", "외기온도 25 ℃ 초과: 2.0시간 · 25 ℃ 이하: 2.5시간", true),
  wetCure: C("KCS 14 20 10", "표 3.4-1", "습윤 양생 기간의 표준", "15 ℃ 이상: 보통포틀랜드 5일 · 고로슬래그 2종·플라이애시 2종 7일 · 조강포틀랜드 3일 / 10 ℃ 이상: 7일 · 9일 · 4일 / 5 ℃ 이상: 9일 · 12일 · 5일", true),
  strength: C("KCS 14 20 10", "표 3.5-3", "압축강도에 의한 콘크리트의 품질 검사", "시기 및 횟수: 1회/일, 구조물의 중요도와 공사의 규모에 따라 120㎥ 마다 1회, 또는 배합이 변경될 때마다 · 판정기준(호칭강도 35 MPa 이하): ①연속 3회 시험값의 평균이 호칭강도이상 ②1회 시험값이 (호칭강도-3.5MPa) 이상 · (호칭강도 35 MPa 초과): ①연속 3회 시험값의 평균이 호칭강도이상 ②1회 시험값이 호칭강도의 90% 이상 · 1회의 시험값은 공시체 3개의 압축강도 시험값의 평균값", true),
  air: C("KCS 14 20 10", "1.7.4(1)", "공기량", "공기량은 보통콘크리트의 경우 4.5%, 경량 콘크리트의 경우 5.5%, 포장콘크리트 4.5%, 고강도콘크리트 3.5% 이하로 하되, 그 허용오차는 ±1.5%로 한다."),

  // ── KCS 14 20 40 한중 콘크리트 ──
  coldScope: C("KCS 14 20 40", "1.1(2)", "적용범위", "타설일의 일평균기온이 4 ℃ 이하 또는 콘크리트 타설 완료 후 24시간 동안 일최저기온 0 ℃ 이하가 예상되는 조건이거나 그 이후라도 초기동해 위험이 있는 경우 한중 콘크리트로 시공하여야 한다."),
  coldPlace: C("KCS 14 20 40", "3.3(1)", "타설", "타설할 때의 콘크리트 온도는 구조물의 단면 치수, 기상 조건 등을 고려하여 (5 ~ 20) ℃의 범위에서 정하여야 한다. 기상 조건이 가혹한 경우나 단면 두께가 300mm 이하인 경우에는 타설 시 콘크리트의 최저온도를 10℃ 이상 확보하여야 한다."),
  coldCure: C("KCS 14 20 40", "3.4.1(4)", "초기양생", "한중 콘크리트는 표 3.4-1의 소요 압축강도가 얻어질 때까지 콘크리트의 온도를 5 ℃ 이상으로 유지하여야 하며, 또한 소요 압축강도에 도달한 후 2일간은 구조물의 어느 부분이라도 0 ℃ 이상이 되도록 유지하여야 한다."),
  coldStrength: C("KCS 14 20 40", "표 3.4-1", "한중콘크리트의 양생 종료 때의 소요 압축강도의 표준(MPa)", "(1) 계속해서 또는 자주 물로 포화되는 부분: 300 이하 15 · 300 초과 800 이하 12 · 800 초과 10 / (2) 보통의 노출상태에 있고 (1)에 속하지 않는 부분: 5 · 5 · 5", true),
  coldDays: C("KCS 14 20 40", "표 3.4-2", "소요의 압축강도를 얻는 양생일수의 표준(보통의 단면)", "(2) 보통의 노출상태에 있고 (1)에 속하지 않는 부분 — 5 ℃: 보통포틀랜드 시멘트 4일 · 조강포틀랜드, 보통포틀랜드+촉진제 3일 · 혼합시멘트 B종 5일 / 10 ℃: 3일 · 2일 · 4일", true),

  // ── KCS 14 20 41 서중 콘크리트 ──
  hotScope: C("KCS 14 20 41", "1.1(2)", "적용범위", "타설일의 일 평균기온이 25℃를 초과하거나, 콘크리트 타설 완료 후 24시간 이내에 일 최고기온이 30℃를 초과할 것이예상되는 경우 서중 콘크리트로 시공하여야 한다."),
  hotTime: C("KCS 14 20 41", "3.3(2)", "타설", "콘크리트는 비빈 후 즉시 타설하여야 하며, 비비기로부터 타설이 끝날 때까지의 시간이 1.5시간을 넘어서는 안된다. 다만, 슬럼프 유지 및 응결 지연 성능을 확보하여 콘크리트의 품질에 이상이 없도록 조치한 경우에는 책임기술자의 승인을 받아 1.5시간을 초과하여 타설할 수 있다."),
  hotPlace: C("KCS 14 20 41", "3.3(3)", "타설", "콘크리트를 타설할 때 콘크리트 온도는 35 ℃ 이하이어야 한다."),
} satisfies Record<string, KcsClause>;

export type KcsKey = keyof typeof KCS;

export const kcsUrl = (code: KcsCode) => `https://www.kcsc.re.kr/standardCode/viewer/${encodeURIComponent(code)}:${KCS_DOCS[code].version}`;
export const kcsLabel = (k: KcsClause) => `${k.code}(${KCS_DOCS[k.code].name}) ${k.clause}${k.table ? ` ${k.title}` : ""}`;

/** Citation for a KCS clause — verified: the text was compared with the KCSC viewer (see header). */
export function kcsCite(key: KcsKey): Citation {
  const k: KcsClause = KCS[key];
  return { id: `${k.code}#${k.clause}`, label: `${kcsLabel(k)} (${KCS_DOCS[k.code].version})`, quote: k.text, verified: true, sourceUrl: kcsUrl(k.code) };
}

/** Numbers the plan uses, each checked against its clause text in tests/construction-plan.test.ts. */
export const KCS_VALUES = {
  sideMPa: 5, sideDurableMPa: 10, bottomMinMPa: 14, bottomSingleRatio: 2 / 3,
  shoreFloors: 3,
  mixHotMin: 90, mixMin: 120, mixSplitC: 25,
  testEveryM3: 120,
  coldMeanC: 4, coldMin24C: 0, coldPlaceLo: 5, coldPlaceHi: 20, coldThinPlaceLo: 10, coldThinMm: 300, coldCureC: 5, coldCureMPa: 5, coldAfterDays: 2,
  hotMeanC: 25, hotMax24C: 30, hotPlaceHi: 35, hotMixMin: 90,
  strengthSplit: 35, strengthMinus: 3.5, strengthRatio: 0.9,
} as const;

export type Cement = "보통" | "혼합" | "조강";
export const CEMENT_LABEL: Record<Cement, string> = { 보통: "보통포틀랜드", 혼합: "고로슬래그·플라이애시 2종(혼합 B종)", 조강: "조강포틀랜드" };

/** KCS 14 20 10 표 3.4-1 습윤 양생 기간 (일평균기온 5 ℃ 미만은 한중 콘크리트로 다룬다). */
export function wetCureDays(mean: number, cement: Cement): number | undefined {
  const row = mean >= 15 ? [5, 7, 3] : mean >= 10 ? [7, 9, 4] : mean >= 5 ? [9, 12, 5] : undefined;
  return row ? row[cement === "보통" ? 0 : cement === "혼합" ? 1 : 2] : undefined;
}

/** KCS 14 20 40 표 3.4-2 (보통의 노출상태) — 5 ℃ 또는 10 ℃ 양생 시 소요 압축강도(5 MPa)까지 일수. */
export function coldCureDays(cureC: 5 | 10, cement: Cement): number {
  const row = cureC === 5 ? [4, 3, 5] : [3, 2, 4];
  return row[cement === "보통" ? 0 : cement === "조강" ? 1 : 2];
}

/** KCS 14 20 12 표 3.3-2 — 평균기온 10 ℃ 이상일 때 시험 없이 측면 거푸집을 해체할 수 있는 재령(일). */
export function sideFormAgeDays(mean: number, cement: Cement): number | undefined {
  const row = mean >= 20 ? [2, 4, 5] : mean >= 10 ? [3, 6, 8] : undefined;
  return row ? row[cement === "조강" ? 0 : cement === "보통" ? 1 : 2] : undefined;
}
