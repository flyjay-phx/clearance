// Clearance 화면: 주소별로 화면을 그린다 (빌드 없음)
import { esc, $, $$, api, z, dz, n0, sec, usd, vchip, navigate, VERDICT } from './lib.js';
import { runView } from './run.js';
import { briefView, signView } from './brief.js';

const view = $('#view');
let cleanup = null;

function route() {
  if (cleanup) { cleanup(); cleanup = null; }
  const p = location.pathname;
  $$('#nav a').forEach((a) => a.classList.toggle('on', (a.dataset.nav === 'runs' && p.startsWith('/run')) || (a.dataset.nav === 'new' && p === '/')));
  let m;
  if ((m = p.match(/^\/run\/([\w-]+)$/))) cleanup = runView(view, m[1]);
  else if ((m = p.match(/^\/brief\/([\w-]+)$/))) briefView(view, m[1]);
  else if ((m = p.match(/^\/sign\/([\w-]+)$/))) signView(view, m[1]);
  else if (p === '/runs') runsView(view);
  else newFlightView(view);
  window.scrollTo(0, 0);
}
window.addEventListener('popstate', route);
window.addEventListener('route', route);
document.addEventListener('click', (e) => {
  const a = e.target.closest('a[data-link]');
  if (!a || e.metaKey || e.ctrlKey) return;
  e.preventDefault();
  navigate(a.getAttribute('href'));
});
setInterval(() => { const d = new Date(); $('#utc').textContent = `${d.toUTCString().slice(5, 16).toUpperCase()} · ${z(d.toISOString())}`; }, 1000);

// ── S1 새 비행 ──
const nextZ = (hoursAhead, atHourZ = null) => {
  const d = new Date();
  if (atHourZ != null) {
    d.setUTCHours(atHourZ[0], atHourZ[1], 0, 0);
    if (d.getTime() < Date.now() + 30 * 60e3) d.setUTCDate(d.getUTCDate() + 1);
  } else {
    d.setTime(Math.ceil((Date.now() + hoursAhead * 3600e3) / (15 * 60e3)) * 15 * 60e3);
  }
  return d.toISOString().slice(0, 16);
};
const EXAMPLES = [
  { t: 'KDVT → KPRC', s: '크로스컨트리 · 45분', v: { dep: 'KDVT', arr: 'KPRC', etd: () => nextZ(0, [17, 45]), dur: 45, fuel: 120 } },
  { t: 'KDVT → KSEZ', s: '산악 공항 · 50분', v: { dep: 'KDVT', arr: 'KSEZ', etd: () => nextZ(0, [18, 0]), dur: 50, fuel: 120 } },
  { t: '일몰 무렵 도착', s: '대안 찾기 시연', v: { dep: 'KDVT', arr: 'KPRC', etd: () => nextZ(0, [23, 45]), dur: 45, fuel: 120 } },
];

function newFlightView(el) {
  const prof = JSON.parse(localStorage.getItem('clr.profile') || 'null') || { ceilingFt: 3000, visSm: 5, xwindKt: 10, gustSpreadKt: 10 };
  const pilotId = localStorage.getItem('clr.pilot') || (() => { const id = 'p' + Math.random().toString(36).slice(2, 10); localStorage.setItem('clr.pilot', id); return id; })();
  el.innerHTML = `
  <div class="hero">
    <div>
      <span class="chip v-cond">학생 조종사용 · 학습 프로젝트</span>
      <h1>비행 전 확인은<br>에이전트가 <em>끝까지</em>,<br>결정은 조종사가.</h1>
      <p class="lead">출발·도착 공항과 시각만 넣으세요. 기상 · 활주로 측풍 · 경로 위험 · 일몰과 연료 · FAA 규정을 확인하고, Go / No-Go 브리핑을 만들어 승인을 기다립니다.</p>
      <div class="steps3">
        <div class="card"><span class="n">01 · 수집</span><b>기상과 활주로</b><span>METAR · TAF · AIRMET · PIREP을 공식 데이터에서</span></div>
        <div class="card"><span class="n">02 · 판단</span><b>코드가 계산</b><span>측풍 · 밀도 고도 · 일몰 · 기준 초과를 숫자로. AI는 판정을 못 바꿈</span></div>
        <div class="card"><span class="n">03 · 승인</span><b>당신이 결정</b><span>대안까지 보고 확정, 학생 솔로는 교관 서명까지</span></div>
      </div>
    </div>
    <form class="card form" id="f" novalidate>
      <p class="h">비행 계획</p>
      <div class="route">
        <div class="fld"><label for="dep">출발</label><input id="dep" class="inp big" maxlength="4" value="KDVT" autocomplete="off" required></div>
        <div class="arrow" aria-hidden="true"><svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M5 12h14M13 6l6 6-6 6"/></svg></div>
        <div class="fld"><label for="arr">도착</label><input id="arr" class="inp big" maxlength="4" value="KPRC" autocomplete="off" required></div>
      </div>
      <div class="grid2">
        <div class="fld"><label for="etd">출발 예정 (UTC)</label><input id="etd" type="datetime-local" class="inp mono" value="${nextZ(0, [17, 45])}"><div class="note" id="local" style="margin-top:4px"></div></div>
        <div class="fld"><label for="dur">예상 비행 시간 (분)</label><input id="dur" type="number" min="10" max="300" class="inp mono" value="45"></div>
        <div class="fld"><label for="ac">기종</label><select id="ac" class="inp"><option value="C172S">Cessna 172S</option><option value="C152">Cessna 152</option><option value="PA28">Piper PA-28</option><option value="DA40">Diamond DA40</option></select></div>
        <div class="fld"><label for="cert">조종사</label><select id="cert" class="inp"><option value="student">학생 조종사 (솔로 승인)</option><option value="private">자가용 조종사</option></select></div>
        <div class="fld"><label for="fuel">탑재 연료로 날 수 있는 시간 (분)</label><input id="fuel" type="number" min="0" max="600" class="inp mono" value="120"></div>
      </div>
      <div class="fld"><label>개인 최저 기준 <span class="note">— 교관과 정한 값. 교관이 잠근 값보다 느슨하게는 못 바꿉니다</span></label></div>
      <div class="mins">
        <label class="m"><span>운고 (ft)</span><input id="m-ceil" type="number" value="${prof.ceilingFt}"></label>
        <label class="m"><span>시정 (SM)</span><input id="m-vis" type="number" value="${prof.visSm}"></label>
        <label class="m"><span>측풍 (kt)</span><input id="m-x" type="number" value="${prof.xwindKt}"></label>
        <label class="m"><span>돌풍 차이 (kt)</span><input id="m-g" type="number" value="${prof.gustSpreadKt}"></label>
      </div>
      <div id="ferr"></div>
      <button class="btn pri" id="go" style="width:100%;height:48px;font-size:15px">브리핑 준비 시작 →</button>
      <div class="examples">${EXAMPLES.map((x, i) => `<button type="button" data-ex="${i}"><b>${esc(x.t)}</b><br>${esc(x.s)}</button>`).join('')}</div>
      <div class="disclaim">⚠️ <span>학습용 서비스입니다. 에이전트는 <b>권고</b>만 하며, 최종 판단과 책임은 조종사(PIC)와 교관에게 있습니다. NOTAM·TFR·무게와 균형은 직접 확인하세요.</span></div>
    </form>
  </div>`;
  const f = $('#f', el);
  const showLocal = () => {
    const v = $('#etd', f).value;
    if (!v) return;
    const d = new Date(v + 'Z');
    const az = new Date(d.getTime() - 7 * 3600e3);
    $('#local', f).textContent = `애리조나 현지 ${az.toISOString().slice(5, 16).replace('T', ' ')} MST (UTC−7)`;
  };
  $('#etd', f).addEventListener('input', showLocal);
  showLocal();
  $$('.examples button', f).forEach((b) => b.addEventListener('click', () => {
    const v = EXAMPLES[b.dataset.ex].v;
    $('#dep', f).value = v.dep; $('#arr', f).value = v.arr; $('#etd', f).value = v.etd(); $('#dur', f).value = v.dur; $('#fuel', f).value = v.fuel;
    showLocal();
  }));
  f.addEventListener('submit', async (e) => {
    e.preventDefault();
    const btn = $('#go', f);
    btn.disabled = true;
    btn.textContent = '시작하는 중…';
    $('#ferr', f).innerHTML = '';
    const profile = { ceilingFt: +$('#m-ceil', f).value, visSm: +$('#m-vis', f).value, xwindKt: +$('#m-x', f).value, gustSpreadKt: +$('#m-g', f).value };
    localStorage.setItem('clr.profile', JSON.stringify(profile));
    try {
      const run = await api('/api/runs', { method: 'POST', body: {
        dep: $('#dep', f).value, arr: $('#arr', f).value, etd: $('#etd', f).value + ':00Z', durationMin: +$('#dur', f).value,
        aircraft: $('#ac', f).value, certificate: $('#cert', f).value, fuelOnboardMin: $('#fuel', f).value === '' ? null : +$('#fuel', f).value, profile, pilotId,
      } });
      navigate(`/run/${run.id}`);
    } catch (err) {
      $('#ferr', f).innerHTML = `<div class="err">${esc(err.message)}</div>`;
      btn.disabled = false;
      btn.textContent = '브리핑 준비 시작 →';
    }
  });
}

// ── S6 실행 기록 ──
async function runsView(el) {
  el.innerHTML = `<div class="empty">불러오는 중…</div>`;
  let runs;
  try { runs = await api('/api/runs'); } catch (e) { el.innerHTML = `<div class="err">${esc(e.message)}</div>`; return; }
  const finished = runs.filter((r) => r.verdict);
  const avg = (f) => (finished.length ? finished.reduce((a, r) => a + f(r), 0) / finished.length : 0);
  const overrides = runs.filter((r) => r.decision && r.verdict && ['GO', 'CONDITIONAL', 'NO_GO'].indexOf(r.decision) < ['GO', 'CONDITIONAL', 'NO_GO'].indexOf(r.verdict)).length;
  const STATE = { running: '실행 중', waiting_human: '승인 대기', done: '확정', failed: '실패', stopped: '중단' };
  el.innerHTML = `
  <div class="kpis">
    <div class="card kpi"><span>실행</span><b>${runs.length}</b><small>최근 50건</small></div>
    <div class="card kpi"><span>평균 실행 시간</span><b>${(avg((r) => r.counters.activeMs) / 1000).toFixed(1)}s</b><small>승인 대기 제외</small></div>
    <div class="card kpi"><span>평균 비용</span><b>${usd(avg((r) => r.counters.costUsd))}</b><small>LLM 토큰 기준(추정 단가)</small></div>
    <div class="card kpi"><span>권고보다 느슨한 결정</span><b>${overrides}</b><small style="color:var(--mut)">사유가 기록에 남음</small></div>
  </div>
  <div class="card" style="padding:6px 6px 0">
    <div class="tbl-wrap"><table class="list">
      <thead><tr><th>시작</th><th>경로</th><th>출발</th><th>권고</th><th>결정</th><th>도구 · LLM</th><th>시간</th><th>비용</th><th>상태</th></tr></thead>
      <tbody>${runs.map((r) => `<tr>
        <td class="m">${dz(r.createdAt)}</td>
        <td class="m"><a href="/run/${esc(r.id)}" data-link>${esc(r.plan.dep)}→${esc(r.plan.arr)}</a></td>
        <td class="m">${dz(new Date(r.plan.etd).toISOString())}</td>
        <td>${vchip(r.verdict)}</td><td>${vchip(r.decision)}</td>
        <td class="m">${r.counters.tools} · ${r.counters.llm}</td>
        <td class="m">${sec(r.counters.activeMs)}</td><td class="m">${usd(r.counters.costUsd)}</td>
        <td>${esc(STATE[r.state] || r.state)}${r.stopReason ? `<div class="note">${esc(r.stopReason)}</div>` : ''}</td></tr>`).join('') || `<tr><td colspan="9" class="empty">아직 실행이 없습니다.</td></tr>`}</tbody>
    </table></div>
  </div>`;
}

route();
