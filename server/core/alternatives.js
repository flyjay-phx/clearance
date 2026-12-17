// A: 대안 찾기 (find_window · find_alternates의 본체). 순수 함수.
// 대안도 똑같은 코드(computeConditions → checkMinimums)로 다시 판정한다.
// "괜찮을 것 같다"는 말로 대안을 만들지 않는다.
import { computeConditions } from './conditions.js';
import { checkMinimums } from './minimums.js';
import { daylightFuel } from './daylight.js';
import { distNm } from './geo.js';

// 한 번의 비행을 판정 (dep·arr 자료가 이미 있을 때)
export function evaluateFlight({ dep, arr, etd, durationMin, profile, aircraft, now, route = null, fuelOnboardMin = null, isStudent = true }) {
  const eta = etd + durationMin * 60e3;
  const conditions = [
    computeConditions({ icao: dep.icao, role: 'dep', metar: dep.metar, taf: dep.taf, airport: dep.airport, at: etd, now, aircraft }),
    computeConditions({ icao: arr.icao, role: 'arr', metar: arr.metar, taf: arr.taf, airport: arr.airport, at: eta, now, aircraft }),
  ];
  const daylight = dep.airport?.lat != null && arr.airport?.lat != null
    ? daylightFuel({ etd, eta, dep: dep.airport, arr: arr.airport, isStudent, fuelOnboardMin })
    : null;
  const check = checkMinimums({ conditions, route, daylight, profile, now });
  return { etd, eta, conditions, daylight, check };
}

// 가장 나쁜 항목 한 줄 (대안 카드에 "바뀌는 숫자"로 보여 줌)
function worstItem(check) {
  const order = { NO_GO: 2, CONDITIONAL: 1, GO: 0 };
  const xs = check.items.filter((i) => i.field === 'crosswind');
  const top = [...check.items].sort((a, b) => order[b.level] - order[a.level])[0];
  const maxX = xs.length ? xs.reduce((m, i) => (i.value > m.value ? i : m)) : null;
  return { top: top?.level !== 'GO' ? top?.text : null, maxCross: maxX ? { icao: maxX.icao, value: maxX.value, runway: maxX.text.match(/활주로 (\w+)/)?.[1] || null } : null };
}

/**
 * find_window: 지금 계획의 출발 시각 앞뒤 hours 시간을 stepMin 간격으로 다시 판정
 * 지난 시각은 빼고, 현재 관측은 1시간 안 출발에만 쓴다(그 뒤는 예보만).
 */
export function findWindow({ dep, arr, etd, durationMin, profile, aircraft, now, hours = 6, stepMin = 30, route = null, fuelOnboardMin = null, isStudent = true, max = 3 }) {
  const original = evaluateFlight({ dep, arr, etd, durationMin, profile, aircraft, now, route, fuelOnboardMin, isStudent });
  const candidates = [];
  // 원래 출발 시각을 기준으로 ±stepMin씩 (사람이 읽기 쉬운 "2시간 앞당김" 같은 값이 나오도록)
  const steps = Math.floor((hours * 60) / stepMin);
  for (let k = -steps; k <= steps; k++) {
    if (k === 0) continue;
    const t = etd + k * stepMin * 60e3;
    if (t < now + 15 * 60e3) continue; // 지났거나 너무 임박한 시각은 후보 아님
    // 경로 위험은 시간에 따라 달라지므로, 원래 계획 시간대의 경로 결과는 재사용하지 않는다
    const ev = evaluateFlight({ dep, arr, etd: t, durationMin, profile, aircraft, now, route: null, fuelOnboardMin, isStudent });
    candidates.push({ etd: new Date(t).toISOString(), eta: new Date(ev.eta).toISOString(), verdict: ev.check.verdict, shiftMin: Math.round((t - etd) / 60e3), sunsetMarginMin: ev.daylight?.sunsetMarginMin ?? null, ...worstItem(ev.check) });
  }
  const windows = candidates.filter((c) => c.verdict === 'GO').sort((a, b) => Math.abs(a.shiftMin) - Math.abs(b.shiftMin)).slice(0, max);
  return {
    original: { verdict: original.check.verdict, sunsetMarginMin: original.daylight?.sunsetMarginMin ?? null, ...worstItem(original.check) },
    windows,
    checked: candidates.length,
    note: windows.length ? null : `앞뒤 ${hours}시간 안에 Go가 되는 출발 시각 없음`,
    routeRecheckNeeded: windows.length > 0, // 고른 시각으로 경로 위험은 다시 확인해야 함
  };
}

/**
 * find_alternates: 도착 공항 대신 쓸 수 있는 근처 공항.
 * candidates: [{ icao, metar, taf, airport }] (반경 안에서 서버가 받아 온 자료)
 */
export function findAlternates({ dep, arr, candidates = [], etd, durationMin, profile, aircraft, now, radiusNm = 50, fuelOnboardMin = null, isStudent = true, max = 3 }) {
  const results = [];
  for (const c of candidates) {
    if (c.icao === arr.icao || c.icao === dep.icao || !c.airport?.lat) continue;
    const d = distNm(arr.airport, c.airport);
    if (d > radiusNm) continue;
    if (!c.taf && !c.metar) continue;
    // 비행 시간은 출발지에서 거리 비율로 다시 어림 (원래 경로 거리 대비)
    const base = distNm(dep.airport, arr.airport) || 1;
    const dur = Math.max(15, Math.round((durationMin * distNm(dep.airport, c.airport)) / base));
    const ev = evaluateFlight({ dep, arr: c, etd, durationMin: dur, profile, aircraft, now, route: null, fuelOnboardMin, isStudent });
    const arrCond = ev.conditions[1];
    const snap = arrCond.taf?.base || arrCond.current;
    results.push({
      icao: c.icao, name: (c.airport.name || '').trim(), distNm: Math.round(d), durationMin: dur,
      verdict: ev.check.verdict, runway: snap?.runway?.id || null, crossKt: snap?.worstCrossKt ?? null,
      densityAltFt: arrCond.densityAltFt ?? null, longestRunwayFt: Math.max(0, ...(c.airport.runways || []).map((r) => Number(String(r.dimension).split('x')[0]) || 0)) || null,
      hasTaf: !!c.taf, ...worstItem(ev.check),
    });
  }
  const order = { GO: 0, CONDITIONAL: 1, NO_GO: 2 };
  results.sort((a, b) => order[a.verdict] - order[b.verdict] || a.distNm - b.distNm);
  const alternates = results.filter((r) => r.verdict === 'GO').slice(0, max);
  return { alternates, checked: results.length, rejected: results.filter((r) => r.verdict !== 'GO').slice(0, 5), note: alternates.length ? null : `반경 ${radiusNm}nm 안에 Go인 대체 공항 없음`, routeRecheckNeeded: alternates.length > 0 };
}
