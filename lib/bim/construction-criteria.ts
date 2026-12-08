// 시공 단계 점검 기준 — "기준을 지켰는가"를 적합·부적합으로 판정한다.
//
// PJ#2 피드백 "시공단계에 대한 검토도 법규 검토와 같이 뭔가 기준이 있어야 한다"에 대한 답이다.
// reviewConstruction()(lib/bim/construction.ts)은 그대로 두고, 그 결과(대상/비대상·기한·근거 조문)를
// 받아 점검 값(승인일, 관계전문가 확인일, 추락 방호 설치, 안전난간 치수, 콘크리트 시험값)을 기준값과 비교한다.
//
//  A 절차 의무   대상 항목마다 승인·제출일 < 착공일
//  B 시공 안전   가설구조물 확인일 ≤ 설치일, 추락 지점 방호 설치, 안전난간 치수(산업안전보건기준에 관한 규칙 제13조)
//  C 시공 품질   KCS 표준시방서 수치 기준(거푸집 해체 강도, 타설 시간, 강우, 한중·서중, 시험 빈도, 압축강도)
//
// 법령 수치는 construction.ts와 같은 방식으로 코퍼스 조문에서 읽고 그 줄을 인용한다. KCS 본문은 코퍼스에
// 없어서 비산먼지(DUST)처럼 2차 자료의 수치를 쓰고 "원문 대조 안 됨"으로 인용한다.
// 법이 정하지 않은 값(추락 위험 등급, 중간 난간대 위치 허용오차)은 "내부 기준"으로 표시한다.
// 값이 없으면 추측하지 않는다: 점검 값을 아직 넣지 않았으면 "입력 전", 판정에 필요한 다른 값이 없으면 "확인 필요".
import { loadNational } from "../corpus.ts";
import { cite, fmt } from "../review/skills/common.ts";
import type { Citation } from "../review/types.ts";
import type { Chunk } from "../types.ts";
import { thresholds, type ConstructionItem, type ConstructionResult } from "./construction.ts";
import type { BimFacts, BimIssue, FallLevelFact, OpeningFact } from "./types.ts";

// ───────────────────────────── types ─────────────────────────────

export type CriteriaVerdict = "적합" | "부적합" | "확인 필요" | "해당 없음" | "입력 전";
export type Confidence = "HIGH" | "MEDIUM" | "LOW";
export type CriteriaGroup = "A" | "B" | "C";

/** 결과 한 줄 — 설계 법규검토와 같은 필드(항목·대상 조건·기준값·측정값·판정·근거·신뢰도). */
export type CriteriaItem = {
  id: string;
  group: CriteriaGroup;
  title: string;
  /** 이 건물이 왜 대상인지 */
  applies: string;
  /** 기준값 */
  criterion: string;
  /** 측정·입력값 */
  measured: string;
  verdict: CriteriaVerdict;
  citations: Citation[];
  confidence: { legal: Confidence; reading: Confidence };
  /** 법이 정하지 않아 팀이 정한 기준 */
  internal?: boolean;
  notes?: string[];
  /** 원래 시공 단계 항목 id (A 그룹) */
  sourceId?: string;
};

export type FallGrade = "주의" | "위험" | "고위험";
export type FallPointKind = "단부" | "승강로" | "계단실" | "개구부" | "굴착";
export type GradedFall = {
  /** 점검 입력(fallInstalled)의 키 */
  key: string;
  storey: string;
  kind: FallPointKind;
  /** 낙하 높이(m). 승강로·계단실은 덮개가 없다고 보고 최하층 바닥까지 누적 */
  drop: number;
  grade: FallGrade;
  label: string;
  /** 같은 지점의 기존 C-FALL 이슈(3D 위치 이동용) */
  issueId?: string;
};

export type GuardrailRecord = { location: string; topCm: number; midCm: number[]; toeCm: number; postGapCm?: number };
export type FormworkRecord = { location: string; element: "vertical" | "horizontal"; strength?: number; fck?: number };
export type PourRecord = {
  id: string;
  date?: string;
  /** 외기온도 ℃ */
  ambient?: number;
  /** 타설일 일평균기온 ℃ */
  dailyMean?: number;
  /** 타설 후 24시간 최저·최고기온 ℃ */
  min24?: number;
  max24?: number;
  rain?: boolean;
  /** 비비기 시작 ~ 타설 완료, 분 */
  mixToPlaceMin?: number;
  /** 이어치기 간격들, 분 */
  jointMin?: number[];
  volume?: number;
  /** 굳지 않은 콘크리트 시험(온도·슬럼프·공기량·염화물) 횟수 */
  tests?: number;
  coldPlan?: boolean;
  hotPlan?: boolean;
};
export type StrengthLot = { lot: string; nominal: number; results: number[] };
export type TempKind = "scaffold" | "form" | "shore" | "deck";

export type InspectionInput = {
  /** 시공 단계 항목 id → 승인·제출·협의·신고일(YYYY-MM-DD) */
  dates?: Record<string, string>;
  /** 가설구조물 종류별 관계전문가 확인일·설치(시공 시작)일 */
  temp?: Partial<Record<TempKind, { review?: string; install?: string }>>;
  /** GradedFall.key → 방호(안전난간·덮개·추락방호망) 설치 여부 */
  fallInstalled?: Record<string, boolean>;
  guardrails?: GuardrailRecord[];
  formwork?: FormworkRecord[];
  pours?: PourRecord[];
  strength?: StrengthLot[];
};

export type CriteriaResult = {
  items: CriteriaItem[];
  fall: GradedFall[];
  /** 추락 등급 경계(m): 주의 ≥ low, 위험 ≥ mid, 고위험 ≥ high */
  bands: { low: number; mid: number; high: number };
  counts: Record<CriteriaVerdict, number>;
  /** 보완요구서(시공 점검) — 부적합, 확인 필요 순 */
  requests: string[];
  md: string;
};

// ───────────────────────────── statute lines ─────────────────────────────

const chunk = (id: string): Chunk | undefined => loadNational().byId.get(id);
type Found = { line: string; m: RegExpMatchArray; c: Chunk };
function find(id: string, re: RegExp): Found | null {
  const c = chunk(id);
  if (!c) return null;
  for (const l of c.text.split("\n").map(x => x.trim()).filter(Boolean)) { const m = l.match(re); if (m) return { line: l, m, c }; }
  return null;
}
const citeOf = (f: Found | null): Citation[] => (f ? [cite(f.c, f.line)] : []);

/** 추락·안전난간 기준 — 모두 조문에서 읽는다. 조문을 못 읽으면 괄호 안 값으로 두고 인용이 빠진다. */
export function safetyThresholds() {
  const t = thresholds();
  const low = find("산업안전보건기준에관한규칙#44", /추락할\s*위험이\s*있는\s*높이\s*(\d+)미터\s*이상의\s*장소/);
  const mid = find("건설기술진흥법시행령#101의2", /높이\s*(\d+)미터\s*이상에서\s*외부작업/);
  const rail = find("산업안전보건기준에관한규칙#13", /(\d+)센티미터\s*이상\s*지점에\s*설치하고,\s*상부\s*난간대를\s*(\d+)센티미터\s*이하/);
  const gap = find("산업안전보건기준에관한규칙#13", /상하\s*간격은\s*(\d+)센티미터\s*이하/);
  const post = find("산업안전보건기준에관한규칙#13", /난간기둥\s*간의\s*간격이\s*(\d+)센티미터\s*이하/);
  const toe = find("산업안전보건기준에관한규칙#13", /발끝막이판은[^\n]*?(\d+)센티미터\s*이상/);
  return {
    t,
    bands: { low: low ? Number(low.m[1]) : 2, mid: mid ? Number(mid.m[1]) : 10, high: t.scaffold?.h ?? 31 },
    bandCites: [...citeOf(low), ...citeOf(mid), ...(t.scaffold ? citeOf(t.scaffold.f) : [])],
    rail: {
      top: rail ? Number(rail.m[1]) : 90, split: rail ? Number(rail.m[2]) : 120, gap: gap ? Number(gap.m[1]) : 60,
      post: post ? Number(post.m[1]) : 25, toe: toe ? Number(toe.m[1]) : 10,
      cites: [...citeOf(rail), ...citeOf(toe)],
    },
  };
}

/** 중간 난간대 "중간" 위치의 허용오차 — 조문에 없음, 내부 기준. */
export const MID_RAIL_TOLERANCE_CM = 10;

// ───────────────────────────── KCS (코퍼스 밖) ─────────────────────────────

const kcs = (id: string, label: string, sourceUrl: string, quote = ""): Citation => ({ id, label, quote, verified: false, sourceUrl });

/**
 * KCS 표준시방서 수치. 국가건설기준 본문은 코퍼스에 없어 2차 정리 자료의 값을 쓴다 — 원문 대조 필요.
 * 강우 타설 금지만 국토교통부고시 원문(2024.12.30)에서 확인했다.
 */
export const KCS = {
  formwork: {
    vertical: 5, horizontal: 14, ratio: 2 / 3,
    cite: kcs("KCS-14-20-12", "KCS 14 20 12 거푸집 및 동바리", "https://koreascience.kr/article/JAKO201818564287352.pdf"),
  },
  placement: {
    hotC: 25, hotMin: 90, normalMin: 120, jointHotMin: 120, jointNormalMin: 150,
    cite: kcs("KCS-14-20-10-time", "KCS 14 20 10 일반콘크리트 · 건설공사 품질관리 업무지침 제41조", "https://04noti.com/remicon-transport-time-cold-joint/"),
  },
  rain: {
    cite: kcs("KCS-14-20-10-rain", "KCS 14 20 10 3.3.2 (국토교통부고시 제2024-879호)", "https://www.law.go.kr/LSW/flDownload.do?flSeq=148098945", "강우 시 원칙적 타설 금지"),
  },
  cold: {
    dailyMeanMax: 4, min24Max: 0,
    cite: kcs("KCS-14-20-40", "KCS 14 20 40 한중 콘크리트", "https://04noti.com/cold-hot-weather-concrete-comparison/"),
  },
  hot: {
    dailyMeanAbove: 25, max24Above: 30,
    cite: kcs("KCS-14-20-41", "KCS 14 20 41 서중 콘크리트", "https://04noti.com/cold-hot-weather-concrete-comparison/"),
  },
  fresh: {
    everyM3: 120,
    cite: kcs("QC-annex2", "건설공사 품질관리 업무지침 별표 2", "https://www.molit.go.kr/mta/USR/law/m_37141/pop.jsp?r_id=82530"),
  },
  strength: {
    split: 35, lowMargin: 3.5, highRatio: 0.9, run: 3,
    cite: kcs("KCS-14-20-10-strength", "KCS 14 20 10 표 3.5-3", "https://04noti.com/concrete-strength-failure-action/"),
  },
};

// ───────────────────────────── helpers ─────────────────────────────

const legalOf = (cs: Citation[], internal = false): Confidence => (internal || !cs.length || cs.some(c => !c.verified) ? "MEDIUM" : "HIGH");
const n1 = (x: number) => fmt(Math.round(x * 10) / 10);
const isDate = (s?: string): s is string => !!s && /^\d{4}-\d{2}-\d{2}$/.test(s);

type Part = { v: Exclude<CriteriaVerdict, "입력 전">; text: string };
/** 여러 건을 하나로: 부적합 > 확인 필요 > 적합 > 해당 없음. 기록이 없으면 "입력 전". */
export function combine(parts: Part[]): CriteriaVerdict {
  if (!parts.length) return "입력 전";
  if (parts.some(p => p.v === "부적합")) return "부적합";
  if (parts.some(p => p.v === "확인 필요")) return "확인 필요";
  if (parts.some(p => p.v === "적합")) return "적합";
  return "해당 없음";
}
function partsText(parts: Part[], empty: string): string {
  const shown = parts.filter(p => p.v !== "해당 없음");
  if (!parts.length) return empty;
  if (!shown.length) return `${parts.length}건 — 해당 조건 없음`;
  const bad = shown.filter(p => p.v !== "적합");
  return bad.length ? bad.map(p => p.text).join(" / ") : `${shown.length}건 모두 기준 충족`;
}

// ───────────────────────────── A. 절차 의무 ─────────────────────────────

/** 착공 전에 승인·제출·신고·협의를 마쳐야 하는 시공 단계 항목과 그 기준. */
const PROCEDURES: Record<string, string> = {
  "C-HOUSING": "착공 전 사업계획승인",
  "C-UNDERGROUND": "착공 전 협의 완료(평가서 제출·협의)",
  "C-SAFETY-PLAN": "착공 전 승인",
  "C-SMALL-PLAN": "착공 전 승인",
  "C-DFS": "착공 전 검토 결과 제출",
  "C-PSM": "착공 전날까지 제출",
  "C-QUALITY": "착공 전 승인",
  "C-NOISE": "착공 전 신고",
  "C-DUST": "착공 전 신고",
  "C-SAFETY-HEAD": "착공 전 지정",
  "C-START": "공사 착수 전 신고",
};

function procedureItems(r: ConstructionResult, startDate: string | undefined, x: InspectionInput): CriteriaItem[] {
  const out: CriteriaItem[] = [];
  for (const i of r.items) {
    const criterion = PROCEDURES[i.id];
    if (!criterion) continue;
    const done = x.dates?.[i.id];
    let verdict: CriteriaVerdict, measured: string;
    if (i.status === "비대상") { verdict = "해당 없음"; measured = "-"; }
    else if (i.status === "확인 필요") { verdict = "확인 필요"; measured = "대상 여부가 정해지지 않음 — 공사 계획 정보를 입력하세요"; }
    else if (!isDate(done)) { verdict = "입력 전"; measured = "승인·제출일 입력 전"; }
    else if (!isDate(startDate)) { verdict = "확인 필요"; measured = `${done} — 착공 예정일을 입력해야 비교합니다`; }
    else { verdict = done < startDate ? "적합" : "부적합"; measured = `${done} (착공 ${startDate})`; }
    out.push({
      id: `K-${i.id}`, group: "A", title: i.title, sourceId: i.id,
      applies: i.status === "비대상" ? "대상 아님" : i.reason.join(" / "),
      criterion, measured, verdict, citations: i.citations,
      confidence: { legal: legalOf(i.citations), reading: i.estimated ? "MEDIUM" : "HIGH" },
    });
  }
  return out;
}

// ───────────────────────────── B. 시공 안전 ─────────────────────────────

/** re: 시공 단계 판정 이유(reason) 줄, law: 인용 조문 줄 */
const TEMP_KIND: { kind: TempKind; re: RegExp; law: RegExp; title: string }[] = [
  { kind: "scaffold", re: /비계/, law: /비계/, title: "비계" },
  { kind: "form", re: /거푸집·동바리/, law: /거푸집\s*및\s*동바리/, title: "거푸집·동바리" },
  { kind: "shore", re: /흙막이/, law: /흙막이/, title: "흙막이 지보공" },
  { kind: "deck", re: /작업발판\s*일체형/, law: /작업발판\s*일체형/, title: "작업발판 일체형 거푸집" },
];

function tempItems(r: ConstructionResult, x: InspectionInput): CriteriaItem[] {
  const tw = r.items.find(i => i.id === "C-TEMP-WORKS");
  if (!tw) return [];
  const lines = tw.status === "대상" ? tw.reason : [];
  const deckUnknown = r.asked.includes("gangForm");
  return TEMP_KIND.map(({ kind, re, law, title }) => {
    const line = lines.find(l => re.test(l));
    const rec = x.temp?.[kind];
    let verdict: CriteriaVerdict, measured: string;
    if (!line) { verdict = kind === "deck" && deckUnknown ? "확인 필요" : "해당 없음"; measured = kind === "deck" && deckUnknown ? "갱폼·ACS 사용 여부 모름" : "-"; }
    else if (!isDate(rec?.review)) { verdict = "입력 전"; measured = "관계전문가 확인일 입력 전"; }
    else if (!isDate(rec?.install)) { verdict = "확인 필요"; measured = `확인일 ${rec!.review} — 설치(시공 시작)일을 입력해야 비교합니다`; }
    else { verdict = rec!.review <= rec!.install ? "적합" : "부적합"; measured = `확인일 ${rec!.review}, 설치일 ${rec!.install}`; }
    const cs = tw.citations.filter(c => law.test(c.quote));
    return {
      id: `K-TEMP-${kind}`, group: "B" as const, title: `${title} 구조안전 확인`, sourceId: "C-TEMP-WORKS",
      applies: line ?? (kind === "deck" && deckUnknown ? "갱폼·ACS 사용 여부 모름 — 공사 계획 정보를 입력하세요" : "대상 아님"),
      criterion: "해당 가설구조물 시공 전 관계전문가(기술사) 구조안전 확인 — 확인일 ≤ 설치일",
      measured, verdict, citations: cs.length ? cs : tw.citations,
      confidence: { legal: legalOf(cs.length ? cs : tw.citations), reading: line?.includes("≈") ? "MEDIUM" : "HIGH" },
      notes: line?.includes("≈") ? ["모델 값으로 추정한 대상(예: 외부 비계 높이 = 건물 높이)"] : undefined,
    };
  });
}

export function gradeOf(drop: number, b: { low: number; mid: number; high: number }): FallGrade | null {
  if (drop < b.low) return null;
  if (drop < b.mid) return "주의";
  if (drop < b.high) return "위험";
  return "고위험";
}

const VERTICAL: Record<OpeningFact["kind"], FallPointKind | null> = { 승강로: "승강로", 계단: "계단실", 기타: null };

/**
 * 추락 지점과 등급. 슬래브 단부는 지반에서 바닥까지, 일반 개구부는 아래층까지, 승강로·계단실은 위아래로
 * 이어진 개구부를 한 줄로 묶어 최하층 바닥까지 누적한다(덮개가 없을 때 떨어지는 높이).
 */
export function gradeFalls(f: BimFacts, r: ConstructionResult, bands: { low: number; mid: number; high: number }): GradedFall[] {
  const cf = f.construction;
  const out: GradedFall[] = [];
  const fallIssues = r.items.find(i => i.id === "C-FALL")?.issues ?? [];
  const issueFor = (title: string, at?: [number, number]): string | undefined => {
    const cands = fallIssues.filter(i => i.title === title);
    if (!at || cands.length < 2) return cands[0]?.id;
    return cands.sort((a, b) => Math.hypot((a.at?.[0] ?? 0) - at[0], (a.at?.[1] ?? 0) - at[1]) - Math.hypot((b.at?.[0] ?? 0) - at[0], (b.at?.[1] ?? 0) - at[1]))[0]?.id;
  };
  const r2 = (x: number) => Math.round(x * 100) / 100;

  if (cf?.levels.length) {
    const levels = [...cf.levels].sort((a, b) => a.z - b.z);
    const top = levels.at(-1);
    // 수직 개구부 묶기: 같은 종류이고 평면 중심이 가까운 개구부를 아래층부터 이어 붙인다.
    type Stack = { kind: FallPointKind; members: { L: FallLevelFact; o: OpeningFact }[] };
    const stacks: Stack[] = [];
    for (const L of levels) for (const o of L.openings) {
      const kind = VERTICAL[o.kind];
      if (!kind) continue;
      const tol = Math.max(1, Math.min(o.width, o.length) / 2);
      const s = stacks.find(s => s.kind === kind && Math.hypot(s.members.at(-1)!.o.center[0] - o.center[0], s.members.at(-1)!.o.center[1] - o.center[1]) <= tol);
      if (s) s.members.push({ L, o }); else stacks.push({ kind, members: [{ L, o }] });
    }
    const bottomOf = new Map<OpeningFact, number>();
    for (const s of stacks) { const lo = s.members[0]; const bottom = lo.L.z - lo.o.drop; for (const m of s.members) bottomOf.set(m.o, bottom); }

    for (const L of levels) {
      const g = gradeOf(L.edgeDrop, bands);
      if (g && L.edgeLength > 0) {
        const roof = L === top && levels.length > 1;
        const title = `${L.storey} ${roof ? "옥상" : "슬래브"} 단부`;
        out.push({ key: `edge:${L.storeyId}`, storey: L.storey, kind: "단부", drop: r2(L.edgeDrop), grade: g, label: title, issueId: issueFor(title) });
      }
      L.openings.forEach((o, k) => {
        const kind = VERTICAL[o.kind] ?? "개구부";
        const drop = r2(kind === "개구부" ? o.drop : L.z - (bottomOf.get(o) ?? L.z - o.drop));
        // 기존 검출과 같은 대상만: 이 층에서 아래층까지 최소 낙하 높이 이상
        if (o.drop < bands.low) return;
        const gg = gradeOf(drop, bands);
        if (!gg) return;
        const title = `${L.storey} ${kind === "승강로" ? "승강로 개구부" : kind === "계단실" ? "계단실 개구부" : "바닥 개구부"}`;
        out.push({ key: `open:${L.storeyId}:${k}`, storey: L.storey, kind, drop, grade: gg, label: `${title} (${kind === "개구부" ? "아래층까지" : "최하층까지"} ${n1(drop)}m)`, issueId: issueFor(title, o.center) });
      });
    }
    // 굴착 단부 — 기존 검출(C-FALL-0)이 있을 때만, 깊이는 같은 방식(기초 하단, 없으면 최하층 + 1.0m)
    if (fallIssues.some(i => i.id === "C-FALL-0")) {
      const lowest = [...f.storeys].sort((a, b) => a.elevation - b.elevation)[0];
      const dig = cf.digSource === "foundation" ? cf.dig : lowest ? f.building.groundZ - lowest.elevation + 1 : 0;
      const gg = gradeOf(dig, bands);
      if (gg) out.unshift({ key: "dig", storey: "굴착", kind: "굴착", drop: r2(dig), grade: gg, label: `굴착 단부(흙막이 상부) ${n1(dig)}m`, issueId: "C-FALL-0" });
    }
  }
  const rank: Record<FallGrade, number> = { 고위험: 0, 위험: 1, 주의: 2 };
  return out.sort((a, b) => rank[a.grade] - rank[b.grade] || b.drop - a.drop);
}

function fallItem(points: GradedFall[], b: { low: number; mid: number; high: number }, bandCites: Citation[], x: InspectionInput, hasGeometry: boolean, fall?: ConstructionItem): CriteriaItem {
  const cnt = (g: FallGrade) => points.filter(p => p.grade === g).length;
  let verdict: CriteriaVerdict, measured: string;
  const installed = x.fallInstalled ?? {};
  const not = points.filter(p => installed[p.key] === false);
  const missing = points.filter(p => installed[p.key] === undefined);
  if (!hasGeometry) { verdict = fall && fall.status === "대상" ? "확인 필요" : "해당 없음"; measured = "슬래브 형상이 없어 지점별 등급을 계산하지 못함"; }
  else if (!points.length) { verdict = "해당 없음"; measured = "-"; }
  else if (not.length) { verdict = "부적합"; measured = `미설치 ${not.length}곳: ${not.slice(0, 3).map(p => p.label).join(", ")}${not.length > 3 ? " 외" : ""}`; }
  else if (missing.length === points.length) { verdict = "입력 전"; measured = "설치 여부 입력 전"; }
  else if (missing.length) { verdict = "확인 필요"; measured = `설치 확인 ${points.length - missing.length}곳, 입력 없음 ${missing.length}곳`; }
  else { verdict = "적합"; measured = `${points.length}곳 모두 설치`; }
  const cs = [...(fall?.citations ?? []), ...bandCites.filter(c => !(fall?.citations ?? []).some(y => y.id === c.id && y.quote === c.quote))];
  return {
    id: "K-FALL", group: "B", title: "단부·개구부 추락 방호", sourceId: "C-FALL",
    applies: points.length ? `추락 지점 ${points.length}곳 — 고위험 ${cnt("고위험")} · 위험 ${cnt("위험")} · 주의 ${cnt("주의")}` : "추락 지점 없음",
    criterion: `낙하 높이 ${b.low}m 이상 지점에 안전난간·추락방호망·덮개 설치 · 등급: ${b.low}~${b.mid}m 주의, ${b.mid}~${b.high}m 위험, ${b.high}m 이상 고위험`,
    measured, verdict, citations: cs, internal: true,
    confidence: { legal: "MEDIUM", reading: hasGeometry ? "HIGH" : "LOW" },
    notes: [
      `등급은 법이 정하지 않아 내부 기준으로 정했습니다(경계값: 산업안전보건기준에 관한 규칙 제44조 ${b.low}m, 건설기술 진흥법 시행령 제101조의2 ${b.mid}m·${b.high}m).`,
      "승강로·계단실은 덮개가 없을 때 떨어지는 높이(최하층 바닥까지)로 등급을 매깁니다.",
    ],
  };
}

export function guardrailIssues(g: GuardrailRecord, rail: { top: number; split: number; gap: number; post: number; toe: number }): string[] {
  const out: string[] = [];
  if (g.topCm < rail.top) out.push(`상부 난간대 ${g.topCm}cm < ${rail.top}cm`);
  const exempt = g.postGapCm !== undefined && g.postGapCm <= rail.post;
  if (!exempt) {
    if (g.topCm <= rail.split) {
      const mid = g.topCm / 2;
      if (!g.midCm.some(h => Math.abs(h - mid) <= MID_RAIL_TOLERANCE_CM)) out.push(`중간 난간대가 중간(${n1(mid)}cm ±${MID_RAIL_TOLERANCE_CM}cm)에 없음`);
    } else {
      if (g.midCm.length < 2) out.push(`상부 난간대 ${rail.split}cm 초과 — 중간 난간대 2단 이상 필요`);
      const lv = [0, ...[...g.midCm].sort((a, b) => a - b), g.topCm];
      const maxGap = Math.max(...lv.slice(1).map((v, k) => v - lv[k]));
      if (maxGap > rail.gap) out.push(`난간 상하 간격 ${n1(maxGap)}cm > ${rail.gap}cm`);
    }
  }
  if (g.toeCm < rail.toe) out.push(`발끝막이판 ${g.toeCm}cm < ${rail.toe}cm`);
  return out;
}

function guardrailItem(points: GradedFall[], rail: ReturnType<typeof safetyThresholds>["rail"], x: InspectionInput): CriteriaItem {
  const recs = x.guardrails ?? [];
  const parts: Part[] = recs.map(g => { const iss = guardrailIssues(g, rail); return { v: iss.length ? "부적합" : "적합", text: `${g.location}: ${iss.join(", ")}` }; });
  const verdict: CriteriaVerdict = !points.length && !recs.length ? "해당 없음" : combine(parts);
  return {
    id: "K-GUARDRAIL", group: "B", title: "안전난간 규격",
    applies: points.length ? `추락 지점 ${points.length}곳에 설치하는 안전난간` : recs.length ? "점검 기록이 있는 안전난간" : "추락 지점 없음",
    criterion: `상부 난간대 ${rail.top}cm 이상 · ${rail.split}cm 이하면 중간 난간대를 그 중간에 · ${rail.split}cm 초과면 2단 이상, 상하 간격 ${rail.gap}cm 이하 (난간기둥 간격 ${rail.post}cm 이하면 중간 난간대 생략 가능) · 발끝막이판 ${rail.toe}cm 이상`,
    measured: partsText(parts, "점검 기록 입력 전"), verdict, citations: rail.cites,
    confidence: { legal: legalOf(rail.cites), reading: "MEDIUM" },
    notes: [`중간 난간대 위치 허용오차 ±${MID_RAIL_TOLERANCE_CM}cm는 내부 기준입니다(조문은 "중간"이라고만 정함).`],
  };
}

// ───────────────────────────── C. 시공 품질 (KCS) ─────────────────────────────

export function horizontalRemovalMPa(fck?: number): number | undefined {
  return fck === undefined ? undefined : Math.max(KCS.formwork.horizontal, KCS.formwork.ratio * fck);
}
export const placementLimit = (ambient: number) => (ambient >= KCS.placement.hotC ? KCS.placement.hotMin : KCS.placement.normalMin);
export const jointLimit = (ambient: number) => (ambient >= KCS.placement.hotC ? KCS.placement.jointHotMin : KCS.placement.jointNormalMin);
export const freshTestsNeeded = (m3: number) => Math.max(1, Math.ceil(m3 / KCS.fresh.everyM3));

function tri(a: boolean | undefined, b: boolean | undefined): boolean | undefined {
  if (a === true || b === true) return true;
  if (a === false && b === false) return false;
  return undefined;
}
export const isCold = (p: PourRecord) => tri(p.dailyMean === undefined ? undefined : p.dailyMean <= KCS.cold.dailyMeanMax, p.min24 === undefined ? undefined : p.min24 <= KCS.cold.min24Max);
export const isHot = (p: PourRecord) => tri(p.dailyMean === undefined ? undefined : p.dailyMean > KCS.hot.dailyMeanAbove, p.max24 === undefined ? undefined : p.max24 > KCS.hot.max24Above);

/** KCS 14 20 10 표 3.5-3: 연속 3회 평균 ≥ 호칭강도, 1회 값 ≥ 호칭강도 − 3.5MPa(35MPa 이하) 또는 × 0.9(35MPa 초과). */
export function strengthVerdict(nominal: number, results: number[]): { v: "적합" | "부적합" | "확인 필요"; why: string } {
  const s = KCS.strength;
  const each = nominal <= s.split ? nominal - s.lowMargin : nominal * s.highRatio;
  const low = results.filter(r => r < each);
  if (low.length) return { v: "부적합", why: `1회 시험값 ${low.join(", ")}MPa < ${n1(each)}MPa` };
  if (results.length < s.run) return { v: "확인 필요", why: `시험 ${results.length}회 — 연속 ${s.run}회 평균 판정 불가` };
  for (let k = 0; k + s.run <= results.length; k++) {
    const avg = results.slice(k, k + s.run).reduce((a, b) => a + b, 0) / s.run;
    if (avg < nominal) return { v: "부적합", why: `연속 ${s.run}회 평균 ${n1(avg)}MPa < 호칭강도 ${nominal}MPa (${k + 1}~${k + s.run}회)` };
  }
  return { v: "적합", why: "기준 충족" };
}

function qualityItems(x: InspectionInput): CriteriaItem[] {
  const fw = x.formwork ?? [], pours = x.pours ?? [], lots = x.strength ?? [];
  const def = (id: string, title: string, criterion: string, cite: Citation, parts: Part[], empty: string, notes?: string[]): CriteriaItem => ({
    id, group: "C", title, applies: parts.length ? `기록 ${parts.length}건` : "철근콘크리트 골조 공사", criterion,
    measured: partsText(parts, empty), verdict: combine(parts), citations: [cite],
    confidence: { legal: legalOf([cite]), reading: "HIGH" }, notes,
  });
  const K = KCS;
  return [
    def("K-FORM-V", "거푸집널 해체 (기초·보 옆·기둥·벽 측면)", `현장양생 공시체 압축강도 ${K.formwork.vertical}MPa 이상`, K.formwork.cite,
      fw.filter(r => r.element === "vertical").map(r => r.strength === undefined ? { v: "확인 필요", text: `${r.location}: 강도 입력 없음` } : { v: r.strength >= K.formwork.vertical ? "적합" : "부적합", text: `${r.location}: ${r.strength}MPa < ${K.formwork.vertical}MPa` }),
      "해체 기록 입력 전"),
    def("K-FORM-H", "거푸집널 해체 (슬래브·보 밑면)", `설계기준강도의 2/3 이상이면서 ${K.formwork.horizontal}MPa 이상`, K.formwork.cite,
      fw.filter(r => r.element === "horizontal").map(r => {
        if (r.strength === undefined) return { v: "확인 필요", text: `${r.location}: 강도 입력 없음` };
        const need = horizontalRemovalMPa(r.fck);
        if (need === undefined) return r.strength < K.formwork.horizontal ? { v: "부적합", text: `${r.location}: ${r.strength}MPa < ${K.formwork.horizontal}MPa` } : { v: "확인 필요", text: `${r.location}: 설계기준강도 입력 없음 — 2/3 조건 확인 불가` };
        return { v: r.strength >= need ? "적합" : "부적합", text: `${r.location}: ${r.strength}MPa < ${n1(need)}MPa` };
      }), "해체 기록 입력 전"),
    def("K-PLACE-TIME", "비비기 시작~타설 완료 시간", `외기 ${K.placement.hotC}℃ 이상 ${K.placement.hotMin}분, 미만 ${K.placement.normalMin}분 이내 (넘으면 반품)`, K.placement.cite,
      pours.filter(p => p.mixToPlaceMin !== undefined || p.ambient !== undefined).map(p => {
        if (p.mixToPlaceMin === undefined || p.ambient === undefined) return { v: "확인 필요", text: `${p.id}: 시간·외기온도 입력 없음` };
        const lim = placementLimit(p.ambient);
        return { v: p.mixToPlaceMin <= lim ? "적합" : "부적합", text: `${p.id}: ${p.mixToPlaceMin}분 > ${lim}분 (외기 ${p.ambient}℃)` };
      }), "타설 기록 입력 전"),
    def("K-JOINT", "이어치기 시간 간격", `외기 ${K.placement.hotC}℃ 이상 ${K.placement.jointHotMin}분, 미만 ${K.placement.jointNormalMin}분 이내`, K.placement.cite,
      pours.filter(p => p.jointMin?.length).map(p => {
        if (p.ambient === undefined) return { v: "확인 필요", text: `${p.id}: 외기온도 입력 없음` };
        const lim = jointLimit(p.ambient), over = p.jointMin!.filter(v => v > lim);
        return { v: over.length ? "부적합" : "적합", text: `${p.id}: 간격 ${over.join(", ")}분 > ${lim}분` };
      }), "이어치기 기록 입력 전"),
    def("K-RAIN", "강우·강설 시 타설", "원칙적으로 타설 금지 (2024.12.30 개정)", K.rain.cite,
      pours.filter(p => p.rain !== undefined).map(p => ({ v: p.rain ? "부적합" : "적합", text: `${p.id}${p.date ? `(${p.date})` : ""}: 강우·강설 중 타설 — 예외 조치 여부 검토자 확인` })),
      "타설 기록 입력 전"),
    def("K-COLD", "한중 콘크리트 적용", `일평균 ${K.cold.dailyMeanMax}℃ 이하 또는 타설 후 24시간 최저 ${K.cold.min24Max}℃ 이하 예상이면 한중 시공계획`, K.cold.cite,
      pours.filter(p => p.dailyMean !== undefined || p.min24 !== undefined).map(p => {
        const c = isCold(p);
        if (c === false) return { v: "해당 없음", text: "" };
        if (c === undefined) return { v: "확인 필요", text: `${p.id}: 기온 입력 부족` };
        if (p.coldPlan === undefined) return { v: "확인 필요", text: `${p.id}: 한중 조건 — 시공계획 여부 입력 없음` };
        return { v: p.coldPlan ? "적합" : "부적합", text: `${p.id}${p.date ? `(${p.date})` : ""}: 한중 조건인데 한중 시공계획 없음` };
      }), "기온 기록 입력 전"),
    def("K-HOT", "서중 콘크리트 적용", `일평균 ${K.hot.dailyMeanAbove}℃ 초과 또는 타설 후 24시간 최고 ${K.hot.max24Above}℃ 초과 예상이면 서중 시공계획`, K.hot.cite,
      pours.filter(p => p.dailyMean !== undefined || p.max24 !== undefined).map(p => {
        const h = isHot(p);
        if (h === false) return { v: "해당 없음", text: "" };
        if (h === undefined) return { v: "확인 필요", text: `${p.id}: 기온 입력 부족` };
        if (p.hotPlan === undefined) return { v: "확인 필요", text: `${p.id}: 서중 조건 — 시공계획 여부 입력 없음` };
        return { v: p.hotPlan ? "적합" : "부적합", text: `${p.id}${p.date ? `(${p.date})` : ""}: 서중 조건인데 서중 시공계획 없음` };
      }), "기온 기록 입력 전"),
    def("K-FRESH", "굳지 않은 콘크리트 시험 빈도", `${K.fresh.everyM3}㎥마다 1회 이상 (온도·슬럼프·공기량·염화물)`, K.fresh.cite,
      pours.filter(p => p.volume !== undefined || p.tests !== undefined).map(p => {
        if (p.volume === undefined || p.tests === undefined) return { v: "확인 필요", text: `${p.id}: 타설량·시험 횟수 입력 없음` };
        const need = freshTestsNeeded(p.volume);
        return { v: p.tests >= need ? "적합" : "부적합", text: `${p.id}: ${p.volume}㎥에 시험 ${p.tests}회 < 필요 ${need}회` };
      }), "타설 기록 입력 전", ["120㎥는 2022 개정안 기준(종전 150㎥) — 현행 별표 2 확인 필요"]),
    def("K-STRENGTH", "압축강도 합격 판정", `연속 ${K.strength.run}회 평균 ≥ 호칭강도, 1회 값 ≥ 호칭강도 − ${K.strength.lowMargin}MPa(${K.strength.split}MPa 이하) 또는 × ${K.strength.highRatio}(${K.strength.split}MPa 초과)`, K.strength.cite,
      lots.map(l => { const s = strengthVerdict(l.nominal, l.results); return { v: s.v, text: `${l.lot}: ${s.why}` }; }),
      "강도 시험 입력 전"),
  ];
}

// ───────────────────────────── main ─────────────────────────────

const VERDICTS: CriteriaVerdict[] = ["부적합", "확인 필요", "적합", "입력 전", "해당 없음"];

export function requestLine(i: CriteriaItem): string {
  return `${i.verdict === "확인 필요" ? "[확인 필요] " : ""}${i.title} — 기준: ${i.criterion} / 현황: ${i.measured}. 근거: ${[...new Set(i.citations.map(c => c.label))].join(", ") || "-"}${i.internal ? " (내부 기준 포함)" : ""}`;
}

/** 시공 단계 결과(reviewConstruction) + 점검 값 → 기준별 적합·부적합. */
export function inspectConstruction(f: BimFacts, r: ConstructionResult, startDate: string | undefined, x: InspectionInput = {}): CriteriaResult {
  const s = safetyThresholds();
  const fallSrc = r.items.find(i => i.id === "C-FALL");
  const hasGeometry = !!f.construction?.levels.length;
  const fall = gradeFalls(f, r, s.bands);
  const items: CriteriaItem[] = [
    ...procedureItems(r, startDate, x),
    ...tempItems(r, x),
    fallItem(fall, s.bands, s.bandCites, x, hasGeometry, fallSrc),
    guardrailItem(fall, s.rail, x),
    ...qualityItems(x),
  ];
  const counts = Object.fromEntries(VERDICTS.map(v => [v, items.filter(i => i.verdict === v).length])) as Record<CriteriaVerdict, number>;
  const requests = [...items.filter(i => i.verdict === "부적합"), ...items.filter(i => i.verdict === "확인 필요")].map(requestLine);
  return { items, fall, bands: s.bands, counts, requests, md: criteriaMarkdown(items, requests, startDate) };
}

export function criteriaMarkdown(items: CriteriaItem[], requests: string[], startDate?: string): string {
  const G: Record<CriteriaGroup, string> = { A: "A 절차 의무", B: "B 시공 안전", C: "C 시공 품질(KCS)" };
  const out = ["## 시공 점검 기준", "", `착공 예정일: ${startDate || "미입력"}`, "", "| 구분 | 항목 | 판정 | 기준 | 현황 | 근거 |", "|---|---|---|---|---|---|"];
  for (const i of items) out.push(`| ${G[i.group]} | ${i.title} | ${i.verdict}${i.internal ? "(내부 기준)" : ""} | ${i.criterion} | ${i.measured} | ${[...new Set(i.citations.map(c => c.label))].join(", ") || "-"} |`);
  out.push("", "### 보완요구서(시공 점검)", "");
  if (!requests.length) out.push("- 부적합·확인 필요 항목이 없습니다.");
  requests.forEach((q, k) => out.push(`${k + 1}. ${q}`));
  return out.join("\n");
}

// ───────────────────────────── request body guard ─────────────────────────────

const MAX_ROWS = 200;
const num = (v: unknown, lo: number, hi: number): number | undefined => (typeof v === "number" && Number.isFinite(v) && v >= lo && v <= hi ? v : undefined);
const nums = (v: unknown, lo: number, hi: number): number[] => (Array.isArray(v) ? v.slice(0, 50).map(x => num(x, lo, hi)).filter((x): x is number => x !== undefined) : []);
const bool = (v: unknown): boolean | undefined => (typeof v === "boolean" ? v : undefined);
const text = (v: unknown, max = 80): string => (typeof v === "string" ? v.slice(0, max) : "");
const day = (v: unknown): string | undefined => (typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : undefined);
const rows = (v: unknown): Record<string, unknown>[] => (Array.isArray(v) ? v.slice(0, MAX_ROWS).filter((r): r is Record<string, unknown> => !!r && typeof r === "object") : []);

/** 브라우저에서 온 점검 값을 타입·범위대로 거른다(모르는 키·이상한 값은 버림). */
export function sanitizeInspection(raw: unknown): InspectionInput {
  const o = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const x: InspectionInput = {};
  const d = o.dates as Record<string, unknown> | undefined;
  if (d && typeof d === "object") x.dates = Object.fromEntries(Object.keys(PROCEDURES).flatMap(k => (day(d[k]) ? [[k, day(d[k])!]] : [])));
  const t = o.temp as Record<string, { review?: unknown; install?: unknown }> | undefined;
  if (t && typeof t === "object") x.temp = Object.fromEntries((["scaffold", "form", "shore", "deck"] as TempKind[]).flatMap(k => (t[k] && typeof t[k] === "object" ? [[k, { review: day(t[k].review), install: day(t[k].install) }]] : [])));
  const fi = o.fallInstalled as Record<string, unknown> | undefined;
  if (fi && typeof fi === "object") x.fallInstalled = Object.fromEntries(Object.entries(fi).slice(0, 2000).filter(([k, v]) => k.length < 40 && typeof v === "boolean") as [string, boolean][]);
  x.guardrails = rows(o.guardrails).flatMap(r => { const top = num(r.topCm, 0, 500), toe = num(r.toeCm, 0, 100); return top === undefined || toe === undefined ? [] : [{ location: text(r.location), topCm: top, midCm: nums(r.midCm, 0, 500), toeCm: toe, postGapCm: num(r.postGapCm, 0, 1000) }]; });
  x.formwork = rows(o.formwork).flatMap(r => (r.element === "vertical" || r.element === "horizontal" ? [{ location: text(r.location), element: r.element, strength: num(r.strength, 0, 200), fck: num(r.fck, 0, 200) }] : []));
  x.pours = rows(o.pours).map(r => ({
    id: text(r.id) || "타설", date: day(r.date), ambient: num(r.ambient, -50, 60), dailyMean: num(r.dailyMean, -50, 60), min24: num(r.min24, -50, 60), max24: num(r.max24, -50, 60),
    rain: bool(r.rain), mixToPlaceMin: num(r.mixToPlaceMin, 0, 1440), jointMin: nums(r.jointMin, 0, 1440), volume: num(r.volume, 0, 1e5), tests: num(r.tests, 0, 1e4), coldPlan: bool(r.coldPlan), hotPlan: bool(r.hotPlan),
  }));
  x.strength = rows(o.strength).flatMap(r => { const nominal = num(r.nominal, 1, 200); return nominal === undefined ? [] : [{ lot: text(r.lot) || "로트", nominal, results: nums(r.results, 0, 300) }]; });
  return x;
}

/** 3D 이동용: 추락 지점의 기존 이슈 */
export function fallIssue(r: ConstructionResult, p: GradedFall): BimIssue | undefined {
  return p.issueId ? r.items.find(i => i.id === "C-FALL")?.issues.find(i => i.id === p.issueId) : undefined;
}
