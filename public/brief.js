// S4 브리핑 문서 (DB에서 다시 읽은 저장본) + S9 교관 서명
import { esc, $, $$, api, z, dz, n0, sec, usd, vchip, VERDICT, markRaw, CODE_KO, tidy } from './lib.js';
import { routeMap } from './map.js';

const SIGN_KO = { pending: '교관 서명 대기', signed: '교관 서명 완료', rejected: '교관 반려', not_required: '서명 필요 없음' };

function docHtml(b, { forInstructor = false } = {}) {
  const f = b.facts, p = f.plan, d = b.draft;
  const dec = b.decision;
  const pill = (lvl) => (lvl === 'NO_GO' ? 'bad' : lvl === 'CONDITIONAL' ? 'warn' : 'ok');
  const airportLevel = (icao) => {
    const xs = f.flagged.filter((i) => i.icao === icao && !i.note);
    return xs.some((i) => i.level === 'NO_GO') ? 'NO_GO' : xs.some((i) => i.level === 'CONDITIONAL') ? 'CONDITIONAL' : 'GO';
  };
  const rows = f.airports.map((a, i) => {
    const s = (typeof a.forecast === 'object' && a.forecast) || a.current || {};
    const worst = [s, ...(a.tempo || [])].filter(Boolean).reduce((m, x) => (x.crossKt > (m?.crossKt ?? -1) ? x : m), null);
    const lvl = airportLevel(a.icao);
    return `<tr><td class="m">${esc(a.icao)} (${a.role === 'dep' ? '출발' : '도착'} ${z(a.at)})</td><td>${esc(s.category || '—')}</td>
      <td class="m">${s.windDirTrue ?? 'VRB'}° ${s.windKt ?? '—'}${s.gustKt ? 'G' + s.gustKt : ''}kt<span class="dsrc"></span></td><td class="m">${esc(s.runway || '—')}</td>
      <td class="m"><span class="srcpop"><span class="num" data-pop="${i}">${worst?.crossKt ?? '—'}kt</span><span class="dsrc"></span>
        <span class="pop" hidden><b style="font-family:var(--mono)">이 숫자가 나온 곳 · compute_conditions</b>
          <div class="rw">${markRaw(worst?.source === 'METAR' ? a.metar : a.taf, worst?.windToken)}</div>
          <div class="fx">${esc(worst?.formula || '')}</div>
          <div>${esc(worst?.change ? `${worst.change} ${z(worst.when)}–${z(worst.until)} 구간` : worst?.source === 'METAR' ? '현재 관측' : '예보 기본 구간')} · 바람과 활주로 모두 진방위</div>
          ${forInstructor ? '' : `<a class="go2" href="/run/${esc(b.runId)}" data-link>실행 기록에서 보기 →</a>`}</span></span></td>
      <td class="m">${n0(a.densityAltFt)}ft<span class="dsrc"></span></td><td><span class="pill ${pill(lvl)}">${lvl === 'GO' ? '기준 안' : VERDICT[lvl].ko}</span></td></tr>`;
  }).join('');
  const hz = [];
  if (f.route) {
    hz.push(['AIRMET·SIGMET', f.route.advisories.length ? f.route.advisories.map((a) => `${a.type} ${a.label} — 겹침`).join(', ') : '경로와 겹치는 것 없음']);
    hz.push(['PIREP', f.route.pireps.length ? f.route.pireps.map((x) => `${x.summary} (${x.distNm}nm, ${x.ageMin}분 전)`).join(', ') : '최근 보고 없음']);
    if (f.route.enroute.length) hz.push(['경로 위 관측', f.route.enroute.map((e) => `${e.icao} ${e.category}`).join(', ')]);
    if (f.route.unavailable?.length) hz.push(['확인 못함', f.route.unavailable.join(', ')]);
  }
  if (f.daylight) for (const x of f.daylight.items) hz.push([x.code === 'FUEL' ? '연료' : '일몰', x.text]);
  const flagged = f.flagged.filter((i) => i.level !== 'GO');
  return `<div class="doc">
    <div class="dh"><svg width="26" height="26" viewBox="0 0 32 32"><rect x="1" y="1" width="30" height="30" rx="8" fill="#111827"/><path d="M9.5 16.5l4.5 4.5 9-10" fill="none" stroke="#F5B544" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"/></svg><h2>비행 전 브리핑</h2><span class="stamp" style="${dec === 'GO' ? 'border-color:#15803D;color:#15803D' : dec === 'NO_GO' ? 'border-color:#B91C1C;color:#B91C1C' : ''}">${VERDICT[dec].ko} 확정</span></div>
    <div class="strip"><div><span>경로</span><b>${esc(p.dep)}→${esc(p.arr)}</b></div><div><span>출발</span><b>${z(p.etd)}</b></div><div><span>ETA</span><b>${z(p.eta)}</b></div><div><span>기종</span><b>${esc(p.aircraft)}</b></div><div><span>조종사</span><b>${p.student ? '학생' : '자가용'}</b></div></div>
    <p><b>요약.</b> ${tidy(d?.summary || '에이전트 초안 없이 계산 결과만 저장된 브리핑입니다.')}</p>
    ${flagged.length ? `<ul class="cl">${flagged.map((i) => `<li><b>${esc(i.icao || '')}</b> ${esc(i.text)}${i.when ? ` <span style="color:#6B7280">(${esc(i.when)})</span>` : ''}</li>`).join('')}</ul>` : ''}
    <h3>공항별 상태</h3><div class="tbl-wrap"><table><thead><tr><th>공항</th><th>범주</th><th>바람</th><th>활주로</th><th>측풍(최대)</th><th>밀도 고도</th><th>판정</th></tr></thead><tbody>${rows}</tbody></table></div>
    <h3>경로</h3><div style="display:grid;grid-template-columns:260px 1fr;gap:14px;align-items:start" class="docroute">
      ${routeMap({ dep: p.dep, arr: p.arr, points: f.points || {}, corridorNm: f.route?.corridorNm || 25, alternates: f.alternates?.alternates || [], pireps: f.route?.pireps || [], enroute: f.route?.enroute || [], light: true })}
      <table><tbody>${hz.map(([k, v]) => `<tr><td style="width:96px;color:#6B7280">${esc(k)}</td><td>${esc(v)}</td></tr>`).join('')}</tbody></table></div>
    ${d?.alternatives?.length ? `<h3>대안</h3><ul class="cl">${d.alternatives.map((a) => `<li>${tidy(a.text)}</li>`).join('')}</ul>` : ''}
    ${b.regs?.length ? `<h3>근거 규정</h3><table><tbody>${b.regs.slice(0, 6).map((r) => `<tr><td class="m" style="width:150px"><a href="${esc(r.url)}" target="_blank" rel="noopener">${esc(r.section.match(/§\s*[\d.]+/)?.[0] || r.id)}${esc(r.para || '')}</a></td><td>${esc(r.section.replace(/^§\s*[\d.]+\s*/, ''))}</td></tr>`).join('')}</tbody></table>` : ''}
    <h3>조종사가 직접 확인할 항목</h3><ul class="cl">${(d?.pilotChecks?.length ? d.pilotChecks : f.notChecked).map((x) => `<li>☐ ${tidy(x)}</li>`).join('')}<li>☐ 교관 로그북 솔로 승인 조건 재확인</li></ul>
    <h3>결정 기록</h3><table><tbody>
      <tr><td style="width:120px">코드 판정</td><td>${VERDICT[b.verdict].long}</td></tr>
      <tr><td>조종사 결정</td><td>${VERDICT[dec].ko} 확정${b.reason ? ` — "${esc(b.reason)}"` : ''}</td></tr>
      <tr><td>실행</td><td class="m">${esc(b.runId)} · 도구 ${b.counters.tools} · LLM ${b.counters.llm} · ${sec(b.counters.activeMs)} · ${usd(b.counters.costUsd)}</td></tr>
    </tbody></table>
    ${b.reviewWarnings ? `<div class="warnbox">검토 의견: ${b.reviewWarnings.map((w) => esc(w.text)).join(' · ')}</div>` : ''}
    <div class="sign"><div>조종사 확정 · ${dz(b.createdAt)}</div><div>교관 서명 · <b style="color:${b.sign.status === 'signed' ? '#15803D' : b.sign.status === 'rejected' ? '#B91C1C' : '#B7791F'}">${SIGN_KO[b.sign.status]}</b>${b.sign.by ? ` · ${esc(b.sign.by)} · ${dz(b.sign.at)}` : ''}${b.sign.memo ? `<br>메모: ${esc(b.sign.memo)}` : ''}</div></div>
    <p style="font-size:11px;color:#6B7280;margin-top:18px">학습용 자료입니다. 최종 판단과 책임은 조종사(PIC)에게 있습니다. 출처 aviationweather.gov · eCFR. 측풍 숫자를 누르면 원문과 계산식이 보입니다.</p>
  </div>`;
}

function bindPops(el) {
  $$('.num[data-pop]', el).forEach((n) => n.addEventListener('click', (e) => {
    e.stopPropagation();
    const pop = n.parentElement.querySelector('.pop');
    const open = pop.hidden;
    $$('.pop', el).forEach((p) => (p.hidden = true));
    pop.hidden = !open;
  }));
  document.addEventListener('click', () => $$('.pop', el).forEach((p) => (p.hidden = true)), { once: true });
}

export async function briefView(el, id) {
  el.innerHTML = `<div class="empty">저장된 브리핑을 불러오는 중…</div>`;
  let b;
  try { b = await api(`/api/briefs/${id}`); } catch (e) { el.innerHTML = `<div class="err">${esc(e.message)}</div>`; return; }
  el.innerHTML = `<div class="docbar">${vchip(b.decision, `${VERDICT[b.decision].ko} 확정 · ${dz(b.createdAt)}`)}<span class="note">DB에서 다시 불러온 저장본 · <b style="color:var(--amber)">${SIGN_KO[b.sign.status]}</b></span><div class="sp"></div>
    <button class="btn" id="print">인쇄</button><a class="btn" href="/run/${esc(b.runId)}" data-link style="text-decoration:none">실행 기록 보기</a>
    ${b.sign.status === 'pending' ? '<button class="btn pri" id="share">교관에게 공유</button>' : ''}</div>${docHtml(b)}<div id="modal"></div>`;
  $('#print', el).addEventListener('click', () => window.print());
  bindPops(el);
  $('#share', el)?.addEventListener('click', () => {
    $('#modal', el).innerHTML = `<div class="modal" role="dialog" aria-modal="true"><div class="card">
      <h3 style="margin:0 0 6px">교관에게 공유 (미리보기)</h3>
      <p class="note">교관은 로그인 없이 링크에서 이 브리핑과 실행 기록 요약을 보고 서명하거나 반려합니다. 링크는 ${dz(b.sign.expiresAt)}에 만료됩니다(7일).</p>
      <div class="fld" style="margin:10px 0"><label for="to">받는 교관 (메모용, 선택)</label><input id="to" class="inp sm" placeholder="예: 김 교관"></div>
      <p class="note">메일 발송은 아직 연결하지 않아, 링크를 만들어 직접 보내 주세요.</p>
      <div style="display:flex;gap:8px;margin-top:12px"><button class="btn ghost" id="cancel">취소</button><div style="flex:1"></div><button class="btn pri" id="mk">링크 만들기</button></div>
      <div id="out"></div></div></div>`;
    $('#cancel', el).addEventListener('click', () => ($('#modal', el).innerHTML = ''));
    $('#mk', el).addEventListener('click', async () => {
      try {
        const r = await api(`/api/briefs/${id}/share`, { method: 'POST', body: { confirm: true, to: $('#to', el).value } });
        $('#out', el).innerHTML = `<div class="copy"><input class="inp sm mono" readonly value="${esc(r.link)}" id="lnk"><button class="btn" id="cp">복사</button></div>`;
        $('#cp', el).addEventListener('click', () => { navigator.clipboard?.writeText(r.link); $('#cp', el).textContent = '복사됨'; });
      } catch (e) { $('#out', el).innerHTML = `<div class="err">${esc(e.message)}</div>`; }
    });
  });
}

export async function signView(el, token) {
  el.innerHTML = `<div class="empty">불러오는 중…</div>`;
  let v;
  try { v = await api(`/api/sign/${token}`); } catch (e) { el.innerHTML = `<div class="err">${esc(e.message)}</div>`; return; }
  const b = v.brief, f = b.facts, p = f.plan;
  const mins = v.locked || p.profile;
  const flagged = f.flagged.filter((i) => i.level !== 'GO');
  const pending = b.sign.status === 'pending' && !v.expired;
  el.innerHTML = `<div class="sign9">
    <div>
      <div class="card pad">
        <span class="chip ${pending ? 'v-cond' : b.sign.status === 'signed' ? 'v-go' : 'v-nogo'}">${v.expired && b.sign.status === 'pending' ? '링크 만료' : pending ? `교관 서명 요청 · ${dz(b.sign.expiresAt)} 만료` : SIGN_KO[b.sign.status]}</span>
        <h2 style="margin:10px 0 4px;font-size:24px">학생 솔로 크로스컨트리 — ${esc(p.dep)} → ${esc(p.arr)}</h2>
        <p class="note">학생이 <b>${VERDICT[b.decision].ko}로 확정</b>한 브리핑입니다. 내용을 보고 서명하거나 반려해 주세요. 로그인은 필요 없습니다.</p>
        <div class="ministrip"><div><span>출발 → ETA</span><b>${z(p.etd)} → ${z(p.eta)}</b></div><div><span>코드 판정</span><b style="color:var(--${VERDICT[b.verdict].btn === 'nogo' ? 'nogo' : VERDICT[b.verdict].btn})">${VERDICT[b.verdict].ko}</b></div><div><span>학생 결정</span><b>${VERDICT[b.decision].ko}</b></div><div><span>기준보다 느슨한 결정</span><b>${b.reason ? '있음' : '없음'}</b></div></div>
        <dl class="kv">${b.reason ? `<dt>학생 사유</dt><dd>${esc(b.reason)}</dd>` : ''}<dt>초과·주의</dt><dd>${flagged.length ? flagged.map((i) => esc(`${i.icao || ''} ${i.text}`)).join('<br>') : '없음'}</dd>
          <dt>실행 기록</dt><dd class="mono">${esc(b.runId)} · 도구 ${b.counters.tools} · LLM ${b.counters.llm} · ${sec(b.counters.activeMs)}</dd></dl>
      </div>
      <div style="margin-top:16px">${docHtml(b, { forInstructor: true })}</div>
    </div>
    <aside class="card pad" style="position:sticky;top:16px">
      <h3 style="margin:0 0 4px">교관 서명</h3>
      ${pending ? `<p class="note">서명하면 브리핑 상태가 완료가 되고, 반려하면 학생이 메모를 보고 다시 준비합니다.</p>
      <p class="h" style="margin-top:12px">개인 최저 기준 <span class="lock">🔒 교관만 수정</span></p>
      <div class="mins" style="grid-template-columns:1fr 1fr">
        <label class="m"><span>운고 (ft)</span><input id="s-ceil" type="number" value="${mins.ceilingFt}"></label><label class="m"><span>시정 (SM)</span><input id="s-vis" type="number" value="${mins.visSm}"></label>
        <label class="m"><span>측풍 (kt)</span><input id="s-x" type="number" value="${mins.xwindKt}"></label><label class="m"><span>돌풍 차이 (kt)</span><input id="s-g" type="number" value="${mins.gustSpreadKt}"></label>
      </div>
      <p class="note" style="margin-top:-8px">바꾼 값은 다음 실행부터 적용되고 기록이 남습니다. 학생 화면에서는 더 엄하게만 바꿀 수 있습니다.</p>
      <div class="fld" style="margin:10px 0"><label for="memo">메모 (반려 시 필수)</label><textarea id="memo" class="inp" style="height:80px;padding:8px" placeholder="예: 도착 후 30분 안에 귀환, 6,500ft 이하 유지"></textarea></div>
      <div class="fld" style="margin:10px 0"><label for="nm">교관 이름 · 자격 번호</label><input id="nm" class="inp sm" placeholder="예: J. Smith · CFI 1234567"></div>
      <div id="serr"></div>
      <div class="row" style="display:grid;gap:8px"><button class="btn go" data-act="sign">서명 — 솔로 승인</button><button class="btn nogo" data-act="reject">반려</button></div>
      <p class="note" style="margin-top:10px">이 서명은 학습용 브리핑에만 적용됩니다. 실제 솔로 승인은 로그북 기재가 기준입니다(14 CFR 61.87 · 61.93).</p>`
      : `<p>${SIGN_KO[b.sign.status]}${b.sign.by ? ` · ${esc(b.sign.by)}` : ''}</p>${b.sign.memo ? `<p class="note">메모: ${esc(b.sign.memo)}</p>` : ''}${v.expired && b.sign.status === 'pending' ? '<p class="note">7일이 지나 링크가 만료됐습니다. 학생에게 다시 공유해 달라고 해 주세요.</p>' : ''}`}
    </aside></div>`;
  bindPops(el);
  $$('[data-act]', el).forEach((btn) => btn.addEventListener('click', async () => {
    const changed = { ceilingFt: +$('#s-ceil', el).value, visSm: +$('#s-vis', el).value, xwindKt: +$('#s-x', el).value, gustSpreadKt: +$('#s-g', el).value };
    const same = Object.keys(changed).every((k) => changed[k] === mins[k]);
    try {
      await api(`/api/sign/${token}`, { method: 'POST', body: { action: btn.dataset.act, memo: $('#memo', el).value, name: $('#nm', el).value, minimums: same ? null : changed } });
      signView(el, token);
    } catch (e) { $('#serr', el).innerHTML = `<div class="err">${esc(e.message)}</div>`; }
  }));
}
