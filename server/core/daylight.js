// 일출·일몰·시민 박명 계산 (NOAA·Almanac for Computers 근사식, 오차 약 ±2분).
// 법적 "야간"은 저녁 시민 박명 끝 ~ 아침 시민 박명 시작(14 CFR 1.1).
// Clearance는 학생 솔로에 더 보수적으로 "일몰 이후 착륙"을 No-Go로 본다.

const rad = (d) => (d * Math.PI) / 180;
const deg = (r) => (r * 180) / Math.PI;
const norm = (x, m) => ((x % m) + m) % m;

const ZENITH = { official: 90.833, civil: 96 };

function dayOfYear(y, m, d) {
  return Math.round((Date.UTC(y, m, d) - Date.UTC(y, 0, 0)) / 864e5);
}

// 그 지점의 "현지 날짜"(경도 기준 태양시)에 해당하는 해 뜨는/지는 순간을 UTC 밀리초로 돌려준다.
function sunEvent(localDate, lat, lon, rising, zenith) {
  const [y, m, d] = localDate;
  const N = dayOfYear(y, m, d);
  const lngHour = lon / 15;
  const t = N + ((rising ? 6 : 18) - lngHour) / 24;
  const M = 0.9856 * t - 3.289;
  const L = norm(M + 1.916 * Math.sin(rad(M)) + 0.02 * Math.sin(rad(2 * M)) + 282.634, 360);
  let RA = norm(deg(Math.atan(0.91764 * Math.tan(rad(L)))), 360);
  RA = (RA + (Math.floor(L / 90) * 90 - Math.floor(RA / 90) * 90)) / 15;
  const sinDec = 0.39782 * Math.sin(rad(L));
  const cosDec = Math.cos(Math.asin(sinDec));
  const cosH = (Math.cos(rad(zenith)) - sinDec * Math.sin(rad(lat))) / (cosDec * Math.cos(rad(lat)));
  if (cosH > 1 || cosH < -1) return null; // 극지방: 뜨거나 지지 않음
  const H = (rising ? 360 - deg(Math.acos(cosH)) : deg(Math.acos(cosH))) / 15;
  const T = H + RA - 0.06571 * t - 6.622;
  const UT = norm(T - lngHour, 24);
  const base = Date.UTC(y, m, d);
  let ms = base + UT * 3600e3;
  // 현지 태양시로 같은 날 안에 들도록 맞춘다
  const localH = (ms - base) / 3600e3 + lngHour;
  if (localH < 0) ms += 864e5;
  if (localH >= 24) ms -= 864e5;
  return ms;
}

// 어떤 순간(ms)이 속한 현지 날짜 [y, m, d]
export function localDateAt(ms, lon) {
  const t = new Date(ms + (lon / 15) * 3600e3);
  return [t.getUTCFullYear(), t.getUTCMonth(), t.getUTCDate()];
}

export function sunTimes(ms, lat, lon) {
  const ld = localDateAt(ms, lon);
  return {
    sunrise: sunEvent(ld, lat, lon, true, ZENITH.official),
    sunset: sunEvent(ld, lat, lon, false, ZENITH.official),
    civilDawn: sunEvent(ld, lat, lon, true, ZENITH.civil),
    civilDusk: sunEvent(ld, lat, lon, false, ZENITH.civil),
  };
}

// 일몰·연료 확인 (compute_daylight_fuel 도구의 본체)
// fuelOnboardMin: 사용자가 넣은 탑재 연료로 날 수 있는 시간(분). 없으면 연료는 "확인 필요".
export function daylightFuel({ etd, eta, dep, arr, isStudent = true, fuelOnboardMin = null }) {
  const depSun = sunTimes(etd, dep.lat, dep.lon);
  const arrSun = sunTimes(eta, arr.lat, arr.lon);
  const items = [];

  const marginMin = arrSun.sunset == null ? null : Math.round((arrSun.sunset - eta) / 60e3);
  const beforeSunrise = depSun.sunrise != null && etd < depSun.sunrise;
  const afterCivilDusk = arrSun.civilDusk != null && eta > arrSun.civilDusk;
  const night = beforeSunrise || afterCivilDusk || (marginMin != null && marginMin < 0);

  let dayLevel = 'GO';
  let dayText = `착륙 예정이 일몰 ${fmtMin(marginMin)} 전`;
  if (isStudent) {
    if (beforeSunrise) { dayLevel = 'NO_GO'; dayText = '출발 예정이 일출 전 — 학생 솔로 야간 비행'; }
    else if (marginMin != null && marginMin < 0) { dayLevel = 'NO_GO'; dayText = `착륙 예정이 일몰 ${fmtMin(-marginMin)} 후 — 학생 솔로는 일몰 전 착륙`; }
    else if (marginMin != null && marginMin < 30) { dayLevel = 'CONDITIONAL'; dayText = `착륙 예정이 일몰 ${fmtMin(marginMin)} 전 — 여유 30분 미만`; }
  } else if (night) {
    dayLevel = 'CONDITIONAL';
    dayText = '야간 비행 구간 포함 — 야간 경험·장비 확인 필요';
  }
  items.push({ code: 'DAYLIGHT', field: 'sunsetMargin', value: marginMin, limit: isStudent ? 30 : null, unit: 'min', level: dayLevel, text: dayText });

  // 연료 예비: 주간 VFR 30분, 야간 45분 (14 CFR 91.151)
  const flightMin = Math.round((eta - etd) / 60e3);
  const needMin = night ? 45 : 30;
  if (fuelOnboardMin == null) {
    items.push({ code: 'FUEL', field: 'reserve', value: null, limit: needMin, unit: 'min', level: 'CONDITIONAL', text: '탑재 연료 시간이 없어 예비 연료를 확인하지 못함 — 직접 확인 필요' });
  } else {
    const reserve = fuelOnboardMin - flightMin;
    const level = reserve < needMin ? 'NO_GO' : reserve < needMin + 15 ? 'CONDITIONAL' : 'GO';
    items.push({
      code: 'FUEL', field: 'reserve', value: reserve, limit: needMin, unit: 'min', level,
      text: `탑재 ${fmtHM(fuelOnboardMin)} − 비행 ${fmtHM(flightMin)} = 예비 ${reserve}분 (최소 ${needMin}분)`,
      formula: `${fuelOnboardMin} − ${flightMin} = ${reserve}`,
    });
  }

  return {
    depSunrise: iso(depSun.sunrise), arrSunset: iso(arrSun.sunset), arrCivilDusk: iso(arrSun.civilDusk),
    sunsetMarginMin: marginMin, night, flightMin, items,
  };
}

const iso = (ms) => (ms == null ? null : new Date(ms).toISOString());
function fmtMin(m) {
  if (m == null) return '?';
  const h = Math.floor(Math.abs(m) / 60), mm = Math.abs(m) % 60;
  return h ? `${h}시간 ${mm}분` : `${mm}분`;
}
function fmtHM(m) {
  return `${Math.floor(m / 60)}:${String(m % 60).padStart(2, '0')}`;
}
