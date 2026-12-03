// Preview-only probe of the 국가법령정보 Open API shapes used by the precedent / 개정이유 collectors.
// Disabled on production (it spends the API key). GET ?kind=expc&query=..&page=..&display=..
//   kind=expc   → 법령해석례 list (raw, OC stripped)
//   kind=expcd  → one 법령해석례 detail (?id=) — keys and lengths
//   kind=law    → one law version (?mst=) — top-level keys and the 제개정이유 excerpt
//   kind=index  → the built 해석례 vector index / 개정이유 file (info only)
//   kind=prec   → precedent search as the pipeline runs it (?query=&asOf=&holdout=&nos=) — titles and scores
//   kind=scan   → candidate 해석례 for the eval set (?query=&from=YYYY&skip=no,no) with screening flags
//   kind=cases  → full 질의요지·회답·이유 of chosen 해석례 (?ids=id,id) in the tests/minwon.json shape
import fs from "node:fs";
import path from "node:path";
import { NextRequest } from "next/server";
import { findPrecedents } from "@/lib/precedent";
import { precedentIndexInfo } from "@/lib/precedent-index";
import { ruleAnalysis } from "@/lib/analyze-rules";
import { fetchArticleUnits, fetchLawReasons, interpretationDetail, lawVersionList, listInterpretationsPage } from "@/lib/law-api";
import { excerptReasons } from "@/lib/legislative";
import { liveLawEvidence } from "@/lib/live-law";
import { missingLaws } from "@/lib/cite";
import { loadNational } from "@/lib/corpus";
import { articleHistoryLines, unitHistory } from "@/lib/article-history";

export const runtime = "nodejs";
export const maxDuration = 120;
export const dynamic = "force-dynamic";

const API = "https://www.law.go.kr/DRF";

async function get(params: Record<string, string>) {
  const endpoint = params.endpoint;
  const q = new URLSearchParams({ OC: process.env.LAW_API_OC || "", type: "JSON", ...params });
  q.delete("endpoint");
  const res = await fetch(`${API}/${endpoint}?${q}`, { signal: AbortSignal.timeout(20000), headers: { "User-Agent": "buildlex-ai/2.0", Referer: "https://www.law.go.kr/" } });
  const text = await res.text();
  try { return JSON.parse(text) as Record<string, unknown>; } catch { return { _raw: text.slice(0, 500) }; }
}

const shape = (v: unknown, depth = 0): unknown => {
  if (depth > 3) return typeof v;
  if (Array.isArray(v)) return [`len ${v.length}`, v.length ? shape(v[0], depth + 1) : null];
  if (v && typeof v === "object") return Object.fromEntries(Object.entries(v as Record<string, unknown>).slice(0, 40).map(([k, x]) => [k, shape(x, depth + 1)]));
  return typeof v === "string" ? `str ${v.length}: ${v.slice(0, 60)}` : v;
};

export async function GET(req: NextRequest) {
  if (process.env.VERCEL_ENV === "production") return Response.json({ error: "not found" }, { status: 404 });
  const p = req.nextUrl.searchParams;
  const kind = p.get("kind") || "expc";
  if (kind === "expc") {
    const d = await get({ endpoint: "lawSearch.do", target: "expc", query: p.get("query") || "건축법", display: p.get("display") || "5", page: p.get("page") || "1", ...(p.get("search") ? { search: p.get("search")! } : {}) });
    return Response.json(JSON.parse(JSON.stringify(d).replace(/OC=[^&"]*/g, "OC=")));
  }
  // Any other list/detail of the same API (e.g. target=molitCgmExpc, 중앙부처 1차 해석), for probing its shape.
  // Every other query parameter is passed through as is (MST, JO, nw, …); shape=1 returns only the structure.
  if (kind === "raw") {
    const extra = Object.fromEntries([...p.entries()].filter(([k]) => !["kind", "endpoint", "target", "query", "id", "shape"].includes(k)));
    const d = await get({ endpoint: p.get("endpoint") || "lawSearch.do", target: p.get("target") || "expc", ...(p.get("query") ? { query: p.get("query")! } : {}), ...(p.get("id") ? { ID: p.get("id")! } : {}), ...(p.get("endpoint") === "lawService.do" ? {} : { display: "3", page: "1" }), ...extra });
    const clean = JSON.parse(JSON.stringify(d).replace(/OC=[^&"]*/g, "OC="));
    return Response.json(p.get("shape") === "1" ? shape(clean) : clean);
  }
  if (kind === "expcd") return Response.json(shape(await get({ endpoint: "lawService.do", target: "expc", ID: p.get("id") || "" })));
  if (kind === "law") {
    const d = await get({ endpoint: "lawService.do", target: "law", MST: p.get("mst") || "" });
    const law = (d["법령"] || {}) as Record<string, unknown>;
    return Response.json({ keys: Object.keys(law), shape: shape(Object.fromEntries(Object.entries(law).filter(([k]) => !/조문|별표/.test(k)))) });
  }
  // 조문 연혁 of one unit: ?kind=hist&id=건축법시행령%2334&unit=p2&terms=층,건축물 (lines=1: the prompt lines).
  if (kind === "hist") {
    const chunk = loadNational().chunks.find(c => c.id === (p.get("id") || ""));
    if (!chunk) return Response.json({ error: "no such chunk" }, { status: 404 });
    const terms = (p.get("terms") || "").split(",").filter(Boolean);
    const t0 = Date.now();
    if (p.get("debug") === "1") {
      const vs = await lawVersionList(chunk.lawName);
      const latest = vs[vs.length - 1];
      const units = latest ? await fetchArticleUnits(latest.mst, chunk.articleNo) : null;
      return Response.json({ lawName: chunk.lawName, n: vs.length, first: vs.slice(0, 2), last: vs.slice(-2), full: vs.filter(v => /전부|제정/.test(v.kind)).map(v => v.date), units: units ? Object.fromEntries([...units].map(([k, v]) => [k, v.slice(0, 160)])) : null });
    }
    if (p.get("lines") === "1") {
      const ev = [{ n: 1, chunk, score: 1, via: "search" as const, reason: "질문에 인용된 조문", focus: { paras: [Number((p.get("unit") || "p0").match(/p(\d+)/)?.[1] || 0)].filter(Boolean), items: [Number((p.get("unit") || "").match(/i(\d+)/)?.[1] || 0)].filter(Boolean) } }];
      const lines = await articleHistoryLines(ev, terms, { asOf: p.get("asof") || undefined });
      return Response.json({ ms: Date.now() - t0, lines });
    }
    const changes = await unitHistory(chunk, p.get("unit") || "p1", terms, { asOf: p.get("asof") || undefined });
    return Response.json({ ms: Date.now() - t0, changes: changes.map(({ chunk: _c, ...c }) => c) });
  }
  if (kind === "reasons") {
    const paras = await fetchLawReasons(p.get("mst") || "", 15000).catch(e => [`ERR ${e}`]);
    return Response.json({ n: paras.length, paras: paras.map(x => x.slice(0, 300)), excerpt: excerptReasons(paras, p.get("art") || "제1조", (p.get("terms") || "").split(",").filter(Boolean), 320) });
  }
  // 미수록 법령 실시간 조회 for a question (?kind=live&q=… or &i=N for an evaluation case).
  if (kind === "live") {
    const q = p.get("q") || (p.get("i") ? (JSON.parse(fs.readFileSync(path.join(process.cwd(), "tests", "minwon.json"), "utf8")) as { question: string }[])[Number(p.get("i"))]?.question || "" : "");
    const absent = missingLaws(q, new Set(loadNational().laws.keys()));
    const t0 = Date.now();
    const r = await liveLawEvidence(q, absent);
    return Response.json({ ms: Date.now() - t0, absent, found: r.found, chunks: r.chunks.map(c => ({ id: c.id, lawName: c.lawName, articleNo: c.articleNo, heading: c.heading, text: c.text.slice(0, 300) })) });
  }
  if (kind === "index") {
    const f = path.join(process.cwd(), "data", "index", "law-reasons.json");
    const reasons = fs.existsSync(f) ? Object.fromEntries(Object.entries(JSON.parse(fs.readFileSync(f, "utf8")) as Record<string, unknown[]>).map(([k, v]) => [k, v.length])) : null;
    return Response.json({ precedents: precedentIndexInfo(), reasons });
  }
  if (kind === "prec") {
    const query = p.get("query") || "";
    const t = Date.now();
    const hits = await findPrecedents({ query, analysis: ruleAnalysis(query, [], {}), structureLines: [], holdout: p.get("holdout") ? [p.get("holdout")!] : undefined, holdoutNos: p.get("nos") ? p.get("nos")!.split(",") : undefined, asOf: p.get("asOf") || undefined, limit: 5 });
    return Response.json({ ms: Date.now() - t, hits: hits.map(h => ({ title: h.title, date: h.date, agency: h.agency, q: h.question.slice(0, 120) })) });
  }
  if (kind === "scan") {
    const query = p.get("query") || "건축법", from = p.get("from") || "2018";
    const skip = new Set((p.get("skip") || "").split(",").filter(Boolean));
    const items: Awaited<ReturnType<typeof listInterpretationsPage>>["items"] = [];
    for (let page = 1; page <= 10; page++) {
      const r = await listInterpretationsPage(query, page);
      items.push(...r.items);
      if (!r.items.length || page * 100 >= r.total) break;
    }
    const pick = items.filter(it => it.date.slice(0, 4) >= from && !skip.has(it.no));
    const out = await pool(pick, 8, async it => {
      const d = await interpretationDetail(it.id, 12000).catch(() => null);
      if (!d) return { ...it, error: true };
      const r = d.reason;
      return {
        id: it.id, no: it.no, date: it.date, asker: it.asker, title: it.title,
        assembly: /검토보고서|심사보고서|국회\s*\S*위원회|의안번호|국회 회의록/.test(r),
        reform: /법령정비\s*권고|정비할\s*필요|입법적으로\s*(?:정비|보완)/.test(r),
        multi: /^\s*가\.|\n\s*가\.|\(가\)|나\.\s/.test(d.question),
        qLen: d.question.length, answer: d.answer.slice(0, 220), question: d.question.slice(0, 220),
      };
    });
    return Response.json({ total: items.length, scanned: pick.length, cases: out });
  }
  if (kind === "cases") {
    const ids = (p.get("ids") || "").split(",").filter(Boolean);
    const meta = new Map<string, { no: string; date: string; asker: string; title: string }>();
    for (const q of (p.get("query") || "건축법").split("|")) for (let page = 1; page <= 10; page++) {
      const r = await listInterpretationsPage(q, page);
      for (const it of r.items) if (ids.includes(it.id)) meta.set(it.id, it);
      if (!r.items.length || page * 100 >= r.total || meta.size === ids.length) break;
    }
    const cases = await pool(ids, 6, async id => {
      const d = await interpretationDetail(id, 15000);
      const m = meta.get(id);
      return { id, no: m?.no || "", date: (m?.date || "").replace(/^(\d{4})\.(\d{2})\.(\d{2})$/, (_, y, mo, da) => `${y}. ${+mo}. ${+da}.`), asker: m?.asker || "", title: m?.title || "", question: d.question, answer: d.answer, reason: d.reason, url: `https://www.law.go.kr/LSW/expcInfoP.do?expcSeq=${id}` };
    });
    return Response.json({ cases });
  }
  return Response.json({ error: "kind" }, { status: 400 });
}

async function pool<T, R>(xs: T[], size: number, fn: (x: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(xs.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(size, xs.length) }, async () => { while (next < xs.length) { const i = next++; out[i] = await fn(xs[i]); } }));
  return out;
}
