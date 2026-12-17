// Supabase 저장소: 메모리 Postgres(pg-mem)로 저장 → 재시작(다시 불러오기) 확인
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { newDb } from 'pg-mem';
import { PgStore } from '../server/store-pg.js';

function pool() {
  const { Pool } = newDb({ noAstCoverageCheck: true }).adapters.createPg();
  return new Pool();
}

test('PgStore: 저장한 실행·브리핑·프로필이 재시작 뒤에도 남는다', async () => {
  const p = pool();
  const a = await PgStore.open(p);
  a.saveRun({ id: 'run_1', createdAt: '2026-12-17T01:00:00.000Z', state: 'running', steps: [] });
  a.saveRun({ id: 'run_2', createdAt: '2026-12-17T02:00:00.000Z', state: 'done', steps: [{ n: 1 }] });
  const r1 = a.getRun('run_1');
  r1.state = 'waiting_human';
  a.saveRun(r1); // 같은 행을 연달아 저장해도 마지막 값이 남아야 한다
  a.saveBrief({ id: 'brf_1', createdAt: '2026-12-17T02:10:00.000Z', sign: { token: 'tok_abc', status: 'pending' } });
  a.saveProfile({ pilotId: 'p1', locked: { xwindKt: 8 }, history: [] });
  await a.flush();
  assert.equal(a.failures, 0);

  const b = await PgStore.open(p); // 서버 재시작
  assert.equal(b.getRun('run_1').state, 'waiting_human');
  assert.deepEqual(b.listRuns().map((r) => r.id), ['run_2', 'run_1']);
  assert.equal(b.findBriefByToken('tok_abc').id, 'brf_1');
  assert.equal(b.findBriefByToken('nope'), null);
  assert.equal(b.getProfile('p1').locked.xwindKt, 8);
  assert.equal(b.getRun('missing'), null);
});

test('PgStore: DB 쓰기가 실패해도 서버는 멈추지 않고 기록만 남긴다', async () => {
  const errors = [];
  const fake = { query: async (sql) => { if (/^insert/.test(sql.trim())) throw new Error('연결 끊김'); return { rows: [] }; } };
  const s = await PgStore.open(fake, { log: { error: (m) => errors.push(m) } });
  s.saveRun({ id: 'run_x', createdAt: new Date().toISOString() });
  await s.flush();
  assert.equal(s.getRun('run_x').id, 'run_x');
  assert.equal(s.failures, 1);
  assert.match(errors[0], /run_x 저장 실패/);
});
