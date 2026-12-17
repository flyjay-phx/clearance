// 경로 지도 (SVG, 외부 지도 없음). 위도·경도를 등거리 원통 투영으로 그린다.
import { esc } from './lib.js';

const NM_PER_DEG = 60;

export function routeMap({ dep, arr, points = {}, corridorNm = 25, alternates = [], pireps = [], enroute = [], light = false, w = 360, h = 260 }) {
  const P = (id) => points[id];
  const a = P(dep), b = P(arr);
  if (!a || !b) return `<div class="empty">공항 좌표를 받으면 지도가 그려집니다.</div>`;
  const pts = [a, b, ...alternates.map((x) => P(x.icao)).filter(Boolean), ...pireps, ...enroute].filter((p) => p?.lat != null);
  const lat0 = (a.lat + b.lat) / 2;
  const k = Math.cos((lat0 * Math.PI) / 180);
  const xs = pts.map((p) => p.lon * k), ys = pts.map((p) => p.lat);
  const padDeg = 0.25;
  let minX = Math.min(...xs) - padDeg, maxX = Math.max(...xs) + padDeg, minY = Math.min(...ys) - padDeg, maxY = Math.max(...ys) + padDeg;
  const s = Math.min((w - 30) / (maxX - minX), (h - 30) / (maxY - minY));
  const cx = (minX + maxX) / 2, cy = (minY + maxY) / 2;
  const X = (p) => (w / 2 + (p.lon * k - cx) * s).toFixed(1);
  const Y = (p) => (h / 2 - (p.lat - cy) * s).toFixed(1);
  const pxPerNm = s / NM_PER_DEG;
  const C = light
    ? { bg: '#EEF2F7', grid: '#D9E0EA', corr: '#11182714', line: '#92400E', ap: '#15803D', tx: '#111827', mut: '#6B7280', alt: '#15803D', pi: '#DC2626' }
    : { bg: '#0D1422', grid: '#16213A', corr: '#F5B5441A', line: '#F5B544', ap: '#3CCF7A', tx: '#E7EDF7', mut: '#8B98AE', alt: '#3CCF7A', pi: '#FF5A5A' };
  const scaleNm = 20, scalePx = scaleNm * pxPerNm;
  const label = (p, t, color, dy = -8) => `<text x="${X(p)}" y="${(Number(Y(p)) + dy).toFixed(1)}" fill="${color}" font-size="10" font-family="JetBrains Mono,monospace" text-anchor="middle">${esc(t)}</text>`;
  let g = '';
  for (let i = 1; i < 6; i++) g += `<line x1="${(w * i) / 6}" y1="0" x2="${(w * i) / 6}" y2="${h}" stroke="${C.grid}"/><line x1="0" y1="${(h * i) / 6}" x2="${w}" y2="${(h * i) / 6}" stroke="${C.grid}"/>`;
  g += `<line x1="${X(a)}" y1="${Y(a)}" x2="${X(b)}" y2="${Y(b)}" stroke="${C.corr}" stroke-width="${Math.max(8, corridorNm * pxPerNm).toFixed(1)}" stroke-linecap="round"/>`;
  g += `<line x1="${X(a)}" y1="${Y(a)}" x2="${X(b)}" y2="${Y(b)}" stroke="${C.line}" stroke-width="2" stroke-dasharray="5 4"/>`;
  for (const alt of alternates) {
    const p = P(alt.icao);
    if (!p) continue;
    g += `<line x1="${X(a)}" y1="${Y(a)}" x2="${X(p)}" y2="${Y(p)}" stroke="${C.alt}" stroke-width="1.2" stroke-dasharray="2 3" opacity=".8"/>`;
    g += `<circle cx="${X(p)}" cy="${Y(p)}" r="4" fill="${C.alt}"/>` + label(p, `${alt.icao} 대체 후보`, C.mut);
  }
  for (const e of enroute) g += `<rect x="${Number(X(e)) - 3}" y="${Number(Y(e)) - 3}" width="6" height="6" fill="${e.category === 'VFR' ? C.ap : C.pi}"/>` + label(e, `${e.icao} ${e.category}`, C.mut, 14);
  for (const r of pireps) g += `<path d="M${X(r)} ${Number(Y(r)) - 6} l6 10 h-12z" fill="${r.severity >= 2 ? C.pi : C.mut}"/>` + label(r, `PIREP ${r.summary}`, C.mut, 16);
  g += `<circle cx="${X(a)}" cy="${Y(a)}" r="6" fill="${C.ap}" stroke="${C.bg}" stroke-width="2"/>` + label(a, dep, C.tx, 18);
  g += `<circle cx="${X(b)}" cy="${Y(b)}" r="6" fill="${C.ap}" stroke="${C.bg}" stroke-width="2"/>` + label(b, arr, C.tx, -10);
  g += `<line x1="${w - 14 - scalePx}" y1="${h - 12}" x2="${w - 14}" y2="${h - 12}" stroke="${C.mut}" stroke-width="2"/><text x="${w - 14 - scalePx / 2}" y="${h - 16}" fill="${C.mut}" font-size="9" text-anchor="middle" font-family="JetBrains Mono,monospace">${scaleNm}nm</text>`;
  g += `<path d="M${w - 16} 26 l0 -14 m-4 4 l4 -4 l4 4" stroke="${C.mut}" fill="none"/><text x="${w - 16}" y="36" fill="${C.mut}" font-size="9" text-anchor="middle">N</text>`;
  return `<svg class="rmap" viewBox="0 0 ${w} ${h}" role="img" aria-label="${esc(dep)}에서 ${esc(arr)}까지 경로 지도, 폭 ${corridorNm}해리" style="background:${C.bg}">${g}</svg>`;
}
