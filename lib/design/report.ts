// 자동설계 대안 보고서(인쇄용 HTML) — 개요, 3D 캡처, 층별 면적표, 세대 타입표, 법규 한도와 근거, 검토 결과, 사업성.
import { feasibility, type FeasibilityInput, won } from "./feasibility.ts";
import { FORM_LABEL, type DesignLimits, type DesignSite, type DesignVariant } from "./types.ts";

const esc = (s: string) => s.replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);
const n1 = (x: number) => x.toLocaleString("ko-KR", { maximumFractionDigits: 1 });

export type ReportCheck = { fail: number; unclear: number; pass: number; fails: string[]; unclears: string[] } | undefined;

export function designReport(site: DesignSite, l: DesignLimits, v: DesignVariant, opts: { image?: string; check?: ReportCheck; price: FeasibilityInput }): string {
  const m = v.metrics;
  const f = feasibility(v, opts.price);
  const types = [...new Set(v.units.map(u => u.type))].sort((a, b) => parseFloat(a) - parseFloat(b)).map(t => {
    const us = v.units.filter(u => u.type === t);
    return { t, n: us.length, ex: us.reduce((a, u) => a + u.exclusive, 0) / us.length, sup: us.reduce((a, u) => a + u.supply, 0) / us.length };
  });
  const rows = [...(v.basement ? [{ level: "B1", use: "지하주차", area: m.gfa - m.farArea, exclusive: 0, units: 0 }] : []), ...v.table.map(r => ({ ...r, level: `${r.level}F` }))];
  const check = opts.check;
  return `<!doctype html><html lang="ko"><head><meta charset="utf-8"><title>자동설계 보고서 — ${esc(v.label)}</title>
<style>
@import url("https://cdn.jsdelivr.net/gh/orioncactus/pretendard@v1.3.9/dist/web/variable/pretendardvariable-dynamic-subset.min.css");
body{font-family:"Pretendard Variable",Pretendard,sans-serif;color:#16191d;margin:28px auto;max-width:880px;padding:0 20px;font-size:13.5px;line-height:1.55}
h1{font-size:22px;margin:0 0 2px}h2{font-size:15px;margin:22px 0 8px;padding-bottom:4px;border-bottom:2px solid #16191d}
.sub{color:#737a83;margin:0 0 14px}.grid{display:grid;grid-template-columns:repeat(4,1fr);gap:8px;margin:12px 0}
.k{border:1px solid #e1dfd8;border-radius:10px;padding:8px 10px}.k b{display:block;font-size:18px}.k span{color:#737a83;font-size:12px}
table{width:100%;border-collapse:collapse;font-variant-numeric:tabular-nums}th,td{border-bottom:1px solid #e1dfd8;padding:5px 6px;text-align:right}th:first-child,td:first-child{text-align:left}th{color:#737a83;font-weight:600;font-size:12px}
img{width:100%;border-radius:10px;border:1px solid #e1dfd8;background:#f6f5f2}.chip{display:inline-block;padding:1px 8px;border-radius:99px;background:#f0efeb;margin:0 4px 4px 0;font-size:12px}
.ok{color:#2e7d4f}.err{color:#b3261e}.warn{color:#9a6200}blockquote{margin:4px 0 8px;padding:4px 10px;border-left:3px solid #b9d2e3;color:#454b53;font-size:12.5px}
.note{color:#737a83;font-size:12px}@media print{body{margin:0}h2{break-after:avoid}.k,table,img{break-inside:avoid}}
</style></head><body>
<h1>${esc(v.label)} — ${esc(v.summary)}</h1>
<p class="sub">${esc(site.address || site.regionLabel || "대지")} · ${esc(site.zone)} · 대지면적 ${n1(site.area)}㎡ · 형태 ${esc(FORM_LABEL[v.form])} · BuildLex AI 자동설계(기획설계 수준)</p>
${opts.image ? `<img src="${opts.image}" alt="3D 매스">` : ""}
<div class="grid">
<div class="k"><span>건폐율</span><b>${m.bcr}%</b><span>한도 ${l.bcr}%</span></div>
<div class="k"><span>용적률</span><b>${m.far}%</b><span>한도 ${l.far}%</span></div>
<div class="k"><span>연면적</span><b>${n1(m.gfa)}㎡</b><span>용적률 산정 ${n1(m.farArea)}㎡</span></div>
<div class="k"><span>규모</span><b>${v.basement ? "B1/" : ""}${m.floorsAbove}F</b><span>높이 ${m.height}m</span></div>
<div class="k"><span>${m.units ? "세대·실" : "근생"}</span><b>${m.units ? `${m.units}` : `${n1(m.retailArea)}㎡`}</b><span>전용 합계 ${n1(m.exclusiveTotal)}㎡</span></div>
<div class="k"><span>주차</span><b>${m.parkingProvided}대</b><span>법정 ${m.parkingRequired}대${m.parkingBasement ? ` · 지하 ${m.parkingBasement}` : ""}${m.parkingMechanical ? ` · 기계식 ${m.parkingMechanical}` : ""}</span></div>
<div class="k"><span>조경</span><b>${n1(m.landscapeProvided)}㎡</b><span>필요 ${n1(m.landscapeRequired)}㎡</span></div>
<div class="k"><span>검토</span><b class="${check ? (check.fail ? "err" : "ok") : ""}">${check ? (check.fail ? `부적합 ${check.fail}` : "부적합 0") : "미검토"}</b><span>${check ? `확인 필요 ${check.unclear} · 적합 ${check.pass}` : "3D 검토로 확인"}</span></div>
</div>
<p>멈춘 이유: ${v.limitedBy.map(x => `<span class="chip">${esc(x)}</span>`).join("")}</p>
<h2>층별 면적</h2>
<table><tr><th>층</th><th>용도</th><th>바닥면적(㎡)</th><th>전용(㎡)</th><th>세대·실</th></tr>
${rows.map(r => `<tr><td>${r.level}</td><td>${esc(r.use)}</td><td>${n1(r.area)}</td><td>${r.exclusive ? n1(r.exclusive) : "-"}</td><td>${r.units || "-"}</td></tr>`).join("")}
<tr><th>합계</th><th></th><th>${n1(m.gfa)}</th><th>${n1(m.exclusiveTotal)}</th><th>${m.units || "-"}</th></tr></table>
${types.length ? `<h2>세대 타입</h2><table><tr><th>타입</th><th>세대수</th><th>평균 전용(㎡)</th><th>평균 공급(㎡)</th><th>비율</th></tr>${types.map(x => `<tr><td>${esc(x.t)}</td><td>${x.n}</td><td>${n1(x.ex)}</td><td>${n1(x.sup)}</td><td>${Math.round((x.n / Math.max(1, m.units)) * 100)}%</td></tr>`).join("")}</table>` : ""}
<h2>개략 사업성 <span class="note">(가정 단가 — 비교용)</span></h2>
<table><tr><th>항목</th><th>금액</th><th>산식</th></tr>
<tr><td>분양 매출</td><td>${won(f.revenue)}</td><td class="note">주거 전용 ${n1(m.exclusiveTotal)}㎡ × ${opts.price.salePerM2}만 + 근생 × ${opts.price.retailPerM2}만</td></tr>
<tr><td>토지비</td><td>${f.land ? won(f.land) : "미입력"}</td><td></td></tr>
<tr><td>공사비</td><td>${won(f.build)}</td><td class="note">지상 ${n1(m.farArea)}㎡ × ${opts.price.buildPerM2}만${m.gfa > m.farArea ? ` + 지하 × ${opts.price.basementFactor}배` : ""}</td></tr>
<tr><td>설계·감리 / 기타 / 금융</td><td>${won(f.design + f.other + f.finance)}</td><td class="note">${opts.price.designPct}% / ${opts.price.otherPct}% / ${opts.price.financePct}%</td></tr>
<tr><th>사업 이익</th><th class="${f.profit >= 0 ? "ok" : "err"}">${won(f.profit)}</th><th>수익률 ${f.margin}%</th></tr></table>
<h2>적용한 법규 한도와 근거</h2>
<ul>
<li>건폐율 ${l.bcr}% · 용적률 ${l.far}%${l.maxHeight ? ` · 최고 높이 ${l.maxHeight}m` : ""}</li>
<li>${l.north.applies ? `정북 일조(시행령 제86조①): 높이 ${l.north.threshold}m 이하 ${l.north.near}m, 초과 부분 높이의 ${l.north.ratio === 0.5 ? "1/2" : l.north.ratio} 이상` : esc(l.north.reason || "정북 일조 적용 안 함")}</li>
<li>대지 안의 공지: 도로 쪽 ${l.setback.road}m · 인접 대지 쪽 ${l.setback.adjacent}m</li>
<li>조경: ${l.landscape.tiers ? l.landscape.tiers.map(t => `연면적 ${t.gfa}㎡ 이상 ${t.percent}%`).join(", ") : `${l.landscape.percent}%`} · 주차: 전용 ${l.parking.per}㎡당 1대(${esc(l.parking.regionClass)})</li>
<li>직통계단 1개소 한도: 층 거실 300㎡(공동주택·오피스텔)·400㎡(3층 이상 그 밖의 용도) 미만(시행령 제34조②)</li>
</ul>
${l.citations.map(c => `<p><b>${esc(c.label)}</b> ${c.verified ? '<span class="ok">원문 인용</span>' : '<span class="warn">원문 대조 필요</span>'}${c.quote ? `<blockquote>${esc(c.quote)}</blockquote>` : ""}</p>`).join("")}
${check && (check.fails.length || check.unclears.length) ? `<h2>검토 결과</h2>${check.fails.length ? `<p class="err">부적합: ${check.fails.map(esc).join(", ")}</p>` : ""}${check.unclears.length ? `<p class="warn">확인 필요: ${check.unclears.map(esc).join(", ")}</p>` : ""}` : ""}
${v.warnings.length ? `<h2>주의</h2><ul>${v.warnings.map(w => `<li>${esc(w)}</li>`).join("")}</ul>` : ""}
<p class="note">이 보고서는 매스·코어·세대 구획 수준의 기획설계 결과입니다. 세대 내부 평면, 구조, 설비, 인허가 협의 사항은 포함하지 않습니다.</p>
</body></html>`;
}
