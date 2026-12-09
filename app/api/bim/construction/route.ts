import { planConstruction, type PlanInput, type PlanRecords, type PourRecord } from "@/lib/bim/construction-plan";
import type { Cement } from "@/lib/bim/kcs";
import type { BimFacts } from "@/lib/bim/types";
import { phaseHandler } from "@/lib/review/routes/handler";
import type { ProjectValues } from "@/lib/review/types";

export const runtime = "nodejs";
export const maxDuration = 30;
export const dynamic = "force-dynamic";

const VALUE_KEYS = ["주용도", "구조", "용도지역", "세대수"] as const;
const CEMENTS = new Set<Cement>(["보통", "혼합", "조강"]);
const RAIN = new Set(["없음", "보호·승인", "조치 없음"]);
const num = (x: unknown, lo: number, hi: number) => (typeof x === "number" && Number.isFinite(x) && x >= lo && x <= hi ? x : undefined);

function pourRecord(x: unknown): PourRecord {
  const r = (x && typeof x === "object" ? x : {}) as Record<string, unknown>;
  const out: PourRecord = {
    mean: num(r.mean, -40, 50), min24: num(r.min24, -40, 50), max24: num(r.max24, -40, 60), place: num(r.place, -10, 80),
    mix: num(r.mix, 0, 1440), side: num(r.side, 0, 200), bottom: num(r.bottom, 0, 200),
  };
  if (typeof r.rain === "string" && RAIN.has(r.rain)) out.rain = r.rain as PourRecord["rain"];
  if (typeof r.shores === "boolean") out.shores = r.shores;
  if (Array.isArray(r.tests)) out.tests = r.tests.map(t => num(t, 0, 300)).filter((t): t is number => t !== undefined).slice(0, 60);
  return out;
}

// 시공 점검계획: 모델 물량·형상 + 공사 조건 → KCS·산업안전보건기준 근거의 층별 검측 계획, 현장 기록이 있으면 판정.
export const POST = phaseHandler<{ facts?: BimFacts; values?: ProjectValues; input?: Record<string, unknown>; records?: { pours?: Record<string, unknown>; guard?: Record<string, unknown> } }, unknown>("시공 점검계획", async body => {
  if (!body.facts || body.facts.version !== 1) throw new Error("검토할 모델 정보가 없습니다. IFC 파일을 다시 불러오세요.");
  const raw = body.input || {};
  const input: PlanInput = {
    start: typeof raw.start === "string" && /^\d{4}-\d{2}-\d{2}$/.test(raw.start) ? raw.start : undefined,
    cycle: num(raw.cycle, 1, 60), fck: num(raw.fck, 10, 120), fcn: num(raw.fcn, 10, 130),
    cement: typeof raw.cement === "string" && CEMENTS.has(raw.cement as Cement) ? (raw.cement as Cement) : undefined,
    gangForm: raw.gangForm === true, durable: raw.durable === true,
  };
  const records: PlanRecords = { pours: {} };
  for (const [k, v] of Object.entries(body.records?.pours ?? {}).slice(0, 200)) if (/^[\w가-힣-]{1,40}$/.test(k)) records.pours![k] = pourRecord(v);
  const g = body.records?.guard;
  if (g) records.guard = { top: num(g.top, 0, 300), toe: num(g.toe, 0, 100) };
  const values: ProjectValues = {};
  for (const k of VALUE_KEYS) { const v = body.values?.[k]; if (v && (typeof v.value === "string" || typeof v.value === "number")) values[k] = v; }
  return planConstruction(body.facts, values, input, records);
});
