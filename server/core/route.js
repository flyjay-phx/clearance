// get_route_hazards 도구의 계산 부분 (순수 함수). 원자료는 aviationweather.gov에서 받아 넘긴다.
import { distNm, distToRouteNm, routeHitsPolygon, samplePath } from './geo.js';
import { parseVis, ceilingFt, flightCategory } from './wxmath.js';

const LOW_ALT_FT = 12000; // 소형기 VFR 순항 고도대만 본다

// G-AIRMET: 저고도 VFR에 의미 있는 위험만
const GAIRMET = {
  IFR: { type: 'AIRMET', label: 'SIERRA 운고·시정 IFR' },
  MT_OBSC: { type: 'AIRMET', label: 'SIERRA 산악 가림' },
  'TURB-LO': { type: 'AIRMET', label: 'TANGO 저고도 난기류' },
  LLWS: { type: 'AIRMET', label: 'TANGO 저층 윈드시어' },
  SFC_WND: { type: 'AIRMET', label: 'TANGO 지상풍 30kt 이상' },
  ICE: { type: 'AIRMET', label: 'ZULU 착빙' },
};

const overlaps = (aFrom, aTo, bFrom, bTo) => aFrom < bTo && bFrom < aTo;

export function classifyAdvisories({ gairmets = [], sigmets = [], from, to, etd, eta, corridorNm = 25 }) {
  const out = [];
  for (const g of gairmets) {
    const k = GAIRMET[g.hazard];
    if (!k || g.geometryType !== 'AREA') continue;
    if (g.hazard === 'ICE' && g.base != null && Number(g.base) * 100 > LOW_ALT_FT) continue;
    // G-AIRMET은 시각 스냅샷: validTime 앞뒤 1.5시간을 유효 구간으로 본다
    const t = Date.parse(g.validTime);
    if (!overlaps(t - 90 * 60e3, t + 90 * 60e3, etd, eta)) continue;
    const hit = routeHitsPolygon(from, to, g.coords, corridorNm);
    out.push({ type: k.type, hazard: g.hazard, label: k.label, validTime: g.validTime, intersects: hit });
  }
  for (const s of sigmets) {
    if (s.airSigmetType !== 'SIGMET' && s.airSigmetType !== 'CONVECTIVE SIGMET' && s.airSigmetType !== 'AIRMET') continue;
    if (!overlaps(s.validTimeFrom * 1000, s.validTimeTo * 1000, etd, eta)) continue;
    const low = s.altitudeLow1 ?? s.altitudeLow2 ?? 0;
    if (low && low > LOW_ALT_FT) continue;
    const type = s.airSigmetType === 'AIRMET' ? 'AIRMET' : s.airSigmetType.startsWith('CONVECTIVE') || s.hazard === 'CONVECTIVE' ? 'CONVECTIVE' : 'SIGMET';
    const hit = routeHitsPolygon(from, to, s.coords, corridorNm);
    out.push({ type, hazard: s.hazard, label: `${s.seriesId || ''} ${s.hazard}`.trim(), validFrom: new Date(s.validTimeFrom * 1000).toISOString(), validTo: new Date(s.validTimeTo * 1000).toISOString(), intersects: hit });
  }
  // 겹치는 것만 판정에 쓰지만, 근처 것도 화면에 보이도록 함께 돌려준다
  return out.sort((a, b) => Number(b.intersects) - Number(a.intersects));
}

const SEV = { NEG: 0, SMTH: 0, TRC: 1, LGT: 1, 'LGT-MOD': 1, MOD: 2, 'MOD-SEV': 3, SEV: 3, EXTRM: 3, HVY: 3 };
const sevOf = (s) => SEV[String(s || '').toUpperCase()] ?? 0;

export function classifyPireps({ pireps = [], from, to, now, maxAgeMin = 120, maxDistNm = 50 }) {
  const out = [];
  for (const r of pireps) {
    const altFt = r.fltLvl != null ? Number(r.fltLvl) * 100 : null;
    if (altFt != null && altFt > LOW_ALT_FT) continue;
    const ageMin = Math.round((now - r.obsTime * 1000) / 60e3);
    if (ageMin > maxAgeMin) continue;
    const d = distToRouteNm({ lat: r.lat, lon: r.lon }, from, to);
    if (d.distNm > maxDistNm) continue;
    const turb = Math.max(sevOf(r.tbInt1), sevOf(r.tbInt2));
    const ice = Math.max(sevOf(r.icgInt1), sevOf(r.icgInt2));
    const severity = Math.max(turb, ice);
    const parts = [];
    if (turb) parts.push(`${r.tbInt1 || r.tbInt2} TURB`);
    if (ice) parts.push(`${r.icgInt1 || r.icgInt2} ICE`);
    out.push({
      lat: r.lat, lon: r.lon, distNm: Math.round(d.distNm), alongNm: Math.round(d.alongNm), ageMin, altFt, acType: r.acType,
      severity, summary: parts.length ? `${parts.join(' · ')}${altFt ? ` ${altFt.toLocaleString('en-US')}ft` : ''}` : '특이 없음', raw: r.rawOb,
    });
  }
  return out.sort((a, b) => b.severity - a.severity || a.distNm - b.distNm);
}

// 경로 위 공항 관측 (출발·도착 제외, 경로에서 corridor/2 안)
export function classifyEnroute({ metars = [], from, to, corridorNm = 25, exclude = [] }) {
  const out = [];
  for (const m of metars) {
    if (exclude.includes(m.icaoId)) continue;
    const d = distToRouteNm({ lat: m.lat, lon: m.lon }, from, to);
    if (d.distNm > corridorNm / 2) continue;
    const vis = parseVis(m.visib);
    const ceil = ceilingFt(m.clouds, null);
    out.push({ icao: m.icaoId, lat: m.lat, lon: m.lon, distNm: Math.round(d.distNm), alongNm: Math.round(d.alongNm), category: flightCategory(ceil, vis), raw: m.rawOb });
  }
  return out.sort((a, b) => a.alongNm - b.alongNm);
}

// 경로 주변 자료를 받아 올 사각형 범위 (위도·경도, 여유 30nm)
export function routeBbox(from, to, padNm = 30) {
  const pad = padNm / 60;
  const lats = [from.lat, to.lat], lons = [from.lon, to.lon];
  const lonPad = pad / Math.cos((((from.lat + to.lat) / 2) * Math.PI) / 180);
  return { minLat: Math.min(...lats) - pad, maxLat: Math.max(...lats) + pad, minLon: Math.min(...lons) - lonPad, maxLon: Math.max(...lons) + lonPad };
}

export { distNm, samplePath };
