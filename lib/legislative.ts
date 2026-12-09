// 입법 취지 (legislative purpose) — the official 제·개정이유 of the amendment that made the provision the
// question turns on. 법제처 cites exactly this when it reads a provision by its purpose (e.g. 시행령 개정이유
// in 해석례 on 리모델링 완화), and the model's recurring error was reading such provisions word by word.
//
//  1. For the provisions the question names (or the top retrieved ones), find the paragraph that matches the
//     question best and its <신설 …> / <개정 …> tag: the amendment that gave it its current wording.
//  2. Map (법령, 공포일자) → 법령MST of that version (data/index/law-versions.json, built from the legalize-kr
//     commit history, which records 법령MST and 공포일자 per amendment).
//  3. Fetch that version's 제·개정이유 (law.go.kr, cached) and keep the parts that mention the article or the
//     question's terms.
// It is purpose, not an answer: it exists for every provision and predates any question about it.
import fs from "node:fs";
import path from "node:path";
import { fetchLawReasons, lawApiEnabled } from "./law-api.ts";
import type { Chunk, Evidence } from "./types.ts";

type Version = { date: string; mst: string; kind: string };
type Reason = Version & { text: string };
let versions: Record<string, Version[]> | null | undefined;
let reasons: Record<string, Reason[]> | null | undefined;
const DATA_DIR = process.env.BUILDLEX_DATA_DIR || path.join(process.cwd(), "data", "index");

const readJson = <T,>(name: string): T | null => {
  const f = path.join(DATA_DIR, name);
  try { return fs.existsSync(f) ? JSON.parse(fs.readFileSync(f, "utf8")) as T : null; } catch { return null; }
};
function loadVersions(): Record<string, Version[]> | null {
  if (versions === undefined) versions = readJson<Record<string, Version[]>>("law-versions.json");
  return versions ?? null;
}
/** 제·개정이유 prefetched at build time (scripts/build-precedents.ts); null without it (fetched at runtime instead). */
export function loadReasons(): Record<string, Reason[]> | null {
  if (reasons === undefined) reasons = readJson<Record<string, Reason[]>>("law-reasons.json");
  return reasons ?? null;
}

const TAG = /<(신설|개정|전문개정)\s+([\d.,\s]+)>/g;
const toIso = (d: string) => { const m = d.match(/(\d{4})\.\s*(\d{1,2})\.\s*(\d{1,2})/); return m ? `${m[1]}-${m[2].padStart(2, "0")}-${m[3].padStart(2, "0")}` : ""; };
const CIRCLED = "①②③④⑤⑥⑦⑧⑨⑩⑪⑫⑬⑭⑮⑯⑰⑱⑲⑳";
const tagsOf = (t: string) => [...t.matchAll(TAG)].flatMap(m => m[2].split(/,(?=\s*\d{4})/).map(d => ({ kind: m[1], date: toIso(d) }))).filter(x => x.date);
const termScore = (t: string, terms: string[]) => terms.reduce((s, w) => s + (w.length >= 2 && t.includes(w) ? w.length : 0), 0);

type Line = { l: string; para: number; item: number };
function lineMeta(text: string): Line[] {
  let para = 0, item = 0;
  return text.split("\n").filter(l => l.trim()).map(l => {
    const c = CIRCLED.indexOf(l.trim()[0]);
    if (c >= 0) { para = c + 1; item = 0; }
    const it = l.match(/^\s*(\d+)\.\s/);
    if (it) item = Number(it[1]);
    return { l, para, item };
  });
}

/** How strongly a 제·개정이유 is about this provision: it names the article (주요내용 "(제6조제1항제6호 신설)") or its terms. */
/** IDF of a term over one law's 제·개정이유: "건축물" or "용도변경" appear in most of them and say little. */
const dfCache = new Map<string, { n: number; df: Map<string, number> }>();
function idfOf(lawKey: string, list: Reason[]): (t: string) => number {
  let c = dfCache.get(lawKey);
  if (!c) { c = { n: list.length, df: new Map() }; dfCache.set(lawKey, c); }
  const cc = c;
  return (t: string) => {
    if (!cc.df.has(t)) cc.df.set(t, list.filter(r => r.text.includes(t)).length);
    return Math.log(1 + cc.n / (1 + cc.df.get(t)!));
  };
}
const articleRe = (articleNo: string) => {
  const m = articleNo.replace(/\s+/g, "").match(/^제(\d+)조(?:의(\d+))?/);
  return m ? { art: `제${m[1]}조${m[2] ? `의${m[2]}` : ""}`, re: new RegExp(`제${m[1]}조${m[2] ? `의${m[2]}` : "(?!의)"}`) } : null;
};

/**
 * How strongly a 제·개정이유 is about this provision: it names the article — more if it names the 항·호 the
 * question is about ("(제49조제3항 신설)") — and shares the question's distinctive terms (IDF-weighted, so
 * common words of the law count little).
 */
function reasonScore(text: string, articleNo: string, heading: string, terms: string[], focus: { paras: number[]; items: number[] }, idf: (t: string) => number): number {
  const flat = text.replace(/\s+/g, "");
  const a = articleRe(articleNo);
  let s = 0;
  if (a && a.re.test(flat)) {
    s += 8;
    if (focus.paras.some(p => flat.includes(`${a.art}제${p}항`))) s += 6;
    if (focus.items.some(i => new RegExp(`${a.art}(제\\d+항)?제${i}호`).test(flat))) s += 6;
  }
  for (const t of terms) if (t.length >= 2 && text.includes(t)) s += 2 * idf(t);
  return s + (heading && text.includes(heading) ? 4 : 0);
}

/**
 * The provisions a question turns on and the unit of each it is about: "p2" (제2항 본문) or "p2i1" (제2항제1호),
 * "p0…" for an article without 항. Cited provisions first, then the top retrieved ones; the unit is the 항·호 the
 * question names (Evidence.focus), else the line sharing most of its terms.
 */
export function focusTargets(evidence: Evidence[], terms: string[], max = 2): { chunk: Chunk; unitKey: string }[] {
  // A citation down to the 호 ("시행령 제6조제1항제6호가목") is what the question turns on; a bare 조 or a
  // definition cited in passing comes after it.
  const cited = evidence.filter(e => e.reason === "질문에 인용된 조문").map((e, i) => ({ e, i, k: e.focus?.items.length ? 2 : e.focus?.paras.length ? 1 : 0 }));
  const cands = [
    ...cited.sort((a, b) => b.k - a.k || a.i - b.i).map(x => x.e),
    ...evidence.filter(e => e.via === "search" && e.reason !== "질문에 인용된 조문").slice(0, 3),
  ];
  const out: { chunk: Chunk; unitKey: string }[] = [];
  for (const e of cands) {
    if (out.length >= max) break;
    if (e.chunk.kind !== "article" || out.some(o => o.chunk.id === e.chunk.id)) continue;
    const lines = lineMeta(e.chunk.text);
    const f = e.focus;
    // A question citing several 항 (제1항 and 제2항제1호) is about the line that also carries its terms; a unit's
    // lines (호 with its 목) are scored together.
    const unitScore = (para: number, item: number) => termScore(lines.filter(m => m.para === para && m.item === item).map(m => m.l).join(" "), terms);
    const cited = f && (f.paras.length || f.items.length)
      ? lines.filter(m => (f.paras.length ? f.paras.includes(m.para) : true) && (f.items.length ? f.items.includes(m.item) : m.item === 0))
      : [];
    const best = (ms: typeof lines) => ms.map(m => ({ m, s: unitScore(m.para, m.item) })).sort((a, b) => b.s - a.s || (b.m.item ? 1 : 0) - (a.m.item ? 1 : 0))[0];
    let t = cited.length ? best(cited)?.m : undefined;
    if (!t) { const b = best(lines); t = b && b.s > 0 ? b.m : undefined; }
    if (!t) continue;
    out.push({ chunk: e.chunk, unitKey: `p${t.para}${t.item ? `i${t.item}` : ""}` });
  }
  return out;
}

export type Pick = { chunk: Chunk; date: string; kind: string; mst: string; paragraph: string; reason?: string };

/**
 * The amendment behind each named / top provision (at most `max`). The lines the question is about are the
 * 항·호 it names (Evidence.focus), else the lines sharing most of its terms. Their tags — and their 항's lead
 * line, where a 호 has none of its own — give candidate dates; with the build-time 제·개정이유 the candidate
 * whose reason is about this provision wins, otherwise a 신설 tag, otherwise the latest. Amendments after
 * `asOf` are skipped (evaluation: a later amendment may answer the very question, e.g. after a 해석례).
 */
export function pickAmendments(evidence: Evidence[], terms: string[], max = 2, asOf?: string): Pick[] {
  const vs = loadVersions();
  if (!vs) return [];
  const rs = loadReasons();
  const cands = [
    ...evidence.filter(e => e.reason === "질문에 인용된 조문"),
    ...evidence.filter(e => e.via === "search" && e.reason !== "질문에 인용된 조문").slice(0, 4),
    ...evidence.filter(e => e.via === "expand").slice(0, 3),
  ];
  const out: (Pick & { s: number; order: number })[] = [];
  const seen = new Set<string>();
  for (const [order, e] of cands.entries()) {
    const list = vs[e.chunk.lawKey];
    if (!list || e.chunk.kind !== "article" || seen.has(e.chunk.id)) continue;
    seen.add(e.chunk.id);
    const lines = lineMeta(e.chunk.text);
    const f = e.focus;
    let target = f && (f.paras.length || f.items.length)
      ? lines.filter(m => (f.paras.length ? f.paras.includes(m.para) : true) && (f.items.length ? f.items.includes(m.item) : true))
      : [];
    if (!target.length) target = lines.map(m => ({ m, s: termScore(m.l, terms) })).filter(x => x.s > 0).sort((a, b) => b.s - a.s).slice(0, 2).map(x => x.m);
    if (!target.length) continue;
    const leads = target.filter(t => t.item).map(t => lines.find(m => m.para === t.para && m.item === 0)).filter((m): m is Line => !!m);
    const dates = new Map<string, { kind: string; w: number }>();
    const add = (t: string, w: number) => { for (const g of tagsOf(t)) { const cur = dates.get(g.date); if (!cur || cur.w < w || (g.kind !== "개정" && cur.kind === "개정")) dates.set(g.date, { kind: g.kind, w: Math.max(w, cur?.w ?? 0) }); } };
    for (const t of target) add(t.l, 3);
    for (const t of leads) add(t.l, 1);
    // Amendments the tags don't show (a 호 rewritten with its 항's tag list cut short, an older wording) are found
    // through the reasons themselves: every reason of this law that names the article is a candidate too.
    const lawReasons = rs?.[e.chunk.lawKey] ?? [];
    const art = articleRe(e.chunk.articleNo);
    if (art) for (const r of lawReasons) if (!dates.has(r.date) && art.re.test(r.text.replace(/\s+/g, ""))) dates.set(r.date, { kind: r.kind.includes("제정") ? "신설" : "개정", w: 0 });
    const idf = idfOf(e.chunk.lawKey, lawReasons);
    const focus = { paras: [...new Set(target.map(t => t.para).filter(Boolean))], items: [...new Set(target.map(t => t.item).filter(Boolean))] };
    const scored = [...dates].filter(([d]) => !asOf || d <= asOf).map(([date, x]) => {
      const v = list.find(y => y.date === date);
      const r = lawReasons.find(y => y.date === date);
      return { date, kind: x.kind, v, r, s: (r ? reasonScore(r.text, e.chunk.articleNo, e.chunk.heading, terms, focus, idf) : 0) * 10 + x.w + (x.kind !== "개정" ? 2 : 0) };
    }).filter(x => x.v);
    if (!scored.length) continue;
    scored.sort((a, b) => b.s - a.s || b.date.localeCompare(a.date));
    const best = scored[0];
    out.push({ chunk: e.chunk, date: best.date, kind: best.kind, mst: best.v!.mst, paragraph: target.map(t => t.l.trim()).join(" ").slice(0, 200), reason: best.r?.text, s: best.r ? best.s : 0, order });
  }
  // With the reasons at hand, the provisions whose amendment is most clearly about the question win
  // (a 시행령 호 reached by delegation can matter more than the 법 조문 the asker cited); otherwise cited first.
  return out.sort((a, b) => (b.s >= 30 ? b.s : 0) - (a.s >= 30 ? a.s : 0) || a.order - b.order).slice(0, max).map(({ s: _s, order: _o, ...p }) => p);
}

/** The parts of a 제·개정이유 that concern the article or the question's terms. */
export function excerptReasons(paras: string[], articleNo: string, terms: string[], max = 700): string {
  // Segment at item level: 제·개정이유 list their 주요내용 as "가. … 나. …" / "1) … 2) …", often in one paragraph.
  const segs = paras.flatMap(p => p.split(/\s(?=[가-하]\.\s|\d+\)\s)/)).map(x => x.replace(/\s+/g, " ").trim()).filter(Boolean);
  // Headings alone ("[일부개정]", "◇ 개정이유", "◇ 주요내용") say nothing; the text follows them.
  const isHead = (x: string) => /^\[[^\]]*\]$|^◇\s*(개정이유|제정이유|주요내용|주요골자)\s*$/.test(x);
  const n = articleNo.replace(/\s+/g, "").match(/^제(\d+)조(?:의(\d+))?/);
  // "제32조" must not match "제32조의2", and "제3조" not "제32조"; older reasons write "第32條".
  const named = n ? new RegExp(`(?:제${n[1]}조${n[2] ? `의${n[2]}` : "(?!의)"}|第${n[1]}條${n[2] ? `의${n[2]}` : "(?!의)"})`) : null;
  const pi = segs.findIndex(x => /개정이유|제정이유/.test(x));
  let purpose = pi >= 0 ? segs[pi] : segs.find(x => !isHead(x)) ?? "";
  if (pi >= 0 && isHead(purpose)) purpose = segs.slice(pi + 1).find(x => !isHead(x)) ?? "";
  const body = purpose.replace(/^.*?(개정이유|제정이유)\s*/, "");
  // The opening sentence states the purpose; it can be long in older reasons, so cut at a sentence end near 360.
  const lastDot = body.slice(0, 360).lastIndexOf(".");
  const head = (body.length <= 360 ? body : lastDot > 120 ? body.slice(0, lastDot + 1) : `${body.slice(0, 359)}…`).trim();
  // A 주요내용 item naming the article, with the sub-items ("1) …") that follow its heading.
  const byNum: string[] = [];
  if (named) segs.forEach((x, i) => {
    if (!named.test(x.replace(/\s+/g, "")) || x === purpose) return;
    byNum.push(x);
    for (let j = i + 1; j < segs.length && /^\d+\)\s/.test(segs[j]) && byNum.length < 4; j++) byNum.push(segs[j]);
  });
  const picked = byNum.length ? byNum : segs.filter(x => x !== purpose && !isHead(x)).map(x => ({ x, s: termScore(x, terms) })).filter(v => v.s > 0).sort((a, b) => b.s - a.s).slice(0, 2).map(v => v.x);
  const text = [...new Set([head, ...picked])].filter(Boolean).join(" … ").trim();
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

/** [입법 취지] lines for the prompt (empty without the API key or a matching version). */
export async function legislativePurpose(evidence: Evidence[], terms: string[], asOf?: string): Promise<string[]> {
  if (!lawApiEnabled() && !loadReasons()) return [];
  // Two provisions changed by the same amendment share one reason: say it once.
  const picks = pickAmendments(evidence, terms, 2, asOf).filter((p, i, all) => all.findIndex(q => q.mst === p.mst) === i);
  const lines = await Promise.all(picks.map(async p => {
    const paras = p.reason ? p.reason.split("\n") : lawApiEnabled() ? await fetchLawReasons(p.mst).catch(() => [] as string[]) : [];
    const text = excerptReasons(paras, p.chunk.articleNo, terms);
    // A reason that is only its heading ("[일부개정] ◇ 개정이유") says nothing about the provision.
    const substance = text.replace(/\[[^\]]*\]|◇|개정이유|제정이유|주요내용|\s/g, "");
    return substance.length >= 40 ? `[입법 취지] ${p.chunk.lawName} ${p.chunk.articleNo}${p.chunk.heading ? `(${p.chunk.heading})` : ""}의 해당 부분은 ${p.date.replace(/-/g, ".")} ${p.kind}됨 — 그 개정의 제·개정이유: "${text}"` : "";
  }));
  return lines.filter(Boolean);
}
