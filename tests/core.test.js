import { test } from 'node:test';
import assert from 'node:assert/strict';
import { T0, H, KDVT, KPRC, KSEZ, metar, taf, CLEAR } from './fixtures.js';
import { distNm, pointInPolygon, routeHitsPolygon } from '../server/core/geo.js';
import { sunTimes, daylightFuel } from '../server/core/daylight.js';
import { runwayEnds, tafAt, computeConditions, evalSnapshot } from '../server/core/conditions.js';
import { checkMinimums, enforceLockedProfile, DEFAULT_PROFILE } from '../server/core/minimums.js';
import { classifyAdvisories, classifyPireps, classifyEnroute } from '../server/core/route.js';
import { findWindow, findAlternates } from '../server/core/alternatives.js';

const near = (a, b, tol, msg) => assert.ok(Math.abs(a - b) <= tol, `${msg ?? ''} ${a} ≠ ${b} ±${tol}`);
const pt = (a) => ({ lat: a.lat, lon: a.lon });

// ── 지도 ──
test('거리: KDVT→KPRC 약 61nm', () => near(distNm(pt(KDVT), pt(KPRC)), 61, 2));
test('다각형 안/밖', () => {
  const sq = [{ lat: 0, lon: 0 }, { lat: 0, lon: 1 }, { lat: 1, lon: 1 }, { lat: 1, lon: 0 }];
  assert.equal(pointInPolygon({ lat: 0.5, lon: 0.5 }, sq), true);
  assert.equal(pointInPolygon({ lat: 1.5, lon: 0.5 }, sq), false);
});
test('경로가 영역을 지나면 겹침, 멀리 있으면 안 겹침', () => {
  const box = (lat, lon, d = 0.1) => [{ lat: lat - d, lon: lon - d }, { lat: lat - d, lon: lon + d }, { lat: lat + d, lon: lon + d }, { lat: lat + d, lon: lon - d }];
  const mid = { lat: (KDVT.lat + KPRC.lat) / 2, lon: (KDVT.lon + KPRC.lon) / 2 };
  assert.equal(routeHitsPolygon(pt(KDVT), pt(KPRC), box(mid.lat, mid.lon)), true);
  assert.equal(routeHitsPolygon(pt(KDVT), pt(KPRC), box(mid.lat, mid.lon + 2)), false);
});

// ── 일몰·연료 ──
test('일몰: 12/14 프레스콧 약 00:2xZ (NOAA 17:2x MST)', () => {
  const s = sunTimes(T0, KPRC.lat, KPRC.lon);
  const ss = new Date(s.sunset);
  assert.equal(ss.toISOString().slice(0, 10), '2026-12-15');
  near(ss.getUTCHours() * 60 + ss.getUTCMinutes(), 24, 6, '일몰 분');
  assert.ok(s.civilDusk > s.sunset);
});
test('학생: 일몰 뒤 착륙은 No-Go, 30분 안쪽은 조건부, 여유 있으면 Go', () => {
  const sunset = sunTimes(T0, KPRC.lat, KPRC.lon).sunset;
  const lvl = (eta) => daylightFuel({ etd: eta - 45 * 60e3, eta, dep: KDVT, arr: KPRC }).items.find((i) => i.code === 'DAYLIGHT').level;
  assert.equal(lvl(sunset + 10 * 60e3), 'NO_GO');
  assert.equal(lvl(sunset - 20 * 60e3), 'CONDITIONAL');
  assert.equal(lvl(sunset - 120 * 60e3), 'GO');
});
test('연료 예비: 2:00 탑재 − 45분 = 75분 Go, 1:10 탑재 = 25분 No-Go, 미입력은 조건부', () => {
  const f = (m) => daylightFuel({ etd: T0, eta: T0 + 45 * 60e3, dep: KDVT, arr: KPRC, fuelOnboardMin: m }).items.find((i) => i.code === 'FUEL');
  assert.equal(f(120).value, 75); assert.equal(f(120).level, 'GO');
  assert.equal(f(70).value, 25); assert.equal(f(70).level, 'NO_GO');
  assert.equal(f(80).level, 'CONDITIONAL'); // 35분: 최소 30 + 15 미만
  assert.equal(f(null).level, 'CONDITIONAL');
});

// ── 활주로·측풍 ──
test('활주로 끝 진방위는 alignment 사용 (03R=41°, 21L=221°)', () => {
  const e = Object.fromEntries(runwayEnds(KPRC).map((r) => [r.id, r.trueHdg]));
  assert.equal(e['03R'], 41); assert.equal(e['21L'], 221); assert.equal(e['30'], 317);
});
test('측풍: 정측풍 10kt = 10kt, 정풍이면 0', () => {
  const ap = { runways: [{ id: '36/18', dimension: '5000x100', alignment: 0 }] };
  assert.equal(evalSnapshot({ source: 'METAR', wdir: 90, wspd: 10, clouds: [] }, ap).worstCrossKt, 10);
  assert.equal(evalSnapshot({ source: 'METAR', wdir: 0, wspd: 10, clouds: [] }, ap).worstCrossKt, 0);
});
test('측풍: 돌풍 쪽으로 계산하고 공식 문자열을 남김', () => {
  const s = evalSnapshot({ source: 'TAF', wdir: 250, wspd: 18, wgst: 25, clouds: [] }, KPRC);
  assert.equal(s.runway.id.startsWith('21'), true);
  near(s.worstCrossKt, 25 * Math.sin((29 * Math.PI) / 180), 0.15);
  assert.match(s.formula, /^25 × sin\(250° − 221°\)/);
  assert.equal(s.windToken, '25018G25KT');
});
test('풍향 VRB는 바람 전체를 측풍으로 본다', () => {
  assert.equal(evalSnapshot({ source: 'METAR', wdir: 'VRB', wspd: 6, clouds: [] }, KPRC).worstCrossKt, 6);
});

// ── TAF 시각 선택 ──
test('TAF: FM 기본 구간 + 그 시각의 TEMPO만', () => {
  const t = taf('KPRC', [
    { from: T0 - H, to: T0 + 2 * H, wdir: 200, wspd: 5, visib: '6+', clouds: CLEAR },
    { from: T0 + 2 * H, to: T0 + 10 * H, change: 'FM', wdir: 240, wspd: 12, visib: '6+', clouds: CLEAR },
    { from: T0 + 3 * H, to: T0 + 5 * H, change: 'TEMPO', wdir: 250, wspd: 18, wgst: 25 },
  ]);
  const a = tafAt(t, T0 + H);
  assert.equal(a.base.wspd, 5); assert.equal(a.overlays.length, 0);
  const b = tafAt(t, T0 + 4 * H);
  assert.equal(b.base.wspd, 12); assert.equal(b.overlays.length, 1);
  assert.equal(tafAt(t, T0 + 30 * H).outOfRange, true);
});

// ── 판정 ──
const conds = (arrFcsts, { at = T0 + 3.5 * H, depMetar = {} } = {}) => [
  computeConditions({ icao: 'KDVT', role: 'dep', metar: metar('KDVT', depMetar), taf: null, airport: KDVT, at: T0 + 15 * 60e3, now: T0 }),
  computeConditions({ icao: 'KPRC', role: 'arr', metar: metar('KPRC'), taf: taf('KPRC', arrFcsts), airport: KPRC, at, now: T0 }),
];
const calm = { from: T0 - H, to: T0 + 24 * H, wdir: 210, wspd: 5, visib: '6+', clouds: CLEAR };

test('맑고 바람 약하면 Go', () => {
  assert.equal(checkMinimums({ conditions: conds([calm]), now: T0 }).verdict, 'GO');
});
test('TEMPO 돌풍이 개인 측풍 기준 초과 → 조건부 (PRD 대표 시나리오)', () => {
  const r = checkMinimums({ conditions: conds([calm, { from: T0 + 3 * H, to: T0 + 5 * H, change: 'TEMPO', wdir: 250, wspd: 18, wgst: 25 }]), now: T0 });
  assert.equal(r.verdict, 'CONDITIONAL');
  assert.ok(r.flagged.some((i) => i.field === 'crosswind' && i.when.startsWith('TEMPO')));
});
test('기본 구간이 개인 기준 초과 → No-Go', () => {
  const r = checkMinimums({ conditions: conds([{ ...calm, wdir: 270, wspd: 16 }]), now: T0 });
  assert.equal(r.verdict, 'NO_GO');
});
test('법정 최저 미달은 TEMPO여도 No-Go, PROB면 조건부', () => {
  const low = { visib: '2', clouds: [{ cover: 'OVC', base: 800 }] };
  const tempo = checkMinimums({ conditions: conds([calm, { from: T0 + 3 * H, to: T0 + 5 * H, change: 'TEMPO', ...low }]), now: T0 });
  assert.equal(tempo.verdict, 'NO_GO');
  const prob = checkMinimums({ conditions: conds([calm, { from: T0 + 3 * H, to: T0 + 5 * H, change: 'PROB', probability: 30, ...low }]), now: T0 });
  assert.equal(prob.verdict, 'CONDITIONAL');
});
test('뇌우: TEMPO TS는 No-Go', () => {
  const r = checkMinimums({ conditions: conds([calm, { from: T0 + 3 * H, to: T0 + 5 * H, change: 'TEMPO', wx: '-TSRA' }]), now: T0 });
  assert.equal(r.verdict, 'NO_GO');
});
test('기준의 90~100%는 근접 → 조건부 (운고 3,200ft, 기준 3,000ft)', () => {
  const r = checkMinimums({ conditions: conds([{ ...calm, clouds: [{ cover: 'BKN', base: 3200 }] }]), now: T0 });
  assert.equal(r.verdict, 'CONDITIONAL');
});
test('출발 METAR 없음 → No-Go (필수 정보 없음)', () => {
  const c = conds([calm]);
  c[0] = computeConditions({ icao: 'KDVT', role: 'dep', metar: null, taf: null, airport: KDVT, at: T0, now: T0 });
  assert.equal(checkMinimums({ conditions: c, now: T0 }).verdict, 'NO_GO');
});
test('도착 예정이 TAF 기간 밖 → 조건부, 확인 불가 문구', () => {
  const c = conds([calm], { at: T0 + 30 * H });
  const r = checkMinimums({ conditions: c, now: T0 });
  assert.notEqual(r.verdict, 'GO');
  assert.ok(r.flagged.some((i) => i.code === 'NO_FORECAST'));
});

// ── 교관 기준 잠금 (C) ──
test('학생이 교관 기준보다 느슨하게 바꾸면 거부, 엄하게는 허용', () => {
  const locked = { ...DEFAULT_PROFILE, xwindKt: 10, ceilingFt: 3000 };
  const r = enforceLockedProfile({ xwindKt: 12, ceilingFt: 3500 }, locked);
  assert.equal(r.profile.xwindKt, 10);
  assert.equal(r.profile.ceilingFt, 3500);
  assert.deepEqual(r.violations.map((v) => v.field), ['xwindKt']);
});

// ── 경로 위험 (B) ──
const mid = { lat: (KDVT.lat + KPRC.lat) / 2, lon: (KDVT.lon + KPRC.lon) / 2 };
const ring = (c, d = 0.2) => [{ lat: c.lat - d, lon: c.lon - d }, { lat: c.lat - d, lon: c.lon + d }, { lat: c.lat + d, lon: c.lon + d }, { lat: c.lat + d, lon: c.lon - d }, { lat: c.lat - d, lon: c.lon - d }];

test('AIRMET이 경로·시간과 겹치면 조건부, SIGMET이면 No-Go', () => {
  const etd = T0 + 3 * H, eta = etd + 45 * 60e3;
  const adv = classifyAdvisories({
    gairmets: [{ hazard: 'TURB-LO', geometryType: 'AREA', validTime: new Date(etd).toISOString(), coords: ring(mid) }],
    sigmets: [], from: pt(KDVT), to: pt(KPRC), etd, eta,
  });
  assert.equal(adv[0].intersects, true);
  const c = conds([calm]);
  assert.equal(checkMinimums({ conditions: c, route: { advisories: adv }, now: T0 }).verdict, 'CONDITIONAL');
  const sig = classifyAdvisories({
    gairmets: [], sigmets: [{ airSigmetType: 'SIGMET', hazard: 'TURB', seriesId: 'NOVEMBER 1', validTimeFrom: (etd - H) / 1000, validTimeTo: (eta + H) / 1000, coords: ring(mid) }],
    from: pt(KDVT), to: pt(KPRC), etd, eta,
  });
  assert.equal(checkMinimums({ conditions: c, route: { advisories: sig }, now: T0 }).verdict, 'NO_GO');
});
test('시간이 안 겹치거나 고고도 위험은 빼고, 다른 곳 영역은 겹침 아님', () => {
  const etd = T0 + 3 * H, eta = etd + 45 * 60e3;
  const adv = classifyAdvisories({
    gairmets: [
      { hazard: 'TURB-LO', geometryType: 'AREA', validTime: new Date(etd + 6 * H).toISOString(), coords: ring(mid) },
      { hazard: 'TURB-HI', geometryType: 'AREA', validTime: new Date(etd).toISOString(), coords: ring(mid) },
      { hazard: 'IFR', geometryType: 'AREA', validTime: new Date(etd).toISOString(), coords: ring({ lat: 40, lon: -100 }) },
    ],
    from: pt(KDVT), to: pt(KPRC), etd, eta,
  });
  assert.equal(adv.length, 1);
  assert.equal(adv[0].intersects, false);
});
test('PIREP: MOD는 조건부, SEV는 No-Go, 고고도·오래된 건 제외', () => {
  const base = { lat: mid.lat, lon: mid.lon + 0.1, obsTime: (T0 - 40 * 60e3) / 1000, fltLvl: 85, acType: 'C172' };
  const reps = classifyPireps({ pireps: [{ ...base, tbInt1: 'MOD' }, { ...base, fltLvl: 330, tbInt1: 'SEV' }, { ...base, obsTime: (T0 - 5 * H) / 1000, tbInt1: 'SEV' }], from: pt(KDVT), to: pt(KPRC), now: T0 });
  assert.equal(reps.length, 1);
  assert.equal(reps[0].severity, 2);
  assert.equal(reps[0].summary, 'MOD TURB 8,500ft');
  const c = conds([calm]);
  assert.equal(checkMinimums({ conditions: c, route: { pireps: reps }, now: T0 }).verdict, 'CONDITIONAL');
  const sev = classifyPireps({ pireps: [{ ...base, tbInt1: 'SEV' }], from: pt(KDVT), to: pt(KPRC), now: T0 });
  assert.equal(checkMinimums({ conditions: c, route: { pireps: sev }, now: T0 }).verdict, 'NO_GO');
});
test('경로 위 공항 IFR → No-Go, 경로 밖은 제외', () => {
  const m = (icao, lat, lon, base) => ({ icaoId: icao, lat, lon, visib: '10+', clouds: [{ cover: 'OVC', base }], rawOb: icao });
  const en = classifyEnroute({ metars: [m('KXAA', mid.lat, mid.lon, 700), m('KXBB', mid.lat, mid.lon + 1.5, 400)], from: pt(KDVT), to: pt(KPRC) });
  assert.deepEqual(en.map((e) => e.icao), ['KXAA']);
  assert.equal(checkMinimums({ conditions: conds([calm]), route: { enroute: en }, now: T0 }).verdict, 'NO_GO');
});

// ── 대안 찾기 (A) ──
const station = (ap, fcsts, m = {}) => ({ icao: ap.icaoId, airport: ap, metar: metar(ap.icaoId, m), taf: taf(ap.icaoId, fcsts) });

test('find_window: 늦은 시간 돌풍 → 앞당긴 시각을 Go로 찾음', () => {
  const dep = station(KDVT, [calm]);
  const arr = station(KPRC, [calm, { from: T0 + 3 * H, to: T0 + 8 * H, change: 'FM', wdir: 270, wspd: 18, wgst: 26, visib: '6+', clouds: CLEAR }]);
  const r = findWindow({ dep, arr, etd: T0 + 3 * H, durationMin: 45, profile: DEFAULT_PROFILE, now: T0, fuelOnboardMin: 180 });
  assert.equal(r.original.verdict, 'NO_GO');
  assert.ok(r.windows.length >= 1);
  assert.ok(r.windows.every((w) => w.verdict === 'GO' && Date.parse(w.eta) <= T0 + 3 * H));
  assert.ok(r.windows.every((w) => Date.parse(w.etd) >= T0 + 15 * 60e3), '지난 시각은 후보가 아님');
  assert.equal(r.routeRecheckNeeded, true);
});
test('find_window: 하루 종일 나쁘면 대안 없음이라고 말함', () => {
  const dep = station(KDVT, [calm]);
  const arr = station(KPRC, [{ ...calm, visib: '2', clouds: [{ cover: 'OVC', base: 600 }] }]);
  const r = findWindow({ dep, arr, etd: T0 + 3 * H, durationMin: 45, profile: DEFAULT_PROFILE, now: T0, fuelOnboardMin: 180 });
  assert.equal(r.windows.length, 0);
  assert.match(r.note, /없음/);
});
test('find_alternates: 50nm 안 Go 공항만, 같은 코드로 판정', () => {
  const dep = station(KDVT, [calm]);
  const arr = station(KPRC, [{ ...calm, wdir: 270, wspd: 20, wgst: 28 }]);
  const sedona = station(KSEZ, [{ ...calm, wdir: 30, wspd: 8 }]);
  const far = station({ ...KSEZ, icaoId: 'KFAR', lat: 36.5, lon: -112 }, [calm]);
  const bad = station({ ...KSEZ, icaoId: 'KBAD', lat: 34.7, lon: -112.0 }, [{ ...calm, visib: '1', clouds: [{ cover: 'OVC', base: 300 }] }]);
  const r = findAlternates({ dep, arr, candidates: [sedona, far, bad], etd: T0 + 30 * 60e3, durationMin: 45, profile: DEFAULT_PROFILE, now: T0, fuelOnboardMin: 180 });
  assert.deepEqual(r.alternates.map((a) => a.icao), ['KSEZ']);
  near(r.alternates[0].distNm, 33, 3);
  assert.equal(r.alternates[0].runway.startsWith('03'), true);
  assert.ok(r.rejected.some((x) => x.icao === 'KBAD'));
  assert.ok(!r.rejected.some((x) => x.icao === 'KFAR'), '반경 밖은 아예 안 봄');
});

test('일출 전 출발(06:45 MST)은 학생 솔로 No-Go', () => {
  const etd = Date.UTC(2026, 11, 14, 13, 45);
  const d = daylightFuel({ etd, eta: etd + 45 * 60e3, dep: KDVT, arr: KPRC });
  assert.equal(d.items.find((i) => i.code === 'DAYLIGHT').level, 'NO_GO');
  assert.equal(d.night, true);
});

// 시안(mockup.html) 대표 시나리오를 코드로 재현: 화면 숫자 = 코드 결과
test('시안 시나리오: 원래 계획 조건부(측풍 12.1kt) → 2시간 앞당기면 Go(3.3kt)', () => {
  const now = Date.UTC(2026, 11, 14, 21, 42);
  const z = (d, h, m = 0) => Date.UTC(2026, 11, d, h, m);
  const kprcTaf = {
    icaoId: 'KPRC', validTimeFrom: z(14, 21) / 1000, validTimeTo: z(16, 0) / 1000, rawTAF: 'TAF KPRC 142040Z 1421/1524 24010KT P6SM FEW080 TEMPO 1517/1521 25018G25KT',
    fcsts: [
      { timeFrom: z(14, 21) / 1000, timeTo: z(16, 0) / 1000, fcstChange: null, wdir: 240, wspd: 10, wgst: null, visib: '6+', clouds: [{ cover: 'FEW', base: 8000 }], wxString: null },
      { timeFrom: z(15, 17) / 1000, timeTo: z(15, 21) / 1000, fcstChange: 'TEMPO', wdir: 250, wspd: 18, wgst: 25, visib: null, clouds: [], wxString: null },
    ],
  };
  const kdvtTaf = { ...kprcTaf, icaoId: 'KDVT', rawTAF: 'TAF KDVT ...', fcsts: [{ ...kprcTaf.fcsts[0], wdir: 260, wspd: 8 }] };
  const dep = { icao: 'KDVT', airport: KDVT, metar: metar('KDVT', { at: z(14, 21, 24) }), taf: kdvtTaf };
  const arr = { icao: 'KPRC', airport: KPRC, metar: metar('KPRC', { at: z(14, 20, 56), wdir: 240, wspd: 12, wgst: 16 }), taf: kprcTaf };
  const r = findWindow({ dep, arr, etd: z(15, 17, 45), durationMin: 45, profile: DEFAULT_PROFILE, now, fuelOnboardMin: 120 });
  assert.equal(r.original.verdict, 'CONDITIONAL');
  assert.equal(r.original.maxCross.value, 12.1);
  assert.equal(r.original.maxCross.runway, '21L');
  const w = r.windows.find((x) => x.etd === new Date(z(15, 15, 45)).toISOString());
  assert.ok(w, '15:45Z 출발이 후보에 있어야 함');
  assert.equal(w.verdict, 'GO');
  assert.equal(w.maxCross.value, 3.3);
  // 일출(약 14:25Z) 전 출발은 후보가 되면 안 됨
  assert.ok(r.windows.every((x) => Date.parse(x.etd) >= z(15, 14, 25)));
});

test('Checker: 반올림으로 지어낸 숫자 통과 금지, 시각 속 숫자를 초과 항목으로 오인 금지', async () => {
  const { checkDraft } = await import('../server/checker.js');
  const facts = { metar: 'METAR KDVT 142124Z 26008KT', v: 12.1, w: 3.3 };
  const check = { verdict: 'CONDITIONAL', flagged: [{ level: 'CONDITIONAL', value: 12.1, text: '측풍 12.1kt' }] };
  const base = { recommendation: 'CONDITIONAL', headline: 'x', airports: [{ icao: 'KDVT', text: 'METAR KDVT 142124Z 26008KT' }], reasons: [] };
  const a = checkDraft({ ...base, summary: '측풍 7.5kt' }, { facts, check });
  assert.ok(a.problems.some((p) => p.text.includes('7.5kt')));
  assert.ok(a.problems.some((p) => p.type === 'missing'));
  const b = checkDraft({ ...base, summary: 'TEMPO 때 측풍 12.1kt, 앞당기면 3.3kt' }, { facts, check });
  assert.equal(b.ok, true, JSON.stringify(b.problems));
});

test('먼 비행은 오래된 관측·관측 없음을 안내만 하고 판정은 예보로', () => {
  const c = computeConditions({ icao: 'KDVT', role: 'dep', metar: metar('KDVT', { at: T0 - 4 * H }), taf: taf('KDVT', [calm]), airport: KDVT, at: T0 + 16 * H, now: T0 });
  const a = computeConditions({ icao: 'KPRC', role: 'arr', metar: null, taf: taf('KPRC', [calm]), airport: KPRC, at: T0 + 17 * H, now: T0 });
  const r = checkMinimums({ conditions: [c, a], now: T0 });
  assert.equal(r.verdict, 'GO');
  assert.ok(r.flagged.some((i) => i.code === 'STALE' && i.note));
  assert.ok(r.flagged.some((i) => i.code === 'MISSING_METAR' && i.note));
  // 곧 출발이면 오래된 관측은 조건부
  const soon = computeConditions({ icao: 'KDVT', role: 'dep', metar: metar('KDVT', { at: T0 - 4 * H }), taf: taf('KDVT', [calm]), airport: KDVT, at: T0 + 20 * 60e3, now: T0 });
  assert.equal(checkMinimums({ conditions: [soon], now: T0 }).verdict, 'CONDITIONAL');
});

test('Checker: 음수 값(일몰 −9분)은 "9분 후"로 써도 인정', async () => {
  const { checkDraft } = await import('../server/checker.js');
  const check = { verdict: 'NO_GO', flagged: [{ level: 'NO_GO', value: -9, text: '착륙 예정이 일몰 9분 후' }] };
  const r = checkDraft({ recommendation: 'NO_GO', headline: 'x', summary: '착륙이 일몰 9분 후라 No-Go', airports: [], reasons: [] }, { facts: { v: -9 }, check });
  assert.equal(r.ok, true, JSON.stringify(r.problems));
});
