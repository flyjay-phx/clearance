// 도구 11개 (PRD 4-1). Planner(LLM)는 짧은 인자만 넘기고, 큰 원자료는 실행 상태(ctx)에 남는다.
// 그래서 LLM이 숫자나 원문을 지어내 도구에 넣을 수 없다.
import { cleanIcao, InputError } from './wx.js';
import { computeConditions } from './core/conditions.js';
import { checkMinimums } from './core/minimums.js';
import { daylightFuel } from './core/daylight.js';
import { classifyAdvisories, classifyPireps, classifyEnroute, routeBbox } from './core/route.js';
import { findWindow, findAlternates } from './core/alternatives.js';
import { distNm } from './core/geo.js';

// ── Gemini functionDeclarations (OpenAPI 부분집합) ──
export const DECLARATIONS = [
  {
    name: 'get_weather',
    description: '공항들의 현재 관측(METAR)과 예보(TAF) 원문을 받아 실행 상태에 저장한다. 결과로 원문·관측 경과 시간·없는 자료를 알려 준다.',
    parameters: { type: 'object', properties: { icaos: { type: 'array', items: { type: 'string' }, description: 'ICAO 4글자 코드 목록' } }, required: ['icaos'] },
  },
  {
    name: 'get_airport',
    description: '공항의 활주로(방향·길이), 고도, 자북 편차, 좌표를 받는다. nearby=true면 30nm 안 TAF가 있는 공항도 알려 준다(도착지 TAF가 없을 때).',
    parameters: { type: 'object', properties: { icaos: { type: 'array', items: { type: 'string' } }, nearby: { type: 'boolean' } }, required: ['icaos'] },
  },
  {
    name: 'compute_conditions',
    description: '저장된 기상·공항 자료로 비행 범주, 활주로별 정풍·측풍(돌풍 포함), 밀도 고도, 그 시각의 TAF 구간을 코드로 계산한다. role=dep는 출발 시각, arr는 도착 예정 시각 기준.',
    parameters: { type: 'object', properties: { icao: { type: 'string' }, role: { type: 'string', enum: ['dep', 'arr'] } }, required: ['icao', 'role'] },
  },
  {
    name: 'check_minimums',
    description: '지금까지 계산한 결과(공항·경로·일몰·연료)를 개인 최저 기준과 14 CFR 91.155 법정 최저와 비교해 권고(GO/CONDITIONAL/NO_GO)와 초과 항목을 낸다. 권고는 이 결과만 따른다.',
    parameters: { type: 'object', properties: {} },
  },
  {
    name: 'search_regulations',
    description: 'FAA 규정(14 CFR 61·91, AIM)에서 근거 조항을 찾는다(MCP 서버 faa-regs). 영어 검색어를 쓴다.',
    parameters: { type: 'object', properties: { query: { type: 'string' }, k: { type: 'integer' } }, required: ['query'] },
  },
  {
    name: 'get_route_hazards',
    description: '출발·도착 사이 경로(기본 폭 25nm)의 AIRMET·SIGMET·PIREP과 경로 위 공항 METAR를 받아 경로·시간과 겹치는지 코드로 판정한다. 두 공항의 get_airport가 먼저 필요하다.',
    parameters: { type: 'object', properties: { corridorNm: { type: 'number' } } },
  },
  {
    name: 'compute_daylight_fuel',
    description: '일출·일몰·시민 박명과 착륙 예정 시각의 일몰 여유, 연료 예비 시간을 코드로 계산한다.',
    parameters: { type: 'object', properties: {} },
  },
  {
    name: 'find_window',
    description: '원래 출발 시각 앞뒤 6시간을 30분 단위로 같은 코드로 다시 판정해 GO가 되는 출발 시각을 찾는다. 실행당 1번만 쓸 수 있다.',
    parameters: { type: 'object', properties: { hours: { type: 'number' } } },
  },
  {
    name: 'find_alternates',
    description: '도착 공항 50nm 안에서 TAF가 있는 공항을 같은 코드로 판정해 GO인 대체 공항을 가까운 순으로 찾는다. 실행당 1번만 쓸 수 있다.',
    parameters: { type: 'object', properties: { radiusNm: { type: 'number' } } },
  },
];
// 승인 뒤에만 서버가 직접 부르는 도구(Planner에게는 주지 않음)
export const POST_APPROVAL_TOOLS = ['save_brief', 'share_with_instructor'];
export const ONCE_PER_RUN = ['find_window', 'find_alternates'];

const pick = (o, keys) => Object.fromEntries(keys.filter((k) => o?.[k] !== undefined).map((k) => [k, o[k]]));

// 실행 상태(ctx)를 만들어 둔다. plan: { dep, arr, etd(ms), durationMin, aircraft, profile, fuelOnboardMin, isStudent }
export function newContext(plan) {
  return { plan, wx: {}, airport: {}, conditions: {}, route: null, daylight: null, check: null, regs: [], window: null, alternates: null, used: {} };
}

function needAirport(ctx, icao) {
  const a = ctx.airport[icao];
  if (!a) throw new InputError(`${icao} 공항 정보가 아직 없습니다. get_airport를 먼저 부르세요.`);
  return a;
}

function stationFor(ctx, icao) {
  return { icao, airport: ctx.airport[icao], metar: ctx.wx[icao]?.metar || null, taf: ctx.wx[icao]?.taf || null };
}

export function makeTools({ wx, mcp, now = () => Date.now() }) {
  return {
    async get_weather(ctx, { icaos }) {
      const ids = [...new Set((icaos || []).map(cleanIcao))].slice(0, 6);
      if (!ids.length) throw new InputError('icaos가 비었습니다.');
      const [metars, tafs] = await Promise.all([
        wx.metars(ids).catch((e) => ({ error: e.message })),
        wx.tafs(ids).catch((e) => ({ error: e.message })),
      ]);
      const out = { stations: [], missing: [] };
      for (const id of ids) {
        const m = Array.isArray(metars) ? metars.find((x) => x.icaoId === id) : null;
        const t = Array.isArray(tafs) ? tafs.find((x) => x.icaoId === id) : null;
        ctx.wx[id] = { metar: m || null, taf: t || null };
        if (!m && !t) out.missing.push(id);
        out.stations.push({ icao: id, metar: m?.rawOb || null, metarAgeMin: m ? Math.round((now() - m.obsTime * 1000) / 60e3) : null, taf: t?.rawTAF || null });
      }
      if (metars?.error || tafs?.error) out.error = metars.error || tafs.error;
      return out;
    },

    async get_airport(ctx, { icaos, nearby = false }) {
      const ids = [...new Set((icaos || []).map(cleanIcao))].slice(0, 6);
      const list = await wx.airports(ids);
      const out = { airports: [], unknown: [] };
      for (const id of ids) {
        const a = list.find((x) => x.icaoId === id);
        if (!a) { out.unknown.push(id); continue; }
        ctx.airport[id] = a;
        out.airports.push({ icao: id, name: a.name?.trim(), elevFt: Math.round(a.elev * 3.28084), magdec: a.magdec, lat: a.lat, lon: a.lon, runways: (a.runways || []).map((r) => `${r.id} ${r.dimension}ft`) });
      }
      if (nearby && out.airports.length) {
        const a = ctx.airport[out.airports[0].icao];
        const tafs = await wx.tafsInBox(routeBbox(a, a, 30)).catch(() => []);
        out.nearbyWithTaf = tafs.filter((t) => t.icaoId !== a.icaoId).map((t) => ({ icao: t.icaoId, distNm: Math.round(distNm(a, t)) })).filter((x) => x.distNm <= 30).sort((x, y) => x.distNm - y.distNm);
      }
      if (out.unknown.length) out.note = `공항을 찾지 못함: ${out.unknown.join(', ')} — 사용자에게 확인 필요`;
      return out;
    },

    async compute_conditions(ctx, { icao, role }) {
      const id = cleanIcao(icao);
      const airport = needAirport(ctx, id);
      if (!ctx.wx[id]) throw new InputError(`${id} 기상이 아직 없습니다. get_weather를 먼저 부르세요.`);
      const { etd, durationMin, aircraft } = ctx.plan;
      const at = role === 'arr' ? etd + durationMin * 60e3 : etd;
      const c = computeConditions({ icao: id, role, metar: ctx.wx[id].metar, taf: ctx.wx[id].taf, airport, at, now: now(), aircraft });
      ctx.conditions[role] = c;
      const snap = (s) => s && pick(s, ['source', 'change', 'category', 'windDirTrue', 'windKt', 'gustKt', 'visSm', 'ceilingFt', 'worstCrossKt', 'formula', 'windToken', 'runway', 'thunder']);
      return { icao: id, role, at: c.at, elevFt: c.elevFt, densityAltFt: c.densityAltFt, metarAgeMin: c.metar?.ageMin ?? null, current: snap(c.current), taf: c.taf ? (c.taf.outOfRange ? { outOfRange: true } : { base: snap(c.taf.base), overlays: (c.taf.overlays || []).map(snap) }) : null };
    },

    async check_minimums(ctx) {
      const conditions = Object.values(ctx.conditions);
      if (!conditions.length) throw new InputError('계산된 공항이 없습니다. compute_conditions를 먼저 부르세요.');
      const r = checkMinimums({ conditions, route: ctx.route, daylight: ctx.daylight, profile: ctx.plan.profile, now: now() });
      ctx.check = r;
      return { verdict: r.verdict, flagged: r.flagged.map((i) => pick(i, ['icao', 'code', 'field', 'when', 'value', 'limit', 'status', 'level', 'text', 'formula'])), profile: r.profile, considered: { airports: conditions.map((c) => c.icao), route: !!ctx.route, daylight: !!ctx.daylight } };
    },

    async search_regulations(ctx, { query, k = 3 }) {
      if (!query) throw new InputError('query가 필요합니다.');
      const r = await mcp.callTool('search_regulations', { query, k });
      for (const h of r.hits) if (!ctx.regs.some((x) => x.id === h.id)) ctx.regs.push(h);
      return { hits: r.hits.map((h) => ({ id: h.id, section: h.section, para: h.para, url: h.url, text: h.text.slice(0, 300) })) };
    },

    async get_route_hazards(ctx, { corridorNm = 25 }) {
      const { dep, arr, etd, durationMin } = ctx.plan;
      const a = needAirport(ctx, dep), b = needAirport(ctx, arr);
      const eta = etd + durationMin * 60e3;
      const box = routeBbox(a, b, 30);
      const [gairmets, sigmets, pireps, stations] = await Promise.all([
        wx.gairmets().catch(() => null), wx.sigmets().catch(() => null), wx.pireps(box).catch(() => null), wx.stationsInBox(box).catch(() => []),
      ]);
      const ids = stations.map((s) => s.icaoId).filter((x) => x && x !== dep && x !== arr).slice(0, 20);
      const metars = ids.length ? await wx.metars(ids).catch(() => []) : [];
      const route = {
        corridorNm,
        advisories: classifyAdvisories({ gairmets: gairmets || [], sigmets: sigmets || [], from: a, to: b, etd, eta, corridorNm }),
        pireps: classifyPireps({ pireps: pireps || [], from: a, to: b, now: now() }),
        enroute: classifyEnroute({ metars, from: a, to: b, corridorNm, exclude: [dep, arr] }),
        unavailable: [gairmets == null && 'G-AIRMET', sigmets == null && 'SIGMET', pireps == null && 'PIREP'].filter(Boolean),
        distNm: Math.round(distNm(a, b)),
      };
      ctx.route = route;
      return { distNm: route.distNm, corridorNm, advisories: route.advisories.slice(0, 6), pireps: route.pireps.slice(0, 5).map((p) => pick(p, ['summary', 'severity', 'distNm', 'alongNm', 'ageMin', 'raw'])), enroute: route.enroute.map((e) => pick(e, ['icao', 'category', 'alongNm', 'raw'])), unavailable: route.unavailable };
    },

    async compute_daylight_fuel(ctx) {
      const { dep, arr, etd, durationMin, fuelOnboardMin, isStudent } = ctx.plan;
      const d = daylightFuel({ etd, eta: etd + durationMin * 60e3, dep: needAirport(ctx, dep), arr: needAirport(ctx, arr), isStudent, fuelOnboardMin });
      ctx.daylight = d;
      return d;
    },

    async find_window(ctx, { hours = 6 }) {
      const { dep, arr, etd, durationMin, profile, aircraft, fuelOnboardMin, isStudent } = ctx.plan;
      const r = findWindow({ dep: stationFor(ctx, dep), arr: stationFor(ctx, arr), etd, durationMin, profile, aircraft, now: now(), hours: Math.min(6, hours), fuelOnboardMin, isStudent });
      ctx.window = r;
      return r;
    },

    async find_alternates(ctx, { radiusNm = 50 }) {
      const { dep, arr, etd, durationMin, profile, aircraft, fuelOnboardMin, isStudent } = ctx.plan;
      const b = needAirport(ctx, arr);
      const r = Math.min(50, radiusNm);
      const tafs = await wx.tafsInBox(routeBbox(b, b, r));
      const ids = tafs.map((t) => t.icaoId).filter((x) => x !== arr && x !== dep).slice(0, 12);
      const [metars, airports] = ids.length ? await Promise.all([wx.metars(ids).catch(() => []), wx.airports(ids).catch(() => [])]) : [[], []];
      const candidates = ids.map((id) => ({ icao: id, taf: tafs.find((t) => t.icaoId === id), metar: metars.find((m) => m.icaoId === id) || null, airport: airports.find((a) => a.icaoId === id) }));
      for (const c of candidates) if (c.airport) { ctx.airport[c.icao] = c.airport; ctx.wx[c.icao] = { metar: c.metar, taf: c.taf }; }
      const out = findAlternates({ dep: stationFor(ctx, dep), arr: stationFor(ctx, arr), candidates, etd, durationMin, profile, aircraft, now: now(), radiusNm: r, fuelOnboardMin, isStudent });
      ctx.alternates = out;
      return out;
    },
  };
}
