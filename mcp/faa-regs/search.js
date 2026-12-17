// 14 CFR Part 61·91, AIM 청크 BM25 검색 (Main Quest 4 자료 재사용, 미국 연방정부 공개 저작물)
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));
const STOP = new Set('a an the of to in on for and or be is are by with any as at from that this which shall may must not no it its each under than'.split(' '));
const tokens = (s) => String(s).toLowerCase().replace(/§/g, ' ').match(/\d+\.\d+|[a-z]+|\d+/g)?.filter((t) => !STOP.has(t)) || [];

let INDEX = null;
function load() {
  if (INDEX) return INDEX;
  const chunks = JSON.parse(readFileSync(join(here, 'chunks.json'), 'utf8'));
  const docs = chunks.map((c) => {
    const tf = new Map();
    for (const t of tokens(`${c.section} ${c.text}`)) tf.set(t, (tf.get(t) || 0) + 1);
    let len = 0;
    for (const v of tf.values()) len += v;
    return { c, tf, len, sec: (c.section.match(/§\s*([\d.]+)/) || [])[1] || null };
  });
  const df = new Map();
  for (const d of docs) for (const t of d.tf.keys()) df.set(t, (df.get(t) || 0) + 1);
  const avg = docs.reduce((a, d) => a + d.len, 0) / docs.length;
  INDEX = { docs, df, avg, N: docs.length };
  return INDEX;
}

export function searchRegulations({ query, k = 3 }) {
  const { docs, df, avg, N } = load();
  const q = [...new Set(tokens(query))];
  const secs = (String(query).match(/\b\d{2}\.\d{1,3}\b/g) || []);
  const K1 = 1.2, B = 0.75;
  const scored = [];
  for (const d of docs) {
    let s = 0;
    for (const t of q) {
      const f = d.tf.get(t);
      if (!f) continue;
      const idf = Math.log(1 + (N - df.get(t) + 0.5) / (df.get(t) + 0.5));
      s += idf * ((f * (K1 + 1)) / (f + K1 * (1 - B + (B * d.len) / avg)));
    }
    if (secs.includes(d.sec)) s += 8; // 조항 번호를 직접 물으면 그 조항 우선
    if (s > 0) scored.push({ s, d });
  }
  scored.sort((a, b) => b.s - a.s);
  return scored.slice(0, Math.min(5, Math.max(1, k))).map(({ s, d }) => ({
    id: d.c.id, source: d.c.source, section: d.c.section, para: d.c.para, url: d.c.url,
    text: d.c.text.length > 600 ? d.c.text.slice(0, 600) + '…' : d.c.text, score: Math.round(s * 100) / 100,
  }));
}
