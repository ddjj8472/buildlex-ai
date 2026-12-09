// 검토 화면 채팅의 맥락: 화면에 떠 있는 검토 결과를 질의응답 파이프라인(/api/ask)에 넘길 짧은 글과 대지 조건으로 바꾼다.
// 판정 수치는 프로그램이 도면·모델에서 계산한 값이고, 법적 근거는 질의응답 쪽에서 원문 검색으로 다시 단다.
import type { SiteFacts } from "../types.ts";
import type { ComplianceItem, ProjectValues } from "./types.ts";

export const REVIEW_CONTEXT_MAX = 4000;

const STATUS_KO = { FAIL: "부적합", UNCLEAR: "확인 필요", PASS: "적합", NOT_APPLICABLE: "해당 없음" } as const;
const ORDER = ["FAIL", "UNCLEAR", "PASS"] as const;

const v = (values: ProjectValues, k: keyof ProjectValues) => {
  const f = values[k];
  if (!f || f.value === "" || f.value === false) return "";
  return `${f.value}${f.unit && typeof f.value === "number" ? f.unit : ""}`;
};

/** Project values → the 대지·건축물 조건 the Q&A pipeline already understands. */
export function valuesToFacts(values: ProjectValues, region?: string): SiteFacts {
  const floors = [v(values, "지상층수") && `지상 ${v(values, "지상층수")}층`, v(values, "지하층수") && `지하 ${v(values, "지하층수")}층`].filter(Boolean).join(" ");
  const out: SiteFacts = {
    지역: region || "",
    용도지역: v(values, "용도지역"),
    용도지구: v(values, "용도지구"),
    건축물용도: v(values, "주용도"),
    대지면적: v(values, "대지면적"),
    연면적: v(values, "연면적"),
    층수: floors.replace(/층층/g, "층"),
    높이: v(values, "높이"),
  };
  return Object.fromEntries(Object.entries(out).filter(([, x]) => x && x.length < 120)) as SiteFacts;
}

type Item = Pick<ComplianceItem, "check_id" | "title" | "requirement" | "provided" | "status" | "citations" | "notes"> & { issues?: { title: string; detail: string; storey?: string; measured?: string; required?: string }[] };

/**
 * One numbered line per checked item, 부적합 → 확인 필요 → 적합, so "3번", "그 위반" in a follow-up
 * question can be resolved against what the user is looking at. 해당 없음 items are only counted.
 */
export function reviewContext(kind: "2D 도면" | "BIM 모델", items: Item[], extra: string[] = [], max = REVIEW_CONTEXT_MAX): string {
  const count = (s: keyof typeof STATUS_KO) => items.filter(i => i.status === s).length;
  const head = `[${kind} 검토 결과] 부적합 ${count("FAIL")} · 확인 필요 ${count("UNCLEAR")} · 적합 ${count("PASS")} · 해당 없음 ${count("NOT_APPLICABLE")}`;
  const lines: string[] = [head];
  let n = 0;
  for (const s of ORDER) {
    for (const i of items.filter(x => x.status === s)) {
      n++;
      const cites = [...new Set(i.citations.map(c => c.label))].slice(0, 3).join(", ");
      const parts = [`${n}. [${STATUS_KO[s]}] ${i.title}`, i.requirement && `기준: ${i.requirement}`, i.provided?.text && `도면·모델 값: ${i.provided.text}`, cites && `근거: ${cites}`];
      lines.push(parts.filter(Boolean).join(" — "));
      if (s !== "PASS") {
        for (const x of (i.issues || []).slice(0, 3)) lines.push(`   · ${x.storey ? `${x.storey} ` : ""}${x.title}${x.measured ? ` (측정 ${x.measured}${x.required ? ` / 기준 ${x.required}` : ""})` : x.detail ? `: ${x.detail}` : ""}`);
        if ((i.issues?.length || 0) > 3) lines.push(`   · 외 ${i.issues!.length - 3}곳`);
        for (const note of i.notes.slice(0, 1)) lines.push(`   · 메모: ${note}`);
      }
    }
  }
  lines.push(...extra);
  let out = "";
  for (const l of lines) {
    if (out.length + l.length + 1 > max) { out += "\n(이하 생략)"; break; }
    out += (out ? "\n" : "") + l;
  }
  return out;
}
