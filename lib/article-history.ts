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
  .replace(/에의하여|에따라|에의한|에따른/g, "에따라").replace(/제\d+조(의\d+)?/g, "제#조").replace(/의규정에의하여/g, "에따라").replace(/(령|규칙|조례)(이|가)정하는/g, "$1으로정하는").replace(/(령|규칙|조례)(이|가)정한/g, "$1으로정한").replace(/이상인것/g, "이상인것").replace(/아니한다/g, "않는다");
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
export function changedSpan(before: string, after: string, max = 380): { before: string; after: string } {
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
 * The changes of one unit (항 or 호) of an article, walking back from the current version. Each earlier change
 * is found by a k-ary search over the versions (the unit reads the same from a change until the next one), so
 * a law with ~200 versions needs about three parallel rounds per change. Amendment tags are not needed: newer
 * versions of the API leave them out. `asOf` drops amendments after it (evaluation).
 */
export async function unitHistory(chunk: Chunk, unitKey: string, terms: string[], opts: { asOf?: string; maxChanges?: number; probes?: number } = {}): Promise<ArticleChange[]> {
  const all = await versionsOf(chunk.lawName);
  // Before the last 전부개정 the articles were numbered differently: the history stops there.
  const fullIdx = all.map(v => v.kind).lastIndexOf("전부개정");
  const vs = all.slice(Math.max(0, fullIdx)).filter(v => !opts.asOf || v.date <= opts.asOf);
  if (vs.length < 2) return [];
  const at = async (i: number, key: string, text: string) => {
    const units = await unitsAt(vs[i].mst, chunk.articleNo);
    return units ? follow(units, key, text) : undefined; // undefined: not fetched; null: unit absent
  };
  const cur = await at(vs.length - 1, unitKey, "");
  const curUnits = await unitsAt(vs[vs.length - 1].mst, chunk.articleNo);
  const start = curUnits?.get(unitKey);
  if (!cur && !start) return [];
  const changes: ArticleChange[] = [];
  let key = unitKey, text = start ?? "", hi = vs.length - 1;
  const probes = opts.probes ?? 7;
  for (let n = 0; n < (opts.maxChanges ?? 4) && hi > 0; n++) {
    // Invariant: version hi reads the same as `text`; find the earliest version in [lo, hi] that still does.
    let lo = 0;
    const loState = await at(0, key, text);
    if (loState && !substantive(loState.text, text)) break; // unchanged since the oldest version considered
    let loText = loState === null ? "" : loState?.text ?? "", loKey = loState?.key ?? key;
    while (hi - lo > 1) {
      const step = (hi - lo) / (probes + 1);
      const idx = [...new Set(Array.from({ length: probes }, (_, k) => Math.round(lo + step * (k + 1))))].filter(i => i > lo && i < hi);
      if (!idx.length) break;
      const states = await Promise.all(idx.map(i => at(i, key, text)));
      // The last probe that differs moves lo up; the first probe after it that is the same moves hi down.
      let newLo = lo, newHi = hi;
      idx.forEach((i, k) => {
        const st = states[k];
        if (st === undefined) return;
        const same = !!st && !substantive(st.text, text);
        if (!same && i > newLo) { newLo = i; loText = st ? st.text : ""; loKey = st ? st.key : key; }
      });
      idx.forEach((i, k) => { const st = states[k]; if (st && !substantive(st.text, text) && i > newLo && i < newHi) newHi = i; });
      if (newLo === lo && newHi === hi) break;
      lo = newLo; hi = newHi;
    }
    if (lo === 0 && loState === undefined) break; // the oldest state could not be read: no claim about it
    const v = vs[hi];
    changes.push({ chunk, unitKey: key, date: v.date, no: v.no, mst: v.mst, kind: loText ? "개정" : "신설", before: loText, after: text, score: 0 });
    if (!loText) break; // the unit did not exist before: nothing older to follow
    // The state before this change becomes the text to trace further back.
    key = loKey; text = loText; hi = lo;
  }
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
  return (await articleHistory(evidence, terms, opts)).lines;
}

/** The [조문 연혁] lines and the provisions they cover ("법령명 제N조", to drop a duplicate [입법 취지] line). */
export async function articleHistory(evidence: Evidence[], terms: string[], opts: { asOf?: string; max?: number; deadlineMs?: number } = {}): Promise<{ lines: string[]; covered: string[] }> {
  const none = { lines: [] as string[], covered: [] as string[] };
  if (!lawApiEnabled()) return none;
  const targets = focusTargets(evidence, terms, 3).filter(t => t.chunk.lawKey && t.chunk.kind === "article" && !t.chunk.region);
  if (!targets.length) return none;
  const work = Promise.all(targets.map(t => unitHistory(t.chunk, t.unitKey, terms, { asOf: opts.asOf }).catch(() => [] as ArticleChange[])));
  const timeout = new Promise<ArticleChange[][]>(r => setTimeout(() => r([]), opts.deadlineMs ?? 14000));
  const all = (await Promise.race([work, timeout])).flat();
  // The best two changes of each provision (a provision's history should not crowd out another's), then overall.
  const perUnit = new Map<string, number>();
  const picked = all.sort((a, b) => b.score - a.score).filter(c => {
    const k = `${c.chunk.id}#${c.unitKey.split("i")[0]}`;
    perUnit.set(k, (perUnit.get(k) || 0) + 1);
    return perUnit.get(k)! <= 2;
  }).slice(0, opts.max ?? 5).sort((a, b) => a.chunk.id.localeCompare(b.chunk.id) || a.date.localeCompare(b.date));
  const rs = loadReasons();
  const lines = await Promise.all(picked.map(async c => {
    const cached = rs?.[c.chunk.lawKey]?.find(r => r.mst === c.mst)?.text;
    const paras = cached ? cached.split("\n") : await fetchLawReasons(c.mst, 9000).catch(() => [] as string[]);
    // The item of the reason naming this article says why this provision changed; the law's opening sentence
    // (often about other articles) comes second and short.
    const full = excerptReasons(paras, c.chunk.articleNo, terms, 900);
    const parts = full.split(" … ");
    const reason = (parts.length > 1 ? [...parts.slice(1), parts[0].slice(0, 140)] : parts).join(" … ").slice(0, 420);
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
  return { lines, covered: [...new Set(picked.map(c => `${c.chunk.lawName} ${c.chunk.articleNo}`))] };
}
