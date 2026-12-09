"use client";
// 시공 점검 탭 — 설계 모델에 없는 공사 계획 정보만 여기서 묻고, 판정과 화면은 시공 점검 기준
// (ConstructionCriteriaPanel, lib/bim/construction-criteria.ts)이 맡는다.
// 대상 여부 판정(lib/bim/construction.ts)은 따로 나열하지 않고 점검 기준의 입력과 3D 추락 지점 연결에만 쓴다.
import { useEffect, useMemo, useState } from "react";
import { IconAlert } from "@/components/Icons";
import type { ConstructionInput, ConstructionResult, Tri } from "@/lib/bim/construction";
import type { BimFacts, BimIssue } from "@/lib/bim/types";
import type { ProjectValues } from "@/lib/review/types";
import ConstructionCriteriaPanel from "./ConstructionCriteriaPanel";

type TriKey = "publicClient" | "ownerBuild" | "towerCrane" | "piling" | "drill" | "gangForm" | "noisyEquip";
const QUESTIONS: { key: TriKey; label: string; hint: string }[] = [
  { key: "publicClient", label: "공공(발주청) 발주", hint: "국가·지자체·공공기관이 발주하는 공사 — 설계안전성검토 판정" },
  { key: "ownerBuild", label: "건축주 직접 시공", hint: "소규모 건축물을 건설사업자 없이 짓는 경우 — 현장관리인 판정" },
  { key: "towerCrane", label: "타워크레인 사용", hint: "안전관리계획 대상(건설기술진흥법 시행령 제98조①5)" },
  { key: "piling", label: "항타·항발기 사용", hint: "안전관리계획 대상(같은 호)" },
  { key: "drill", label: "10m 이상 천공기 사용", hint: "안전관리계획 대상(같은 호)" },
  { key: "gangForm", label: "갱폼·ACS 등 작업발판 일체형 거푸집", hint: "가설구조물 구조안전 확인 대상(시행령 제101조의2①2)" },
  { key: "noisyEquip", label: "굴착기·콘크리트펌프 등 5일 이상 사용", hint: "소음·진동관리법 시행규칙 별표 9 장비 — 특정공사 사전신고 판정" },
];

export default function ConstructionTab(props: { facts: BimFacts; values: ProjectValues; selKey?: string; onFocus: (i: BimIssue) => void; onResult?: (md: string) => void }) {
  const { facts, values, selKey, onFocus } = props;
  const [input, setInput] = useState<ConstructionInput>({});
  const [cost, setCost] = useState("");
  const [result, setResult] = useState<ConstructionResult | null>(null);
  const [error, setError] = useState("");
  const valuesKey = useMemo(() => JSON.stringify({ u: values.주용도?.value, s: values.구조?.value, z: values.용도지역?.value, n: values.세대수?.value }), [values]);

  useEffect(() => {
    const ctrl = new AbortController();
    const timer = setTimeout(() => {
      setError("");
      fetch("/api/bim/construction", { method: "POST", headers: { "Content-Type": "application/json" }, signal: ctrl.signal, body: JSON.stringify({ facts, values: { 주용도: values.주용도, 구조: values.구조, 용도지역: values.용도지역, 세대수: values.세대수 }, input }) })
        .then(async res => { const d = await res.json().catch(() => ({ error: `서버 응답 오류(${res.status})` })); if (!res.ok || !d.ok) throw new Error(d.error || `요청 실패(${res.status})`); return d.result as ConstructionResult; })
        .then(setResult)
        .catch(e => { if (!ctrl.signal.aborted) setError(e instanceof Error ? e.message : String(e)); });
    }, 250);
    return () => { clearTimeout(timer); ctrl.abort(); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [facts, valuesKey, input]);

  const set = (k: TriKey, v: Tri) => setInput(cur => ({ ...cur, [k]: v }));
  const asked = new Set(result?.asked || []);

  return (
    <div className="bim-cs">
      <p className="rv-help">층수·높이·연면적·굴착 깊이·슬래브 단부와 개구부는 모델에서 읽습니다. 모델에 없는 공사 계획 정보만 아래에 넣으면 시공 점검 기준이 대상 여부와 적합·부적합을 판정합니다.</p>
      <details className="bim-cs-q" open>
        <summary>공사 계획 정보 <small>모델에 없는 정보 — 모르면 &apos;모름&apos;으로 두세요</small></summary>
        {QUESTIONS.map(q => (
          <div key={q.key} className="bim-cs-row" title={q.hint}>
            <span className={asked.has(q.key) ? "need" : ""}>{q.label}</span>
            <div className="seg" role="group" aria-label={q.label}>
              {([["yes", "예"], ["no", "아니오"], ["unknown", "모름"]] as const).map(([v, l]) => (
                <button key={v} type="button" className={(input[q.key] ?? "unknown") === v ? "on" : ""} onClick={() => set(q.key, v)}>{l}</button>
              ))}
            </div>
          </div>
        ))}
        <div className="bim-cs-row" title="산업안전보건법 시행령 제52조: 총공사금액 20억원 이상이면 안전보건총괄책임자 지정">
          <span className={asked.has("costEok") ? "need" : ""}>공사예정금액</span>
          <span className="bim-cs-field"><input type="number" inputMode="decimal" min={0} step={0.1} value={cost} placeholder="예: 35" onChange={e => setCost(e.target.value)} onBlur={() => setInput(cur => ({ ...cur, costEok: Number(cost) > 0 ? Number(cost) : undefined }))} aria-label="공사예정금액(억원)" /> 억원</span>
        </div>
        <div className="bim-cs-row" title="입력하면 승인·제출일을 착공일과 비교합니다">
          <span>착공 예정일</span>
          <span className="bim-cs-field"><input type="date" value={input.startDate || ""} onChange={e => setInput(cur => ({ ...cur, startDate: e.target.value || undefined }))} aria-label="착공 예정일" /></span>
        </div>
      </details>
      {error && <div className="rv-error"><IconAlert size={16} /> {error}</div>}
      {result
        ? <ConstructionCriteriaPanel facts={facts} values={values} input={input} result={result} selKey={selKey} onFocus={onFocus} onResult={props.onResult} defaultOpen />
        : !error && <div className="rv-help"><span className="caret" /> 대상 여부를 정하는 중…</div>}
    </div>
  );
}
