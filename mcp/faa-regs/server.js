#!/usr/bin/env node
// faa-regs MCP 서버 (stdio, JSON-RPC 2.0, 줄 단위 메시지). 의존성 없이 MCP 기본 메서드만 구현한다.
// Claude Desktop·Claude Code 같은 다른 MCP 클라이언트에서도 그대로 붙여 쓸 수 있다.
import { createInterface } from 'node:readline';
import { searchRegulations } from './search.js';

const TOOLS = [{
  name: 'search_regulations',
  description: 'FAA 규정(14 CFR Part 61·91)과 AIM에서 관련 조항을 찾는다. 조항 번호·원문 일부·eCFR 링크를 돌려준다.',
  inputSchema: {
    type: 'object',
    properties: {
      query: { type: 'string', description: '영어 검색어 또는 조항 번호. 예: "basic VFR weather minimums 91.155"' },
      k: { type: 'integer', minimum: 1, maximum: 5, description: '돌려받을 조항 수(기본 3)' },
    },
    required: ['query'],
  },
}];

const send = (msg) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...msg }) + '\n');

function handle(req) {
  const { id, method, params } = req;
  if (method === 'initialize') {
    return send({ id, result: { protocolVersion: params?.protocolVersion || '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'faa-regs', version: '0.1.0' } } });
  }
  if (method === 'notifications/initialized' || id === undefined) return; // 알림은 답하지 않는다
  if (method === 'ping') return send({ id, result: {} });
  if (method === 'tools/list') return send({ id, result: { tools: TOOLS } });
  if (method === 'tools/call') {
    if (params?.name !== 'search_regulations') return send({ id, error: { code: -32602, message: `알 수 없는 도구: ${params?.name}` } });
    const q = params.arguments?.query;
    if (!q || typeof q !== 'string') return send({ id, result: { isError: true, content: [{ type: 'text', text: 'query가 필요합니다.' }] } });
    const hits = searchRegulations({ query: q, k: params.arguments?.k ?? 3 });
    return send({ id, result: { content: [{ type: 'text', text: JSON.stringify({ hits }) }], structuredContent: { hits } } });
  }
  send({ id, error: { code: -32601, message: `지원하지 않는 메서드: ${method}` } });
}

createInterface({ input: process.stdin }).on('line', (line) => {
  if (!line.trim()) return;
  let req;
  try { req = JSON.parse(line); } catch { return send({ id: null, error: { code: -32700, message: 'JSON 해석 실패' } }); }
  try { handle(req); } catch (e) { send({ id: req.id ?? null, error: { code: -32603, message: e.message } }); }
});
