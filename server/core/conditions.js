// compute_conditions 도구의 본체 (순수 함수).
// 숫자는 전부 여기서 만든다. 에이전트(LLM)는 이 결과를 읽기만 한다.
import { parseVis, ceilingFt, flightCategory, densityAltitudeFt, parseMagdec, wxWords, aircraftOf, M_TO_FT } from './wxmath.js';

const rad = (d) => (d * Math.PI) / 180;
const r1 = (x) => Math.round(x * 10) / 10;
const wrap360 = (d) => ((d % 360) + 360) % 360;

// 활주로 끝마다 진방위. 공항 API의 alignment(진방위)를 우선 쓰고, 없으면 번호×10(자방위)+편차.
export function runwayEnds(airport = {}) {
  const magdec = parseMagdec(airport.magdec);
  const out = [];
  for (const r of airport.runways || []) {
    const [len, wid] = String(r.dimension || '').split('x').map(Number);
    const ids = String(r.id).split('/');
    ids.forEach((id, i) => {
      const num = parseInt(id, 10);
      if (!Number.isFinite(num) || num < 1 || num > 36) return;
      let trueHdg;
      if (Number.isFinite(Number(r.alignment))) trueHdg = wrap360(Number(r.alignment) + (i === 0 ? 0 : 180));
      else trueHdg = wrap360(num * 10 + magdec);
      // 번호와 alignment 쪽이 반대로 들어온 경우 보정 (번호 방위와 90도 넘게 차이)
      const magGuess = num * 10;
      if (Math.abs(((trueHdg - magdec - magGuess + 540) % 360) - 180) > 90) trueHdg = wrap360(trueHdg + 180);
      out.push({ id, trueHdg: Math.round(trueHdg), lengthFt: len || null, widthFt: wid || null, surface: r.surface || null });
    });
  }
  return out;
}

// METAR 또는 TAF 구간 하나를 같은 모양으로
export function snapshotFromMetar(m) {
  return {
    source: 'METAR', change: null, from: m.obsTime ? m.obsTime * 1000 : null, to: null,
    wdir: m.wdir, wspd: m.wspd ?? 0, wgst: m.wgst ?? null, visib: m.visib, clouds: m.clouds || [],
    vertVis: m.vertVis ?? null, wxString: m.wxString || '', raw: m.rawOb || '', probability: null,
  };
}
export function snapshotFromTaf(f, raw = '') {
  return {
    source: 'TAF', change: f.fcstChange || null, from: f.timeFrom * 1000, to: f.timeTo * 1000,
    wdir: f.wdir, wspd: f.wspd ?? null, wgst: f.wgst ?? null, visib: f.visib, clouds: f.clouds || [],
    vertVis: f.vertVis ?? null, wxString: f.wxString || '', raw, probability: f.probability ?? null,
  };
}

// 어떤 시각(ms)의 TAF: 기본 구간(초기·FM·BECMG를 누적) + 그 시각에 걸치는 TEMPO·PROB
export function tafAt(taf, atMs) {
  if (!taf?.fcsts?.length) return null;
  if (atMs < taf.validTimeFrom * 1000 || atMs >= taf.validTimeTo * 1000) return { outOfRange: true, base: null, overlays: [] };
  let base = null;
  const overlays = [];
  for (const f of taf.fcsts) {
    const s = snapshotFromTaf(f, taf.rawTAF);
    const temp = s.change === 'TEMPO' || s.change === 'PROB' || (s.probability && s.change !== 'FM');
    if (temp) {
      if (s.from <= atMs && atMs < s.to) overlays.push(s);
      continue;
    }
    if (s.from > atMs) continue;
    if (!base || s.change === 'FM' || s.change == null) base = { ...s };
    else {
      // BECMG: 바뀐 값만 덮어쓴다
      for (const k of ['wdir', 'wspd', 'wgst', 'visib', 'vertVis', 'wxString']) if (s[k] != null && s[k] !== '') base[k] = s[k];
      if (s.clouds?.length) base.clouds = s.clouds;
      base.change = 'BECMG';
      base.from = s.from;
    }
    // TEMPO/PROB가 아닌 구간의 빈 값은 앞 구간 값을 이어받는다(돌풍은 이어받지 않음)
  }
  return { outOfRange: false, base, overlays };
}

// 스냅샷 하나를 활주로·기준과 비교할 수 있는 숫자로
export function evalSnapshot(s, airport = {}, opts = {}) {
  const vis = parseVis(s.visib);
  const vv = s.vertVis != null ? (s.vertVis < 100 ? s.vertVis * 100 : s.vertVis) : null;
  const ceil = ceilingFt(s.clouds, vv);
  const variable = s.wdir === 'VRB';
  const wdir = variable || s.wdir == null ? null : Number(s.wdir);
  const wspd = Number(s.wspd) || 0;
  const wgst = s.wgst ? Number(s.wgst) : null;
  const ends = runwayEnds(airport);

  let best = null;
  let worstCrossKt;
  let formula = null;
  if (variable || wdir == null) {
    worstCrossKt = Math.max(wspd, wgst || 0); // 풍향을 모르면 전부 옆바람으로 본다
    formula = `풍향 불규칙(VRB) → 측풍 최대 ${worstCrossKt}kt로 가정`;
    best = ends.length ? { ...[...ends].sort((a, b) => (b.lengthFt || 0) - (a.lengthFt || 0))[0], headKt: null, crossKt: worstCrossKt, gustCrossKt: wgst } : null;
  } else if (!ends.length) {
    worstCrossKt = Math.max(wspd, wgst || 0);
    formula = '활주로 정보 없음 → 바람 전체를 측풍으로 가정';
  } else {
    const rows = ends.map((e) => {
      const a = rad(wdir - e.trueHdg);
      const head = wspd * Math.cos(a), cross = wspd * Math.sin(a);
      const gCross = wgst ? wgst * Math.sin(a) : null;
      return { ...e, headKt: r1(head), crossKt: r1(Math.abs(cross)), gustCrossKt: gCross == null ? null : r1(Math.abs(gCross)), crossFrom: cross >= 0 ? 'R' : 'L', angle: Math.round(Math.abs(((wdir - e.trueHdg + 540) % 360) - 180)) };
    });
    // 배풍이 아닌 활주로 중 측풍이 가장 작은 쪽, 같으면 정풍 큰 쪽
    const worst = (r) => Math.max(r.crossKt, r.gustCrossKt ?? 0);
    const pool = rows.filter((r) => r.headKt >= -0.5);
    best = [...(pool.length ? pool : rows)].sort((a, b) => worst(a) - worst(b) || b.headKt - a.headKt || (b.lengthFt || 0) - (a.lengthFt || 0))[0];
    worstCrossKt = worst(best);
    const k = wgst && best.gustCrossKt != null && best.gustCrossKt >= best.crossKt ? wgst : wspd;
    formula = `${k} × sin(${wdir}° − ${best.trueHdg}°) = ${r1(worstCrossKt).toFixed(1)}kt`;
  }

  const wx = s.wxString || '';
  return {
    source: s.source, change: s.change, probability: s.probability, from: s.from, to: s.to,
    windDirTrue: wdir, windKt: wspd, gustKt: wgst, variable,
    gustSpreadKt: wgst ? wgst - wspd : 0,
    visSm: vis, ceilingFt: ceil, category: flightCategory(ceil, vis),
    runway: best ? { id: best.id, trueHdg: best.trueHdg, headKt: best.headKt, crossKt: best.crossKt, gustCrossKt: best.gustCrossKt, lengthFt: best.lengthFt } : null,
    worstCrossKt: r1(worstCrossKt),
    formula,
    thunder: /TS/.test(wx), icing: /FZ|PL/.test(wx), wx: wxWords(wx),
    windToken: windToken(s),
  };
}

// 원문에서 강조할 바람 조각 (예: 25018G25KT)
function windToken(s) {
  if (s.wdir == null) return null;
  const d = s.wdir === 'VRB' ? 'VRB' : String(s.wdir).padStart(3, '0');
  return `${d}${String(s.wspd ?? 0).padStart(2, '0')}${s.wgst ? 'G' + s.wgst : ''}KT`;
}

// 공항 하나의 계산 결과: 현재 관측 + 그 시각(at)의 예보
export function computeConditions({ icao, role, metar, taf, airport = {}, at, now = Date.now(), aircraft }) {
  const ac = aircraftOf(aircraft);
  const out = { icao, role, name: (airport.name || metar?.name || '').trim(), at: new Date(at).toISOString(), aircraft: ac.id, demoCrosswindKt: ac.demoCrosswindKt };
  if (metar) {
    const elevFt = Math.round((metar.elev ?? airport.elev ?? 0) * M_TO_FT);
    const altimInHg = metar.altim ? Math.round((metar.altim / 33.8639) * 100) / 100 : null;
    const da = densityAltitudeFt(elevFt, metar.temp, altimInHg);
    out.metar = { raw: metar.rawOb, obsTime: metar.obsTime ? new Date(metar.obsTime * 1000).toISOString() : null, ageMin: metar.obsTime ? Math.round((now - metar.obsTime * 1000) / 60e3) : null };
    out.current = evalSnapshot(snapshotFromMetar(metar), airport);
    out.elevFt = elevFt;
    out.densityAltFt = da == null ? null : Math.round(da / 10) * 10;
    out.tempC = metar.temp ?? null;
  } else out.metar = null;
  const t = tafAt(taf, at);
  if (!taf) out.taf = null;
  else if (t.outOfRange) out.taf = { raw: taf.rawTAF, outOfRange: true };
  else out.taf = {
    raw: taf.rawTAF,
    base: t.base ? evalSnapshot(t.base, airport) : null,
    overlays: t.overlays.map((o) => evalSnapshot(o, airport)),
  };
  out.runways = runwayEnds(airport).map((e) => e.id);
  return out;
}
