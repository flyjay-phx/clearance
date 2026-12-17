import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { KDVT, KPRC, KSEZ } from './fixtures.js';
import { FileStore } from '../server/store.js';
import { makeTools } from '../server/tools.js';
import { Orchestrator, getSignView, signBrief } from '../server/agent.js';
import { searchRegulations } from '../mcp/faa-regs/search.js';
import { createApp } from '../server/index.js';

// ── 시안 시나리오 자료 (12/14 21:42Z에 다음 날 아침 비행 준비) ──
const z = (d, h, m = 0) => Date.UTC(2026, 11, d, h, m);
const NOW = z(14, 21, 42);
const s = (ms) => ms / 1000;
const TAF = {
  KPRC: { icaoId: 'KPRC', validTimeFrom: s(z(14, 21)), validTimeTo: s(z(16, 0)), rawTAF: 'TAF KPRC 142040Z 1421/1524 24010KT P6SM FEW080 TEMPO 1517/1521 25018G25KT', lat: KPRC.lat, lon: KPRC.lon,
    fcsts: [{ timeFrom: s(z(14, 21)), timeTo: s(z(16, 0)), fcstChange: null, wdir: 240, wspd: 10, visib: '6+', clouds: [{ cover: 'FEW', base: 8000 }] }, { timeFrom: s(z(15, 17)), timeTo: s(z(15, 21)), fcstChange: 'TEMPO', wdir: 250, wspd: 18, wgst: 25, clouds: [] }] },
  KDVT: { icaoId: 'KDVT', validTimeFrom: s(z(14, 21)), validTimeTo: s(z(16, 0)), rawTAF: 'TAF KDVT 142040Z 1421/1524 26008KT P6SM SKC', lat: KDVT.lat, lon: KDVT.lon, fcsts: [{ timeFrom: s(z(14, 21)), timeTo: s(z(16, 0)), wdir: 260, wspd: 8, visib: '6+', clouds: [{ cover: 'SKC' }] }] },
  KSEZ: { icaoId: 'KSEZ', validTimeFrom: s(z(14, 21)), validTimeTo: s(z(16, 0)), rawTAF: 'TAF KSEZ 142040Z 1421/1524 03008KT P6SM SKC', lat: KSEZ.lat, lon: KSEZ.lon, fcsts: [{ timeFrom: s(z(14, 21)), timeTo: s(z(16, 0)), wdir: 30, wspd: 8, visib: '6+', clouds: [{ cover: 'SKC' }] }] },
};
const METAR = {
  KDVT: { icaoId: 'KDVT', obsTime: s(z(14, 21, 24)), wdir: 260, wspd: 8, visib: '10+', clouds: [{ cover: 'CLR' }], temp: 18, dewp: -3, altim: 1018, elev: 443, rawOb: 'METAR KDVT 142124Z 26008KT 10SM CLR 18/M03 A3006' },
  KPRC: { icaoId: 'KPRC', obsTime: s(z(14, 20, 56)), wdir: 240, wspd: 12, wgst: 16, visib: '10+', clouds: [{ cover: 'FEW', base: 8000 }], temp: 12, dewp: -6, altim: 1017, elev: 1538, rawOb: 'METAR KPRC 142056Z 24012G16KT 10SM FEW080 12/M06 A3002' },
  KSEZ: { icaoId: 'KSEZ', obsTime: s(z(14, 21, 15)), wdir: 30, wspd: 6, visib: '10+', clouds: [{ cover: 'CLR' }], temp: 10, dewp: -5, altim: 1018, elev: 1472, rawOb: 'METAR KSEZ 142115Z 03006KT 10SM CLR' },
};
const AIRPORT = { KDVT, KPRC, KSEZ };

function fakeWx({ failMetar = false } = {}) {
  const calls = [];
  const byIds = (tbl) => (ids) => { calls.push(ids.join(',')); return Promise.resolve(ids.map((i) => tbl[i]).filter(Boolean)); };
  return {
    calls,
    metars: failMetar ? () => Promise.reject(new Error('기상 서버 응답 503')) : byIds(METAR),
    tafs: byIds(TAF), airports: byIds(AIRPORT),
    tafsInBox: () => Promise.resolve(Object.values(TAF)),
    stationsInBox: () => Promise.resolve([]),
    sigmets: () => Promise.resolve([]), gairmets: () => Promise.resolve([]), pireps: () => Promise.resolve([]),
  };
}
const fakeMcp = { callTool: async (name, args) => ({ hits: searchRegulations(args) }) };

// 대본대로 움직이는 가짜 LLM. planTurns: [[{name,args}], ...] (빈 배열 = 완료), writer: (facts, n) => draft
function fakeLlm({ planTurns = [], writer, review = () => ({ ok: true, issues: [] }), fail = false } = {}) {
  let p = 0, w = 0;
  const u = { promptTokenCount: 1000, candidatesTokenCount: 200, totalTokenCount: 1200 };
  return {
    ready: true, model: 'fake',
    async plan() {
      if (fail) throw new Error('AI 서버 오류 (500)');
      const calls = planTurns[p++] || [];
      return { content: { role: 'model', parts: calls.length ? calls.map((c) => ({ functionCall: c })) : [{ text: '완료: 확인 끝' }] }, calls, text: calls.length ? `${calls[0].name} 부르는 이유` : '완료: 확인 끝', usage: u, model: 'fake' };
    },
    async json({ prompt, schema }) {
      if (fail) throw new Error('AI 서버 오류 (500)');
      const facts = JSON.parse(prompt.split('\n')[1]);
      if (schema.required.includes('ok')) return { data: review(facts), usage: u, model: 'fake' };
      return { data: writer(facts, w++), usage: u, model: 'fake' };
    },
  };
}

// 사실만 쓰는 정직한 Writer
const honest = (f) => ({
  recommendation: f.verdict,
  headline: `${f.plan.dep}→${f.plan.arr} ${f.verdict}`,
  summary: f.flagged.filter((i) => i.level !== 'GO').map((i) => i.text).join(' · ') || '모든 항목이 기준 안입니다.',
  airports: f.airports.map((a) => ({ icao: a.icao, text: a.metar || '관측 없음' })),
  reasons: f.flagged.map((i) => i.text),
  alternatives: (f.window?.windows || []).map((w) => ({ kind: 'time', text: `${w.etd.slice(11, 16)}Z 출발이면 ${w.verdict}` })),
  citations: f.regs.slice(0, 1).map((r) => ({ id: r.id, why: '근거' })),
  pilotChecks: ['NOTAM·TFR'],
});

const PLAN_FULL = [
  [{ name: 'get_weather', args: { icaos: ['KDVT', 'KPRC'] } }, { name: 'get_airport', args: { icaos: ['KDVT', 'KPRC'] } }],
  [{ name: 'compute_conditions', args: { icao: 'KDVT', role: 'dep' } }, { name: 'compute_conditions', args: { icao: 'KPRC', role: 'arr' } }, { name: 'get_route_hazards', args: {} }, { name: 'compute_daylight_fuel', args: {} }],
  [{ name: 'check_minimums', args: {} }],
  [{ name: 'find_window', args: {} }, { name: 'search_regulations', args: { query: 'basic VFR weather minimums 91.155' } }],
  [],
];
const INPUT = { dep: 'KDVT', arr: 'KPRC', etd: new Date(z(15, 17, 45)).toISOString(), durationMin: 45, fuelOnboardMin: 120, pilotId: 'stu1' };

function setup(llmOpts, wxOpts) {
  const dir = mkdtempSync(join(tmpdir(), 'clr-'));
  const store = new FileStore(dir);
  const orch = new Orchestrator({ store, llm: fakeLlm(llmOpts), tools: makeTools({ wx: fakeWx(wxOpts), mcp: fakeMcp, now: () => NOW }), now: () => NOW });
  return { dir, store, orch, done: () => rmSync(dir, { recursive: true, force: true }) };
}
async function settle(store, id) {
  for (let i = 0; i < 200; i++) {
    const r = store.getRun(id);
    if (r.state !== 'running') return r;
    await new Promise((res) => setTimeout(res, 5));
  }
  throw new Error('실행이 끝나지 않음');
}

test('전체 흐름: 조건부 판정 → 대안 시각 → 승인 대기 → 확정·저장 → 교관 서명·기준 잠금', async () => {
  const { store, orch, done } = setup({ planTurns: PLAN_FULL, writer: honest });
  try {
    const run = await settle(store, orch.start(INPUT).id);
    assert.equal(run.state, 'waiting_human');
    assert.equal(run.phase, 'approval');
    assert.equal(run.ctx.check.verdict, 'CONDITIONAL');
    assert.ok(run.ctx.window.windows.some((w) => w.etd.startsWith('2026-12-15T15:45')));
    assert.equal(run.steps.filter((x) => x.badge === 'backfill').length, 0, 'Planner가 다 불렀으면 보충 없음');
    assert.ok(run.steps.some((x) => x.actor === 'Checker' && x.badge === 'pass'));
    assert.equal(run.counters.tools, 9);
    assert.ok(run.counters.llm <= 12);

    assert.throws(() => orch.approve(run.id, { decision: 'GO' }), /사유/);
    const fin = orch.approve(run.id, { decision: 'CONDITIONAL' });
    assert.equal(fin.state, 'done');
    const brief = store.getBrief(fin.briefId);
    assert.equal(brief.sign.status, 'pending');
    assert.equal(brief.verdict, 'CONDITIONAL');

    const view = getSignView(store, brief.sign.token, NOW);
    assert.equal(view.brief.sign.token, undefined, '토큰은 화면에 다시 내보내지 않음');
    assert.throws(() => signBrief(store, brief.sign.token, { action: 'reject', name: 'J. Smith' }, NOW), /메모/);
    signBrief(store, brief.sign.token, { action: 'sign', name: 'J. Smith CFI', minimums: { xwindKt: 8 } }, NOW);
    assert.equal(store.getBrief(brief.id).sign.status, 'signed');
    assert.equal(store.getProfile('stu1').locked.xwindKt, 8);
    assert.throws(() => signBrief(store, brief.sign.token, { action: 'sign', name: 'J. Smith' }, NOW), /이미/);
    assert.throws(() => getSignView(store, brief.sign.token, NOW + 8 * 864e5) && signBrief(store, 'nope', { action: 'sign', name: 'x' }), /찾지/);

    // 같은 학생이 다음 실행에서 측풍 기준을 12kt로 느슨하게 넣으면 교관 값 8kt로 잠김
    const run2 = orch.start({ ...INPUT, profile: { xwindKt: 12 } });
    assert.equal(run2.plan.profile.xwindKt, 8);
    assert.ok(run2.steps.some((x) => x.name === '교관 기준 잠금'));
    await settle(store, run2.id);
  } finally { done(); }
});

test('Planner가 아무 도구도 안 부르면 서버가 필수 계산을 보충', async () => {
  const { store, orch, done } = setup({ planTurns: [[]], writer: honest });
  try {
    const run = await settle(store, orch.start(INPUT).id);
    assert.equal(run.ctx.check.verdict, 'CONDITIONAL');
    const filled = run.steps.filter((x) => x.badge === 'backfill').map((x) => x.name);
    assert.deepEqual(filled, ['get_weather', 'get_airport', 'compute_conditions', 'compute_conditions', 'get_route_hazards', 'compute_daylight_fuel', 'check_minimums', 'search_regulations']); // 조건부라 규정 검색도 보충
  } finally { done(); }
});

test('Planner가 판정 뒤에 자료를 바꾸면 판정을 다시 돌림', async () => {
  const turns = [PLAN_FULL[0], [PLAN_FULL[1][0], PLAN_FULL[1][1]], [{ name: 'check_minimums', args: {} }], [{ name: 'compute_daylight_fuel', args: {} }], []];
  const { store, orch, done } = setup({ planTurns: turns, writer: honest });
  try {
    const run = await settle(store, orch.start(INPUT).id);
    const last = run.steps.filter((x) => x.name === 'check_minimums').at(-1);
    assert.equal(last.badge === 'backfill' || last.actor === 'orchestrator', true);
  } finally { done(); }
});

test('같은 도구·같은 인자 3번이면 루프 종료, 2번째는 캐시', async () => {
  const same = [{ name: 'get_weather', args: { icaos: ['KDVT', 'KPRC'] } }];
  const { store, orch, done } = setup({ planTurns: [same, same, same, same], writer: honest });
  try {
    const run = await settle(store, orch.start(INPUT).id);
    assert.ok(run.steps.some((x) => x.badge === 'cache'));
    assert.match(run.stopReason, /3회/);
    assert.equal(run.state, 'waiting_human', '멈춰도 보충 계산 후 승인 대기로 감');
  } finally { done(); }
});

test('find_window는 실행당 1번만', async () => {
  const turns = [...PLAN_FULL.slice(0, 3), [{ name: 'find_window', args: {} }], [{ name: 'find_window', args: { hours: 4 } }], []];
  const { store, orch, done } = setup({ planTurns: turns, writer: honest });
  try {
    const run = await settle(store, orch.start(INPUT).id);
    assert.equal(run.steps.filter((x) => x.name === 'find_window' && !x.error).length, 1);
    assert.match(JSON.stringify(run.contents.at(-2)), /한 번만/);
  } finally { done(); }
});

test('Checker: 지어낸 숫자·바꾼 권고는 되돌려 고쳐 쓰게 함', async () => {
  const writer = (f, n) => (n === 0 ? { ...honest(f), recommendation: 'GO', summary: '측풍은 7.5kt로 문제없습니다.' } : honest(f));
  const { store, orch, done } = setup({ planTurns: PLAN_FULL, writer });
  try {
    const run = await settle(store, orch.start(INPUT).id);
    const checks = run.steps.filter((x) => x.actor === 'Checker');
    assert.equal(checks[0].badge, 'fail');
    assert.ok(checks[0].output.problems.some((p) => p.type === 'verdict'));
    assert.ok(checks[0].output.problems.some((p) => p.text.includes('7.5kt')));
    assert.equal(checks[1].badge, 'pass');
    assert.equal(run.writeRounds, 1);
    assert.equal(run.draft.recommendation, 'CONDITIONAL');
  } finally { done(); }
});

test('Checker를 끝내 통과 못하면 표만 보여 주고 사람에게 넘김', async () => {
  const { store, orch, done } = setup({ planTurns: PLAN_FULL, writer: (f) => ({ ...honest(f), summary: '측풍 99kt' }) });
  try {
    const run = await settle(store, orch.start(INPUT).id);
    assert.equal(run.tableOnly, true);
    assert.equal(run.draft, null);
    assert.equal(run.state, 'waiting_human');
    assert.equal(run.steps.filter((x) => x.actor === 'Writer').length, 3);
  } finally { done(); }
});

test('초과 항목(12.1kt)을 빠뜨린 초안은 실패', async () => {
  const { store, orch, done } = setup({ planTurns: PLAN_FULL, writer: (f, n) => (n === 0 ? { ...honest(f), summary: '조건부입니다.', reasons: [] } : honest(f)) });
  try {
    const run = await settle(store, orch.start(INPUT).id);
    const first = run.steps.find((x) => x.actor === 'Checker');
    assert.ok(first.output.problems.some((p) => p.type === 'missing' && p.text.includes('12.1')));
  } finally { done(); }
});

test('AI가 전부 실패해도 계산은 끝나고 표만으로 승인 대기', async () => {
  const { store, orch, done } = setup({ fail: true });
  try {
    const run = await settle(store, orch.start(INPUT).id);
    assert.equal(run.ctx.check.verdict, 'CONDITIONAL');
    assert.equal(run.tableOnly, true);
    assert.equal(run.state, 'waiting_human');
  } finally { done(); }
});

test('출발 METAR를 못 받으면 No-Go (필수 정보 없음)', async () => {
  const { store, orch, done } = setup({ planTurns: PLAN_FULL, writer: honest }, { failMetar: true });
  try {
    const run = await settle(store, orch.start({ ...INPUT, etd: new Date(NOW + 30 * 60e3).toISOString() }).id);
    assert.equal(run.ctx.check.verdict, 'NO_GO');
    assert.ok(run.ctx.check.flagged.some((i) => i.code === 'MISSING_METAR'));
  } finally { done(); }
});

test('입력 검사: 잘못된 코드·지난 시각·너무 먼 시각', () => {
  const { orch, done } = setup({});
  try {
    assert.throws(() => orch.start({ ...INPUT, dep: 'DVT' }), /4글자/);
    assert.throws(() => orch.start({ ...INPUT, etd: new Date(NOW - 3600e3).toISOString() }), /지났/);
    assert.throws(() => orch.start({ ...INPUT, etd: new Date(NOW + 40 * 3600e3).toISOString() }), /30시간/);
  } finally { done(); }
});

test('없는 공항이면 ⓗ1 입력 확인으로 멈춤', async () => {
  const turns = [[{ name: 'get_airport', args: { icaos: ['KDVT', 'KZZZ'] } }], []];
  const { store, orch, done } = setup({ planTurns: turns, writer: honest });
  try {
    const run = await settle(store, orch.start({ ...INPUT, arr: 'KZZZ' }).id);
    assert.equal(run.state, 'waiting_human');
    assert.equal(run.phase, 'input');
    assert.match(run.question.text, /KZZZ/);
  } finally { done(); }
});

test('수정 요청 → 다시 작성 → 승인', async () => {
  const { store, orch, done } = setup({ planTurns: PLAN_FULL, writer: honest });
  try {
    const run = await settle(store, orch.start(INPUT).id);
    assert.throws(() => orch.approve(run.id, { decision: 'REVISE' }), /수정 요청 내용/);
    orch.approve(run.id, { decision: 'REVISE', comment: '대안 시각을 맨 앞에 써 줘' });
    const again = await settle(store, run.id);
    assert.equal(again.phase, 'approval');
    assert.ok(again.steps.some((x) => x.name === '수정 요청'));
    assert.equal(orch.approve(run.id, { decision: 'NO_GO' }).state, 'done', '더 엄한 결정은 사유 없이 가능');
  } finally { done(); }
});

test('서버 재시작: 작성 단계에서 멈춘 실행을 이어서 끝냄', async () => {
  const a = setup({ planTurns: [[]], writer: honest });
  try {
    const run = await settle(a.store, a.orch.start(INPUT).id);
    // 작성 단계 도중에 꺼진 것처럼 되돌린다
    Object.assign(run, { state: 'running', phase: 'writing', draft: null });
    a.store.saveRun(run);
    const store2 = new FileStore(a.dir); // 새 프로세스처럼 파일에서 다시 읽음
    const orch2 = new Orchestrator({ store: store2, llm: fakeLlm({ writer: honest }), tools: makeTools({ wx: fakeWx(), mcp: fakeMcp, now: () => NOW }), now: () => NOW });
    await orch2.drive(run.id);
    const r2 = store2.getRun(run.id);
    assert.equal(r2.phase, 'approval');
    assert.ok(r2.draft);
  } finally { a.done(); }
});

test('HTTP: 실행 시작 → SSE로 단계 수신 → 승인 → 브리핑 조회', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'clr-'));
  const app = createApp({ store: new FileStore(dir), llm: fakeLlm({ planTurns: PLAN_FULL, writer: honest }), wx: fakeWx(), mcp: fakeMcp, now: () => NOW });
  await new Promise((r) => app.listen(0, r));
  const base = `http://localhost:${app.address().port}`;
  try {
    const bad = await fetch(`${base}/api/runs`, { method: 'POST', body: JSON.stringify({ ...INPUT, dep: 'X' }) });
    assert.equal(bad.status, 400);
    const res = await fetch(`${base}/api/runs`, { method: 'POST', body: JSON.stringify(INPUT) });
    const run = await res.json();
    assert.equal(run.ctx, undefined, '원자료(ctx)는 밖으로 내보내지 않음');
    const sse = await fetch(`${base}/api/runs/${run.id}/stream`);
    const reader = sse.body.getReader();
    let text = '';
    const dec = new TextDecoder();
    while (!/"state":"waiting_human"/.test(text)) {
      const { value, done } = await reader.read();
      if (done) break;
      text += dec.decode(value);
    }
    reader.cancel();
    // 가짜 LLM은 즉시 끝나서 연결 시점의 스냅샷(event: run)에 모든 단계가 들어 있을 수 있다
    assert.match(text, /event: (step|run)/);
    assert.match(text, /"actor":"check_minimums"/);
    assert.match(text, /"verdict":"CONDITIONAL"/);
    const ap = await (await fetch(`${base}/api/runs/${run.id}/approve`, { method: 'POST', body: JSON.stringify({ decision: 'CONDITIONAL' }) })).json();
    assert.equal(ap.state, 'done');
    const brief = await (await fetch(`${base}/api/briefs/${ap.briefId}`)).json();
    assert.equal(brief.sign.status, 'pending');
    assert.equal(brief.sign.token, undefined);
    const list = await (await fetch(`${base}/api/runs`)).json();
    assert.equal(list[0].decision, 'CONDITIONAL');
    // ⓗ3 공유 → ⓗ4 교관 반려 (한글 메모가 그대로 저장되는지)
    assert.equal((await fetch(`${base}/api/briefs/${ap.briefId}/share`, { method: 'POST', body: '{}' })).status, 400);
    const { link } = await (await fetch(`${base}/api/briefs/${ap.briefId}/share`, { method: 'POST', body: JSON.stringify({ confirm: true }) })).json();
    const token = link.split('/sign/')[1];
    const memo = '일몰 전 착륙 계획으로 다시 세워 오세요. '.repeat(20);
    const signed = await (await fetch(`${base}/api/sign/${token}`, { method: 'POST', body: JSON.stringify({ action: 'reject', name: '교관 김', memo }) })).json();
    assert.equal(signed.sign.status, 'rejected');
    assert.equal(signed.sign.memo, memo.trim());
  } finally {
    app.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
