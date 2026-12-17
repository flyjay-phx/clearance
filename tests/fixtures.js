// 테스트용 공항·기상 자료. 형식은 aviationweather.gov Data API 응답과 같다(12/17 실제 응답으로 확인).
export const T0 = Date.UTC(2026, 11, 14, 17, 0); // 12/14 17:00Z = 10:00 MST (낮)
export const sec = (ms) => Math.floor(ms / 1000);
export const H = 3600e3;

export const KDVT = {
  icaoId: 'KDVT', name: 'PHOENIX/DEER VALLEY', lat: 33.6883, lon: -112.0825, elev: 443, magdec: '10E',
  runways: [
    { id: '07L/25R', dimension: '4508x75', surface: 'A', alignment: 81 },
    { id: '07R/25L', dimension: '8208x100', surface: 'A', alignment: 81 },
  ],
};
export const KPRC = {
  icaoId: 'KPRC', name: 'PRESCOTT/PRESCOTT RGNL/ERNEST A LOVE FLD', lat: 34.6548, lon: -112.4192, elev: 1538, magdec: '13E',
  runways: [
    { id: '03L/21R', dimension: '4846x60', surface: 'A', alignment: 41 },
    { id: '03R/21L', dimension: '7619x150', surface: 'A', alignment: 41 },
    { id: '12/30', dimension: '4408x75', surface: 'A', alignment: 137 },
  ],
};
export const KSEZ = {
  icaoId: 'KSEZ', name: 'SEDONA', lat: 34.8486, lon: -111.7884, elev: 1472, magdec: '11E',
  runways: [{ id: '03/21', dimension: '5132x100', surface: 'A', alignment: 41 }],
};

export function metar(icao, { at = T0, wdir = 260, wspd = 8, wgst = null, visib = '10+', clouds = [{ cover: 'CLR', base: null }], temp = 8, dewp = -4, altim = 1020.0, wx = null, elev = 400 } = {}) {
  const w = `${wdir === 'VRB' ? 'VRB' : String(wdir).padStart(3, '0')}${String(wspd).padStart(2, '0')}${wgst ? 'G' + wgst : ''}KT`;
  return { icaoId: icao, obsTime: sec(at), wdir, wspd, wgst, visib, clouds, temp, dewp, altim, wxString: wx, elev, rawOb: `METAR ${icao} ${w} 10SM CLR` };
}

// fcsts: [{ from, to, change, wdir, wspd, wgst, visib, clouds, wx, probability }]
export function taf(icao, fcsts, { from = T0 - H, to = T0 + 24 * H } = {}) {
  return {
    icaoId: icao, validTimeFrom: sec(from), validTimeTo: sec(to), rawTAF: `TAF ${icao} ...`,
    fcsts: fcsts.map((f) => ({
      timeFrom: sec(f.from), timeTo: sec(f.to), fcstChange: f.change ?? null, probability: f.probability ?? null,
      wdir: f.wdir ?? null, wspd: f.wspd ?? null, wgst: f.wgst ?? null, visib: f.visib ?? null,
      clouds: f.clouds ?? [], vertVis: null, wxString: f.wx ?? null,
    })),
  };
}

export const CLEAR = [{ cover: 'SKC', base: null }];
