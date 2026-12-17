// S2 실행 중(실시간) + S3 승인 시트
import { esc, $, $$, api, z, n0, sec, usd, hm, vchip, catChip, navigate, VERDICT, LEVEL_COLOR, CODE_KO, tidy } from './lib.js';
import { routeMap } from './map.js';

const STAGES = [
  ['plan', '계획', '도구 순서'], ['wx', '기상 수집', 'METAR · TAF'], ['apt', '공항 정보', '활주로 · 편차'], ['route', '경로 위험', 'AIRMET · PIREP'],
  ['calc', '계산', '측풍 · 밀도 고도'], ['sun', '일몰 · 연료', 'NOAA 계산'], ['check', '기준 비교', '코드 판정'], ['alt', '대안 찾기', '시각 · 대체 공항'],
  ['regs', '규정 근거', 'MCP faa-regs'], ['write', '브리핑 작성', 'Writer'], ['review', '검사', 'Checker · Reviewer'], ['human', '조종사 승인', '대기'],
];
const STAGE_OF = { get_weather: 'wx', get_airport: 'apt', get_route_hazards: 'route', compute_conditions: 'calc', compute_daylight_fuel: 'sun', check_minimums: 'check', find_window: 'alt', find_alternates: 'alt', search_regulations: 'regs' };
function stageOf(s) {
  if (STAGE_OF[s.name]) return STAGE_OF[s.name];
  if (s.actor === 'Planner') return 'plan';
  if (s.actor === 'Writer') return 'write';
  if (s.actor === 'Checker' || s.actor === 'Reviewer') return 'review';
  if (s.kind === 'human') return 'human';
  return null;
}
const ACTOR_KO = { Planner: 'Planner', Writer: 'Writer', Reviewer: 'Reviewer', Checker: 'Checker', orchestrator: '서버', 조종사: '조종사' };

export function runView(el, id) {
  let run = null, es = null, key = '';
  el.innerHTML = `<div class="empty">불러오는 중…</div>`;

  const render = () => {
    const k = `${run.state}:${run.phase}:${run.steps.length}`;
    if (k === key) return;
    key = k;
    const waiting = run.state === 'waiting_human' && run.phase === 'approval';
    el.innerHTML = `${runbar(run)}${waiting ? approvalHtml(run) : ''}${run.state === 'done' ? doneHtml(run) : ''}${run.phase === 'input' ? `<div class="err">${esc(run.question?.text)}</div>` : ''}
      <div class="run" style="${waiting ? 'margin-top:16px' : ''}">
        <aside class="card tl"><p class="h">진행 단계</p><ol>${timeline(run)}</ol></aside>
        <div>${stations(run)}${routeCard(run)}</div>
        <aside class="card trace">${costBar(run)}${run.steps.slice().reverse().map(traceCard).join('')}</aside>
      </div>`;
    if (waiting) bindApproval(el, run);
    bindAlt(el, run);
  };

  api(`/api/runs/${id}`).then((r) => {
    run = r;
    render();
    if (r.state === 'running') {
      es = new EventSource(`/api/runs/${id}/stream`);
      es.addEventListener('run', (e) => { run = JSON.parse(e.data).run; render(); if (run.state !== 'running') es.close(); });
      es.addEventListener('step', (e) => { const { step } = JSON.parse(e.data); if (!run.steps.some((s) => s.n === step.n)) { run.steps.push(step); render(); } });
      es.onerror = () => { /* 브라우저가 자동으로 다시 연결한다 */ };
    }
  }).catch((e) => { el.innerHTML = `<div class="err">${esc(e.message)}</div>`; });
  return () => es?.close();
}

function runbar(r) {
  const p = r.plan;
  const eta = new Date(p.etd + p.durationMin * 60e3).toISOString();
  const last = r.steps.at(-1);
  const done = new Set(r.steps.map(stageOf).filter(Boolean)).size;
  const live = r.state === 'running'
    ? `<span class="live"><i></i>실행 중 · ${done}/12 단계</span>`
    : r.state === 'waiting_human' ? `<span class="live" style="animation:none"><i style="animation:none"></i>${r.phase === 'input' ? '입력 확인 필요' : '조종사 승인 대기'}</span>`
    : r.state === 'done' ? vchip(r.approvals?.at(-1)?.decision, `확정 · ${VERDICT[r.approvals?.at(-1)?.decision]?.ko || ''}`)
    : `<span class="chip v-nogo">실패</span>`;
  const DOING = { get_weather: '기상 원문을 받고 있어요', get_airport: '활주로·편차를 확인하고 있어요', compute_conditions: '측풍·밀도 고도를 계산하고 있어요', get_route_hazards: '경로의 AIRMET·PIREP을 보고 있어요', compute_daylight_fuel: '일몰·연료를 계산하고 있어요', check_minimums: '기준과 비교하고 있어요', find_window: '다른 출발 시각을 찾고 있어요', find_alternates: '근처 대체 공항을 찾고 있어요', search_regulations: '규정 근거를 찾고 있어요', write: '브리핑 초안을 쓰고 있어요', check: '초안의 숫자를 원자료와 대조하고 있어요', review: '누락·과장을 검토하고 있어요', plan: '다음에 부를 도구를 고르고 있어요', decide: '확인을 마무리하고 있어요' };
  const now = r.state === 'running' && last ? `<div class="now">지금: <b>${esc(last.kind === "tool" ? "도구 " + last.name : ACTOR_KO[last.actor] || last.actor)}</b> ${esc(DOING[last.name] || last.why || "")}</div>` : '';
  return `<div class="runbar">
    <span class="route-t">${esc(p.dep)} → ${esc(p.arr)}</span>
    <span class="meta">${esc(p.aircraft)} · 출발 ${z(new Date(p.etd).toISOString())} · ETA ${z(eta)} · ${p.isStudent ? '학생 조종사' : '자가용 조종사'}</span>
    ${live}${r.stopReason ? `<span class="note" style="color:var(--cond)">${esc(r.stopReason)}</span>` : ''}
    ${now}</div>`;
}

function timeline(r) {
  const by = {};
  for (const s of r.steps) { const k = stageOf(s); if (k) (by[k] ||= []).push(s); }
  const lastStage = stageOf(r.steps.at(-1) || {});
  return STAGES.map(([k, name, sub], i) => {
    const ss = by[k] || [];
    const ms = ss.reduce((a, s) => a + (s.ms || 0), 0);
    let cls = ss.length ? 'done' : 'wait';
    if (r.state === 'running' && k === lastStage) cls = 'cur';
    if (ss.length && ss.every((s) => s.error)) cls = 'err';
    if (k === 'human' && r.state === 'waiting_human') cls = 'cur';
    if (k === 'human' && r.state === 'done') cls = 'done';
    let info = sub;
    const out = ss.at(-1)?.output;
    if (k === 'wx' && out?.stations) info = `METAR ${out.stations.filter((x) => x.metar).length} · TAF ${out.stations.filter((x) => x.taf).length}${out.missing?.length ? ` · 없음 ${out.missing.join(',')}` : ''}`;
    if (k === 'check' && out?.verdict) info = `${VERDICT[out.verdict].ko} · 항목 ${out.flagged.filter((f) => f.level !== 'GO').length}`;
    if (k === 'alt') info = ss.length ? ss.map((s) => (s.name === 'find_window' ? `시각 ${s.output?.windows?.length ?? 0}` : `공항 ${s.output?.alternates?.length ?? 0}`)).join(' · ') : r.phase === 'planning' ? sub : 'Planner가 필요 없다고 판단';
    if (k === 'regs' && ss.length) info = `${ss.length}회 검색`;
    if (k === 'review' && ss.length) info = ss.filter((s) => s.actor === 'Checker').map((s) => (s.badge === 'pass' ? '통과' : '되돌림')).join(' → ');
    if (k === 'route' && out?.advisories) info = `경보 ${out.advisories.filter((a) => a.intersects).length} · PIREP ${out.pireps.length}`;
    const dot = cls === 'done' ? '✓' : cls === 'cur' ? '●' : cls === 'err' ? '!' : i + 1;
    return `<li class="${cls}"><span class="dot">${dot}</span><div><b>${name}</b><span>${esc(info)}</span></div><em>${ms ? sec(ms) : ''}</em></li>`;
  }).join('');
}

function stations(r) {
  const f = r.facts;
  if (!f) {
    const wx = r.steps.find((s) => s.name === 'get_weather' && s.output)?.output;
    return `<div class="stations">${(wx?.stations || [{ icao: r.plan.dep }, { icao: r.plan.arr }]).map((s) => `<div class="card st"><div class="st-h"><span class="icao">${esc(s.icao)}</span><span class="age">${s.metarAgeMin != null ? `관측 ${s.metarAgeMin}분 전` : '수집 중'}</span></div>${s.metar ? `<div class="raw">${esc(s.metar)}</div>` : ''}${s.taf ? `<div class="raw">${esc(s.taf)}</div>` : ''}<div class="note">계산이 끝나면 활주로별 측풍이 보입니다.</div></div>`).join('')}</div>`;
  }
  return `<div class="stations">${f.airports.map((a) => {
    const fc = typeof a.forecast === 'object' && a.forecast ? a.forecast : null;
    const shown = fc || a.current;
    const tempo = (a.tempo || []).filter(Boolean);
    return `<div class="card st">
      <div class="st-h"><span class="icao">${esc(a.icao)}</span><span class="nm">${a.role === 'dep' ? '출발' : '도착'} · ${esc((a.name || '').split('/').pop().trim())}</span>${catChip(shown?.category)}<span class="age">${a.metarAgeMin != null ? `관측 ${a.metarAgeMin}분 전` : '관측 없음'}</span></div>
      ${a.metar ? `<div class="raw">${esc(a.metar)}</div>` : ''}
      <div class="note">${a.role === 'dep' ? '출발' : '도착 예정'} ${z(a.at)} 기준 · ${fc ? `TAF ${fc.change || '기본'} 구간` : typeof a.forecast === 'string' ? esc(a.forecast) : '현재 관측'}</div>
      <div class="nums">
        <div><span>바람(진방위)</span><b>${shown?.windDirTrue ?? 'VRB'}° ${shown?.windKt ?? '—'}${shown?.gustKt ? 'G' + shown.gustKt : ''}kt</b></div>
        <div><span>활주로 · 측풍</span><b>${esc(shown?.runway || '—')} · ${shown?.crossKt ?? '—'}kt</b></div>
        <div><span>밀도 고도</span><b style="${a.densityAltFt > 5000 ? 'color:var(--cond)' : ''}">${n0(a.densityAltFt)}ft</b></div>
      </div>
      ${shown?.formula ? `<div class="note mono" style="margin-top:6px">${esc(shown.formula)}</div>` : ''}
      ${tempo.map((t) => `<div class="note" style="margin-top:6px;color:var(--cond)">${esc(t.change)} ${z(t.when)}–${z(t.until)} · ${t.windKt ?? ''}${t.gustKt ? 'G' + t.gustKt : ''}kt → 측풍 <b class="mono">${t.crossKt}kt</b></div>`).join('')}
      ${a.taf ? `<details><summary class="note" style="cursor:pointer;margin-top:6px">TAF 원문</summary><div class="raw">${esc(a.taf)}</div></details>` : ''}
    </div>`;
  }).join('')}</div>`;
}

export function pointsOf(r) {
  if (r.facts?.points) return r.facts.points;
  const out = r.steps.find((s) => s.name === 'get_airport' && s.output?.airports)?.output;
  return Object.fromEntries((out?.airports || []).map((a) => [a.icao, { lat: a.lat, lon: a.lon }]));
}

function routeCard(r) {
  const f = r.facts;
  const p = r.plan;
  const map = routeMap({ dep: p.dep, arr: p.arr, points: pointsOf(r), corridorNm: f?.route?.corridorNm || 25, alternates: f?.alternates?.alternates || [], pireps: f?.route?.pireps || [], enroute: f?.route?.enroute || [] });
  const items = [];
  if (f?.route) {
    for (const a of f.route.advisories) items.push(['t-am', a.type, `${a.label} — 경로·시간과 겹침`]);
    if (!f.route.advisories.length) items.push(['t-ok', 'AIRMET', `경로와 겹치는 AIRMET·SIGMET 없음${f.route.nearbyAdvisories ? ` (근처 ${f.route.nearbyAdvisories}건은 안 겹침)` : ''}`]);
    for (const x of f.route.pireps) items.push([x.severity >= 2 ? 't-pi' : 't-ok', 'PIREP', `${x.summary} · 경로에서 ${x.distNm}nm · ${x.ageMin}분 전`]);
    if (!f.route.pireps.length) items.push(['t-ok', 'PIREP', '경로 근처 최근 보고 없음']);
    for (const e of f.route.enroute) items.push([e.category === 'VFR' ? 't-ok' : 't-pi', e.icao, `경로 위 관측 ${e.category}`]);
    if (f.route.unavailable?.length) items.push(['t-pi', '확인 못함', f.route.unavailable.join(', ')]);
  }
  if (f?.daylight) for (const d of f.daylight.items) items.push([d.level === 'GO' ? 't-sun' : 't-pi', d.code === 'FUEL' ? '연료' : '일몰', d.text]);
  return `<div class="card routecard"><div><p class="h" style="margin-bottom:8px">경로 · 폭 ${f?.route?.corridorNm || 25}NM${f?.route ? ` · ${f.route.distNm}NM` : ''}</p>${map}</div>
    <div><p class="h" style="margin-bottom:8px">경로 위험 · 일몰 · 연료</p>${items.length ? `<ul class="hz">${items.map(([c, t, x]) => `<li><span class="t ${c}">${esc(t)}</span><span>${esc(x)}</span></li>`).join('')}</ul>` : '<div class="empty">확인 중…</div>'}</div></div>`;
}

function costBar(r) {
  const groups = { Planner: ['#F5B544', 0], 'API 도구': ['#4EA3FF', 0], 코드: ['#3CCF7A', 0], MCP: ['#D65CFF', 0], 'Writer·Reviewer': ['#C98A2E', 0] };
  for (const s of r.steps) {
    const ms = s.ms || 0;
    if (s.actor === 'Planner') groups.Planner[1] += ms;
    else if (s.actor === 'Writer' || s.actor === 'Reviewer') groups['Writer·Reviewer'][1] += ms;
    else if (s.name === 'search_regulations') groups.MCP[1] += ms;
    else if (['get_weather', 'get_airport', 'get_route_hazards', 'find_alternates'].includes(s.name)) groups['API 도구'][1] += ms;
    else groups.코드[1] += ms;
  }
  const total = Object.values(groups).reduce((a, g) => a + g[1], 0) || 1;
  const c = r.counters;
  return `<p class="h">실행 기록 · ${sec(c.activeMs)} · ${n0(c.tokens)} 토큰 · ${usd(c.costUsd)}</p>
    <div class="costbar">${Object.values(groups).map(([col, ms]) => `<i style="flex:${ms / total};background:${col}"></i>`).join('')}</div>
    <div class="legend" style="margin-bottom:10px">${Object.entries(groups).map(([k, [col, ms]]) => `<span><i style="background:${col}"></i>${k} ${sec(ms)}</span>`).join('')}</div>`;
}

function brief(v, n = 220) {
  if (v == null) return '';
  const s = typeof v === 'string' ? v : JSON.stringify(v);
  return s.length > n ? s.slice(0, n) + '…' : s;
}
function traceCard(s) {
  const cls = s.error ? 'warn' : s.kind === 'llm' ? 'agent' : s.kind === 'tool' ? 'tool' : 'code';
  const BADGE = { pass: ['ok', '통과'], fail: ['', '되돌림'], cache: ['bl', '캐시'], backfill: ['am', '서버 보충'], limit: ['', '한도'], error: ['', '오류'], human: ['am', '사람'], override: ['', '권고보다 느슨'], lock: ['am', '교관 기준'], write: ['bl', '저장'], GO: ['ok', 'GO'], CONDITIONAL: ['am', '조건부'], NO_GO: ['', 'NO-GO'], missing: ['', '자료 없음'], partial: ['am', '일부만'] };
  const b = BADGE[s.badge];
  const kind = s.kind === 'llm' ? s.name : s.kind === 'tool' ? (['get_weather', 'get_airport', 'get_route_hazards'].includes(s.name) ? 'API' : s.name === 'search_regulations' ? 'MCP' : 'code') : s.kind;
  return `<div class="tc ${cls}">
    <div class="tc-h"><span class="who">${esc(ACTOR_KO[s.actor] || s.actor)}</span><span class="k">${esc(kind)}</span>${b ? `<span class="badge ${b[0]}">${b[1]}</span>` : ''}<span class="t">${sec(s.ms)}${s.tokens ? ` · ${n0(s.tokens)}tok` : ''}</span></div>
    ${s.why ? `<div class="why">${esc(s.why)}</div>` : ''}
    ${s.input && Object.keys(s.input).length ? `<div class="io">in  ${esc(brief(s.input, 140))}</div>` : ''}
    ${s.output ? `<div class="io">out ${esc(brief(s.output))}</div>` : ''}
    ${s.error ? `<div class="err-t">${esc(s.error)}</div>` : ''}
    ${s.output ? `<details><summary>원문 펼치기</summary><div class="io">${esc(JSON.stringify(s.output, null, 1))}</div></details>` : ''}
  </div>`;
}

// ── S3 승인 시트 ──
const HIGHER_BETTER = new Set(['ceiling', 'visibility', 'sunsetMargin', 'reserve']);
function limitRow(i) {
  const col = LEVEL_COLOR[i.level] || 'var(--mut)';
  const num = typeof i.value === 'number' && typeof i.limit === 'number';
  let meter = '<div></div>';
  if (num && i.limit > 0 && i.level !== 'GO') {
    const max = HIGHER_BETTER.has(i.field) ? i.limit * 2 : i.limit * 1.6;
    const fill = Math.max(2, Math.min(100, (i.value / max) * 100));
    meter = `<div class="meter"><div class="fill" style="width:${fill}%;background:${col}"></div><span class="lim-mark" style="left:${((i.limit / max) * 100).toFixed(0)}%" data-l="${i.limit}"></span></div>`;
  }
  return `<div class="lim${i.level === 'GO' ? ' note-row' : ''}"><div class="lab" style="color:${col}">${esc(i.icao || '')} ${esc(CODE_KO[i.code] || i.code)}<span>${esc(i.when || '')}</span></div>${meter}<div class="val" style="color:${col}">${esc(i.text)}</div></div>`;
}

const sameIcao = (a, b) => a && b && a.icao === b.icao;
function altCards(r) {
  const f = r.facts;
  const cards = [];
  const orig = f.window?.original?.maxCross;
  for (const w of (f.window?.windows || []).slice(0, 2)) {
    const shift = w.shiftMin < 0 ? `${hm(-w.shiftMin)} 앞당김` : `${hm(w.shiftMin)} 늦춤`;
    cards.push(`<div class="altc"><span class="k">출발 시각 바꾸기</span><b class="t">${z(w.etd)} 출발 (${shift})</b>
      <div class="chg">판정 <s>${VERDICT[f.window.original.verdict].ko}</s> → <i>${VERDICT[w.verdict].ko}</i></div>
      <div class="chg" style="color:var(--mut)">${sameIcao(orig, w.maxCross) && orig.value !== w.maxCross.value ? `${esc(w.maxCross.icao)} 측풍 <s>${orig.value}</s> → <i>${w.maxCross.value}kt</i> · ` : ''}${f.window.original.sunsetMarginMin != null && f.window.original.sunsetMarginMin < 60 && w.sunsetMarginMin != null ? `일몰 여유 <s>${hm(f.window.original.sunsetMarginMin)}</s> → <i>${hm(w.sunsetMarginMin)}</i>` : `ETA ${z(w.eta)}`}</div>
      <div class="by">find_window · 같은 판정 코드로 다시 계산</div>
      <button class="btn go" data-alt-etd="${esc(w.etd)}">이 시각으로 새로 준비</button></div>`);
  }
  for (const a of (f.alternates?.alternates || []).slice(0, 2)) {
    cards.push(`<div class="altc"><span class="k">대체 공항</span><b class="t">${esc(a.icao)} (${a.distNm}nm) · ${esc((a.name || '').split('/').pop().trim())}</b>
      <div class="chg">활주로 ${esc(a.runway || '—')} · 측풍 <i>${a.crossKt ?? '—'}kt</i> · 밀도 고도 ${n0(a.densityAltFt)}ft</div>
      <div class="by">find_alternates · 비행 ${a.durationMin}분 · 같은 판정 코드</div>
      <button class="btn go" data-alt-arr="${esc(a.icao)}" data-alt-dur="${a.durationMin}">이 공항으로 새로 준비</button></div>`);
  }
  const notes = [f.window?.note, f.alternates?.note].filter(Boolean);
  if (!cards.length && !notes.length) return '';
  return `<div class="card reasons" style="margin-top:12px"><p class="h">이렇게 하면 Go (대안)</p>${cards.length ? `<div class="alts">${cards.join('')}</div><p class="note" style="margin:8px 0 0">고른 대안은 새 실행으로 경로 위험까지 다시 확인합니다.</p>` : ''}${notes.map((n) => `<p class="note">${esc(n)}</p>`).join('')}</div>`;
}

function approvalHtml(r) {
  const f = r.facts, v = f.verdict, d = r.draft;
  const flagged = f.flagged.filter((i) => i.level !== 'GO');
  const notes = f.flagged.filter((i) => i.level === 'GO');
  return `<div class="approve">
    <div>
      <div class="card verdict"><div class="big ${VERDICT[v].cls}">${VERDICT[v].icon}</div><div><span class="note">코드 판정 · AI가 바꿀 수 없음</span><h2>${VERDICT[v].long}</h2><p>${tidy(d?.headline || '계산 결과 표만 보여 드립니다. ' + (r.stopReason || ''))}</p></div></div>
      ${flagged.length || notes.length ? `<div class="card limits" style="margin-top:12px"><p class="h">기준과 비교 (조건부·No-Go ${flagged.length} · 참고 ${notes.length})</p>${[...flagged, ...notes].map(limitRow).join('')}</div>` : `<div class="card limits" style="margin-top:12px"><p class="note">모든 항목이 개인 기준과 법정 최저 안입니다.</p></div>`}
      ${d ? `<div class="card reasons" style="margin-top:12px"><p class="h">에이전트 브리핑 초안 ${r.reviewWarnings ? '<span class="chip v-cond">검토 의견 있음</span>' : '<span class="chip v-go">숫자 검사 통과</span>'}</p>
        <p style="margin:0 0 10px">${tidy(d.summary)}</p>
        <ul>${(d.reasons || []).map((x) => `<li>${tidy(x)}</li>`).join('')}</ul>
        ${(d.citations || []).length ? `<p class="note">근거: ${(d.citations || []).map((c) => { const rg = f.regs.find((x) => x.id === c.id); return `<a class="cite" href="${esc(rg?.url || '#')}" target="_blank" rel="noopener">${esc(c.id.replace('CFR-', '§'))}</a>`; }).join(' ')}</p>` : ''}
        ${r.reviewWarnings ? `<div class="stop">검토 의견: ${r.reviewWarnings.map((w) => esc(w.text)).join(' · ')}</div>` : ''}</div>` : ''}
      ${altCards(r)}
    </div>
    <aside class="card decide">
      <h3>조종사 결정</h3><p class="note">권고는 참고입니다. 확정은 조종사가 합니다.</p>
      <label class="check"><input type="checkbox" class="must"> NOTAM · TFR을 직접 확인했습니다 (1800wxbrief.com)</label>
      <label class="check"><input type="checkbox" class="must"> 무게와 균형 · 이륙 거리를 POH로 확인했습니다</label>
      <div class="row">${['GO', 'CONDITIONAL', 'NO_GO'].map((x) => `<button class="btn ${VERDICT[x].btn}" data-dec="${x}">${VERDICT[x].ko} 확정<span class="note">${x === v ? '권고와 같음' : ['GO', 'CONDITIONAL', 'NO_GO'].indexOf(x) < ['GO', 'CONDITIONAL', 'NO_GO'].indexOf(v) ? '권고보다 느슨 · 사유 필수' : '권고보다 엄격'}</span></button>`).join('')}</div>
      <div class="reason-box" id="why" hidden><b style="font-size:13px">권고보다 느슨하게 확정하는 사유</b><textarea id="reason" placeholder="예: 교관과 통화해 활주로 03 사용으로 측풍 기준 안임을 확인"></textarea></div>
      <div id="aerr"></div>
      <button class="btn pri" id="confirm" style="width:100%;margin-top:10px" disabled>결정을 고르세요</button>
      <details style="margin-top:14px"><summary class="note" style="cursor:pointer">브리핑 수정 요청</summary>
        <div class="reason-box" style="border-color:var(--line2);background:transparent"><textarea id="revise" placeholder="예: 대안 시각을 맨 앞에 써 줘"></textarea><button class="btn" id="sendRevise" style="margin-top:8px">수정 요청 보내기</button></div></details>
    </aside>
  </div>`;
}

function bindApproval(el, r) {
  let pick = null;
  const order = ['GO', 'CONDITIONAL', 'NO_GO'];
  const update = () => {
    const ok = $$('.must', el).every((c) => c.checked);
    const loose = pick && order.indexOf(pick) < order.indexOf(r.facts.verdict);
    $('#why', el).hidden = !loose;
    const btn = $('#confirm', el);
    btn.disabled = !pick || !ok || (loose && $('#reason', el).value.trim().length < 5);
    btn.textContent = !pick ? '결정을 고르세요' : !ok ? '직접 확인 항목을 체크하세요' : `${VERDICT[pick].ko}로 확정하고 저장`;
  };
  $$('[data-dec]', el).forEach((b) => b.addEventListener('click', () => { pick = b.dataset.dec; $$('[data-dec]', el).forEach((x) => (x.style.outline = x === b ? '2px solid var(--tx)' : '')); update(); }));
  $$('.must', el).forEach((c) => c.addEventListener('change', update));
  $('#reason', el).addEventListener('input', update);
  $('#confirm', el).addEventListener('click', async () => {
    try {
      const res = await api(`/api/runs/${r.id}/approve`, { method: 'POST', body: { decision: pick, reason: $('#reason', el).value } });
      navigate(`/brief/${res.briefId}`);
    } catch (e) { $('#aerr', el).innerHTML = `<div class="err">${esc(e.message)}</div>`; }
  });
  $('#sendRevise', el).addEventListener('click', async () => {
    try {
      await api(`/api/runs/${r.id}/approve`, { method: 'POST', body: { decision: 'REVISE', comment: $('#revise', el).value } });
      window.dispatchEvent(new Event('route'));
    } catch (e) { $('#aerr', el).innerHTML = `<div class="err">${esc(e.message)}</div>`; }
  });
}

function bindAlt(el, r) {
  $$('[data-alt-etd],[data-alt-arr]', el).forEach((b) => b.addEventListener('click', async () => {
    b.disabled = true;
    const input = { ...r.input };
    if (b.dataset.altEtd) input.etd = b.dataset.altEtd;
    if (b.dataset.altArr) { input.arr = b.dataset.altArr; input.durationMin = Number(b.dataset.altDur); }
    try { const nr = await api('/api/runs', { method: 'POST', body: input }); navigate(`/run/${nr.id}`); }
    catch (e) { b.disabled = false; b.insertAdjacentHTML('afterend', `<div class="err">${esc(e.message)}</div>`); }
  }));
}

function doneHtml(r) {
  return `<div class="card pad" style="display:flex;gap:12px;align-items:center;flex-wrap:wrap">${vchip(r.approvals.at(-1).decision, `${VERDICT[r.approvals.at(-1).decision].ko} 확정`)}<span class="note">조종사가 확정했고 브리핑이 저장됐습니다.</span><div style="flex:1"></div><a class="btn pri" href="/brief/${esc(r.briefId)}" data-link style="text-decoration:none">브리핑 문서 보기 →</a></div>`;
}
