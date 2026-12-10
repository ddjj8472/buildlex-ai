// BuildLex MCP 서버 — 사용자의 AI(Claude·ChatGPT·Gemini 구독 등)가 두뇌, BuildLex는 엔진.
//
// 기본(권장) 모드에서는 BuildLex 서버가 AI를 한 번도 부르지 않는다:
//   - 법규 질문: search_law가 웹 답변과 같은 근거 묶음(검색·연결 조문·법령 구조·조문 연혁·입법 취지·해석례·법리 노트)과
//     작성 방법을 돌려주고, 답은 사용자의 AI가 쓴다(/api/engine/evidence).
//   - 모델 검토·법규 한도·시공 점검계획: 원래 규칙 엔진이라 AI가 필요 없다.
// IFC 측정(web-ifc → analyze)은 사용자 컴퓨터에서, 판정·조문·조례는 서버에서. 서버를 고치면 MCP도 그대로 따라간다.
// 서버 AI로 답까지 받는 buildlex_answer는 설정(server_ai)에서 켤 때만 나타난다.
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
import type { DesignLimits } from "../lib/design/types.ts";
import { buildBrief, buildSite, files, makeOptions, reviewOption, summarize } from "./design.ts";

const BASE = (process.env.BUILDLEX_URL || "https://buildlex-ai-con-reg-lite.vercel.app").replace(/\/+$/, "");
const BYPASS = (process.env.BUILDLEX_BYPASS || "").trim();
const DEFAULT_REGION = (process.env.BUILDLEX_REGION || "").trim();
const SERVER_AI = /^(1|true|yes)$/i.test(process.env.BUILDLEX_SERVER_AI || "");
const VERSION = "1.2.0";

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
  const m = await measureBytes(new Uint8Array(fs.readFileSync(abs)), abs, Math.round((st.size / 1048576) * 10) / 10);
  cache.set(abs, { mtime: st.mtimeMs, m });
  return m;
}

/** IFC 바이트 → 측정값 + Revit ElementId(IFC Tag). 웹의 브라우저 워커와 같은 리더·측정 코드. */
async function measureBytes(bytes: Uint8Array, file: string, mb: number): Promise<Measured> {
  const a = await ifcApi();
  const model = readIfc(a, bytes);
  const { facts } = analyze(model, { file: path.basename(file) });
  // Revit이 IFC로 내보낼 때 Tag에 ElementId를 적는다 — Revit MCP가 그 부재를 바로 선택할 수 있게.
  const tags = new Map<number, string>();
  const id = a.OpenModel(bytes);
  try {
    for (const e of model.elements) {
      try { const line = a.GetLine(id, e.id); const t = line?.Tag?.value; if (t !== undefined && t !== null && String(t).trim()) tags.set(e.id, String(t)); } catch { /* skip */ }
    }
  } finally { a.CloseModel(id); }
  return { facts, tags, file, mb };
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
    "법규 질문은 search_law로 근거 묶음을 받고, 묶음 맨 앞의 [작성 방법]대로 네가 답을 쓴다(근거 번호 [n] 표기, 묶음에 없는 조문·수치 금지). 원문이 더 필요하면 get_article.",
    "Revit 모델 검토 순서: Revit MCP로 열린 모델을 IFC로 내보내기(RevitCortex: ifc_export_with_configuration) → review_ifc(내보낸 파일 경로) → 결과 elements[].revit_id(숫자 ElementId)로 Revit MCP에서 표시(override_graphics colorR=255, operate_element select/isolate)·수정(set_element_parameters) → 다시 내보내 review_ifc로 재검토(파일이 바뀌면 다시 측정).",
    "위반 부재가 없는 규칙(예: 대지·면적 규칙)은 revit_id가 없다 — 그럴 땐 requirement와 provided로 설명한다.",
    "설계안이 필요하면 generate_design: 대지·요구사항을 넣고, 기본 대안의 제약(limited_by)을 보고 성향이 다른 concepts(형태·건폐 사용률·층수)를 골라 다시 부를 수 있다. 결과는 같은 BIM 규칙으로 검토·수정된다.",
    "현장 기록 판정은 construction_plan의 records(층 이름 → 기온·타설 온도·해체 강도·압축강도 등).",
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
    report: z.boolean().optional().describe("보완요구서(마크다운)도 함께 받기"),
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
  const res = json(
    `BuildLex 검토 — ${path.basename(m.file)} (${m.mb}MB, ${Math.round((Date.now() - t0) / 100) / 10}초)\n부적합 ${s.FAIL ?? 0} · 확인 필요 ${s.UNCLEAR ?? 0} · 적합 ${s.PASS ?? 0} · 해당 없음 ${s.NOT_APPLICABLE ?? 0}${r.region ? ` · 지역 ${r.region.label}` : ""}\n위반 부재는 elements[].revit_id(Revit ElementId)로 Revit에서 선택할 수 있습니다.`,
    { building: { storeys_above: m.facts.building.storeysAbove, height_m: m.facts.building.height, gross_floor_area: m.facts.building.grossFloorArea, footprint: m.facts.building.footprint }, rules },
  );
  if (a.report) res.content.push({ type: "text" as const, text: `## 보완요구서\n\n${r.md}` });
  return res;
});

const pourRecord = z.object({
  mean: z.number().optional().describe("타설일 일평균기온 ℃"),
  min24: z.number().optional().describe("타설 후 24시간 최저기온 ℃"),
  max24: z.number().optional().describe("타설 후 24시간 최고기온 ℃"),
  place: z.number().optional().describe("타설 시 콘크리트 온도 ℃"),
  mix: z.number().optional().describe("비비기~타설 종료 시간(분)"),
  rain: z.enum(["없음", "보호·승인", "조치 없음"]).optional(),
  side: z.number().optional().describe("측면 거푸집 해체 시 압축강도 MPa"),
  bottom: z.number().optional().describe("슬래브·보 밑면 거푸집 해체 시 압축강도 MPa"),
  shores: z.boolean().optional().describe("타설층 포함 3개 층 동바리 존치"),
  tests: z.array(z.number()).optional().describe("압축강도 1회 시험값들(공시체 3개 평균) MPa"),
});

server.registerTool("construction_plan", {
  title: "시공 점검계획·판정",
  description: "IFC 모델의 타설 물량·형상으로 층별 타설·검측 계획(압축강도 시험 횟수, 거푸집 해체 강도, 동바리 존치, 가설구조물 구조검토 대상, 추락 방호 물량)을 KCS 표준시방서·산업안전보건기준 근거와 함께 만든다. 현장 기록(records)을 주면 그 층을 적합·부적합으로 판정한다.",
  inputSchema: {
    path: z.string().describe("IFC 파일의 절대 경로"),
    start: z.string().optional().describe("골조 착공일 YYYY-MM-DD"),
    fck: z.number().optional().describe("설계기준압축강도 MPa(기본 24)"),
    fcn: z.number().optional().describe("호칭강도 MPa(기온보정 포함, 없으면 fck)"),
    cycle: z.number().optional().describe("층당 골조 일수(기본 7)"),
    cement: z.enum(["보통", "혼합", "조강"]).optional(),
    gang_form: z.boolean().optional().describe("갱폼·ACS 등 작업발판 일체형 거푸집"),
    records: z.record(z.string(), pourRecord).optional().describe("층 이름(예: 2층, 기초) → 현장 기록"),
    guardrail: z.object({ top: z.number().optional().describe("상부 난간대 높이 cm"), toe: z.number().optional().describe("발끝막이판 높이 cm") }).optional(),
  },
}, async a => {
  const m = await measure(a.path);
  const pours = m.facts.construction?.pours ?? [];
  const keyOf = (name: string) => pours.find(p => p.storey === name || `${p.storey} 슬래브` === name || p.key === name)?.key;
  const rec: Record<string, unknown> = {};
  const unknown: string[] = [];
  for (const [name, r] of Object.entries(a.records ?? {})) { const k = keyOf(name.trim()); if (k) rec[k] = r; else unknown.push(name); }
  const r = await post<{ md: string; counts: Record<string, number> }>("/api/bim/construction", { facts: m.facts, values: {}, input: { start: a.start, fck: a.fck, fcn: a.fcn, cycle: a.cycle, cement: a.cement, gangForm: a.gang_form }, records: { pours: rec, guard: a.guardrail } });
  return text(`${r.md}${unknown.length ? `\n\n※ 모델에 없는 층 이름이라 판정하지 못한 기록: ${unknown.join(", ")} (모델 층: ${pours.map(p => p.storey).join(", ")})` : ""}`);
});

server.registerTool("generate_design", {
  title: "자동설계(법규 안의 매스 대안)",
  description: "대지(직사각형 또는 다각형)·도로·용도지역·요구사항으로 법규 한도 안의 매스 대안을 만들고(웹 자동설계와 같은 생성기), 같은 BIM 규칙으로 검토해 부적합이면 고쳐 다시 만든다. concepts로 어떤 개념(형태·건폐 사용률·층수 상한)을 만들지 정할 수 있다 — 대지의 제약(정북 사선·주차·용적률)을 보고 성향이 다른 개념을 골라 주면 좋다. out_dir을 주면 IFC(Revit 링크용)·DXF·보고서(HTML)를 저장한다.",
  inputSchema: {
    zone: z.string().describe("용도지역, 예: 제2종일반주거지역"),
    region: z.string().optional().describe("조례 지역 키, 예: 서울특별시/마포구"),
    width: z.number().optional().describe("직사각형 대지 가로(동서) m"),
    depth: z.number().optional().describe("직사각형 대지 세로(남북) m"),
    polygon: z.array(z.array(z.number())).optional().describe("대지 꼭짓점 [[x,y],...] m, +y가 북쪽(직사각형 대신)"),
    site_area: z.number().optional().describe("대지면적 ㎡(토지대장 값, 없으면 도형 면적)"),
    road_sides: z.array(z.enum(["남", "북", "동", "서"])).optional().describe("도로에 접한 방향(기본 남)"),
    road_width: z.number().optional().describe("도로 너비 m(기본 6)"),
    use: z.enum(["다세대주택", "오피스텔", "근린생활시설"]).optional(),
    requirements: z.string().optional().describe("요구사항 문장, 예: '5층, 59타입 6세대, 1층 필로티 주차'"),
    floors: z.number().optional(), unit_area: z.number().optional(), units: z.number().optional(),
    unit_types: z.array(z.object({ area: z.number(), share: z.number() })).optional(),
    ground: z.enum(["필로티주차", "근린생활시설", "주택"]).optional(),
    parking: z.enum(["지상", "지하", "기계식"]).optional(),
    concepts: z.array(z.object({
      name: z.string(), idea: z.string().optional(),
      form: z.enum(["step", "box", "L", "U", "chamfer", "tower"]).describe("step 계단식 · box 판상형 · L ㄱ자 · U ㄷ자 · chamfer 모서리 깎기 · tower 탑상형"),
      bcr_scale: z.number().optional().describe("건폐율 사용률 0.6~1"), floors_cap: z.number().optional(),
    })).optional().describe("만들 개념(없으면 형태별 기본 대안)"),
    count: z.number().optional().describe("기본 대안 개수(기본 4)"),
    review: z.boolean().optional().describe("BIM 규칙 검토·수정(기본 true)"),
    out_dir: z.string().optional().describe("IFC·DXF·보고서를 저장할 폴더(절대 경로)"),
  },
}, async a => {
  const t0 = Date.now();
  const site = buildSite(a);
  const brief = buildBrief(a);
  const l = await post<DesignLimits>("/api/design/limits", { zone: a.zone, region: a.region || DEFAULT_REGION || undefined, siteArea: site.area, use: brief.use });
  const { options, failed } = makeOptions(site, l, brief, a.concepts, Math.min(6, Math.max(1, a.count ?? 4)));
  if (!options.length) throw new Error(`만들 수 있는 안이 없습니다: ${failed.join(" / ") || "대지·요구사항을 확인하세요"}`);
  const check = async (ifc: string) => {
    const mm = await measureBytes(new TextEncoder().encode(ifc), "auto-design.ifc", 0);
    return post<BimReviewResult>("/api/bim/check", { facts: mm.facts, values: values({ zone: a.zone, site_area: site.area, use: brief.use }), region: site.region });
  };
  const out = [];
  for (const o of options) {
    const rv = a.review === false ? null : await reviewOption(site, l, o, check);
    const opt = rv?.option ?? o;
    const saved: string[] = [];
    if (a.out_dir) {
      const dir = path.resolve(a.out_dir);
      fs.mkdirSync(dir, { recursive: true });
      const f = files(site, l, opt, rv?.last);
      const base = path.join(dir, `BuildLex_${opt.id}_${opt.name.replace(/[\\/:*?"<>|\s]+/g, "_")}`);
      fs.writeFileSync(`${base}.ifc`, f.ifc); fs.writeFileSync(`${base}.dxf`, f.dxf); fs.writeFileSync(`${base}_보고서.html`, f.report);
      saved.push(`${base}.ifc`, `${base}.dxf`, `${base}_보고서.html`);
    }
    out.push({ ...summarize(opt), review: rv ? { fail: rv.last.fail, unclear: rv.last.unclear, pass: rv.last.pass, fails: rv.last.fails, unclears: rv.last.unclears.slice(0, 5), rounds: rv.history } : "생략", files: saved.length ? saved : undefined });
  }
  return json(`BuildLex 자동설계 — 대지 ${site.area}㎡ ${a.zone}${a.region ? ` (${a.region})` : ""}, ${out.length}개 안 (${Math.round((Date.now() - t0) / 100) / 10}초)\n법규 한도: 건폐율 ${l.bcr}% · 용적률 ${l.far}% · 정북 일조 ${l.north.applies ? "적용" : "미적용"}${l.maxFloors ? ` · 최고 ${l.maxFloors}층` : ""}${a.out_dir ? "\nIFC는 Revit에서 링크(삽입 → IFC 링크)하거나 Revit MCP ifc_link로 불러올 수 있습니다." : ""}`,
    { options: out, failed: failed.length ? failed : undefined, limits_basis: l.citations.slice(0, 8).map(c => c.label) });
});

server.registerTool("search_law", {
  title: "법규 근거 묶음",
  description: "건축 법령·조례 질문에 대해 웹 BuildLex 답변과 같은 근거 묶음을 돌려준다: 하이브리드 검색(키워드+벡터) 조문 원문, 위임·연결 조문, 법령 구조 분석(준용·적용 제외·용어 정의·부칙), 조문 연혁·입법 취지, 법제처 해석례, 법리 노트, 그리고 답 작성 방법. 서버는 AI를 쓰지 않는다 — 답은 네가 이 묶음으로 쓴다.",
  inputSchema: {
    question: z.string().describe("질문(사실관계 포함)"),
    region: z.string().optional().describe("조례 지역 키, 예: 서울특별시/강남구"),
    max_chars: z.number().optional().describe("근거 원문 분량 한도(기본 48000자)"),
  },
}, async a => {
  type Pack = { query: string; region: string | null; analysis: { legalTerms: string[]; missing: string[] } | null; evidence: { n: number; id: string; label: string; via: string; effectiveDate: string; upcoming?: string; url: string; text: string; related: { id: string; label: string }[] }[]; interpretations: { title: string; agency: string; date: string; question: string; answer: string; reason?: string; url: string }[]; notes: { title: string; text: string }[]; warnings: string[]; method: string };
  const p = await post<Pack>("/api/engine/evidence", { query: a.question, region: a.region || DEFAULT_REGION, maxChars: a.max_chars }, 70000);
  const via: Record<string, string> = { search: "검색", expand: "연결", ordinance: "조례", cited: "질문 인용" };
  const out = [
    `# BuildLex 근거 묶음 — ${p.query}`,
    `지역: ${p.region || "지정 안 됨(조례 제외)"}${p.analysis?.missing.length ? ` · 확인 필요 조건: ${p.analysis.missing.join(", ")}` : ""}`,
    "", "## 작성 방법", p.method,
    "", "## 검색 근거",
    ...p.evidence.flatMap(e => [`[${e.n}] ${e.label} · ${via[e.via] || e.via} · 시행 ${e.effectiveDate}${e.upcoming ? ` · 시행 예정 개정 ${e.upcoming}` : ""} · id=${e.id}`, e.url, e.text, ""]),
    ...(p.notes.length ? ["## 법령 구조 분석·법리 노트·운영지식", ...p.notes.map(n => `### ${n.title}\n${n.text}`), ""] : []),
    ...(p.interpretations.length ? ["## 법제처 법령해석례", ...p.interpretations.map((x, i) => `(해석례${i + 1}) ${x.title} — ${x.agency} ${x.date}\n질의: ${x.question}\n회답: ${x.answer}${x.reason ? `\n이유: ${x.reason}` : ""}\n${x.url}`), ""] : []),
    ...(p.warnings.length ? ["## 주의", ...p.warnings.map(w => `- ${w}`)] : []),
  ];
  return text(out.join("\n"));
});

server.registerTool("get_article", {
  title: "조문 전문",
  description: "조문 id(예: 건축법#61, 건축법시행령#86)로 전문·시행일·원문 링크와 이 조문이 인용하는/인용되는 조문 목록을 가져온다.",
  inputSchema: { id: z.string().describe("조문 id(search_law 결과의 id=…)"), region: z.string().optional() },
}, async a => {
  const q = new URLSearchParams({ id: a.id, ...(a.region || DEFAULT_REGION ? { region: a.region || DEFAULT_REGION } : {}) });
  const res = await fetch(`${BASE}/api/article?${q}`, { headers: headers(false), signal: AbortSignal.timeout(30000) });
  const d = (await res.json().catch(() => ({}))) as { chunk?: { lawName: string; articleNo: string; heading: string; text: string; effectiveDate: string; sourceUrl: string }; refs?: { id: string; label: string }[]; citedBy?: { id: string; label: string }[]; error?: string };
  if (!res.ok || !d.chunk) throw new Error(d.error || `조문을 가져오지 못했습니다(${res.status})`);
  const c = d.chunk;
  return text([`「${c.lawName}」 ${c.articleNo}${c.heading ? `(${c.heading})` : ""} · 시행 ${c.effectiveDate}`, c.sourceUrl, "", c.text, "",
    d.refs?.length ? `이 조문이 인용: ${d.refs.map(r => `${r.label}(id=${r.id})`).join(", ")}` : "",
    d.citedBy?.length ? `이 조문을 인용: ${d.citedBy.slice(0, 12).map(r => `${r.label}(id=${r.id})`).join(", ")}` : ""].filter(Boolean).join("\n"));
});

if (SERVER_AI) server.registerTool("buildlex_answer", {
  title: "BuildLex 서버 AI 답변",
  description: "BuildLex 서버의 AI 파이프라인(질의 분석·재순위·법리 분석·판정)으로 답까지 받는다. 서버 AI 비용이 든다 — 기본은 search_law로 근거를 받아 직접 답하는 것.",
  inputSchema: { question: z.string(), region: z.string().optional() },
}, async a => {
  const res = await fetch(`${BASE}/api/ask`, { method: "POST", headers: headers(), body: JSON.stringify({ query: a.question, region: a.region || DEFAULT_REGION }), signal: AbortSignal.timeout(130000) });
  if (!res.ok || !res.body) throw new Error(`BuildLex 서버 오류(${res.status})`);
  let answer = "", buf = "";
  const evidence: string[] = [];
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
      else if (e.type === "evidence" && e.evidence) { evidence.length = 0; for (const x of e.evidence.slice(0, 12)) evidence.push(`[${x.n}] 「${x.lawName}」 ${x.articleNo}${x.heading ? `(${x.heading})` : ""} ${x.sourceUrl}`); }
      else if (e.type === "error") throw new Error(e.message || "답변 중 오류");
      else if (e.type === "done" && e.answer) answer = e.answer;
    }
  }
  return text(`${answer.trim()}\n\n근거 조문\n${evidence.join("\n")}`);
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

// 프롬프트 — 사용자 AI가 BuildLex를 엔진으로 쓰는 두 가지 흐름.
server.registerPrompt("building_law_answer", {
  title: "건축 법규 질문 (BuildLex 근거로 답하기)",
  description: "search_law로 근거 묶음을 받아, 묶음의 작성 방법대로 근거 번호를 달아 답한다.",
  argsSchema: { question: z.string().describe("질문"), region: z.string().optional().describe("지역 키(선택)") },
}, ({ question, region }) => ({
  messages: [{ role: "user", content: { type: "text", text: `BuildLex search_law 도구로 아래 질문의 근거 묶음을 받아라${region ? `(region: ${region})` : ""}. 그다음 묶음 맨 앞 [작성 방법]을 그대로 따라 답을 써라. 근거 번호 [n]은 묶음에 있는 것만 쓰고, 원문이 더 필요하면 get_article을 불러라.\n\n질문: ${question}` } }],
}));
server.registerPrompt("revit_review_loop", {
  title: "Revit 모델 법규 검토 루프",
  description: "Revit MCP로 내보내기 → review_ifc → 위반 부재 표시 → 수정 → 재검토.",
  argsSchema: { folder: z.string().optional().describe("IFC를 내보낼 폴더(기본: 문서 폴더)"), region: z.string().optional() },
}, ({ folder, region }) => ({
  messages: [{ role: "user", content: { type: "text", text: `1) Revit MCP(RevitCortex)의 ifc_export_with_configuration으로 열린 모델을 ${folder || "내 문서 폴더"}에 IFC로 내보내라.\n2) BuildLex review_ifc로 그 파일을 검토하라${region ? `(region: ${region})` : ""}.\n3) 부적합 항목마다 법정 기준·현황·근거 조문을 짧게 정리하고, elements[].revit_id를 override_graphics(빨강)와 operate_element(select)로 Revit에 표시하라.\n4) 고칠 방법을 제안하고, 내가 승인하면 set_element_parameters로 고친 뒤 다시 내보내 review_ifc로 재검토하라.` } }],
}));

server.connect(new StdioServerTransport()).catch(e => { console.error("buildlex-mcp:", e); process.exit(1); });
