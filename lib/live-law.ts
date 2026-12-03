// 미수록 법령 실시간 조회 — a question can turn on a law outside the index (a 담배소매인 지정기준 in 「담배사업법
// 시행규칙」, a 영업 신고 기준 in 「식품위생법」). Instead of only warning that the text is missing, the provisions the
// question cites are fetched from law.go.kr, together with the 시행령·시행규칙 articles that implement them
// ("법 제16조제2항제3호에 따른 지정기준"), and given to the analysis as evidence like any other provision.
import { lawApiEnabled, lawServiceJSON, lawSearchJSON } from "./law-api.ts";
import type { Chunk, Level } from "./types.ts";

type J = Record<string, unknown>;
const rec = (v: unknown): J => (v && typeof v === "object" ? (v as J) : {});
const arr = <T>(v: T | T[] | undefined): T[] => (v === undefined ? [] : Array.isArray(v) ? v : [v]);
const txt = (v: unknown): string => (typeof v === "string" || typeof v === "number" ? String(v) : Array.isArray(v) ? v.map(txt).join("\n") : v && typeof v === "object" ? txt((v as J).content ?? "") : "");
const clean = (s: string) => s.replace(/<[^>]+>/g, " ").replace(/&nbsp;/g, " ").replace(/[ \t]+/g, " ").trim();
const keyOf = (name: string) => name.replace(/\s+/g, "");
const iso = (d: string) => (/^\d{8}$/.test(d) ? `${d.slice(0, 4)}-${d.slice(4, 6)}-${d.slice(6, 8)}` : "");
const levelOf = (kind: string): Level => (/대통령령/.test(kind) ? "시행령" : /부령|총리령/.test(kind) ? "시행규칙" : "법률");
const urlOf = (name: string, art: string) => `https://www.law.go.kr/법령/${encodeURIComponent(keyOf(name))}/${encodeURIComponent(art)}`;

/** The current 법령일련번호(MST) of a law by its exact name (spaces ignored). */
async function currentMst(name: string): Promise<string> {
  const d = await lawSearchJSON({ target: "law", query: keyOf(name), display: "20" });
  const rows = arr(rec(d["LawSearch"])["law"] as J | J[] | undefined).map(rec);
  const hit = rows.find(r => keyOf(txt(r["법령명한글"])) === keyOf(name));
  return hit ? txt(hit["법령일련번호"]) : "";
}

/** Every article of a law's current version as a Chunk (text laid out like the index: ①, 1., 가.). */
export async function fetchLawChunks(name: string): Promise<Chunk[]> {
  const mst = await currentMst(name);
  if (!mst) return [];
  const d = await lawServiceJSON({ target: "law", MST: mst }, 12000);
  const law = rec(d["법령"]);
  const info = rec(law["기본정보"]);
  const lawName = txt(info["법령명_한글"]) || name;
  const level = levelOf(txt(rec(info["법종구분"]).content ?? info["법종구분"]));
  const effectiveDate = iso(txt(info["시행일자"]));
  const out: Chunk[] = [];
  for (const u of arr(rec(law["조문"])["조문단위"] as J | J[] | undefined).map(rec)) {
    if (txt(u["조문여부"]) !== "조문") continue;
    const no = txt(u["조문번호"]), br = txt(u["조문가지번호"]);
    const articleNo = `제${no}조${br && br !== "0" ? `의${br}` : ""}`;
    const heading = txt(u["조문제목"]).replace(/<[^>]+>/g, "").trim();
    const lines: string[] = [];
    const head = clean(txt(u["조문내용"])).replace(/^제\d+조(?:의\d+)?\s*(\([^)]*\))?\s*/, "");
    if (head) lines.push(head);
    for (const h of arr(u["항"] as J | J[] | undefined).map(rec)) {
      const p = clean(txt(h["항내용"]));
      if (p) lines.push(p);
      for (const ho of arr(h["호"] as J | J[] | undefined).map(rec)) {
        lines.push(`  ${clean(txt(ho["호내용"]))}`);
        for (const m of arr(ho["목"] as J | J[] | undefined).map(rec)) lines.push(`    ${clean(txt(m["목내용"]))}`);
      }
    }
    const text = lines.filter(l => l.trim()).join("\n");
    if (!text || /^삭제/.test(text)) continue;
    out.push({ id: `${keyOf(lawName)}#${articleNo.replace(/^제|조/g, "")}`, lawKey: keyOf(lawName), lawName, level, articleNo, heading, path: "", text, kind: "article", effectiveDate, sourceUrl: urlOf(lawName, articleNo), refs: [], mst });
  }
  return out;
}

/** Article numbers the question cites right after 「name」 ("「담배사업법」 제16조제1항 및 제2항" → 제16조). */
export function citedArticles(query: string, name: string): string[] {
  const out = new Set<string>();
  const esc = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  for (const m of query.matchAll(new RegExp(`「${esc}」\\s*((?:제\\d+조(?:의\\d+)?(?:제\\d+항)?(?:제\\d+호)?[가-하]?목?\\s*(?:및|,|ㆍ|·|또는)?\\s*)+)`, "g"))) {
    for (const a of m[1].matchAll(/제(\d+)조(?:의(\d+))?/g)) out.add(`제${a[1]}조${a[2] ? `의${a[2]}` : ""}`);
  }
  return [...out];
}

const words = (q: string) => [...new Set((q.match(/[가-힣]{2,}/g) || []).filter(w => !/^(경우|해당|있는지|하는|하여야|있는|따른|같은|규정|여부|관련)$/.test(w)))];
const overlap = (text: string, ws: string[]) => ws.reduce((s, w) => s + (text.includes(w) ? w.length : 0), 0);

/**
 * Chunks for the laws a question names but the index lacks: the articles it cites (else the two sharing most
 * of its words) and, from the base law's 시행령·시행규칙, the articles that implement those ("법 제16조…에 따른").
 * At most `max` chunks; the laws that could be read are returned too, so their "원문 없음" warning can go.
 */
export async function liveLawEvidence(query: string, absent: string[], opts: { max?: number; deadlineMs?: number } = {}): Promise<{ chunks: Chunk[]; found: string[] }> {
  if (!lawApiEnabled() || !absent.length) return { chunks: [], found: [] };
  const ws = words(query);
  const work = async () => {
    const chunks: Chunk[] = [];
    const found: string[] = [];
    const bases = [...new Set(absent.map(n => n.replace(/\s*(시행령|시행규칙)$/, "")))].slice(0, 2);
    await Promise.all(bases.map(async base => {
      const names = [base, `${base} 시행령`, `${base} 시행규칙`];
      const [law, decree, rule] = await Promise.all(names.map(n => fetchLawChunks(n).catch(() => [] as Chunk[])));
      const pick: Chunk[] = [];
      // The base law: the cited articles, else the two sharing most of the question's words.
      const cited = citedArticles(query, base);
      const fromLaw = cited.length ? law.filter(c => cited.includes(c.articleNo)) : law.map(c => ({ c, s: overlap(c.text, ws) })).filter(x => x.s > 0).sort((a, b) => b.s - a.s).slice(0, 2).map(x => x.c);
      pick.push(...fromLaw);
      // A 시행령·시행규칙 the question cites by name, and the articles implementing the base articles taken.
      for (const [lower, label] of [[decree, `${base} 시행령`], [rule, `${base} 시행규칙`]] as const) {
        const own = citedArticles(query, label);
        const arts = fromLaw.map(c => c.articleNo.replace(/^제(\d+)조(?:의(\d+))?$/, (_, a, b) => `법\\s*제${a}조${b ? `의${b}` : "(?!의)"}`));
        const implementing = lower
          .map(c => ({ c, own: own.includes(c.articleNo), refs: arts.some(r => new RegExp(r).test(c.text)), s: overlap(c.text, ws) }))
          .filter(x => x.own || x.refs)
          .sort((a, b) => Number(b.own) - Number(a.own) || b.s - a.s)
          .slice(0, 2)
          .map(x => x.c);
        pick.push(...implementing);
      }
      if (pick.length) { chunks.push(...pick); found.push(...absent.filter(n => n.replace(/\s*(시행령|시행규칙)$/, "") === base)); }
    }));
    return { chunks: chunks.slice(0, opts.max ?? 6), found };
  };
  const timeout = new Promise<{ chunks: Chunk[]; found: string[] }>(r => setTimeout(() => r({ chunks: [], found: [] }), opts.deadlineMs ?? 10000));
  return Promise.race([work().catch(() => ({ chunks: [], found: [] })), timeout]);
}
