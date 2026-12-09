"use client";
// 검토 화면 채팅 — 화면에 떠 있는 검토 결과(context)를 맥락으로 붙여 /api/ask에 묻는다.
// "3번 어떻게 고쳐?"처럼 결과 항목을 가리키는 질문은 서버의 질의 분석이 단독 질문으로 풀어 검색한다.
// 대화는 이 화면에서만 유지하고 저장하지 않는다. 결과가 바뀌면(다른 도면·모델) 대화를 비운다.
import { useEffect, useRef, useState } from "react";
import { IconAlert, IconSend, IconStop } from "@/components/Icons";
import Markdown from "@/components/Markdown";
import { STAGES } from "@/components/types";
import type { EvidenceView, SiteFacts, StageId, StreamEvent } from "@/lib/types";

type Turn = { id: number; q: string; a: string; evidence: EvidenceView[]; stage?: StageId; done: boolean; error?: string; open?: number };

export default function ReviewChat(props: { context: string; facts: SiteFacts; region?: string; resetKey: string; suggestions: string[]; placeholder?: string }) {
  const { context, facts, region, resetKey, suggestions } = props;
  const [turns, setTurns] = useState<Turn[]>([]);
  const [input, setInput] = useState("");
  const [busy, setBusy] = useState(false);
  const abortRef = useRef<AbortController | null>(null);
  const endRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => { abortRef.current?.abort(); setTurns([]); }, [resetKey]);
  useEffect(() => () => abortRef.current?.abort(), []);

  // 질문에서 번호로 가리킬 수 있는 항목(맥락의 번호와 같다). 화면 목록과 순서가 다를 수 있어 여기 보여 준다.
  const numbered = context.split("\n").filter(l => /^\d+\. \[(부적합|확인 필요)\]/.test(l)).map(l => l.split(" — ")[0]);

  const patch = (id: number, f: (t: Turn) => Turn) => setTurns(ts => ts.map(t => (t.id === id ? f(t) : t)));

  async function send(raw: string) {
    const q = raw.trim();
    if (q.length < 2 || busy) return;
    const id = Date.now();
    const history = turns.filter(t => t.a).slice(-3).map(t => ({ q: t.q, a: t.a }));
    setTurns(ts => [...ts, { id, q, a: "", evidence: [], done: false }]);
    setInput(""); setBusy(true);
    setTimeout(() => endRef.current?.scrollIntoView({ behavior: "smooth", block: "end" }), 0);
    const ctrl = new AbortController();
    abortRef.current = ctrl;
    try {
      const res = await fetch("/api/ask", {
        method: "POST", headers: { "Content-Type": "application/json" }, signal: ctrl.signal,
        body: JSON.stringify({ query: q.slice(0, 1500), region, facts, history, review: context, evalMode: "none" }),
      });
      if (!res.ok || !res.body) { const err = await res.json().catch(() => ({ error: `오류 ${res.status}` })); throw new Error(err.error || `오류 ${res.status}`); }
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buf = "";
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        buf += decoder.decode(value, { stream: true });
        const parts = buf.split("\n\n");
        buf = parts.pop() || "";
        for (const part of parts) {
          const line = part.split("\n").find(l => l.startsWith("data:"));
          if (!line) continue;
          const ev = JSON.parse(line.slice(5)) as StreamEvent;
          if (ev.type === "stage" && ev.status === "running") patch(id, t => ({ ...t, stage: ev.id }));
          else if (ev.type === "evidence") patch(id, t => ({ ...t, evidence: ev.evidence }));
          else if (ev.type === "delta") patch(id, t => ({ ...t, a: t.a + ev.text }));
          else if (ev.type === "reset") patch(id, t => ({ ...t, a: "" }));
          else if (ev.type === "done") patch(id, t => ({ ...t, a: ev.answer || t.a, done: true }));
          else if (ev.type === "error") patch(id, t => ({ ...t, error: ev.message }));
        }
      }
    } catch (e) {
      const aborted = e instanceof DOMException && e.name === "AbortError";
      patch(id, t => ({ ...t, error: aborted ? "중단했습니다." : e instanceof Error ? e.message : "오류가 발생했습니다." }));
    } finally {
      patch(id, t => ({ ...t, done: true, stage: undefined }));
      setBusy(false);
      abortRef.current = null;
    }
  }

  return (
    <div className="rc">
      {numbered.length > 0 && (
        <details className="rv-cites rc-list" open={turns.length === 0}>
          <summary>번호로 가리킬 수 있는 항목 {numbered.length}건</summary>
          <ol>{numbered.map(l => { const m = l.match(/^(\d+)\. \[(.+?)\] (.*)$/); return m ? <li key={m[1]} value={Number(m[1])}><span className={`rv-badge ${m[2] === "부적합" ? "err" : "warn"}`}>{m[2]}</span> {m[3]}</li> : null; })}</ol>
        </details>
      )}
      {turns.length === 0 && (
        <div className="rc-empty">
          <p className="rv-help">이 검토 결과를 맥락으로 질문합니다. 항목 번호(예: &quot;1번&quot;)나 &quot;이 부적합&quot;처럼 가리켜도 됩니다.</p>
          <div className="rc-sugs">{suggestions.map(s => <button key={s} type="button" className="chip" disabled={busy} onClick={() => void send(s)}>{s}</button>)}</div>
        </div>
      )}
      {turns.map(t => (
        <div key={t.id} className="rc-turn">
          <div className="msg-user"><div className="bubble">{t.q}</div></div>
          <div className="rc-ans">
            {!t.done && !t.a && <div className="rv-help"><span className="caret" /> {STAGES.find(s => s.id === t.stage)?.label || "준비"} 중…</div>}
            {t.a && <Markdown text={t.a} max={t.evidence.length} streaming={!t.done} onCite={n => patch(t.id, x => ({ ...x, open: x.open === n ? undefined : n }))} />}
            {t.open !== undefined && (() => {
              const e = t.evidence.find(x => x.n === t.open);
              return e ? (
                <div className="rc-cite">
                  <b>[{e.n}] {e.lawName} {e.articleNo}{e.heading ? `(${e.heading})` : ""}</b>
                  <div className="rc-cite-text">{e.text.slice(0, 900)}{e.text.length > 900 ? "…" : ""}</div>
                  {e.sourceUrl && <a href={e.sourceUrl} target="_blank" rel="noreferrer">원문 보기</a>}
                </div>
              ) : null;
            })()}
            {t.done && t.evidence.length > 0 && (
              <details className="rv-cites">
                <summary>근거 {t.evidence.length}건</summary>
                {t.evidence.map(e => (
                  <div key={e.id} className="rv-cite">
                    <button type="button" className="cite" onClick={() => patch(t.id, x => ({ ...x, open: e.n }))}>{e.n}</button>{" "}
                    {e.sourceUrl ? <a href={e.sourceUrl} target="_blank" rel="noreferrer">{e.lawName} {e.articleNo}</a> : `${e.lawName} ${e.articleNo}`}{e.heading ? ` ${e.heading}` : ""}
                  </div>
                ))}
              </details>
            )}
            {t.error && <div className="rv-error"><IconAlert size={16} /> {t.error}</div>}
          </div>
        </div>
      ))}
      <div ref={endRef} />
      <form className="composer rc-composer" onSubmit={e => { e.preventDefault(); void send(input); }}>
        <textarea rows={2} value={input} maxLength={1500} placeholder={props.placeholder || "검토 결과에 대해 질문하세요"} onChange={e => setInput(e.target.value)}
          onKeyDown={e => { if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); void send(input); } }} aria-label="검토 결과 질문" />
        <div className="composer-bar">
          <span className="rv-help" style={{ margin: 0 }}>답변은 법령 원문 검색 근거로 작성됩니다.</span>
          {busy
            ? <button type="button" className="send stop" onClick={() => abortRef.current?.abort()} aria-label="중단"><IconStop size={16} /></button>
            : <button type="submit" className="send" disabled={input.trim().length < 2} aria-label="보내기"><IconSend size={16} /></button>}
        </div>
      </form>
    </div>
  );
}
