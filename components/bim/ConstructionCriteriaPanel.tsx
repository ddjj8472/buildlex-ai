"use client";
// 시공 점검 기준 — 시공 점검 탭의 본 화면 (lib/bim/construction-criteria.ts). 공사 계획 정보는 탭 위쪽(ConstructionTab)에서 받고,
// 여기서 점검 값(승인일, 관계전문가 확인일, 추락 방호 설치,
// 안전난간 치수, 거푸집 해체 강도, 타설 기록, 압축강도)을 넣으면 기준별로 적합·부적합을 판정한다.
// defaultOpen이 아니면 펼치기 전에는 요청을 보내지 않는다.
import { useEffect, useMemo, useState, type ReactNode } from "react";
import { IconAlert } from "@/components/Icons";
import type { ConstructionInput, ConstructionResult } from "@/lib/bim/construction";
import type {
  CriteriaGroup, CriteriaItem, CriteriaResult, CriteriaVerdict, FormworkRecord, GradedFall, GuardrailRecord,
  InspectionInput, PourRecord, StrengthLot, TempKind,
} from "@/lib/bim/construction-criteria";
import type { BimFacts, BimIssue } from "@/lib/bim/types";
import type { ProjectValues } from "@/lib/review/types";

const CLS: Record<CriteriaVerdict, string> = { "적합": "ok", "부적합": "err", "확인 필요": "warn", "해당 없음": "na", "입력 전": "do" };
const ORDER: CriteriaVerdict[] = ["부적합", "확인 필요", "적합", "입력 전", "해당 없음"];
const GROUPS: [CriteriaGroup, string][] = [
  ["A", "A. 절차 의무 — 착공 전 승인·제출"],
  ["B", "B. 시공 안전 — 가설구조물·추락·안전난간"],
  ["C", "C. 시공 품질 — KCS 표준시방서"],
];
const SEV: Record<GradedFall["grade"], string> = { 고위험: "critical", 위험: "major", 주의: "" };

export default function ConstructionCriteriaPanel(props: { facts: BimFacts; values: ProjectValues; input: ConstructionInput; result: ConstructionResult; selKey?: string; onFocus: (i: BimIssue) => void; onResult?: (md: string) => void; defaultOpen?: boolean }) {
  const { facts, values, input, result, selKey, onFocus, onResult, defaultOpen } = props;
  const [on, setOn] = useState(!!defaultOpen);
  const [x, setX] = useState<InspectionInput>({});
  const [res, setRes] = useState<CriteriaResult | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [open, setOpen] = useState<Record<string, boolean>>({});
  const [copied, setCopied] = useState(false);
  const valuesKey = useMemo(() => JSON.stringify({ u: values.주용도?.value, s: values.구조?.value, z: values.용도지역?.value, n: values.세대수?.value }), [values]);
  const inputKey = JSON.stringify(input);
  const issueById = useMemo(() => new Map((result.items.find(i => i.id === "C-FALL")?.issues ?? []).map(i => [i.id, i])), [result]);

  useEffect(() => {
    if (!on) return;
    const ctrl = new AbortController();
    const timer = setTimeout(() => {
      setBusy(true); setError("");
      fetch("/api/bim/construction-criteria", { method: "POST", headers: { "Content-Type": "application/json" }, signal: ctrl.signal, body: JSON.stringify({ facts, values: { 주용도: values.주용도, 구조: values.구조, 용도지역: values.용도지역, 세대수: values.세대수 }, input, inspection: x }) })
        .then(async r => { const d = await r.json().catch(() => ({ error: `서버 응답 오류(${r.status})` })); if (!r.ok || !d.ok) throw new Error(d.error || `요청 실패(${r.status})`); return d.result as CriteriaResult; })
        .then(r => { setRes(r); onResult?.(r.md); })
        .catch(e => { if (!ctrl.signal.aborted) setError(e instanceof Error ? e.message : String(e)); })
        .finally(() => { if (!ctrl.signal.aborted) setBusy(false); });
    }, 300);
    return () => { clearTimeout(timer); ctrl.abort(); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [on, facts, valuesKey, inputKey, x]);

  const patch = (p: Partial<InspectionInput>) => setX(cur => ({ ...cur, ...p }));
  const toggle = (id: string) => setOpen(o => ({ ...o, [id]: !o[id] }));

  return (
    <details className="bim-section bim-ck" open={defaultOpen} onToggle={e => { if ((e.currentTarget as HTMLDetailsElement).open) setOn(true); }}>
      <summary style={{ cursor: "pointer" }}><h3 style={{ display: "inline" }}>시공 점검 기준</h3> <small className="rv-help" style={{ margin: 0 }}>기준값과 비교해 적합·부적합 판정</small></summary>
      <p className="rv-help" style={{ marginTop: 8 }}>
        공사 계획 정보와 모델로 정해진 대상 항목마다 지켜야 할 기준값을 두고, 점검 값을 넣으면 적합·부적합을 판정합니다. 법령 수치는 조문에서 읽고, KCS 표준시방서 수치는 원문 대조 전 값입니다.
        법이 정하지 않은 값(추락 위험 등급, 중간 난간대 위치 허용오차)은 <b>내부 기준</b>으로 표시합니다. 값을 넣지 않은 항목은 <b>입력 전</b>으로 남습니다.
      </p>
      {!input.startDate && <div className="rv-note">착공 예정일을 위 '공사 계획 정보'에 넣어야 승인·제출일을 기한과 비교합니다.</div>}
      {busy && <div className="rv-help"><span className="caret" /> 점검 기준을 판정하는 중…</div>}
      {error && <div className="rv-error"><IconAlert size={16} /> {error}</div>}
      {res && (
        <>
          <div className="bim-cs-count">
            {ORDER.filter(v => res.counts[v] > 0).map(v => <span key={v} className={`rv-badge ${CLS[v]}`}>{v} {res.counts[v]}</span>)}
          </div>
          {GROUPS.map(([g, label]) => (
            <div key={g} className="bim-section">
              <h3>{label}</h3>
              {g === "C" && <QualityInputs x={x} patch={patch} />}
              {res.items.filter(i => i.group === g).map(i => (
                <Card key={i.id} i={i} open={!!open[i.id]} toggle={() => toggle(i.id)}>
                  {i.group === "A" && i.sourceId && i.verdict !== "해당 없음" && (
                    <Field label="승인·제출일"><input type="date" value={x.dates?.[i.sourceId] ?? ""} onChange={e => patch({ dates: { ...x.dates, [i.sourceId!]: e.target.value } })} aria-label={`${i.title} 승인·제출일`} /></Field>
                  )}
                  {i.id.startsWith("K-TEMP-") && i.verdict !== "해당 없음" && i.applies !== "대상 아님" && (() => {
                    const k = i.id.slice(7) as TempKind, cur = x.temp?.[k] ?? {};
                    return (
                      <>
                        <Field label="관계전문가 확인일"><input type="date" value={cur.review ?? ""} onChange={e => patch({ temp: { ...x.temp, [k]: { ...cur, review: e.target.value || undefined } } })} /></Field>
                        <Field label="설치(시공 시작)일"><input type="date" value={cur.install ?? ""} onChange={e => patch({ temp: { ...x.temp, [k]: { ...cur, install: e.target.value || undefined } } })} /></Field>
                      </>
                    );
                  })()}
                  {i.id === "K-FALL" && res.fall.length > 0 && (
                    <FallList fall={res.fall} bands={res.bands} installed={x.fallInstalled ?? {}} set={m => patch({ fallInstalled: m })} issueById={issueById} selKey={selKey} onFocus={onFocus} />
                  )}
                  {i.id === "K-GUARDRAIL" && (
                    <Rows<GuardrailRecord>
                      title="안전난간 점검 기록" add="난간 추가" rows={x.guardrails ?? []} onChange={r => patch({ guardrails: r })}
                      make={() => ({ location: "", topCm: 90, midCm: [45], toeCm: 10 })}
                      cols={[{ key: "location", label: "위치", kind: "text" }, { key: "topCm", label: "상부(cm)", kind: "number" }, { key: "midCm", label: "중간(cm, 쉼표)", kind: "list" }, { key: "toeCm", label: "발끝막이판(cm)", kind: "number" }, { key: "postGapCm", label: "기둥 간격(cm)", kind: "number" }]}
                    />
                  )}
                </Card>
              ))}
            </div>
          ))}
          <details className="rv-cites" open={res.requests.length > 0}>
            <summary>보완요구서(시공 점검) {res.requests.length}건</summary>
            {res.requests.length ? <ol style={{ margin: "6px 0", paddingLeft: 18, fontSize: 12.5 }}>{res.requests.map((q, k) => <li key={k}>{q}</li>)}</ol> : <div className="rv-help">부적합·확인 필요 항목이 없습니다.</div>}
            <button type="button" className="chip" onClick={() => { navigator.clipboard?.writeText(res.md).then(() => { setCopied(true); setTimeout(() => setCopied(false), 1500); }).catch(() => undefined); }}>{copied ? "복사했습니다" : "점검 결과 Markdown 복사"}</button>
          </details>
        </>
      )}
    </details>
  );
}

function Field({ label, children }: { label: string; children: ReactNode }) {
  return <div className="bim-cs-row"><span>{label}</span><span className="bim-cs-field">{children}</span></div>;
}

function Card({ i, open, toggle, children }: { i: CriteriaItem; open: boolean; toggle: () => void; children?: ReactNode }) {
  const labels = [...new Set(i.citations.map(c => c.label))];
  return (
    <div className={`rv-item ${CLS[i.verdict]}`}>
      <button type="button" className="bim-rule-head" onClick={toggle} aria-expanded={open}>
        <span className={`rv-badge ${CLS[i.verdict]}`}>{i.verdict}</span>
        <strong>{i.title}</strong>
        {i.internal && <span className="chip">내부 기준 포함</span>}
      </button>
      {open && (
        <div className="rv-item-body">
          <div><span className="rv-k">대상</span>{i.applies}</div>
          <div><span className="rv-k">기준</span>{i.criterion}</div>
          <div><span className="rv-k">현황</span>{i.measured}</div>
          <div><span className="rv-k">신뢰도</span>법적 {i.confidence.legal} · 판독 {i.confidence.reading}</div>
          {i.notes?.map((n, k) => <div key={k} className="rv-note">{n}</div>)}
          {children}
          {i.citations.length > 0 && (
            <details className="rv-cites">
              <summary>근거 {labels.length}건</summary>
              {i.citations.map((c, k) => (
                <div key={k} className="rv-cite">
                  {c.sourceUrl ? <a href={c.sourceUrl} target="_blank" rel="noreferrer">{c.label}</a> : c.label}
                  {c.quote && <blockquote>{c.quote}</blockquote>}
                  {!c.verified && <span className="rv-unverified">원문 대조 안 됨</span>}
                </div>
              ))}
            </details>
          )}
        </div>
      )}
    </div>
  );
}

function FallList({ fall, bands, installed, set, issueById, selKey, onFocus }: { fall: GradedFall[]; bands: CriteriaResult["bands"]; installed: Record<string, boolean>; set: (m: Record<string, boolean>) => void; issueById: Map<string, BimIssue>; selKey?: string; onFocus: (i: BimIssue) => void }) {
  const n = (g: GradedFall["grade"]) => fall.filter(p => p.grade === g).length;
  const all = (v: boolean | undefined) => set(v === undefined ? {} : Object.fromEntries(fall.map(p => [p.key, v])));
  return (
    <div>
      <div className="bim-cs-count">
        <span className="chip">고위험 {n("고위험")} · 위험 {n("위험")} · 주의 {n("주의")}</span>
        <span className="chip" title="경계값은 법정 수치에서 가져왔고, 등급 구분 자체는 내부 기준입니다">{bands.low}~{bands.mid}m 주의 · {bands.mid}~{bands.high}m 위험 · {bands.high}m 이상 고위험</span>
      </div>
      <div className="bim-cs-row"><span>설치 여부 한 번에</span>
        <div className="seg"><button type="button" onClick={() => all(true)}>모두 설치</button><button type="button" onClick={() => all(undefined)}>지우기</button></div>
      </div>
      <ul className="bim-issues">
        {fall.map(p => {
          const iss = p.issueId ? issueById.get(p.issueId) : undefined;
          const v = installed[p.key];
          return (
            <li key={p.key} className={`bim-issue${iss && selKey === iss.id ? " on" : ""}`} style={{ alignItems: "center" }}>
              <span className={`bim-sev ${SEV[p.grade]}`}>{p.grade}</span>
              <button type="button" onClick={() => iss && onFocus(iss)} style={{ border: 0, background: "none", textAlign: "left", flex: 1, padding: 0, font: "inherit", cursor: iss ? "pointer" : "default" }}>{p.label}</button>
              <div className="seg" role="group" aria-label={`${p.label} 방호 설치`}>
                {([[true, "설치"], [false, "미설치"], [undefined, "모름"]] as const).map(([val, l]) => (
                  <button key={l} type="button" className={v === val ? "on" : ""} onClick={() => { const m = { ...installed }; if (val === undefined) delete m[p.key]; else m[p.key] = val; set(m); }}>{l}</button>
                ))}
              </div>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

function QualityInputs({ x, patch }: { x: InspectionInput; patch: (p: Partial<InspectionInput>) => void }) {
  return (
    <details className="rv-cites" style={{ marginBottom: 8 }}>
      <summary>콘크리트 점검 기록 입력 (거푸집 해체 {x.formwork?.length ?? 0} · 타설 {x.pours?.length ?? 0} · 강도 {x.strength?.length ?? 0})</summary>
      <Rows<FormworkRecord>
        title="거푸집 해체" add="해체 기록 추가" rows={x.formwork ?? []} onChange={r => patch({ formwork: r })}
        make={() => ({ location: "", element: "horizontal" })}
        cols={[{ key: "location", label: "위치", kind: "text" }, { key: "element", label: "부재", kind: "element" }, { key: "strength", label: "압축강도(MPa)", kind: "number" }, { key: "fck", label: "설계기준강도(MPa)", kind: "number" }]}
      />
      <Rows<PourRecord>
        title="콘크리트 타설" add="타설 기록 추가" rows={x.pours ?? []} onChange={r => patch({ pours: r })}
        make={() => ({ id: `타설 ${(x.pours?.length ?? 0) + 1}` })}
        cols={[
          { key: "id", label: "타설", kind: "text" }, { key: "date", label: "날짜", kind: "date" }, { key: "ambient", label: "외기℃", kind: "number" },
          { key: "dailyMean", label: "일평균℃", kind: "number" }, { key: "min24", label: "24h 최저℃", kind: "number" }, { key: "max24", label: "24h 최고℃", kind: "number" },
          { key: "rain", label: "강우·강설", kind: "bool" }, { key: "mixToPlaceMin", label: "비비기~타설(분)", kind: "number" }, { key: "jointMin", label: "이어치기 간격(분, 쉼표)", kind: "list" },
          { key: "volume", label: "타설량(㎥)", kind: "number" }, { key: "tests", label: "시험 횟수", kind: "number" }, { key: "coldPlan", label: "한중 계획", kind: "bool" }, { key: "hotPlan", label: "서중 계획", kind: "bool" },
        ]}
      />
      <Rows<StrengthLot>
        title="압축강도 시험" add="로트 추가" rows={x.strength ?? []} onChange={r => patch({ strength: r })}
        make={() => ({ lot: "", nominal: 24, results: [] })}
        cols={[{ key: "lot", label: "로트", kind: "text" }, { key: "nominal", label: "호칭강도(MPa)", kind: "number" }, { key: "results", label: "시험값(MPa, 쉼표)", kind: "list" }]}
      />
    </details>
  );
}

type ColKind = "text" | "number" | "list" | "bool" | "date" | "element";
type Col<T> = { key: Extract<keyof T, string>; label: string; kind: ColKind };

/** 점검 기록 표 편집기. 숫자 목록(쉼표)은 칸을 벗어날 때 읽는다. */
function Rows<T extends object>({ title, add, rows, onChange, make, cols }: { title: string; add: string; rows: T[]; onChange: (r: T[]) => void; make: () => T; cols: Col<T>[] }) {
  const setCell = (k: number, key: string, v: unknown) => onChange(rows.map((r, j) => (j === k ? { ...r, [key]: v } : r)));
  const inp = { padding: "3px 6px", border: "1px solid var(--line-strong)", borderRadius: 6, background: "var(--surface)", color: "var(--ink)", font: "inherit", fontSize: 12.5 } as const;
  return (
    <div style={{ margin: "8px 0" }}>
      <div className="rv-k" style={{ marginBottom: 4 }}>{title}</div>
      {rows.length > 0 && (
        <div style={{ overflowX: "auto" }}>
          <table className="rv-table">
            <thead><tr>{cols.map(c => <th key={c.key}>{c.label}</th>)}<th /></tr></thead>
            <tbody>
              {rows.map((r, k) => {
                const rec = r as Record<string, unknown>;
                return (
                  <tr key={k}>
                    {cols.map(c => {
                      const v = rec[c.key];
                      let el: ReactNode;
                      if (c.kind === "number") el = <input type="number" inputMode="decimal" step="any" style={{ ...inp, width: 72 }} value={typeof v === "number" ? v : ""} onChange={e => setCell(k, c.key, e.target.value === "" ? undefined : Number(e.target.value))} />;
                      else if (c.kind === "list") el = <input key={`${k}-${String(v)}`} style={{ ...inp, width: 110 }} defaultValue={Array.isArray(v) ? v.join(", ") : ""} onBlur={e => setCell(k, c.key, e.target.value.split(/[,\s]+/).filter(Boolean).map(Number).filter(Number.isFinite))} />;
                      else if (c.kind === "bool") el = <select style={inp} value={v === true ? "y" : v === false ? "n" : ""} onChange={e => setCell(k, c.key, e.target.value === "y" ? true : e.target.value === "n" ? false : undefined)}><option value="">모름</option><option value="y">예</option><option value="n">아니오</option></select>;
                      else if (c.kind === "date") el = <input type="date" style={inp} value={typeof v === "string" ? v : ""} onChange={e => setCell(k, c.key, e.target.value || undefined)} />;
                      else if (c.kind === "element") el = <select style={inp} value={String(v ?? "horizontal")} onChange={e => setCell(k, c.key, e.target.value)}><option value="vertical">측면(벽·기둥·보 옆)</option><option value="horizontal">밑면(슬래브·보)</option></select>;
                      else el = <input style={{ ...inp, width: 110 }} value={typeof v === "string" ? v : ""} onChange={e => setCell(k, c.key, e.target.value)} />;
                      return <td key={c.key}>{el}</td>;
                    })}
                    <td><button type="button" className="chip" onClick={() => onChange(rows.filter((_, j) => j !== k))} aria-label="행 삭제">삭제</button></td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      <button type="button" className="chip" onClick={() => onChange([...rows, make()])}>+ {add}</button>
    </div>
  );
}
