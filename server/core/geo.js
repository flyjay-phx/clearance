// 지도 계산 (순수 함수). 거리 단위는 해리(nm), 각도는 진방위 도.
const R_NM = 3440.065;
const rad = (d) => (d * Math.PI) / 180;
const deg = (r) => (r * 180) / Math.PI;

export function distNm(a, b) {
  const dLat = rad(b.lat - a.lat);
  const dLon = rad(b.lon - a.lon);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLon / 2) ** 2;
  return 2 * R_NM * Math.asin(Math.min(1, Math.sqrt(h)));
}

export function bearingDeg(a, b) {
  const y = Math.sin(rad(b.lon - a.lon)) * Math.cos(rad(b.lat));
  const x = Math.cos(rad(a.lat)) * Math.sin(rad(b.lat)) - Math.sin(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.cos(rad(b.lon - a.lon));
  return (deg(Math.atan2(y, x)) + 360) % 360;
}

// 두 점 사이를 대권으로 잘게 나눈 점들 (경로 위 판정용)
export function samplePath(a, b, stepNm = 2) {
  const d = distNm(a, b);
  const n = Math.max(1, Math.ceil(d / stepNm));
  const pts = [];
  for (let i = 0; i <= n; i++) {
    const f = i / n;
    pts.push({ lat: a.lat + (b.lat - a.lat) * f, lon: a.lon + (b.lon - a.lon) * f, alongNm: d * f });
  }
  return pts;
}

// 점에서 경로(선분)까지 최단 거리와 출발점에서 따라간 거리
export function distToRouteNm(p, a, b) {
  const pts = samplePath(a, b, 1);
  let best = { distNm: Infinity, alongNm: 0 };
  for (const q of pts) {
    const d = distNm(p, q);
    if (d < best.distNm) best = { distNm: d, alongNm: q.alongNm };
  }
  return best;
}

// 다각형 안에 점이 있는지 (위도·경도 평면 근사, 짧은 거리에서 충분)
export function pointInPolygon(p, poly) {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const xi = Number(poly[i].lon), yi = Number(poly[i].lat);
    const xj = Number(poly[j].lon), yj = Number(poly[j].lat);
    const hit = yi > p.lat !== yj > p.lat && p.lon < ((xj - xi) * (p.lat - yi)) / (yj - yi) + xi;
    if (hit) inside = !inside;
  }
  return inside;
}

// 경로 띠(폭 corridorNm)가 다각형과 겹치는지:
// 경로 위 점이 다각형 안에 있거나, 다각형 꼭짓점이 경로에서 반폭 안에 있으면 겹침
export function routeHitsPolygon(a, b, poly, corridorNm = 25) {
  if (!Array.isArray(poly) || poly.length < 3) return false;
  const half = corridorNm / 2;
  for (const p of samplePath(a, b, 2)) if (pointInPolygon(p, poly)) return true;
  for (const v of poly) {
    const p = { lat: Number(v.lat), lon: Number(v.lon) };
    if (distToRouteNm(p, a, b).distNm <= half) return true;
  }
  return false;
}
