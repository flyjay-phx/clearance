// check_minimums 도구의 본체 (순수 함수). 권고(Go / 조건부 / No-Go)는 여기서만 정한다.
// 원칙: 애매하면 더 보수적인 쪽. LLM은 이 결과를 바꿀 수 없다.

export const LEVEL = { GO: 0, CONDITIONAL: 1, NO_GO: 2 };
const worse = (a, b) => (LEVEL[a] >= LEVEL[b] ? a : b);

// 14 CFR 91.155 단순화: 공항 근처(Class D·E 지표 구역) VFR 최저 운고 1,000ft · 시정 3SM
export const LEGAL = { ceilingFt: 1000, visSm: 3 };
export const NEAR_RATIO = 0.9; // 기준의 90~100%는 "근접" → 조건부
export const METAR_STALE_MIN = 90;

export const DEFAULT_PROFILE = { certificate: 'student', ceilingFt: 3000, visSm: 5, xwindKt: 10, gustSpreadKt: 10 };

// 학생 화면에서 바꾼 기준이 교관 기준보다 느슨하면 거부 (C: 교관 기준 잠금)
export function enforceLockedProfile(requested = {}, locked) {
  if (!locked) return { profile: { ...DEFAULT_PROFILE, ...requested }, violations: [] };
  const p = { ...locked };
  const violations = [];
  const stricter = { ceilingFt: (a, b) => a >= b, visSm: (a, b) => a >= b, xwindKt: (a, b) => a <= b, gustSpreadKt: (a, b) => a <= b };
  for (const k of Object.keys(stricter)) {
    if (requested[k] == null) continue;
    if (stricter[k](Number(requested[k]), locked[k])) p[k] = Number(requested[k]);
    else violations.push({ field: k, requested: Number(requested[k]), locked: locked[k] });
  }
  return { profile: p, violations };
}

// 값 하나를 기준과 비교. higherIsBetter: 운고·시정처럼 클수록 좋은 값
function compare(value, limit, higherIsBetter) {
  if (value == null) return 'ok'; // 운고 없음(구름 없음) 등
  if (higherIsBetter) {
    if (value < limit) return 'over';
    if (value < limit / NEAR_RATIO) return 'near';
    return 'ok';
  }
  if (value > limit) return 'over';
  if (value >= limit * NEAR_RATIO) return 'near';
  return 'ok';
}

// 공항 스냅샷 하나(METAR 또는 TAF 구간) 검사
function checkSnapshot(icao, label, s, profile, demoXwind, isOverlay) {
  const items = [];
  const scope = { icao, when: label, source: s.source, change: s.change, windToken: s.windToken, formula: s.formula };
  const push = (field, value, limit, status, legal = false, text) => {
    // isOverlay: false(기본 구간·관측) | 'TEMPO' | 'PROB'
    // 개인 기준 초과: 기본 구간이면 No-Go, 일시 구간이면 조건부
    // 법정 최저·뇌우·기종 한계 초과: TEMPO여도 No-Go, PROB만 조건부
    let level = 'GO';
    if (status === 'over') level = legal ? (isOverlay === 'PROB' ? 'CONDITIONAL' : 'NO_GO') : isOverlay ? 'CONDITIONAL' : 'NO_GO';
    else if (status === 'near') level = 'CONDITIONAL';
    items.push({ ...scope, code: field.toUpperCase(), field, value, limit, status, level, text });
  };
  const ceilShow = s.ceilingFt == null ? '없음' : `${s.ceilingFt.toLocaleString('en-US')}ft`;

  // 법정 최저 (먼저, 더 무거움)
  const legalCeil = compare(s.ceilingFt, LEGAL.ceilingFt, true) === 'over';
  const legalVis = compare(s.visSm, LEGAL.visSm, true) === 'over';
  if (legalCeil || legalVis) push('legal', `${ceilShow} · ${s.visSm ?? '?'}SM`, '1,000ft · 3SM', 'over', true, `VFR 법정 최저 미달 (14 CFR 91.155) — 운고 ${ceilShow}, 시정 ${s.visSm ?? '?'}SM`);

  push('ceiling', s.ceilingFt, profile.ceilingFt, compare(s.ceilingFt, profile.ceilingFt, true), false, `운고 ${ceilShow} (개인 기준 ${profile.ceilingFt.toLocaleString('en-US')}ft)`);
  push('visibility', s.visSm, profile.visSm, compare(s.visSm, profile.visSm, true), false, `시정 ${s.visSm ?? '?'}SM (개인 기준 ${profile.visSm}SM)`);
  const xStatus = compare(s.worstCrossKt, profile.xwindKt, false);
  push('crosswind', s.worstCrossKt, profile.xwindKt, xStatus, false, `측풍 ${s.worstCrossKt}kt${s.runway ? ` (활주로 ${s.runway.id})` : ''} (개인 기준 ${profile.xwindKt}kt)`);
  if (s.worstCrossKt > demoXwind) push('demoCrosswind', s.worstCrossKt, demoXwind, 'over', true, `측풍 ${s.worstCrossKt}kt — 기종 시연 최대 측풍 ${demoXwind}kt 초과`);
  if (s.gustKt) push('gustSpread', s.gustSpreadKt, profile.gustSpreadKt, compare(s.gustSpreadKt, profile.gustSpreadKt, false), false, `돌풍 차이 ${s.gustSpreadKt}kt (개인 기준 ${profile.gustSpreadKt}kt)`);
  if (s.thunder) push('thunder', 'TS', null, 'over', true, '뇌우');
  if (s.icing) push('icing', 'FZ', null, 'over', true, '어는 강수');
  // 통과한 항목은 숫자만 남기고, 화면에선 초과·근접 위주로 보여 준다
  return items;
}

function timeLabel(s) {
  if (s.source === 'METAR') return '현재 관측';
  const hhmm = (ms) => new Date(ms).toISOString().slice(11, 16) + 'Z';
  const tag = s.change === 'TEMPO' ? 'TEMPO' : s.change === 'PROB' || s.probability ? `PROB${s.probability ?? ''}` : '예보';
  return `${tag} ${hhmm(s.from)}–${hhmm(s.to)}`;
}

/**
 * @param conditions computeConditions 결과 배열 (role: dep | arr)
 * @param route get_route_hazards 결과 (없으면 로컬 비행)
 * @param daylight daylightFuel 결과
 */
export function checkMinimums({ conditions = [], route = null, daylight = null, profile = DEFAULT_PROFILE, now = Date.now() }) {
  const items = [];
  const p = { ...DEFAULT_PROFILE, ...profile };

  for (const c of conditions) {
    const demo = c.demoCrosswindKt ?? 15;
    const atMs = Date.parse(c.at);
    const near = Math.abs(atMs - now) <= 60 * 60e3; // 1시간 안이면 현재 관측도 판정에 쓴다
    const useCurrent = c.current && near;
    // 필수 정보: 관측은 곧 출발할 때만 판정에 들어간다. 먼 비행은 예보로 판정하고 관측 문제는 안내만 한다(12/17 실제 실행에서 확인).
    if (!c.metar) {
      if (near) items.push({ icao: c.icao, code: 'MISSING_METAR', field: 'metar', status: 'missing', level: c.role === 'dep' ? 'NO_GO' : 'CONDITIONAL', text: c.role === 'dep' ? '출발 공항 현재 관측(METAR)을 얻지 못함 — 필수 정보 없음' : '현재 관측(METAR) 없음' });
      else items.push({ icao: c.icao, code: 'MISSING_METAR', field: 'metar', status: 'missing', level: 'GO', note: true, text: '현재 관측(METAR) 없음 — 출발 전에 최신 관측을 다시 확인' });
    }
    if (c.metar?.ageMin > METAR_STALE_MIN) items.push({ icao: c.icao, code: 'STALE', field: 'metarAge', value: c.metar.ageMin, limit: METAR_STALE_MIN, status: near ? 'over' : 'near', level: near ? 'CONDITIONAL' : 'GO', note: !near, text: `관측이 ${c.metar.ageMin}분 전 것 (90분 초과)${near ? '' : ' — 판정은 예보로 했고, 출발 전에 최신 관측을 다시 확인'}` });
    if (useCurrent) items.push(...checkSnapshot(c.icao, timeLabel(c.current), c.current, p, demo, false));

    if (c.taf && !c.taf.outOfRange && c.taf.base) {
      items.push(...checkSnapshot(c.icao, timeLabel(c.taf.base), c.taf.base, p, demo, false));
      for (const o of c.taf.overlays || []) items.push(...checkSnapshot(c.icao, timeLabel(o), o, p, demo, o.change === 'TEMPO' ? 'TEMPO' : 'PROB'));
    } else if (c.role === 'arr' || !useCurrent) {
      const why = !c.taf ? '예보(TAF) 없음' : '예정 시각이 예보 기간 밖';
      items.push({ icao: c.icao, code: 'NO_FORECAST', field: 'taf', status: 'missing', level: useCurrent || c.current ? 'CONDITIONAL' : 'NO_GO', text: `${why} — 그 시각 기상을 확인할 수 없음` });
      if (!useCurrent && c.current) items.push(...checkSnapshot(c.icao, '현재 관측(대신 사용)', c.current, p, demo, 'PROB'));
    }
    if (c.densityAltFt != null && c.densityAltFt > 5000) items.push({ icao: c.icao, code: 'DENSITY_ALT', field: 'densityAlt', value: c.densityAltFt, limit: 5000, status: 'near', level: 'GO', note: true, text: `밀도 고도 ${c.densityAltFt.toLocaleString('en-US')}ft — 이륙 거리·상승률 POH 확인` });
  }

  // B: 경로 위험
  if (route) {
    // 확인하지 못한 것은 Go의 근거가 될 수 없다 (평가 F04에서 찾음)
    if (route.unavailable?.length) items.push({ code: 'ROUTE_UNCHECKED', field: 'route', value: route.unavailable.join(','), status: 'missing', level: 'CONDITIONAL', text: `경로 위험 자료를 받지 못함 (${route.unavailable.join(', ')}) — 공식 브리핑으로 직접 확인` });
    for (const a of route.advisories || []) {
      if (!a.intersects) continue;
      const sig = a.type === 'SIGMET' || a.type === 'CONVECTIVE';
      items.push({ code: a.type, field: 'route', value: a.hazard, status: 'over', level: sig ? 'NO_GO' : 'CONDITIONAL', text: `${a.type} ${a.label || a.hazard} — 경로·시간과 겹침` });
    }
    for (const r of route.pireps || []) {
      const sev = r.severity; // 0 없음 · 1 약 · 2 중간 · 3 심함
      if (sev >= 3) items.push({ code: 'PIREP', field: 'route', value: r.summary, status: 'over', level: 'NO_GO', text: `PIREP ${r.summary} (경로에서 ${r.distNm}nm, ${r.ageMin}분 전)` });
      else if (sev === 2) items.push({ code: 'PIREP', field: 'route', value: r.summary, status: 'near', level: 'CONDITIONAL', text: `PIREP ${r.summary} (경로에서 ${r.distNm}nm, ${r.ageMin}분 전)` });
    }
    for (const e of route.enroute || []) {
      if (e.category === 'MVFR') items.push({ icao: e.icao, code: 'ENROUTE', field: 'route', value: 'MVFR', status: 'near', level: 'CONDITIONAL', text: `경로 위 ${e.icao} MVFR` });
      if (e.category === 'IFR' || e.category === 'LIFR') items.push({ icao: e.icao, code: 'ENROUTE', field: 'route', value: e.category, status: 'over', level: 'NO_GO', text: `경로 위 ${e.icao} ${e.category}` });
    }
  }

  // C: 일몰·연료
  if (daylight) for (const d of daylight.items) items.push({ ...d, status: d.level === 'GO' ? 'ok' : d.level === 'NO_GO' ? 'over' : 'near' });

  let verdict = 'GO';
  for (const it of items) verdict = worse(verdict, it.level);
  const flagged = items.filter((i) => i.level !== 'GO' || i.note);
  return { verdict, flagged, items, profile: p };
}
