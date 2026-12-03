// 조문 연혁 (article history) — how the provision the question turns on read before each amendment that changed
// it, and why it was changed. 법제처 settles an unclear text this way: "개정 전에는 '그 층으로부터'라고 규정하였는데,
// 규제 완화를 위한 개정에서 …". [입법 취지] alone gives the reason but not the old wording, and only from 2000.
//
//  1. Focus: the 항/호 the question names (Evidence.focus) or the lines sharing most of its terms.
//  2. The <개정 …>/<신설 …> tags on that unit (and its 항's lead line) date every amendment that touched it. The text
//     after each of those amendments and the text just before the earliest one are fetched in one parallel round
//     (law.go.kr, by 법령MST + JO); consecutive states are compared. The oldest state's own tags reach further back,
//     so a second and third round follow the unit to its origin (a unit that moved between 항 is followed by text
//     similarity).
//  3. Changes that only rename a ministry or modernise wording are dropped; of the rest, those whose changed words
//     touch the question come first. Each is shown with its 개정 전·후 text and that amendment's 제·개정이유.
import { fetchArticleUnits, fetchLawReasons, lawApiEnabled, lawVersionList, type LawVersion } from "./law-api.ts";
import { excerptReasons, focusTargets, loadReasons } from "./legislative.ts";
import type { Chunk, Evidence } from "./types.ts";

const TAG = /<(?:신설|개정|전문개정)\s+([^>]+)>|\[(?:전문개정|본조신설)\s+([\d.\sㆍ]+)\]/g;
/** Dates in amendment tags, as YYYY-MM-DD ("2009.7.16", "1995ㆍ12ㆍ30", "2014. 11. 11."). */
export function tagDates(text: string): string[] {
  const out = new Set<string>();
  for (const m of text.matchAll(TAG)) {
    for (const d of (m[1] || m[2] || "").split(/,(?=\s*\d{4})/)) {
      const p = d.replace(/ㆍ/g, ".").match(/(\d{4})\.\s*(\d{1,2})\.\s*(\d{1,2})/);
      if (p) out.add(`${p[1]}-${p[2].padStart(2, "0")}-${p[3].padStart(2, "0")}`);
    }
  }
  return [...out].sort();
}

const untag = (s: string) => s.replace(/<(?:신설|개정|전문개정|삭제)[^>]*>|\[(?:전문개정|본조신설)[^\]]*\]/g, "").replace(/\s+/g, " ").trim();
const squash = (s: string) => untag(s).replace(/[\s.,·ㆍ()「」『』"“”'‘’<>:;]/g, "");
/** Wording-only edits (ministry renames, 알기 쉬운 법령 정비) normalised away before deciding a change is real. */
const plain = (s: string) => squash(s)
  .replace(/(건설부|건설교통부|국토해양부|국토교통부|국토부)(령|장관)/g, "부$2")
  .replace(/하여야/g, "해야").replace(/당해/g, "해당").replace(/의1에/g, "의어느하나에").replace(/내지/g, "부터")
  .replace(/에의하여|에따라|에의한|에따른/g, "에따라").replace(/(령|규칙|조례)(이|가)정하는/g, "$1으로정하는").replace(/(령|규칙|조례)(이|가)정한/g, "$1으로정한").replace(/이상인것/g, "이상인것").replace(/아니한다/g, "않는다");
const bigrams = (s: string) => { const m = new Map<string, number>(); for (let i = 0; i < s.length - 1; i++) { const g = s.slice(i, i + 2); m.set(g, (m.get(g) || 0) + 1); } return m; };
/** Dice similarity of character bigrams (0–1). */
export function similarity(a: string, b: string): number {
  if (!a || !b) return 0;
  const A = bigrams(a), B = bigrams(b);
  let inter = 0;
  for (const [g, n] of A) inter += Math.min(n, B.get(g) || 0);
  const total = Math.max(1, a.length - 1 + b.length - 1);
  return (2 * inter) / total;
}
/** A real change of wording (not only a rename or a spelling-out of the same rule). */
export const substantive = (before: string, after: string) => similarity(plain(before), plain(after)) < 0.95 && plain(before) !== plain(after);

/** The changed middle of two texts, with a little context on each side, each at most `max` characters. */
export function changedSpan(before: string, after: string, max = 240): { before: string; after: string } {
  const a = untag(before), b = untag(after);
  let p = 0;
  while (p < a.length && p < b.length && a[p] === b[p]) p++;
  let s = 0;
  while (s < a.length - p && s < b.length - p && a[a.length - 1 - s] === b[b.length - 1 - s]) s++;
  const ctx = 30;
  const cut = (t: string) => {
    const from = Math.max(0, p - ctx), to = Math.min(t.length, t.length - s + ctx);
    let x = `${from > 0 ? "…" : ""}${t.slice(from, to)}${to < t.length ? "…" : ""}`;
    if (x.length > max) x = `${x.slice(0, max - 1)}…`;
    return x;
  };
  return { before: cut(a), after: cut(b) };
}

/** The unit that continues `text` in another version: the same key if still similar, else the most similar one. */
function follow(units: Map<string, string>, key: string, text: string): { key: string; text: string } | null {
  const same = units.get(key);
  if (same && similarity(squash(same), squash(text)) >= 0.5) return { key, text: same };
  let best: { key: string; text: string; s: number } | null = null;
  for (const [k, t] of units) {
    const s = similarity(squash(t), squash(text));
    if (!best || s > best.s) best = { key: k, text: t, s };
  }
  return best && best.s >= 0.35 ? { key: best.key, text: best.text } : null;
}

/** The amendment tags on a unit's lines (and its 항's lead line) in the corpus text. */
export function corpusTags(text: string, unitKey: string): string {
  const m = unitKey.match(/^p(\d+)(?:i(\d+))?$/);
  if (!m) return "";
  const P = Number(m[1]), I = m[2] ? Number(m[2]) : 0;
  const CIRCLED = "①②③④⑤⑥⑦⑧⑨⑩⑪⑫⑬⑭⑮⑯⑰⑱⑲⑳";
  let para = 0, item = 0;
  const tags: string[] = [];
  for (const l of text.split("\n").filter(x => x.trim())) {
    const c = CIRCLED.indexOf(l.trim()[0]);
    if (c >= 0) { para = c + 1; item = 0; }
    const it = l.match(/^\s*(\d+)\.\s/);
    if (it) item = Number(it[1]);
    if (para === P && (item === I || item === 0)) tags.push(...(l.match(/<(?:신설|개정|전문개정)[^>]*>/g) || []));
  }
  return [...new Set(tags)].join(" ");
}

export type ArticleChange = { chunk: Chunk; unitKey: string; date: string; no: string; mst: string; kind: "개정" | "신설"; before: string; after: string; score: number };

const versionsCache = new Map<string, Promise<LawVersion[]>>();
const versionsOf = (lawName: string) => {
  let p = versionsCache.get(lawName);
  if (!p) { p = lawVersionList(lawName).catch(() => []); versionsCache.set(lawName, p); }
  return p;
};
const unitsCache = new Map<string, Promise<Map<string, string> | null>>();
const unitsAt = (mst: string, articleNo: string) => {
  const k = `${mst}#${articleNo}`;
  let p = unitsCache.get(k);
  if (!p) { p = fetchArticleUnits(mst, articleNo).catch(() => null); unitsCache.set(k, p); }
  return p;
};

/**
 * The changes of one unit (항 or 호) of an article, newest version first in, oldest out. `rounds` bounds how far
 * back the tags are followed; `asOf` drops amendments after it (evaluation).
 */
export async function unitHistory(chunk: Chunk, unitKey: string, terms: string[], opts: { asOf?: string; rounds?: number } = {}): Promise<ArticleChange[]> {
  const versions = await versionsOf(chunk.lawName);
  if (versions.length < 2) return [];
  // Before the last 전부개정 the articles were numbered differently: the history stops there.
  const full = [...versions].reverse().find(v => v.kind === "전부개정" || v.kind === "제정");
  const floor = full?.date ?? "0000";
  const latest = [...versions].reverse().find(v => !opts.asOf || v.date <= opts.asOf);
  if (!latest) return [];
  const cur = await unitsAt(latest.mst, chunk.articleNo);
  const start = cur?.get(unitKey);
  if (!cur || !start) return [];
  const leadOf = (units: Map<string, string>, key: string) => (key.includes("i") ? units.get(key.split("i")[0]) ?? "" : "");
  const after = (d: string) => [...versions].reverse().find(v => v.date <= d);
  const before = (d: string) => [...versions].reverse().find(v => v.date < d);

  const changes: ArticleChange[] = [];
  // The corpus copy of the current text carries the amendment tags the API's current version may leave out.
  let key = unitKey, text = `${start} ${corpusTags(chunk.text, unitKey)}`, lead = leadOf(cur, unitKey), upto = latest.date;
  for (let round = 0; round < (opts.rounds ?? 3); round++) {
    const dates = tagDates(`${text} ${lead}`).filter(d => d < upto && d > floor && (!opts.asOf || d <= opts.asOf));
    // The state as it stands is the one after the newest of these dates; one more state precedes the oldest.
    if (!dates.length) break;
    const states = [...dates.map(d => after(d)), before(dates[0])].filter((v): v is LawVersion => !!v);
    const fetched = await Promise.all(states.map(v => unitsAt(v.mst, chunk.articleNo)));
    // Walk from newest to oldest (after the newest date, …, after the oldest, just before it), following the unit.
    const order = [...dates.map(d => after(d)).reverse(), before(dates[0])];
    let nextKey = key, nextText = text;
    const seq: { v: LawVersion; key: string; text: string; units: Map<string, string> }[] = [];
    for (const v of order) {
      const units = v ? fetched[states.indexOf(v)] : null;
      if (!v || !units || seq.some(x => x.v.mst === v.mst)) continue;
      const f = follow(units, nextKey, nextText);
      if (!f) { seq.push({ v, key: nextKey, text: "", units }); break; }
      seq.push({ v, key: f.key, text: f.text, units });
      nextKey = f.key; nextText = f.text;
    }
    // seq runs newest first; compare each state with the one before it in time.
    seq.reverse();
    let prev: (typeof seq)[number] | null = null;
    for (const s of seq) {
      if (prev && prev.v.mst !== s.v.mst && s.text) {
        if (!prev.text) changes.push({ chunk, unitKey: s.key, date: s.v.date, no: s.v.no, mst: s.v.mst, kind: "신설", before: "", after: s.text, score: 0 });
        else if (substantive(prev.text, s.text)) changes.push({ chunk, unitKey: s.key, date: s.v.date, no: s.v.no, mst: s.v.mst, kind: "개정", before: prev.text, after: s.text, score: 0 });
      }
      prev = s;
    }
    const oldest = seq[0];
    if (!oldest || !oldest.text) break;
    key = oldest.key; text = oldest.text; lead = leadOf(oldest.units, oldest.key); upto = oldest.v.date;
  }
  // Score: how much changed, and whether the changed words are the question's.
  const seen = new Set<string>();
  return changes.filter(c => !seen.has(c.mst) && seen.add(c.mst)).map(c => {
    const span = changedSpan(c.before, c.after);
    const hits = terms.filter(t => t.length >= 2 && (span.before.includes(t) || span.after.includes(t))).length;
    return { ...c, score: (1 - similarity(plain(c.before), plain(c.after))) * 10 + hits * 3 + (c.kind === "신설" ? 1 : 0) };
  });
}

const fmt = (d: string) => d.replace(/^(\d{4})-0?(\d+)-0?(\d+)$/, "$1. $2. $3.");
const unitLabel = (articleNo: string, key: string) => {
  const m = key.match(/^p(\d+)(?:i(\d+))?$/);
  if (!m) return articleNo;
  return `${articleNo}${m[1] !== "0" ? `제${m[1]}항` : ""}${m[2] ? `제${m[2]}호` : ""}`;
};

/** [조문 연혁] lines for the prompt: at most `max` changes across the focus provisions, with their reasons. */
export async function articleHistoryLines(evidence: Evidence[], terms: string[], opts: { asOf?: string; max?: number; deadlineMs?: number } = {}): Promise<string[]> {
  if (!lawApiEnabled()) return [];
  const targets = focusTargets(evidence, terms, 2).filter(t => t.chunk.lawKey && t.chunk.kind === "article" && !t.chunk.region);
  if (!targets.length) return [];
  const work = Promise.all(targets.map(t => unitHistory(t.chunk, t.unitKey, terms, { asOf: opts.asOf }).catch(() => [] as ArticleChange[])));
  const timeout = new Promise<ArticleChange[][]>(r => setTimeout(() => r([]), opts.deadlineMs ?? 14000));
  const all = (await Promise.race([work, timeout])).flat();
  const picked = all.sort((a, b) => b.score - a.score).slice(0, opts.max ?? 3).sort((a, b) => a.date.localeCompare(b.date));
  const rs = loadReasons();
  return Promise.all(picked.map(async c => {
    const cached = rs?.[c.chunk.lawKey]?.find(r => r.mst === c.mst)?.text;
    const paras = cached ? cached.split("\n") : await fetchLawReasons(c.mst, 9000).catch(() => [] as string[]);
    const reason = excerptReasons(paras, c.chunk.articleNo, terms, 320);
    const substance = reason.replace(/\[[^\]]*\]|◇|개정이유|제정이유|주요내용|\s/g, "");
    const span = c.kind === "개정" ? changedSpan(c.before, c.after) : { before: "", after: untag(c.after).slice(0, 240) };
    const head = `[조문 연혁] ${c.chunk.lawName} ${unitLabel(c.chunk.articleNo, c.unitKey)} — ${fmt(c.date)} ${c.kind}${c.no ? `(공포번호 제${Number(c.no)}호)` : ""}`;
    return [
      head,
      c.kind === "개정" ? `  개정 전: "${span.before}"` : "  개정 전: (해당 규정 없음)",
      `  개정 후: "${span.after}"`,
      ...(substance.length >= 30 ? [`  그 개정의 제·개정이유: "${reason}"`] : []),
    ].join("\n");
  }));
}
