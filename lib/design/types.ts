// 자동설계(IFC가 없을 때 말·입력으로 법규 안의 매스를 만든다) — shared types.
//
// 원칙(Text2BIM·"Building"·TestFit 등에서 가져온 것):
//   • 언어 모델은 요구사항을 읽는 데만 쓰고(위상·의도), 좌표와 법규 한도는 결정론 코드가 계산한다.
//   • 법규 가능 영역(envelope)을 먼저 만들고 그 안에 매스를 넣는다(Zoneomics/Forma, 일조사선 연구).
//   • 대안을 여러 개 만들고 같은 지표로 비교한다(TestFit, Forma).
//   • 만든 모델은 우리 BIM 검토로 다시 판정하고, 부적합이면 고쳐서 다시 만든다(generate–validate–repair).
// 좌표계: 미터, +Y = 정북(진북), 원점 = 대지 경계 다각형의 좌하단 근처.

export type Vec2 = [number, number];

export type RoadSide = "남" | "북" | "동" | "서";

export type DesignSite = {
  /** 대지경계선(반시계 방향), 미터. */
  polygon: Vec2[];
  /** 대지면적(㎡) — 토지대장 값이 있으면 그 값, 없으면 다각형 면적. */
  area: number;
  /** 용도지역, 예: 제2종일반주거지역. */
  zone: string;
  /** 조례 지역 키(lib/corpus listRegions), 예: 서울특별시/강남구. */
  region?: string;
  regionLabel?: string;
  address?: string;
  /** 도로에 접한 변: polygon의 변 번호(i → i+1)와 도로 너비. */
  roads: { edge: number; width: number }[];
  /** 정북 쪽 인접 대지가 주거지역이 아님(시행령 제86조②3) — 정북 일조 적용 제외. */
  northNotResidential?: boolean;
};

export type DesignUse = "다세대주택" | "오피스텔" | "근린생활시설";
export type GroundUse = "필로티주차" | "근린생활시설" | "주택";
export type Strategy = "max" | "box" | "relaxed";
/** 매스 형태: 계단식(사선 따라감) · 정형 · L자 · ㄷ자 · 모서리 깎기 · 탑상형. */
export type Form = "step" | "box" | "L" | "U" | "chamfer" | "tower";
export const FORM_LABEL: Record<Form, string> = { step: "계단식", box: "정형", L: "L자형", U: "ㄷ자형", chamfer: "모서리 깎기", tower: "탑상형" };
export type UnitType = { area: number; share: number };
export type ParkingMode = "지상" | "지하" | "기계식";

export type DesignBrief = {
  use: DesignUse;
  /** 1층 쓰임(다세대): 필로티 주차가 기본. */
  ground: GroundUse;
  /** 원하는 지상 층수(필로티 포함). 없으면 법규가 허용하는 만큼. */
  floors?: number;
  /** 세대 전용면적(㎡) — 대표값. unitTypes가 있으면 그 가중평균. */
  unitArea: number;
  /** 세대(호실) 타입 구성: 전용면적과 비율. */
  unitTypes?: UnitType[];
  /** 1층 위로 더 둘 근린생활시설 층 수(2층부터). */
  retailUpper?: number;
  /** 만들 형태(없으면 용도에 맞는 전부). */
  forms?: Form[];
  /** 승강기: auto = 6층 이상이거나 오피스텔 4층 이상. */
  elevator?: "auto" | "on" | "off";
  /** 주차 방식과 기계식 대수. */
  parking?: ParkingMode;
  mechanical?: number;
  /** 원하는 세대수(없으면 면적으로 결정). */
  units?: number;
  /** 층고(m). */
  storeyHeight: number;
  /** 해석하지 못한 요구(그대로 보여 준다). */
  notes: string[];
  /** 요구사항 원문. */
  text?: string;
  /** 해석 방법. */
  source: "form" | "rules" | "ai";
};

export type LimitCitation = { label: string; quote?: string; verified: boolean; sourceUrl?: string };

export type DesignLimits = {
  /** 건폐율 상한(%). */
  bcr: number;
  /** 용적률 상한(%). */
  far: number;
  /** 정북 일조(시행령 제86조①): 높이 low(10m) 이하 near m, 초과 부분 높이×ratio. */
  north: { applies: boolean; near: number; ratio: number; threshold: number; reason?: string };
  /** 공동주택 채광 일조(제86조③1): 높이 ≤ 인접대지경계선까지 거리 × factor. 다세대는 이격 ≥ minGap이면 제외. */
  light: { applies: boolean; factor: number; minGap: number };
  /** 대지 안의 공지(별표 2 + 조례): 건축선(도로 쪽)과 인접 대지경계선에서 띄울 거리. */
  setback: { road: number; adjacent: number };
  /** 조경: 대지면적 대비 비율(%)과 대상 여부. */
  landscape: { percent: number; minSite: number };
  /** 다세대 정의(건축법 시행령 별표 1): 주택으로 쓰는 층수·바닥면적 합계 상한. */
  housing: { maxFloors: number; maxArea: number };
  /** 주차(주택건설기준 등에 관한 규정 제27조①1): 전용면적 합계 ㎡당 대수 분모, 세대당 최소. */
  parking: { per: number; perLarge: number; minPerUnit: number; minPerSmallUnit: number; regionClass: string; retailPer: number };
  /** 높이·층수 상한(지구단위계획·고도지구). */
  maxHeight?: number;
  maxFloors?: number;
  citations: LimitCitation[];
  notes: string[];
};

export type Space = { name: string; use: "거실" | "계단실" | "홀" | "승강기" | "복도" | "주차"; outline: Vec2[]; unit?: string; type?: string; exclusive?: number };

export type Floor = {
  /** 1 = 지상 1층. */
  level: number;
  /** 바닥 높이(m). */
  z: number;
  height: number;
  /** 이 층의 실내(외벽·실) 외곽. */
  outline: Vec2[];
  /** 이 층 위 슬래브의 외곽(위층이 들어갈 판). 1층에서 주차 필로티가 있으면 outline보다 넓다. */
  plate: Vec2[];
  use: GroundUse | "주택" | "오피스텔" | "지하주차";
  spaces: Space[];
  /** 지붕이 되는 아래층 부분(테라스)의 난간 선분. */
  terraceEdges: [Vec2, Vec2][];
};

export type Core = {
  /** 코어 사각형 네 꼭짓점(반시계), 계단은 v 방향으로 오르내린다. */
  rect: Vec2[];
  origin: Vec2;
  u: Vec2;
  v: Vec2;
  width: number;
  depth: number;
  /** 승강로(계단실 동쪽, 북측) 폭. 0이면 없음. */
  lift: number;
};

export type UnitInfo = { name: string; floor: number; type: string; exclusive: number; supply: number };
export type FloorRow = { level: number; use: string; area: number; exclusive: number; units: number };

export type DesignVariant = {
  id: string;
  strategy: Strategy;
  form: Form;
  label: string;
  summary: string;
  floors: Floor[];
  core: Core;
  stalls: Vec2[][];
  landscape: Vec2[][];
  roofZ: number;
  units: UnitInfo[];
  table: FloorRow[];
  /** 지하 주차층(있으면). */
  basement?: { outline: Vec2[]; stalls: Vec2[][]; ramp: Vec2[]; depth: number };
  metrics: {
    footprint: number;
    bcr: number;
    gfa: number;
    farArea: number;
    far: number;
    height: number;
    floorsAbove: number;
    housingFloors: number;
    units: number;
    exclusiveTotal: number;
    parkingRequired: number;
    parkingProvided: number;
    parkingMechanical: number;
    parkingBasement: number;
    retailArea: number;
    elevator: boolean;
    landscapeRequired: number;
    landscapeProvided: number;
    type: string;
  };
  /** 왜 이 크기에서 멈췄는지(정북 사선, 용적률, 주차, 다세대 정의 …). */
  limitedBy: string[];
  warnings: string[];
};

export type DesignInput = { site: DesignSite; limits: DesignLimits; brief: DesignBrief };
