// BuildLex MCP 서버 — 웹사이트와 같은 검토 엔진을 Claude(와 Revit MCP)에서 도구로 쓴다.
//
// 구조는 웹과 같다: IFC 측정(web-ifc → analyze)은 사용자 컴퓨터에서, 법규 판정·조문·조례·AI는 서버(배포된 BuildLex)에서.
// 그래서 서버 쪽 규칙·코퍼스·프롬프트를 고치면 MCP도 그대로 따라간다(측정 코드만 이 번들에 들어 있다).
// Revit 쪽 조작(내보내기·선택·수정)은 RevitCortex 같은 Revit MCP가 맡고, 여기서는 위반 부재의
// Revit ElementId(IFC Tag)와 IFC GUID를 돌려줘서 두 서버가 같은 부재를 가리키게 한다.
//
// 빌드: cd mcp && npm install && npm run build → mcp/build/buildlex.mcpb (Claude 데스크톱 확장, Claude에 내장된 Node로 실행)
import fs from "node:fs";
import path from "node:path";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import * as WebIFC from "web-ifc";
import { z } from "zod";
import { analyze } from "../lib/bim/analyze.ts";
import { readIfc } from "../lib/bim/ifc-read.ts";
import type { BimFacts, BimReviewResult } from "../lib/bim/types.ts";

const BASE = (process.env.BUILDLEX_URL || "https://buildlex-ai-con-reg-lite.vercel.app").replace(/\/+$/, "");
const BYPASS = (process.env.BUILDLEX_BYPASS || "").trim();
const DEFAULT_REGION = (process.env.BUILDLEX_REGION || "").trim();
const VERSION = "1.0.0";

// ───────────────────────────── server calls ─────────────────────────────

function headers(json = true): Record<string, string> {
  const h: Record<string, string> = { "User-Agent": `buildlex-mcp/${VERSION}` };
  if (json) h["Content-Type"] = "application/json";
  if (BYPASS) h["x-vercel-protection-bypass"] = BYPASS;
  return h;
}

async function post<T>(route: string, body: unknown, timeoutMs = 90000): Promise<T> {
  const res = await fetch(`${BASE}${route}`, { method: "POST", headers: headers(), body: JSON.stringify(body), signal: AbortSignal.timeout(timeoutMs) });
  const text = await res.text();
  let data: { ok?: boolean; result?: T; error?: string } = {};
  try { data = JSON.parse(text); } catch {
    if (/vercel|sso|login|authentication/i.test(text.slice(0, 3000))) throw new Error(`BuildLex 서버가 Vercel 인증 페이지를 돌려줬습니다(${res.status}). 확장 설정의 'Vercel 보호 우회 토큰'을 넣거나, 배포 보호를 미리보기에만 걸어 주세요.`);
    throw new Error(`BuildLex 서버 응답을 읽지 못했습니다(${res.status}).`);
  }
  if (!res.ok || !data.ok) throw new Error(data.error || `BuildLex 서버 오류(${res.status})`);
  return data.result as T;
}

// ───────────────────────────── IFC 측정 (웹의 브라우저 워커와 같은 코드) ─────────────────────────────

let api: WebIFC.IfcAPI | null = null;
async function ifcApi() {
  if (api) return api;
  const a = new WebIFC.IfcAPI();
  a.SetWasmPath(__dirname + path.sep, true); // web-ifc-node.wasm은 번들 옆에 있다
  await a.Init();
  api = a;
  return a;
}

type Measured = { facts: BimFacts; tags: Map<number, string>; file: string; mb: number };
const cache = new Map<string, { mtime: number; m: Measured }>();

/** IFC 파일 → 측정값(facts) + 요소 id → Revit ElementId(IFC Tag). 같은 파일이 안 바뀌었으면 다시 읽지 않는다. */
async function measure(file: string): Promise<Measured> {
  const abs = path.resolve(file.replace(/^"|"$/g, ""));
  if (!fs.existsSync(abs)) throw new Error(`파일이 없습니다: ${abs}`);
  if (!/\.ifc$/i.test(abs)) throw new Error("IFC 파일(.ifc)만 검토합니다. Revit에서 IFC로 내보낸 파일 경로를 주세요.");
  const st = fs.statSync(abs);
  const hit = cache.get(abs);
  if (hit && hit.mtime === st.mtimeMs) return hit.m;
  const bytes = new Uint8Array(fs.readFileSync(abs));
  const a = await ifcApi();
  const model = readIfc(a, bytes);
  const { facts } = analyze(model, { file: path.basename(abs) });
  // Revit이 IFC로 내보낼 때 Tag에 ElementId를 적는다 — Revit MCP가 그 부재를 바로 선택할 수 있게.
  const tags = new Map<number, string>();
  const id = a.OpenModel(bytes);
  try {
    for (const e of model.elements) {
      try { const line = a.GetLine(id, e.id); const t = line?.Tag?.value; if (t !== undefined && t !== null && String(t).trim()) tags.set(e.id, String(t)); } catch { /* skip */ }
    }
  } finally { a.CloseModel(id); }
  const m = { facts, tags, file: abs, mb: Math.round((st.size / 1048576) * 10) / 10 };
  cache.set(abs, { mtime: st.mtimeMs, m });
  return m;
}

const values = (a: { zone?: string; site_area?: number; use?: string }) => {
  const v: Record<string, { value: string | number; raw: string }> = {};
  if (a.zone) v.용도지역 = { value: a.zone, raw: "MCP 입력" };
  if (a.site_area) v.대지면적 = { value: a.site_area, raw: "MCP 입력" };
  if (a.use) v.주용도 = { value: a.use, raw: "MCP 입력" };
  return v;
};

const text = (s: string) => ({ content: [{ type: "text" as const, text: s }] });
const json = (title: string, o: unknown) => text(`${title}\n\n\`\`\`json\n${JSON.stringify(o, null, 1)}\n\`\`\``);

// ───────────────────────────── tools ─────────────────────────────

const server = new McpServer({ name: "buildlex", version: VERSION }, {
  instructions: [
    "BuildLex: 한국 건축 법규 검토 엔진(웹사이트와 같은 서버). 판정·근거 조문은 이 도구 결과만 인용하고 지어내지 않는다.",
    "Revit 모델 검토 순서: Revit MCP로 열린 모델을 IFC로 내보내기(RevitCortex: ifc_export_with_configuration) → review_ifc(내보낸 파일 경로) → 결과 elements[].revit_id(숫자 ElementId)로 Revit MCP에서 표시(override_graphics colorR=255, operate_element select/isolate)·수정(set_element_parameters) → 다시 내보내 review_ifc로 재검토(파일이 바뀌면 다시 측정).",
    "위반 부재가 없는 규칙(예: 대지·면적 규칙)은 revit_id가 없다 — 그럴 땐 requirement와 provided로 설명한다.",
    "지역(region)은 '서울특별시/강남구' 형식. 모르면 list_regions로 찾는다. 대지·용도지역 정보가 IFC 속성(BuildLex_KR)에 없으면 zone·site_area로 넘긴다.",
  ].join("\n"),
});

server.registerTool("review_ifc", {
  title: "IFC 법규 검토",
  description: "IFC 파일을 BuildLex 법규 규칙으로 검토한다(웹 BIM 검토와 같은 엔진). 규칙별 적합·부적합·확인 필요, 법정 기준, 근거 조문, 위반 부재(Revit ElementId·IFC GUID)를 돌려준다.",
  inputSchema: {
    path: z.string().describe("IFC 파일의 절대 경로(예: C:\\Users\\...\\model.ifc)"),
    region: z.string().optional().describe("조례 지역 키, 예: 서울특별시/강남구"),
    zone: z.string().optional().describe("용도지역(모델에 없을 때), 예: 제2종일반주거지역"),
    site_area: z.number().optional().describe("대지면적 ㎡(모델에 없을 때)"),
    use: z.string().optional().describe("주용도(모델에 없을 때), 예: 다세대주택"),
    only_failed: z.boolean().optional().describe("부적합·확인 필요만(기본 true)"),
  },
}, async a => {
  const t0 = Date.now();
  const m = await measure(a.path);
  const r = await post<BimReviewResult>("/api/bim/check", { facts: m.facts, values: values(a), region: a.region || DEFAULT_REGION || undefined });
  const only = a.only_failed !== false;
  const rid = (id: number) => { const t = m.tags.get(id); return t && /^\d+$/.test(t) ? Number(t) : t ?? null; };
  const el = (x: { id: number; guid: string; name: string; type: string; storey?: string }) => ({ revit_id: rid(x.id), ifc_guid: x.guid, name: x.name, type: x.type, storey: x.storey });
  const rules = r.rules.filter(x => !only || x.status === "FAIL" || x.status === "UNCLEAR").map(x => ({
    id: x.check_id, title: x.title, status: x.status, requirement: x.requirement, provided: x.provided?.text,
    basis: x.citations.slice(0, 3).map(c => ({ label: c.label, quote: c.quote.slice(0, 160), url: c.sourceUrl })),
    issues: x.issues.slice(0, 12).map(i => ({ title: i.title, detail: i.detail, storey: i.storey, measured: i.measured, required: i.required, elements: i.refs.slice(0, 8).map(el) })),
    notes: x.notes.slice(0, 2),
  }));
  const s = r.summary.by_status;
  return json(
    `BuildLex 검토 — ${path.basename(m.file)} (${m.mb}MB, ${Math.round((Date.now() - t0) / 100) / 10}초)\n부적합 ${s.FAIL ?? 0} · 확인 필요 ${s.UNCLEAR ?? 0} · 적합 ${s.PASS ?? 0} · 해당 없음 ${s.NOT_APPLICABLE ?? 0}${r.region ? ` · 지역 ${r.region.label}` : ""}\n위반 부재는 elements[].revit_id(Revit ElementId)로 Revit에서 선택할 수 있습니다.`,
    { building: { storeys_above: m.facts.building.storeysAbove, height_m: m.facts.building.height, gross_floor_area: m.facts.building.grossFloorArea, footprint: m.facts.building.footprint }, rules },
  );
});

server.registerTool("construction_plan", {
  title: "시공 점검계획",
  description: "IFC 모델의 타설 물량·형상으로 층별 타설·검측 계획(압축강도 시험 횟수, 거푸집 해체 강도, 동바리 존치, 가설구조물 구조검토 대상, 추락 방호 물량)을 KCS 표준시방서·산업안전보건기준 근거와 함께 만든다.",
  inputSchema: {
    path: z.string().describe("IFC 파일의 절대 경로"),
    start: z.string().optional().describe("골조 착공일 YYYY-MM-DD"),
    fck: z.number().optional().describe("설계기준압축강도 MPa(기본 24)"),
    cycle: z.number().optional().describe("층당 골조 일수(기본 7)"),
  },
}, async a => {
  const m = await measure(a.path);
  const r = await post<{ md: string }>("/api/bim/construction", { facts: m.facts, values: {}, input: { start: a.start, fck: a.fck, cycle: a.cycle }, records: {} });
  return text(r.md);
});

server.registerTool("ask_building_law", {
  title: "건축 법규 질문",
  description: "건축 법령·조례 질문에 근거 조문(원문·링크)과 함께 답한다(웹 질문과 같은 RAG 파이프라인). 30~90초 걸릴 수 있다.",
  inputSchema: { question: z.string().describe("질문"), region: z.string().optional().describe("조례 지역 키, 예: 서울특별시/강남구") },
}, async a => {
  const res = await fetch(`${BASE}/api/ask`, { method: "POST", headers: headers(), body: JSON.stringify({ query: a.question, region: a.region || DEFAULT_REGION }), signal: AbortSignal.timeout(130000) });
  if (!res.ok || !res.body) throw new Error(`BuildLex 서버 오류(${res.status})${res.status === 401 || res.status === 403 ? " — Vercel 보호 우회 토큰을 확인하세요" : ""}`);
  let answer = "", buf = "";
  const evidence: { n: number; label: string; url: string }[] = [];
  const warnings: string[] = [];
  const dec = new TextDecoder();
  for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) {
    buf += dec.decode(chunk, { stream: true });
    let i: number;
    while ((i = buf.indexOf("\n\n")) >= 0) {
      const line = buf.slice(0, i).replace(/^data:\s*/, ""); buf = buf.slice(i + 2);
      let e: { type: string; text?: string; message?: string; answer?: string; evidence?: { n: number; lawName: string; articleNo: string; heading: string; sourceUrl: string }[] };
      try { e = JSON.parse(line); } catch { continue; }
      if (e.type === "delta" && e.text) answer += e.text;
      else if (e.type === "reset") answer = "";
      else if (e.type === "evidence" && e.evidence) { evidence.length = 0; for (const x of e.evidence.slice(0, 12)) evidence.push({ n: x.n, label: `「${x.lawName}」 ${x.articleNo}${x.heading ? `(${x.heading})` : ""}`, url: x.sourceUrl }); }
      else if (e.type === "warning" && e.message) warnings.push(e.message);
      else if (e.type === "error") throw new Error(e.message || "답변 중 오류");
      else if (e.type === "done" && e.answer) answer = e.answer;
    }
  }
  return text(`${answer.trim()}\n\n근거 조문\n${evidence.map(x => `[${x.n}] ${x.label} ${x.url}`).join("\n")}${warnings.length ? `\n\n참고: ${warnings.slice(0, 2).join(" / ")}` : ""}`);
});

server.registerTool("design_limits", {
  title: "대지 법규 한도",
  description: "용도지역·대지면적·지역으로 건폐율·용적률 상한(조례 반영), 정북 일조 사선, 대지 안의 공지, 조경, 주차 기준을 근거 조문과 함께 계산한다. Revit에서 매스를 잡기 전에 쓴다.",
  inputSchema: {
    zone: z.string().describe("용도지역, 예: 제2종일반주거지역"),
    site_area: z.number().describe("대지면적 ㎡"),
    region: z.string().optional().describe("조례 지역 키"),
    use: z.enum(["다세대주택", "근린생활시설"]).optional(),
  },
}, async a => {
  const l = await post<Record<string, unknown> & { citations?: { label: string; sourceUrl?: string }[] }>("/api/design/limits", { zone: a.zone, siteArea: a.site_area, region: a.region || DEFAULT_REGION || undefined, use: a.use });
  return json(`법규 한도 — ${a.zone}, 대지 ${a.site_area}㎡`, { ...l, citations: (l.citations ?? []).slice(0, 12).map(c => ({ label: c.label, url: c.sourceUrl })) });
});

server.registerTool("list_regions", {
  title: "조례 지역 찾기",
  description: "조례가 색인된 시·군·구 목록에서 이름으로 지역 키를 찾는다(region 인자에 쓴다).",
  inputSchema: { query: z.string().optional().describe("예: 강남, 수원") },
}, async a => {
  const res = await fetch(`${BASE}/api/regions`, { headers: headers(false), signal: AbortSignal.timeout(30000) });
  const data = (await res.json().catch(() => ({}))) as { regions?: { key: string; label: string }[] };
  if (!res.ok || !data.regions) throw new Error(`지역 목록을 받지 못했습니다(${res.status})`);
  const q = (a.query || "").replace(/\s/g, "");
  const hit = data.regions.filter(r => !q || r.label.replace(/\s/g, "").includes(q) || r.key.includes(q)).slice(0, 30);
  return text(hit.map(r => `${r.key}  (${r.label})`).join("\n") || "찾는 지역이 없습니다.");
});

server.registerTool("server_status", {
  title: "BuildLex 연결 확인",
  description: "BuildLex 서버 주소와 연결 상태(인증 포함)를 확인한다.",
  inputSchema: {},
}, async () => {
  try {
    const res = await fetch(`${BASE}/api/regions`, { headers: headers(false), signal: AbortSignal.timeout(20000) });
    const ok = res.ok && /json/.test(res.headers.get("content-type") || "");
    return text(`서버: ${BASE}\n상태: ${ok ? "연결됨" : `응답 ${res.status}${res.status === 401 || res.status === 403 || !ok ? " — Vercel 인증에 막혔습니다. 확장 설정에 보호 우회 토큰을 넣으세요." : ""}`}\n우회 토큰: ${BYPASS ? "설정됨" : "없음"}\n측정 엔진: web-ifc ${WebIFC ? "포함" : "없음"}`);
  } catch (e) {
    return text(`서버: ${BASE}\n연결 실패: ${e instanceof Error ? e.message : String(e)}`);
  }
});

server.connect(new StdioServerTransport()).catch(e => { console.error("buildlex-mcp:", e); process.exit(1); });
