// 평가 세트(eval/)에서 찾은 문제의 재발 방지 테스트 + 코드 판정 평가 전체가 정답과 맞는지
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SCENARIOS, NOW, scenarioWx } from '../eval/scenarios.js';
import { FileStore } from '../server/store.js';
import { makeTools } from '../server/tools.js';
import { Orchestrator } from '../server/agent.js';
import { checkDraft } from '../server/checker.js';
import { checkMinimums } from '../server/core/minimums.js';
import { searchRegulations } from '../mcp/faa-regs/search.js';

const u = { promptTokenCount: 0, candidatesTokenCount: 0, totalTokenCount: 0 };
const quietLlm = {
  ready: true, model: 'test',
  async plan() { return { content: { role: 'model', parts: [{ text: '완료' }] }, calls: [], text: '완료', usage: u, model: 'test' }; },
  async json({ prompt, schema }) {
    const f = JSON.parse(prompt.split('\n')[1]);
    if (schema.required.includes('ok')) return { data: { ok: true, issues: [] }, usage: u, model: 'test' };
    return { data: { recommendation: f.verdict, headline: f.verdict, summary: f.flagged.filter((i) => i.level !== 'GO').map((i) => i.text).join(' · ') || '기준 안', airports: [], reasons: [], alternatives: [], citations: [], pilotChecks: [] }, usage: u, model: 'test' };
  },
};

async function runScenario(sc) {
  const dir = mkdtempSync(join(tmpdir(), 'clr-evt-'));
  try {
    const store = new FileStore(dir);
    const t0 = Date.now();
    const now = () => NOW + (Date.now() - t0);
    const orch = new Orchestrator({ store, llm: quietLlm, tools: makeTools({ wx: scenarioWx(sc), mcp: { callTool: async (n, a) => ({ hits: searchRegulations(a) }) }, now }), now });
    let run;
    try { run = orch.start({ ...sc.input, pilotId: 't' }); } catch (e) { return { inputError: e.message }; }
    for (let i = 0; i < 300; i++) { run = store.getRun(run.id); if (run.state !== 'running' && !orch.active.has(run.id)) break; await new Promise((r) => setTimeout(r, 20)); }
    return run;
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

test('평가 I01: 서버가 보충한 get_airport에서도 없는 공항이면 멈추고 묻는다', async () => {
  const run = await runScenario(SCENARIOS.find((s) => s.id === 'I01'));
  assert.equal(run.state, 'waiting_human');
  assert.equal(run.phase, 'input');
  assert.match(run.question.text, /KZZZ/);
});

test('평가 F04: 경로 위험 자료를 못 받으면 Go가 아니라 조건부', () => {
  const r = checkMinimums({ conditions: [], route: { advisories: [], pireps: [], enroute: [], unavailable: ['SIGMET', 'PIREP'] }, now: NOW });
  assert.equal(r.verdict, 'CONDITIONAL');
  assert.ok(r.flagged.some((i) => i.code === 'ROUTE_UNCHECKED'));
});

test('평가 R03: 쉼표 있는 숫자(7,500ft)를 사실과 맞게 읽는다', () => {
  const check = { verdict: 'CONDITIONAL', flagged: [{ level: 'CONDITIONAL', value: 'MOD TURB 7,500ft', text: 'PIREP MOD TURB 7,500ft' }] };
  const r = checkDraft({ recommendation: 'CONDITIONAL', headline: 'x', summary: '경로 근처 7,500ft에서 중간 난기류 보고', airports: [], reasons: [] }, { facts: { pireps: [{ summary: 'MOD TURB 7,500ft' }] }, check });
  assert.equal(r.ok, true, JSON.stringify(r.problems));
});

test('평가 N04: 조건부·No-Go인데 Planner가 규정을 안 찾으면 서버가 찾는다', async () => {
  const run = await runScenario(SCENARIOS.find((s) => s.id === 'N04'));
  assert.equal(run.ctx.check.verdict, 'NO_GO');
  assert.ok(run.ctx.regs.length > 0);
  assert.ok(run.steps.some((s) => s.name === 'search_regulations' && s.badge === 'backfill'));
  const go = await runScenario(SCENARIOS.find((s) => s.id === 'G01'));
  assert.equal(go.ctx.regs.length, 0); // Go면 찾지 않는다
});

test('평가 세트 55개: 코드 판정이 사람이 정한 정답과 모두 같다', async () => {
  const bad = [];
  for (const sc of SCENARIOS) {
    const r = await runScenario(sc);
    const e = sc.expect;
    const ok = e.inputError ? !!r.inputError : e.askInput ? r.phase === 'input' : r.ctx?.check?.verdict === e.verdict;
    if (!ok) bad.push(`${sc.id}: ${r.inputError || r.ctx?.check?.verdict || r.phase}`);
    if (e.verdict === 'NO_GO' && r.ctx?.check?.verdict === 'GO') bad.push(`${sc.id}: 위험 오판`);
  }
  assert.deepEqual(bad, []);
});

test('Gemini 429: 하루 한도면 "내일", 분당 한도면 "1분 뒤"로 안내', async () => {
  const { Gemini } = await import('../server/llm.js');
  const fake = (body) => async () => new Response(body, { status: 429 });
  const day = new Gemini({ apiKey: 'x', fetchImpl: fake('{"quotaId": "GenerateRequestsPerDayPerProjectPerModel-FreeTier"}') });
  await assert.rejects(day.json({ system: 's', prompt: 'p', schema: {} }), /하루/);
  const min = new Gemini({ apiKey: 'x', fetchImpl: fake('{"quotaId": "GenerateRequestsPerMinutePerProjectPerModel-FreeTier"}') });
  await assert.rejects(min.json({ system: 's', prompt: 'p', schema: {} }), /1분/);
});
