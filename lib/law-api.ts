// 국가법령정보 Open API (law.go.kr/DRF) — used live for what the offline
// corpus does not carry: 별표 본문 and 법령해석례(질의회신). Every call is
// optional, time-boxed and cached; failures degrade to links, never to guesses.
import type { Interpretation } from "./types.ts";

const API = "https://www.law.go.kr/DRF";
const OC = () => process.env.LAW_API_OC || "";
const cache = new Map<string, { at: number; value: unknown }>();
const TTL = 1000 * 60 * 60 * 12;

type J = Record<string, unknown>;
const rec = (v: unknown): J => (v && typeof v === "object" ? (v as J) : {});
const arr = <T>(v: T | T[] | undefined): T[] => (v === undefined ? [] : Array.isArray(v) ? v : [v]);
function txt(v: unknown): string {
  if (typeof v === "string" || typeof v === "number") return String(v);
  if (Array.isArray(v)) return v.map(txt).filter(Boolean).join("\n");
  if (v && typeof v === "object") return txt((v as J).content ?? (v as J)["내용"] ?? "");
  return "";
}
const strip = (s: string) => s.replace(/<[^>]+>/g, " ").replace(/&nbsp;/g, " ").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&").replace(/[ \t]+/g, " ").trim();

async function getJSON(params: Record<string, string>, timeoutMs = 7000): Promise<J> {
  const endpoint = params.endpoint;
  const q = new URLSearchParams({ OC: OC(), type: "JSON", ...params });
  q.delete("endpoint");
  const url = `${API}/${endpoint}?${q}`;
  const hit = cache.get(url);
  if (hit && Date.now() - hit.at < TTL) return hit.value as J;
  const res = await fetch(url, { signal: AbortSignal.timeout(timeoutMs), headers: { "User-Agent": "buildlex-ai/2.0", Referer: "https://www.law.go.kr/" } });
  if (!res.ok) throw new Error(`law.go.kr ${res.status}`);
  const text = await res.text();
  if (text.trim().startsWith("<")) throw new Error("law.go.kr returned HTML (점검 또는 인증 오류)");
  const value = JSON.parse(text) as J;
  cache.set(url, { at: Date.now(), value });
  return value;
}

export const lawApiEnabled = () => !!OC();

/** 별표 본문 by 법령MST + 별표 번호 ("별표 1", "별표 1의2"). */
export async function fetchAppendix(mst: string, articleNo: string, timeoutMs = 7000): Promise<string | null> {
  if (!lawApiEnabled() || !mst) return null;
  const m = articleNo.match(/별표\s*(\d+)(?:의(\d+))?/);
  if (!m) return null;
  // The whole 법령 (with every 별표) comes back in one response — large for 시행령s, so callers
  // that only need a 별표 pass a longer timeout. The response is cached for all its 별표.
  const data = await getJSON({ endpoint: "lawService.do", target: "law", MST: mst }, timeoutMs);
  const units = arr(rec(rec(data["법령"])["별표"])["별표단위"] as J | J[] | undefined);
  const unit = units.map(rec).find(u => Number(txt(u["별표번호"])) === Number(m[1]) && Number(txt(u["별표가지번호"]) || 0) === Number(m[2] || 0) && /별표|^$/.test(txt(u["별표구분"])));
  const body = unit ? strip(txt(unit["별표내용"])) : "";
  return body || null;
}

/** 법령해석례(법제처 질의회신) search. */
export async function searchInterpretations(query: string, limit = 3): Promise<Interpretation[]> {
  if (!lawApiEnabled()) return [];
  const data = await getJSON({ endpoint: "lawSearch.do", target: "expc", query, display: String(Math.max(limit * 2, 6)) });
  const items = arr(rec(data["Expc"])["expc"] as J | J[] | undefined).map(rec).slice(0, limit);
  const out: Interpretation[] = [];
  await Promise.all(items.map(async it => {
    const id = txt(it["법령해석례일련번호"]);
    let question = "", answer = "";
    try {
      const d = rec((await getJSON({ endpoint: "lawService.do", target: "expc", ID: id }, 5000))["ExpcService"]);
      question = strip(txt(d["질의요지"]));
      answer = strip(txt(d["회답"]));
    } catch { /* keep list entry only */ }
    const link = txt(it["법령해석례상세링크"]);
    out.push({
      title: strip(txt(it["안건명"])),
      agency: txt(it["회신기관명"]) || "법제처",
      date: txt(it["회신일자"]),
      question: question.slice(0, 1200),
      answer: answer.slice(0, 1500),
      url: link ? new URL(link.replace(/OC=[^&]*&?/, ""), "https://www.law.go.kr").toString() : `https://www.law.go.kr/LSW/expcInfoP.do?expcSeq=${id}`,
    });
  }));
  return out.filter(x => x.title);
}


export type InterpretationItem = { id: string; title: string; agency: string; date: string; url: string };

/** 법령해석례 list only (no detail calls) — for candidate generation. */
export async function listInterpretations(query: string, display = 20, timeoutMs = 6000): Promise<InterpretationItem[]> {
  if (!lawApiEnabled() || !query.trim()) return [];
  const data = await getJSON({ endpoint: "lawSearch.do", target: "expc", query, display: String(display) }, timeoutMs);
  return arr(rec(data["Expc"])["expc"] as J | J[] | undefined).map(rec).map(it => {
    const id = txt(it["법령해석례일련번호"]);
    const link = txt(it["법령해석례상세링크"]);
    return {
      id, title: strip(txt(it["안건명"])), agency: txt(it["회신기관명"]) || "법제처", date: txt(it["회신일자"]),
      url: link ? new URL(link.replace(/OC=[^&]*&?/, ""), "https://www.law.go.kr").toString() : `https://www.law.go.kr/LSW/expcInfoP.do?expcSeq=${id}`,
    };
  }).filter(x => x.id && x.title);
}

/** 질의요지 · 회답 · 이유 of one 법령해석례. */
export async function interpretationDetail(id: string, timeoutMs = 6000): Promise<{ question: string; answer: string; reason: string }> {
  const d = rec((await getJSON({ endpoint: "lawService.do", target: "expc", ID: id }, timeoutMs))["ExpcService"]);
  return { question: strip(txt(d["질의요지"])), answer: strip(txt(d["회답"])), reason: strip(txt(d["이유"])) };
}

/** One page of a 법령해석례 list, with the total count (for paging through a law's whole set). */
export async function listInterpretationsPage(query: string, page: number, display = 100, timeoutMs = 15000): Promise<{ total: number; items: (InterpretationItem & { no: string; asker: string })[] }> {
  const data = await getJSON({ endpoint: "lawSearch.do", target: "expc", query, display: String(display), page: String(page) }, timeoutMs);
  const e = rec(data["Expc"]);
  const items = arr(e["expc"] as J | J[] | undefined).map(rec).map(it => {
    const id = txt(it["법령해석례일련번호"]);
    return {
      id, title: strip(txt(it["안건명"])), agency: txt(it["회신기관명"]) || "법제처", date: txt(it["회신일자"]),
      no: txt(it["안건번호"]), asker: txt(it["질의기관명"]),
      url: `https://www.law.go.kr/LSW/expcInfoP.do?expcSeq=${id}`,
    };
  }).filter(x => x.id && x.title);
  return { total: Number(txt(e["totalCnt"])) || 0, items };
}

/** 제·개정이유 of one law version (법령MST), as paragraphs. Cached like every call. */
export async function fetchLawReasons(mst: string, timeoutMs = 9000): Promise<string[]> {
  if (!lawApiEnabled() || !mst) return [];
  const data = await getJSON({ endpoint: "lawService.do", target: "law", MST: mst }, timeoutMs);
  const r = rec(rec(data["법령"])["제개정이유"]);
  const flat = (v: unknown): string[] => (Array.isArray(v) ? v.flatMap(flat) : typeof v === "string" ? [v] : v && typeof v === "object" ? flat(Object.values(v as J)) : []);
  return flat(r["제개정이유내용"]).map(s => strip(s)).filter(Boolean);
}

/** One promulgated version of a law (연혁): 법령일련번호(MST), 공포일자 (YYYY-MM-DD), 공포번호, 제개정구분. */
export type LawVersion = { mst: string; date: string; no: string; kind: string };
const isoOf = (d: string) => (/^\d{8}$/.test(d) ? `${d.slice(0, 4)}-${d.slice(4, 6)}-${d.slice(6, 8)}` : "");

/**
 * Every version of a law since it was enacted, oldest first (eflaw list, 연혁 included). Rows of other laws
 * the name search also returns (일괄개정령 etc.) are dropped by 법령ID; one row per MST.
 */
export async function lawVersionList(lawName: string, timeoutMs = 8000): Promise<LawVersion[]> {
  if (!lawApiEnabled()) return [];
  const query = lawName.replace(/\s+/g, "");
  const page = (n: number) => getJSON({ endpoint: "lawSearch.do", target: "eflaw", query, nw: "1", sort: "efasc", display: "100", page: String(n) }, timeoutMs);
  const rowsOf = (d: J) => arr(rec(d["LawSearch"])["law"] as J | J[] | undefined).map(rec);
  const first = await page(1);
  const total = Number(txt(rec(first["LawSearch"])["totalCnt"])) || 0;
  const rest = await Promise.all(Array.from({ length: Math.min(4, Math.ceil(total / 100)) - 1 }, (_, i) => page(i + 2).catch(() => ({}) as J)));
  const rows = [first, ...rest].flatMap(rowsOf);
  const named = rows.filter(r => txt(r["법령명한글"]).replace(/\s+/g, "") === query);
  const id = txt((named.find(r => txt(r["현행연혁코드"]) === "현행") ?? named[named.length - 1] ?? {})["법령ID"]);
  if (!id) return [];
  const seen = new Set<string>();
  const out: LawVersion[] = [];
  for (const r of rows) {
    const mst = txt(r["법령일련번호"]);
    if (txt(r["법령ID"]) !== id || !mst || seen.has(mst)) continue;
    seen.add(mst);
    out.push({ mst, date: isoOf(txt(r["공포일자"])), no: txt(r["공포번호"]), kind: txt(r["제개정구분명"]) });
  }
  return out.filter(v => v.date).sort((a, b) => a.date.localeCompare(b.date) || Number(a.mst) - Number(b.mst));
}

/** "제34조" → "003400", "제3조의2" → "000302" (the JO parameter). */
export const joOf = (articleNo: string) => {
  const m = articleNo.replace(/\s+/g, "").match(/^제(\d+)조(?:의(\d+))?/);
  return m ? `${m[1].padStart(4, "0")}${(m[2] || "0").padStart(2, "0")}` : "";
};

/**
 * One article as it read in a given version, split into units: "p2" (제2항 본문), "p2i1" (제2항제1호 with its
 * 목), "p0"/"p0i1" for an article without 항. Text keeps the inline <개정 …> tags (they date the older wording).
 */
export async function fetchArticleUnits(mst: string, articleNo: string, timeoutMs = 7000): Promise<Map<string, string> | null> {
  const jo = joOf(articleNo);
  if (!lawApiEnabled() || !mst || !jo) return null;
  const data = await getJSON({ endpoint: "lawService.do", target: "law", MST: mst, JO: jo }, timeoutMs);
  const units = arr(rec(rec(data["법령"])["조문"])["조문단위"] as J | J[] | undefined).map(rec).filter(u => txt(u["조문여부"]) !== "전문");
  const u = units[0];
  if (!u) return null;
  const out = new Map<string, string>();
  // Newer versions keep the amendment dates in fields (항제개정일자문자열 …) instead of inline <개정 …> tags.
  const withTags = (o: J, body: string) => {
    if (/<(?:개정|신설|전문개정)\s/.test(body)) return body;
    const dates = Object.entries(o).filter(([k]) => /제개정일자문자열$/.test(k)).map(([, v]) => txt(v)).filter(Boolean).join(", ");
    const kind = Object.entries(o).find(([k]) => /제개정유형$/.test(k))?.[1];
    return dates ? `${body} <${txt(kind) === "신설" ? "신설" : "개정"} ${dates}>` : body;
  };
  const items = (key: string, hos: J[]) => hos.forEach((h, i) => {
    const num = Number((txt(h["호번호"]).match(/\d+/) || [String(i + 1)])[0]);
    const mok = arr(h["목"] as J | J[] | undefined).map(rec).map(m => withTags(m, strip(txt(m["목내용"])))).filter(Boolean);
    out.set(`${key}i${num}`, [withTags(h, strip(txt(h["호내용"]))), ...mok].join(" "));
  });
  const hangs = arr(u["항"] as J | J[] | undefined).map(rec);
  if (!hangs.length || (hangs.length === 1 && !txt(hangs[0]["항번호"]))) {
    out.set("p0", strip(txt(u["조문내용"])).replace(/^제\d+조(?:의\d+)?\s*(\([^)]*\))?\s*/, ""));
    items("p0", hangs.flatMap(h => arr(h["호"] as J | J[] | undefined).map(rec)));
    return out;
  }
  const CIRCLED = "①②③④⑤⑥⑦⑧⑨⑩⑪⑫⑬⑭⑮⑯⑰⑱⑲⑳";
  hangs.forEach((h, i) => {
    const c = CIRCLED.indexOf(txt(h["항번호"]).trim()[0]);
    const key = `p${c >= 0 ? c + 1 : i + 1}`;
    out.set(key, withTags(h, strip(txt(h["항내용"]))));
    items(key, arr(h["호"] as J | J[] | undefined).map(rec));
  });
  return out;
}

/** Raw list / detail calls (cached like the rest), for callers that read other targets. */
export const lawSearchJSON = (params: Record<string, string>, timeoutMs = 8000) => getJSON({ endpoint: "lawSearch.do", ...params }, timeoutMs);
export const lawServiceJSON = (params: Record<string, string>, timeoutMs = 8000) => getJSON({ endpoint: "lawService.do", ...params }, timeoutMs);
