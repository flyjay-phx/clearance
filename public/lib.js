// 공통 도구: 이스케이프, API, 시각 표기, 판정 배지
export const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
export const $ = (sel, root = document) => root.querySelector(sel);
export const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

export async function api(path, { method = 'GET', body } = {}) {
  const res = await fetch(path, { method, headers: body ? { 'Content-Type': 'application/json' } : undefined, body: body ? JSON.stringify(body) : undefined });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `요청 실패 (${res.status})`);
  return data;
}

export const z = (iso) => (iso ? new Date(iso).toISOString().slice(11, 16) + 'Z' : '—');
export const dz = (iso) => (iso ? new Date(iso).toISOString().slice(5, 10).replace('-', '/') + ' ' + z(iso) : '—');
export const n0 = (v) => (v == null ? '—' : Number(v).toLocaleString('en-US'));
export const sec = (ms) => (ms == null ? '' : ms < 1000 ? `${ms}ms` : `${(ms / 1000).toFixed(1)}s`);
export const usd = (v) => `$${(v || 0).toFixed(4)}`;
export const hm = (min) => (min == null ? '—' : `${min < 0 ? '−' : ''}${Math.floor(Math.abs(min) / 60)}h${String(Math.abs(min) % 60).padStart(2, '0')}m`);

export const VERDICT = {
  GO: { cls: 'v-go', btn: 'go', ko: 'Go', icon: '✓', long: 'Go 권고' },
  CONDITIONAL: { cls: 'v-cond', btn: 'cond', ko: '조건부', icon: '!', long: '조건부 권고' },
  NO_GO: { cls: 'v-nogo', btn: 'nogo', ko: 'No-Go', icon: '✕', long: 'No-Go 권고' },
};
export const vchip = (v, text) => (v ? `<span class="chip ${VERDICT[v]?.cls || ''}">${esc(text || VERDICT[v]?.ko || v)}</span>` : '');
export const catChip = (c) => (c ? `<span class="chip cat-${esc(c)}">${esc(c)}</span>` : '');
export const CODE_KO = {
  CROSSWIND: '측풍', DEMOCROSSWIND: '기종 시연 측풍', CEILING: '운고', VISIBILITY: '시정', GUSTSPREAD: '돌풍 차이', LEGAL: '법정 최저(91.155)', THUNDER: '뇌우', ICING: '어는 강수',
  MISSING_METAR: '관측 없음', STALE: '오래된 관측', NO_FORECAST: '예보 없음', DENSITY_ALT: '밀도 고도', DAYLIGHT: '일몰', FUEL: '연료 예비',
  AIRMET: 'AIRMET', SIGMET: 'SIGMET', CONVECTIVE: '대류 SIGMET', PIREP: 'PIREP', ENROUTE: '경로 위 관측', ROUTE_UNCHECKED: '경로 위험 확인 못함',
};
export const LEVEL_COLOR = { GO: 'var(--go)', CONDITIONAL: 'var(--cond)', NO_GO: 'var(--nogo)' };

// 초안 문장 속 ISO 시각을 17:45Z 꼴로 줄인다
export const tidy = (s) => esc(String(s ?? '').replace(/\d{4}-\d{2}-\d{2}T(\d{2}:\d{2})(?::\d{2}(?:\.\d+)?)?Z/g, '$1Z'));

export function navigate(path) {
  history.pushState({}, '', path);
  window.dispatchEvent(new Event('route'));
}

// 바람 원문 조각을 강조한 원문 (D: 숫자 출처 원문 강조)
export function markRaw(raw, token) {
  if (!raw) return '';
  if (!token || !raw.includes(token)) return esc(raw);
  const i = raw.indexOf(token);
  return esc(raw.slice(0, i)) + `<mark>${esc(token)}</mark>` + esc(raw.slice(i + token.length));
}
