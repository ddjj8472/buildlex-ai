// 생성형 설계 (/generate) — IFC 없이 말(문장)만으로 법규를 만족하는 매스·평면을 만들고,
// 기존 BIM 법규검토 엔진(lib/bim)으로 스스로 검증·수정한다.
//
//   문장 ─▶ brief.ts     설계 조건(DesignBrief): 지역·용도지역·대지·용도·층수·세대수 …  (Gemini 또는 규칙)
//        ─▶ envelope.ts  법규 한도(LegalEnvelope): 건폐율·용적률·정북 일조·조경·주차 — 코퍼스 조문에서 파싱
//        ─▶ concepts     설계 개념 여러 개(판상형·필로티 테라스·슬림 타워 … / AI 제안 개념)
//        ─▶ massing.ts   한도 안에서 층별 바닥판(정북 사선 계단식 셋백, 용적률 맞춤)
//        ─▶ plan.ts      층별 평면(코어·복도·세대·창·문·계단·난간·주차·조경) → IFC4 (ifc-writer.ts)
//        ─▶ generate.ts  IFC → readIfc → analyze → reviewBim (도면 검토와 같은 18+개 규칙)
//                        → 부적합 항목을 설계 변수로 되돌려 고치고 다시 검증(최대 N회)
import type { BimReviewResult } from "../bim/types.ts";
import type { CheckStatus, Citation } from "../review/types.ts";

/** 문장에서 읽은 설계 조건. 모르는 값은 비워 두고 envelope 단계에서 기본값과 근거를 붙인다. */
export type DesignBrief = {
  text: string;
  /** "서울특별시 강남구" 등 — 조례 지역 결정 */
  location?: string;
  zone?: string;
  /** ㎡ */
  siteArea?: number;
  /** 대지 가로(동서, 도로 쪽) × 세로(남북) m */
  siteWidth?: number;
  siteDepth?: number;
  /** "공동주택(다세대주택)", "제2종 근린생활시설(사무소)" … */
  use: string;
  floors?: number;
  units?: number;
  /** 전면도로 너비 m (대지 남측 도로로 가정) */
  roadWidth?: number;
  /** 요청한 특징: 필로티, 옥상정원, 테라스 … */
  wishes: string[];
  source: "ai" | "rules";
  notes: string[];
};

export type UseKind = "housing" | "office" | "retail";

export type LegalEnvelope = {
  region?: { key: string; label: string };
  zone: string;
  site: { width: number; depth: number; area: number; assumed: boolean };
  use: string;
  useKind: UseKind;
  /** % */
  bcr: { value: number; label: string; citation?: Citation };
  far: { value: number; label: string; citation?: Citation };
  /** 정북 일조 — 전용·일반주거지역만 */
  north: { low: number; ratio: number; citation?: Citation } | null;
  landscape: { percent: number; label: string; citation?: Citation };
  /** 주차대수 산정. per: 시설면적 ㎡당 1대 / housing: 「주택건설기준 등에 관한 규정」 제27조① (전용면적 합계·세대당 하한) */
  parking: { label: string; per?: number; housing?: { perUnit: number; perUnitSmall: number; areaSmall: number; areaLarge: number }; citation?: Citation };
  /** 다세대·연립·다가구 등 용도 정의에서 오는 상한 */
  typology?: { maxHousingFloors?: number; maxHousingArea?: number; maxUnits?: number; label: string };
  floorHeight: number;
  firstFloorHeight: number;
  notes: string[];
};

/** 설계 개념 — AI가 제안하거나 기본 3안. 숫자는 massing에서 법규 한도로 다시 잘린다. */
export type Concept = {
  key: string;
  name: string;
  idea: string;
  /** 대지 가로 대비 건물 길이 비율 0.4~1 */
  lengthRatio: number;
  /** 최대 건물 깊이 m */
  maxDepth: number;
  pilotis: boolean;
  /** 북측 셋백층 지붕을 테라스(난간)로 쓰기 */
  terraces: boolean;
  /** 층수 상한(요청) */
  maxFloors?: number;
  /** 조경 여유 비율(필요 면적 대비) */
  greenBoost: number;
  source: "default" | "ai";
};

/** 반복 수정에서 바뀌는 설계 변수 */
export type Tuning = {
  depthScale: number;
  farScale: number;
  northMargin: number;
  sideMin: number;
  corridor: number;
  windowFactor: number;
  stairs: 1 | 2;
  railing: number;
  mainDoor: number;
  stall: [number, number];
  pilotis: boolean;
  floorCap?: number;
  unitCap?: number;
};

export type Rect = { x0: number; y0: number; x1: number; y1: number };

export type FloorPlate = {
  index: number;
  name: string;
  elevation: number;
  height: number;
  plate: Rect;
  pilotis: boolean;
  basement?: boolean;
  /** 북측 밴드(복도 북쪽 세대) 유무 */
  doubleLoaded: boolean;
  units: number;
};

export type Massing = {
  floors: FloorPlate[];
  stairs: number;
  /** 건물 x 범위·남측 기준선 */
  x0: number;
  x1: number;
  y0: number;
  southDepth: number;
  corridor: number;
  height: number;
  estFootprint: number;
  estGfa: number;
  estFarArea: number;
  /** 계단실 안쪽 x 시작점(폭 STAIR_W) */
  stairX: number[];
  /** level: 0 = 1층(지상), -1 = 지하 1층 … */
  stalls: (Rect & { kind: "일반형" | "장애인전용"; level: number })[];
  /** 지하주차장 층수(카리프트로 연결) */
  basements: number;
  carLift?: Rect;
  greens: Rect[];
  parking: { required: number; provided: number; where: string };
  landscape: { required: number; provided: number };
  roadWidth: number;
  log: string[];
};

export type SchemeRound = { round: number; fails: string[]; changes: string[] };

export type SchemeResult = {
  concept: Concept;
  massing: Massing;
  tuning: Tuning;
  rounds: SchemeRound[];
  review: BimReviewResult;
  /** 측정값(검토 엔진이 IFC에서 다시 잰 값) */
  metrics: {
    footprint: number;
    gfa: number;
    farArea: number;
    bcr: number;
    far: number;
    height: number;
    floors: number;
    units: number;
    parking: number;
    landscape: number;
  };
  status: Record<CheckStatus, number>;
  fails: { id: string; title: string }[];
  passed: boolean;
  ifc: string;
  fileName: string;
  score: number;
};

export type GenerateResult = {
  brief: DesignBrief;
  envelope: LegalEnvelope;
  schemes: SchemeResult[];
  /** 요청 용도가 용도지역에서 안 될 때 허용 용도 제안 */
  useAdvice?: string[];
  ms: number;
};
