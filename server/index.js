// Clearance 서버 (node:http, 의존성 없음). API + SSE + 정적 파일.
import { createServer } from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { existsSync, readFileSync } from 'node:fs';
import { join, extname, normalize, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { WxService, InputError } from './wx.js';
import { Gemini, AiError } from './llm.js';
import { McpClient } from './mcp-client.js';
import { makeTools } from './tools.js';
import { FileStore } from './store.js';
import { Orchestrator, publicRun, publicBrief, getSignView, signBrief } from './agent.js';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
if (existsSync(join(root, '.env')) && process.loadEnvFile) process.loadEnvFile(join(root, '.env'));
// 로컬 시험용: 다른 과제 폴더의 .env에서 AI 키 한 줄만 빌려 온다(PORT 등 다른 값은 가져오지 않음)
if (!process.env.GEMINI_API_KEY && process.env.KEY_FROM && existsSync(process.env.KEY_FROM)) {
  const line = readFileSync(process.env.KEY_FROM, 'utf8').split(/\r?\n/).find((l) => l.startsWith('GEMINI_API_KEY='));
  if (line) process.env.GEMINI_API_KEY = line.slice('GEMINI_API_KEY='.length).trim().replace(/^["']|["']$/g, '');
}

// 로컬 시험용: 다른 과제 .env에서 DATABASE_URL 한 줄만 빌려 온다
if (!process.env.DATABASE_URL && process.env.DB_FROM && existsSync(process.env.DB_FROM)) {
  const line = readFileSync(process.env.DB_FROM, 'utf8').split(/\r?\n/).find((l) => l.startsWith('DATABASE_URL='));
  if (line) process.env.DATABASE_URL = line.slice('DATABASE_URL='.length).trim().replace(/^["']|["']$/g, '');
}

export function createApp({ store, llm, wx, mcp, now } = {}) {
  store ||= new FileStore(process.env.DATA_DIR || join(root, 'data'));
  llm ||= new Gemini();
  wx ||= new WxService({ mode: process.env.WX_MODE || 'live', fixtureFile: process.env.WX_FIXTURE || null });
  mcp ||= new McpClient();
  const subs = new Map(); // runId → Set<res>
  const onEvent = (id, ev) => { for (const res of subs.get(id) || []) res.write(`event: ${ev.type}\ndata: ${JSON.stringify(ev)}\n\n`); };
  const orch = new Orchestrator({ store, llm, tools: makeTools({ wx, mcp, now }), now, onEvent });

  // 서버가 재시작되면 실행 중이던 것을 마지막 저장 단계부터 이어간다 (PRD 5-2)
  for (const r of store.listRuns(200)) if (r.state === 'running') orch.drive(r.id);

  const json = (res, code, body) => { res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(body)); };
  const readBody = (req) => new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (c) => { chunks.push(c); size += c.length; if (size > 50e3) { reject(new InputError('요청이 너무 큽니다.')); req.destroy(); } });
    // 조각을 다 모은 뒤 한 번에 UTF-8로 풀어야 한글이 조각 경계에서 깨지지 않는다
    req.on('end', () => { const s = Buffer.concat(chunks).toString('utf8'); try { resolve(s ? JSON.parse(s) : {}); } catch { reject(new InputError('JSON 형식이 아닙니다.')); } });
  });

  const routes = [
    ['GET', /^\/api\/health$/, () => ({ ok: true, ai: llm.ready, model: llm.model, store: store.constructor.name === 'PgStore' ? 'supabase' : 'file' })],
    ['POST', /^\/api\/runs$/, async (req) => publicRun(orch.start(await readBody(req)))],
    ['GET', /^\/api\/runs$/, () => store.listRuns(50).map((r) => ({ id: r.id, createdAt: r.createdAt, plan: { dep: r.plan.dep, arr: r.plan.arr, etd: r.plan.etd }, state: r.state, phase: r.phase, verdict: r.ctx?.check?.verdict || null, decision: r.approvals?.at(-1)?.decision || null, counters: r.counters, stopReason: r.stopReason }))],
    ['GET', /^\/api\/runs\/([\w-]+)$/, (req, m) => { const r = store.getRun(m[1]); if (!r) throw new InputError('실행을 찾지 못했습니다.'); return publicRun(r); }],
    ['POST', /^\/api\/runs\/([\w-]+)\/approve$/, async (req, m) => publicRun(orch.approve(m[1], await readBody(req)))],
    ['GET', /^\/api\/briefs\/([\w-]+)$/, (req, m) => { const b = store.getBrief(m[1]); if (!b) throw new InputError('브리핑을 찾지 못했습니다.'); return publicBrief(b); }],
    // ⓗ3 교관 공유: 학생이 미리보기를 보고 누를 때만 링크를 만든다(메일 발송 키가 없으면 링크 복사로 대신)
    ['POST', /^\/api\/briefs\/([\w-]+)\/share$/, async (req, m) => {
      const b = store.getBrief(m[1]);
      if (!b) throw new InputError('브리핑을 찾지 못했습니다.');
      if (b.sign.status === 'not_required') throw new InputError('자가용 조종사 브리핑은 교관 서명이 필요 없습니다.');
      const body = await readBody(req);
      if (body.confirm !== true) throw new InputError('미리보기를 확인한 뒤 보내기를 눌러 주세요(confirm: true).');
      const link = `${process.env.PUBLIC_URL || `http://${req.headers.host}`}/sign/${b.sign.token}`;
      b.shares = [...(b.shares || []), { at: new Date().toISOString(), to: String(body.to || '').slice(0, 120) || null, via: 'link' }];
      store.saveBrief(b);
      return { link, expiresAt: b.sign.expiresAt, via: 'link', note: '메일 발송은 아직 연결하지 않아 링크를 직접 전달해 주세요.' };
    }],
    ['GET', /^\/api\/sign\/([\w-]+)$/, (req, m) => getSignView(store, m[1])],
    ['POST', /^\/api\/sign\/([\w-]+)$/, async (req, m) => signBrief(store, m[1], await readBody(req))],
  ];

  return createServer(async (req, res) => {
    const url = new URL(req.url, 'http://x');
    try {
      // 실시간 실행 기록 (SSE)
      const sm = req.method === 'GET' && url.pathname.match(/^\/api\/runs\/([\w-]+)\/stream$/);
      if (sm) {
        const run = store.getRun(sm[1]);
        if (!run) return json(res, 404, { error: '실행을 찾지 못했습니다.' });
        res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-store', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
        res.write(`event: run\ndata: ${JSON.stringify({ type: 'run', run: publicRun(run) })}\n\n`);
        if (!subs.has(sm[1])) subs.set(sm[1], new Set());
        subs.get(sm[1]).add(res);
        const ping = setInterval(() => res.write(': ping\n\n'), 15000);
        req.on('close', () => { clearInterval(ping); subs.get(sm[1])?.delete(res); });
        return;
      }
      for (const [method, re, fn] of routes) {
        const m = url.pathname.match(re);
        if (m && req.method === method) return json(res, 200, await fn(req, m));
      }
      if (url.pathname.startsWith('/api/')) return json(res, 404, { error: '없는 주소입니다.' });
      return serveStatic(url.pathname, res);
    } catch (e) {
      const code = e instanceof InputError ? 400 : e instanceof AiError ? e.status : 500;
      if (code === 500) console.error(e);
      return json(res, code, { error: code === 500 ? '서버 오류가 났습니다.' : e.message });
    }
  });
}

const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.json': 'application/json', '.woff2': 'font/woff2' };
async function serveStatic(pathname, res) {
  const pub = join(root, 'public');
  let p = normalize(join(pub, decodeURIComponent(pathname)));
  if (!p.startsWith(pub)) { res.writeHead(403); return res.end(); }
  try { if ((await stat(p)).isDirectory()) p = join(p, 'index.html'); } catch { p = join(pub, 'index.html'); } // 화면 주소(/sign/…)는 index.html
  try {
    const body = await readFile(p);
    res.writeHead(200, { 'Content-Type': TYPES[extname(p)] || 'application/octet-stream' });
    res.end(body);
  } catch { res.writeHead(404); res.end('not found'); }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === normalize(process.argv[1])) {
  const port = Number(process.env.PORT || 5190);
  // DATABASE_URL이 있으면 Supabase(cl_ 표), 없으면 로컬 JSON 파일
  let store;
  if (process.env.DATABASE_URL) {
    const { PgStore } = await import('./store-pg.js');
    store = await PgStore.open(process.env.DATABASE_URL);
    console.log(`[db] Supabase 연결 · 실행 ${store.runs.size}건 불러옴`);
  }
  createApp({ store }).listen(port, () => console.log(`Clearance http://localhost:${port}`));
}
