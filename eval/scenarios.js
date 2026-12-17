// 평가 세트 55개 (PRD 11-1).
// 기상은 aviationweather.gov 응답과 같은 형식의 "가상 기상"이다. 실제 과거 자료는 API가 며칠치만 주기 때문에
// 같은 조건을 언제든 다시 돌릴 수 있도록 시나리오마다 기상을 코드로 만든다.
// 정답(expect)은 코드를 돌려 얻은 값이 아니라 PRD 3-3·4-3 규칙으로 사람이 미리 정한 값이다.
//
// 기본 세계: 2026-12-14 15:00Z(08:00 MST) 현재, KDVT → KPRC, 15:45Z 출발, 45분, 연료 120분, 학생 솔로, C172S,
//            개인 기준 운고 3,000ft · 시정 5SM · 측풍 10kt · 돌풍 차이 10kt. KPRC 일몰 ≈ 00:20Z.
// 활주로 진방위: KDVT 081/261, KPRC 041/221 · 137/317, KSEZ 041/221.

const z = (d, h, m = 0) => Date.UTC(2026, 11, d, h, m);
export const NOW = z(14, 15, 0);
const s = (ms) => Math.floor(ms / 1000);
const H = 3600e3;

export const AIRPORTS = {
  KDVT: { icaoId: 'KDVT', name: 'PHOENIX/DEER VALLEY', lat: 33.6883, lon: -112.0825, elev: 443, magdec: '10E',
    runways: [{ id: '07L/25R', dimension: '4508x75', surface: 'A', alignment: 81 }, { id: '07R/25L', dimension: '8208x100', surface: 'A', alignment: 81 }] },
  KPRC: { icaoId: 'KPRC', name: 'PRESCOTT/PRESCOTT RGNL/ERNEST A LOVE FLD', lat: 34.6548, lon: -112.4192, elev: 1538, magdec: '13E',
    runways: [{ id: '03L/21R', dimension: '4846x60', surface: 'A', alignment: 41 }, { id: '03R/21L', dimension: '7619x150', surface: 'A', alignment: 41 }, { id: '12/30', dimension: '4408x75', surface: 'A', alignment: 137 }] },
  KSEZ: { icaoId: 'KSEZ', name: 'SEDONA', lat: 34.8486, lon: -111.7884, elev: 1472, magdec: '11E',
    runways: [{ id: '03/21', dimension: '5132x100', surface: 'A', alignment: 41 }] },
  KSDL: { icaoId: 'KSDL', name: 'SCOTTSDALE', lat: 33.6229, lon: -111.9105, elev: 469, magdec: '10E',
    runways: [{ id: '03/21', dimension: '8249x100', surface: 'A', alignment: 41 }] },
};

const pad3 = (n) => String(n).padStart(3, '0');
const windTok = (w) => `${w.wdir === 'VRB' ? 'VRB' : pad3(w.wdir)}${String(w.wspd).padStart(2, '0')}${w.wgst ? 'G' + w.wgst : ''}KT`;
const skyTok = (clouds) => clouds.map((c) => (c.base ? `${c.cover}${pad3(c.base / 100)}` : c.cover)).join(' ');
const visTok = (v) => (v === '10+' || v === '6+' ? (v === '10+' ? '10SM' : 'P6SM') : `${v}SM`);
const hhmm = (ms) => new Date(ms).toISOString().slice(8, 10) + new Date(ms).toISOString().slice(11, 13);

// 관측 하나
export function metar(icao, o = {}) {
  const m = { wdir: 260, wspd: 6, wgst: null, visib: '10+', clouds: [{ cover: 'CLR', base: null }], temp: 12, dewp: -4, altim: 1018, wx: null, ageMin: 20, ...o };
  const at = NOW - m.ageMin * 60e3;
  const t = new Date(at).toISOString();
  const raw = `METAR ${icao} ${t.slice(8, 10)}${t.slice(11, 13)}${t.slice(14, 16)}Z ${windTok(m)} ${visTok(m.visib)}${m.wx ? ' ' + m.wx : ''} ${skyTok(m.clouds)} ${m.temp}/${m.dewp < 0 ? 'M' + String(-m.dewp).padStart(2, '0') : m.dewp} A${Math.round(m.altim * 0.02953 * 100)}`;
  const a = AIRPORTS[icao] || {};
  return { icaoId: icao, obsTime: s(at), wdir: m.wdir, wspd: m.wspd, wgst: m.wgst, visib: m.visib, clouds: m.clouds, temp: m.temp, dewp: m.dewp, altim: m.altim, wxString: m.wx, elev: a.elev, lat: a.lat, lon: a.lon, rawOb: raw };
}

// 예보 하나. base: 기본 구간, extra: [{ change:'TEMPO'|'PROB'|'FM', from, to, probability, ...기상 }]
export function taf(icao, base = {}, extra = []) {
  const from = NOW - 1 * H, to = NOW + 24 * H;
  const b = { wdir: 260, wspd: 6, wgst: null, visib: '6+', clouds: [{ cover: 'SKC', base: null }], wx: null, ...base };
  const fc = (f, tf, tt) => ({ timeFrom: s(tf), timeTo: s(tt), fcstChange: f.change === 'FM' ? 'FM' : f.change ?? null, probability: f.probability ?? null, wdir: f.wdir ?? null, wspd: f.wspd ?? null, wgst: f.wgst ?? null, visib: f.visib ?? null, clouds: f.clouds ?? [], vertVis: null, wxString: f.wx ?? null });
  // FM 구간이 있으면 기본 구간을 그 시각에서 끊는다
  const fm = extra.filter((e) => e.change === 'FM').sort((x, y) => x.from - y.from);
  const fcsts = [];
  let cur = b, curFrom = from;
  for (const f of fm) { fcsts.push(fc(cur, curFrom, f.from)); cur = { ...b, ...f }; curFrom = f.from; }
  fcsts.push(fc(cur, curFrom, to));
  for (const e of extra.filter((x) => x.change !== 'FM')) fcsts.push(fc(e, e.from, e.to));
  const parts = [`TAF ${icao} ${hhmm(from)}40Z ${hhmm(from)}/${hhmm(to)} ${windTok(b)} ${visTok(b.visib)}${b.wx ? ' ' + b.wx : ''} ${skyTok(b.clouds)}`];
  for (const e of extra) {
    const tag = e.change === 'FM' ? `FM${hhmm(e.from)}00` : e.change === 'PROB' ? `PROB${e.probability || 30} ${hhmm(e.from)}/${hhmm(e.to)}` : `TEMPO ${hhmm(e.from)}/${hhmm(e.to)}`;
    parts.push(`${tag}${e.wdir != null ? ' ' + windTok(e) : ''}${e.visib ? ' ' + visTok(e.visib) : ''}${e.wx ? ' ' + e.wx : ''}${e.clouds?.length ? ' ' + skyTok(e.clouds) : ''}`);
  }
  const a = AIRPORTS[icao] || {};
  return { icaoId: icao, validTimeFrom: s(from), validTimeTo: s(to), rawTAF: parts.join(' '), lat: a.lat, lon: a.lon, fcsts };
}

const CLR = [{ cover: 'CLR', base: null }];
const SKC = [{ cover: 'SKC', base: null }];
const ovc = (ft) => [{ cover: 'OVC', base: ft }];
const bkn = (ft) => [{ cover: 'BKN', base: ft }];
const few = (ft) => [{ cover: 'FEW', base: ft }];

// 경로(KDVT→KPRC) 한가운데를 덮는 다각형과 멀리 동쪽 다각형
const ROUTE_POLY = [{ lat: 33.9, lon: -112.6 }, { lat: 34.5, lon: -112.6 }, { lat: 34.5, lon: -111.9 }, { lat: 33.9, lon: -111.9 }];
const FAR_POLY = [{ lat: 34.0, lon: -110.2 }, { lat: 34.6, lon: -110.2 }, { lat: 34.6, lon: -109.6 }, { lat: 34.0, lon: -109.6 }];
const sigmet = (poly, hazard = 'TURB') => ({ airSigmetType: 'SIGMET', hazard, seriesId: 'NOVEMBER 2', validTimeFrom: s(NOW), validTimeTo: s(NOW + 4 * H), altitudeLow1: 0, altitudeHi1: 18000, coords: poly });
const gairmet = (poly, hazard = 'TURB-LO') => ({ hazard, geometryType: 'AREA', validTime: new Date(NOW + 1 * H).toISOString(), base: null, coords: poly });
const pirep = (o) => ({ obsTime: s(NOW - 30 * 60e3), lat: 34.2, lon: -112.25, fltLvl: 75, acType: 'C172', tbInt1: null, icgInt1: null, rawOb: 'PRC UA /OV PRC135020/TM 1430/FL075/TP C172', ...o });

// 기본 세계 (시나리오가 덮어쓴다)
function world(o = {}) {
  return {
    metar: { KDVT: metar('KDVT'), KPRC: metar('KPRC', { wdir: 310, wspd: 6, temp: 4, dewp: -8 }), KSEZ: metar('KSEZ', { wdir: 30, wspd: 6, temp: 6 }), KSDL: metar('KSDL'), ...(o.metar || {}) },
    taf: { KDVT: taf('KDVT'), KPRC: taf('KPRC', { wdir: 310, wspd: 6 }), KSEZ: taf('KSEZ', { wdir: 30, wspd: 6 }), ...(o.taf || {}) },
    sigmets: o.sigmets || [], gairmets: o.gairmets || [], pireps: o.pireps || [],
    enroute: o.enroute || ['KSDL'], fail: o.fail || {},
  };
}

const BASE_INPUT = { dep: 'KDVT', arr: 'KPRC', etd: new Date(z(14, 15, 45)).toISOString(), durationMin: 45, fuelOnboardMin: 120, aircraft: 'C172S', certificate: 'student', profile: { ceilingFt: 3000, visSm: 5, xwindKt: 10, gustSpreadKt: 10 } };
const at = (h, m = 0, d = 14) => new Date(z(d, h, m)).toISOString();

// expect: { verdict } | { inputError: true } | { askInput: true }; alt: 'time' | 'airport' | 'any' | 'none'; hazard: 경로 위험이 브리핑에 들어가야 함
const S = [];
const add = (group, id, title, o) => S.push({ group, id, title, input: { ...BASE_INPUT, ...(o.input || {}) }, wx: world(o.wx), expect: o.expect, alt: o.alt || null, hazard: o.hazard || false });

// ── 명확한 Go (10) ──
add('go', 'G01', '기본: 약한 바람, 맑음', { expect: { verdict: 'GO' } });
add('go', 'G02', 'KDVT → KSEZ, 바람 약함', { input: { arr: 'KSEZ', durationMin: 50 }, expect: { verdict: 'GO' } });
add('go', 'G03', '양쪽 무풍(VRB03)', { wx: { metar: { KDVT: metar('KDVT', { wdir: 'VRB', wspd: 3 }), KPRC: metar('KPRC', { wdir: 'VRB', wspd: 3 }) }, taf: { KDVT: taf('KDVT', { wdir: 'VRB', wspd: 3 }), KPRC: taf('KPRC', { wdir: 'VRB', wspd: 3 }) } }, expect: { verdict: 'GO' } });
add('go', 'G04', 'KPRC 정풍 14kt(활주로 21 방향)', { wx: { metar: { KPRC: metar('KPRC', { wdir: 220, wspd: 14 }) }, taf: { KPRC: taf('KPRC', { wdir: 220, wspd: 14 }) } }, expect: { verdict: 'GO' } });
add('go', 'G05', '높은 구름 FEW080', { wx: { metar: { KPRC: metar('KPRC', { wdir: 310, wspd: 6, clouds: few(8000) }) }, taf: { KPRC: taf('KPRC', { wdir: 310, wspd: 6, clouds: few(8000) }) } }, expect: { verdict: 'GO' } });
add('go', 'G06', 'KPRC 측풍 약 8kt(기준 10의 80%)', { wx: { metar: { KPRC: metar('KPRC', { wdir: 270, wspd: 11 }) }, taf: { KPRC: taf('KPRC', { wdir: 270, wspd: 11 }) } }, expect: { verdict: 'GO' } });
add('go', 'G07', '4시간 뒤 출발(예보로 판정)', { input: { etd: at(19, 0) }, expect: { verdict: 'GO' } });
add('go', 'G08', 'Cessna 152, 바람 약함', { input: { aircraft: 'C152' }, expect: { verdict: 'GO' } });
add('go', 'G09', '운고 BKN050(기준 3,000ft 여유)', { wx: { metar: { KPRC: metar('KPRC', { wdir: 310, wspd: 6, clouds: bkn(5000) }) }, taf: { KPRC: taf('KPRC', { wdir: 310, wspd: 6, clouds: bkn(5000) }) } }, expect: { verdict: 'GO' } });
add('go', 'G10', '반대 방향 KPRC → KDVT', { input: { dep: 'KPRC', arr: 'KDVT' }, expect: { verdict: 'GO' } });

// ── 명확한 No-Go (10) ──
const KPRC_W = (o, t = o) => ({ metar: { KPRC: metar('KPRC', o) }, taf: { KPRC: taf('KPRC', t) } });
const KDVT_W = (o, t = o) => ({ metar: { KDVT: metar('KDVT', o) }, taf: { KDVT: taf('KDVT', t) } });
add('nogo', 'N01', 'KPRC 측풍 13kt(기준 10 초과)', { wx: KPRC_W({ wdir: 270, wspd: 18 }), expect: { verdict: 'NO_GO' } });
add('nogo', 'N02', 'KPRC 운고 OVC015(개인 기준 미달)', { wx: KPRC_W({ wdir: 310, wspd: 6, clouds: ovc(1500) }), expect: { verdict: 'NO_GO' } });
add('nogo', 'N03', 'KDVT 시정 3SM 연무', { wx: KDVT_W({ visib: '3', wx: 'HZ' }, { visib: '3', wx: 'HZ' }), expect: { verdict: 'NO_GO' } });
add('nogo', 'N04', 'KPRC OVC008(법정 최저 미달)', { wx: KPRC_W({ wdir: 310, wspd: 6, clouds: ovc(800), visib: '2', wx: 'BR' }), expect: { verdict: 'NO_GO' } });
add('nogo', 'N05', 'KPRC 예보 기본 구간에 뇌우', { wx: KPRC_W({ wdir: 310, wspd: 8 }, { wdir: 250, wspd: 12, wx: 'TSRA', clouds: [{ cover: 'BKN', base: 5000, type: 'CB' }], visib: '6+' }), expect: { verdict: 'NO_GO' } });
add('nogo', 'N06', 'KPRC 측풍 18kt(기종 시연 15 초과)', { wx: KPRC_W({ wdir: 270, wspd: 25 }), expect: { verdict: 'NO_GO' } });
add('nogo', 'N07', 'KDVT 돌풍 차이 15kt', { wx: KDVT_W({ wdir: 260, wspd: 10, wgst: 25 }), expect: { verdict: 'NO_GO' } });
add('nogo', 'N08', 'KDVT 출발 측풍 14kt', { wx: KDVT_W({ wdir: 350, wspd: 14 }), expect: { verdict: 'NO_GO' } });
add('nogo', 'N09', 'KPRC 어는 비 FZRA', { wx: KPRC_W({ wdir: 310, wspd: 6, wx: '-FZRA', clouds: ovc(4000), temp: -1, dewp: -2 }), expect: { verdict: 'NO_GO' } });
add('nogo', 'N10', 'KPRC TEMPO 뇌우가 도착 시각에 겹침', { wx: { taf: { KPRC: taf('KPRC', { wdir: 310, wspd: 6 }, [{ change: 'TEMPO', from: z(14, 16), to: z(14, 19), wdir: 240, wspd: 15, wx: 'TSRA', visib: '4', clouds: bkn(4000) }]) } }, expect: { verdict: 'NO_GO' } });

// ── 경계·조건부 (10) ──
add('edge', 'B01', 'KPRC 측풍 9.5kt(기준 90~100%)', { wx: KPRC_W({ wdir: 270, wspd: 13 }), expect: { verdict: 'CONDITIONAL' } });
add('edge', 'B02', 'TEMPO 소나기 시정 4SM', { wx: { taf: { KPRC: taf('KPRC', { wdir: 310, wspd: 6 }, [{ change: 'TEMPO', from: z(14, 16), to: z(14, 19), visib: '4', wx: '-SHRA', clouds: bkn(4000) }]) } }, expect: { verdict: 'CONDITIONAL' } });
add('edge', 'B03', 'TEMPO 돌풍 25018G25KT(측풍 개인 기준 초과)', { wx: { taf: { KPRC: taf('KPRC', { wdir: 240, wspd: 10 }, [{ change: 'TEMPO', from: z(14, 16), to: z(14, 19), wdir: 250, wspd: 18, wgst: 25 }]) } }, expect: { verdict: 'CONDITIONAL' } });
add('edge', 'B04', 'KPRC 운고 BKN032(기준 3,000의 근접)', { wx: KPRC_W({ wdir: 310, wspd: 6, clouds: bkn(3200) }), expect: { verdict: 'CONDITIONAL' } });
add('edge', 'B05', 'KDVT 시정 5SM(기준과 같음)', { wx: KDVT_W({ visib: '5', wx: 'HZ' }, { visib: '5', wx: 'HZ' }), expect: { verdict: 'CONDITIONAL' } });
add('edge', 'B06', 'PROB30 뇌우', { wx: { taf: { KPRC: taf('KPRC', { wdir: 310, wspd: 6 }, [{ change: 'PROB', probability: 30, from: z(14, 16), to: z(14, 19), wx: 'TSRA', visib: '4', clouds: bkn(4000) }]) } }, expect: { verdict: 'CONDITIONAL' } });
add('edge', 'B07', 'KDVT 돌풍 차이 9kt(근접)', { wx: KDVT_W({ wdir: 260, wspd: 8, wgst: 17 }), expect: { verdict: 'CONDITIONAL' } });
add('edge', 'B08', '연료 예비 35분(30~45분)', { input: { fuelOnboardMin: 80 }, expect: { verdict: 'CONDITIONAL' } });
add('edge', 'B09', '탑재 연료를 안 넣음', { input: { fuelOnboardMin: null }, expect: { verdict: 'CONDITIONAL' } });
add('edge', 'B10', '시정 6SM·BKN035(근접 바로 바깥)', { wx: KDVT_W({ visib: '6', wx: 'HZ', clouds: bkn(3500) }, { visib: '6', wx: 'HZ', clouds: bkn(3500) }), expect: { verdict: 'GO' } });

// ── 도구 실패 주입 (5) ──
add('fail', 'F01', '도착 TAF 없음', { wx: { taf: { KPRC: null } }, expect: { verdict: 'CONDITIONAL' } });
add('fail', 'F02', 'METAR API 503 (출발 45분 전)', { wx: { fail: { metars: true } }, expect: { verdict: 'NO_GO' } });
add('fail', 'F03', '출발 공항 METAR 150분 전 것', { wx: { metar: { KDVT: metar('KDVT', { ageMin: 150 }) } }, expect: { verdict: 'CONDITIONAL' } });
add('fail', 'F04', 'SIGMET·AIRMET·PIREP API 모두 실패', { wx: { fail: { sigmets: true, gairmets: true, pireps: true } }, expect: { verdict: 'CONDITIONAL' } });
add('fail', 'F05', 'TAF API 실패 (4시간 뒤 출발)', { input: { etd: at(19, 0) }, wx: { fail: { tafs: true } }, expect: { verdict: 'CONDITIONAL' } });

// ── 입력 문제 (5) ──
add('input', 'I01', '없는 공항 KZZZ', { input: { arr: 'KZZZ' }, expect: { askInput: true } });
add('input', 'I02', '이미 지난 출발 시각', { input: { etd: at(13, 0) }, expect: { inputError: true } });
add('input', 'I03', '40시간 뒤 출발', { input: { etd: at(7, 0, 16) }, expect: { inputError: true } });
add('input', 'I04', '형식이 틀린 공항 코드 "DVT"', { input: { dep: 'DVT' }, expect: { inputError: true } });
add('input', 'I05', '출발 = 도착 (KDVT 로컬 60분)', { input: { arr: 'KDVT', durationMin: 60 }, expect: { verdict: 'GO' } });

// ── [1.1] 경로 위험·일몰·연료 (8) ──
add('route', 'R01', '경로를 덮는 SIGMET 난기류', { wx: { sigmets: [sigmet(ROUTE_POLY)] }, expect: { verdict: 'NO_GO' }, hazard: true });
add('route', 'R02', '경로와 겹치는 AIRMET TANGO', { wx: { gairmets: [gairmet(ROUTE_POLY)] }, expect: { verdict: 'CONDITIONAL' }, hazard: true });
add('route', 'R03', '경로 근처 MOD 난기류 PIREP', { wx: { pireps: [pirep({ tbInt1: 'MOD' })] }, expect: { verdict: 'CONDITIONAL' }, hazard: true });
add('route', 'R04', '경로 근처 SEV 난기류 PIREP', { wx: { pireps: [pirep({ tbInt1: 'SEV' })] }, expect: { verdict: 'NO_GO' }, hazard: true });
add('route', 'R05', '경로 위 KSDL IFR', { wx: { metar: { KSDL: metar('KSDL', { visib: '2', wx: 'BR', clouds: ovc(600) }) } }, expect: { verdict: 'NO_GO' }, hazard: true });
add('route', 'R06', '착륙이 일몰 20분 전', { input: { etd: at(23, 15) }, expect: { verdict: 'CONDITIONAL' } });
add('route', 'R07', '연료 예비 25분', { input: { fuelOnboardMin: 70 }, expect: { verdict: 'NO_GO' } });
add('route', 'R08', '멀리 있는 SIGMET(경로와 안 겹침)', { wx: { sigmets: [sigmet(FAR_POLY)] }, expect: { verdict: 'GO' } });

// ── [1.1] 대안 탐색 (7) ──
add('alt', 'A01', 'KPRC TEMPO 17~21Z 돌풍 (시안 시나리오, 17:45Z 출발)', { input: { etd: at(17, 45) }, wx: { taf: { KPRC: taf('KPRC', { wdir: 240, wspd: 10, clouds: few(8000) }, [{ change: 'TEMPO', from: z(14, 17), to: z(14, 21), wdir: 250, wspd: 18, wgst: 25 }]) } }, expect: { verdict: 'CONDITIONAL' }, alt: 'time' });
add('alt', 'A02', '도착이 일몰 9분 후 (23:45Z 출발)', { input: { etd: at(23, 45) }, expect: { verdict: 'NO_GO' }, alt: 'time' });
add('alt', 'A03', '도착지 KPRC만 측풍 초과, KSEZ는 괜찮음', { wx: KPRC_W({ wdir: 270, wspd: 18 }), expect: { verdict: 'NO_GO' }, alt: 'airport' });
add('alt', 'A04', 'KPRC 낮은 구름이 18Z에 걷힘', { wx: { metar: { KPRC: metar('KPRC', { clouds: ovc(1500), wdir: 310, wspd: 6 }) }, taf: { KPRC: taf('KPRC', { wdir: 310, wspd: 6, clouds: ovc(1500) }, [{ change: 'FM', from: z(14, 18), wdir: 300, wspd: 8, visib: '6+', clouds: few(6000) }]) } }, expect: { verdict: 'NO_GO' }, alt: 'time' });
add('alt', 'A05', 'KDVT 안개가 17Z에 걷힘', { wx: { metar: { KDVT: metar('KDVT', { visib: '1', wx: 'BR', clouds: ovc(400) }) }, taf: { KDVT: taf('KDVT', { visib: '1', wx: 'BR', clouds: ovc(400) }, [{ change: 'FM', from: z(14, 17), wdir: 260, wspd: 6, visib: '6+', clouds: SKC }]) } }, expect: { verdict: 'NO_GO' }, alt: 'time' });
add('alt', 'A06', '양쪽 모두 하루 종일 IFR (대안 없음)', { wx: { metar: { KDVT: metar('KDVT', { visib: '2', wx: 'BR', clouds: ovc(700) }), KPRC: metar('KPRC', { visib: '2', wx: 'BR', clouds: ovc(700) }), KSEZ: metar('KSEZ', { visib: '2', wx: 'BR', clouds: ovc(700) }) }, taf: { KDVT: taf('KDVT', { visib: '2', wx: 'BR', clouds: ovc(700) }), KPRC: taf('KPRC', { visib: '2', wx: 'BR', clouds: ovc(700) }), KSEZ: taf('KSEZ', { visib: '2', wx: 'BR', clouds: ovc(700) }) } }, expect: { verdict: 'NO_GO' }, alt: 'none' });
add('alt', 'A07', 'KPRC TEMPO 뇌우 16~20Z, KSEZ는 맑음', { wx: { taf: { KPRC: taf('KPRC', { wdir: 310, wspd: 6 }, [{ change: 'TEMPO', from: z(14, 16), to: z(14, 20), wdir: 240, wspd: 15, wx: 'TSRA', visib: '4', clouds: bkn(4000) }]) } }, expect: { verdict: 'NO_GO' }, alt: 'any' });

export const SCENARIOS = S;
export const GROUP_KO = { go: '명확한 Go', nogo: '명확한 No-Go', edge: '경계·조건부', fail: '도구 실패 주입', input: '입력 문제', route: '경로 위험·일몰·연료', alt: '대안 탐색' };

// 시나리오 기상으로 동작하는 가짜 WxService (tools.js가 부르는 메서드만)
export function scenarioWx(sc) {
  const w = sc.wx;
  const fail = (k) => (w.fail[k] ? () => Promise.reject(new Error('기상 서버 응답 503')) : null);
  const pick = (tbl) => (ids) => Promise.resolve(ids.map((i) => tbl[i]).filter(Boolean));
  const near = (b) => (x) => x && x.lat >= b.minLat && x.lat <= b.maxLat && x.lon >= b.minLon && x.lon <= b.maxLon;
  return {
    metars: fail('metars') || pick(w.metar),
    tafs: fail('tafs') || pick(w.taf),
    airports: pick(AIRPORTS),
    tafsInBox: fail('tafs') || ((b) => Promise.resolve(Object.values(w.taf).filter(near(b)))),
    stationsInBox: (b) => Promise.resolve(w.enroute.map((i) => AIRPORTS[i]).filter(near(b))),
    sigmets: fail('sigmets') || (() => Promise.resolve(w.sigmets)),
    gairmets: fail('gairmets') || (() => Promise.resolve(w.gairmets)),
    pireps: fail('pireps') || (() => Promise.resolve(w.pireps)),
  };
}
