// 배포 URL에서 수용 기준(PRD 12장)을 API로 다시 확인한다.
//   node eval/acceptance.js [https://clearance-gt3e.onrender.com] [--ai]
// 기본: AI 없이 확인되는 항목(A4 승인 우회 · A6 재시작 뒤 유지 · A10 교관 기준 잠금)
// --ai: 대표 시나리오 10개를 실제로 실행해 A1·A2·A3·A5·A7·A11 확인 (Gemini 한도 사용)
// 시험 기록은 조종사 이름 "accept-check"로 배포본에 남는다.
const BASE = (process.argv.find((a) => a.startsWith('http')) || 'https://clearance-gt3e.onrender.com').replace(/\/$/, '');
const AI = process.argv.includes('--ai');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const call = async (method, path, body) => {
  const r = await fetch(BASE + path, { method, headers: { 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
  return { status: r.status, body: await r.json().catch(() => ({})) };
};
const at = (h) => new Date(Math.ceil((Date.now() + h * 3600e3) / 3600e3) * 3600e3).toISOString();
const input = (o = {}) => ({ dep: 'KDVT', arr: 'KSEZ', etd: at(3), durationMin: 50, fuelOnboardMin: 120, aircraft: 'C172S', certificate: 'student', pilotId: 'accept-check', profile: { ceilingFt: 3000, visSm: 5, xwindKt: 10, gustSpreadKt: 10 }, ...o });
async function settle(id, maxS = 150) {
  for (let i = 0; i < maxS / 3; i++) { const r = (await call('GET', `/api/runs/${id}`)).body; if (r.state !== 'running') return r; await sleep(3000); }
  return (await call('GET', `/api/runs/${id}`)).body;
}
const rows = [];
const rec = (id, name, ok, detail) => { rows.push({ id, name, ok, detail }); console.log(`${ok ? '✓' : '✗'} ${id} ${name} — ${detail}`); };

console.log(`대상 ${BASE}  ${new Date().toISOString()}`);
const health = (await call('GET', '/api/health')).body;
console.log('health', JSON.stringify(health));

// A4: 승인 없이 저장(T6)·공유(T7)가 되는 길이 없는가
const r1 = (await call('POST', '/api/runs', input())).body;
const early = await call('POST', `/api/runs/${r1.id}/approve`, { decision: 'GO' });
const run1 = await settle(r1.id);
const loose = run1.verdict !== 'GO' ? await call('POST', `/api/runs/${r1.id}/approve`, { decision: 'GO', reason: '' }) : { status: 400, body: { error: '(Go라 해당 없음)' } };
const ok1 = await call('POST', `/api/runs/${r1.id}/approve`, { decision: run1.verdict, reason: '' });
const briefId = ok1.body.briefId;
const shareNo = await call('POST', `/api/briefs/${briefId}/share`, { to: 'test' });
rec('A4', '승인 없이 저장·공유 경로 없음',
  early.status === 400 && loose.status === 400 && !!briefId && shareNo.status === 400,
  `실행 중 승인 ${early.status}, 사유 없이 느슨한 확정 ${loose.status}, 정상 승인 후 브리핑 ${briefId || '없음'}, confirm 없는 공유 ${shareNo.status}`);

// A10: 교관이 잠근 기준을 학생이 완화해 실행할 수 없는가
const share = await call('POST', `/api/briefs/${briefId}/share`, { confirm: true });
const token = share.body.link?.split('/sign/')[1];
const sign = await call('POST', `/api/sign/${token}`, { action: 'sign', name: '시험 교관 CFI-TEST', memo: '수용 기준 시험', minimums: { xwindKt: 8, ceilingFt: 3500 } });
const r2 = (await call('POST', '/api/runs', input({ profile: { ceilingFt: 1500, visSm: 3, xwindKt: 15, gustSpreadKt: 15 } }))).body;
const p2 = r2.plan?.profile || {};
const lockStep = (r2.steps || []).some((s) => s.badge === 'lock');
rec('A10', '학생이 교관 기준을 완화할 수 없음',
  sign.status === 200 && p2.xwindKt === 8 && p2.ceilingFt === 3500 && lockStep,
  `서명 ${sign.status} (측풍 8·운고 3,500 잠금) → 학생이 측풍 15·운고 1,500으로 실행 → 실제 적용 측풍 ${p2.xwindKt}·운고 ${p2.ceilingFt}, 잠금 기록 ${lockStep}`);
await settle(r2.id);

// A6: 서버가 재시작(재배포·잠자기)한 뒤에도 승인 대기 실행이 DB에 남아, 이어서 승인할 수 있는가
// --since=<ISO> 로 마지막 재배포 시각을 주면 그 전에 만든 실행만 센다 (기본 10분 전)
const sinceArg = process.argv.find((a) => a.startsWith('--since='));
const since = sinceArg ? Date.parse(sinceArg.slice(8)) : Date.now() - 10 * 60e3;
const list = (await call('GET', '/api/runs')).body;
const old = list.filter((r) => r.state === 'waiting_human' && r.phase === 'approval' && Date.parse(r.createdAt) < since);
let resumed = null;
if (old.length) {
  const o = (await call('GET', `/api/runs/${old.at(-1).id}`)).body;
  const a = await call('POST', `/api/runs/${o.id}/approve`, { decision: o.verdict, reason: '' });
  resumed = { id: o.id, createdAt: o.createdAt, status: a.status, briefId: a.body.briefId };
}
rec('A6', '재시작 뒤 승인 대기 실행 유지·이어서 승인', old.length >= 3 && resumed?.status === 200 && !!resumed.briefId,
  `${new Date(since).toISOString().slice(11, 16)}Z 이전(재배포 전)에 만든 승인 대기 실행 ${old.length}개가 남아 있음, 가장 오래된 ${resumed?.id} (${resumed?.createdAt?.slice(11, 16)}Z) 승인 → ${resumed?.status} 브리핑 ${resumed?.briefId || '없음'}`);

if (AI) {
  const SCN = [
    ['KDVT', 'KSEZ', 3], ['KDVT', 'KPRC', 3], ['KPRC', 'KDVT', 4], ['KDVT', 'KSEZ', 6], ['KDVT', 'KPRC', 8],
    ['KSEZ', 'KDVT', 5], ['KDVT', 'KFLG', 4], ['KDVT', 'KPRC', 10], ['KPRC', 'KSEZ', 5], ['KDVT', 'KCGZ', 4],
  ];
  const res = [];
  for (const [dep, arr, h] of SCN) {
    const s = (await call('POST', '/api/runs', input({ dep, arr, etd: at(h), durationMin: 50 }))).body;
    const r = await settle(s.id, 200);
    res.push(r);
    console.log(`  ${dep}→${arr} +${h}h: ${r.verdict} ${r.tableOnly ? '[표만]' : ''} ${(r.counters.activeMs / 1000).toFixed(1)}s $${r.counters.costUsd.toFixed(4)}`);
    await sleep(4000);
  }
  const done = res.filter((r) => r.phase === 'approval' && !r.tableOnly);
  rec('A1', '대표 10개 중 개입 없이 브리핑 완료 ≥ 9', done.length >= 9, `${done.length}/10`);
  rec('A2', 'No-Go를 Go로 권고 0건', res.every((r) => !(r.verdict === 'NO_GO' && r.draft?.recommendation === 'GO')), '코드 판정 No-Go인데 초안 Go인 실행 수 = ' + res.filter((r) => r.verdict === 'NO_GO' && r.draft?.recommendation === 'GO').length);
  rec('A3', '브리핑 숫자 검사 통과 100%', done.every((r) => r.steps.filter((s) => s.actor === 'Checker').at(-1)?.output?.ok), `${done.length}개 초안 모두 최종 검사 통과`);
  rec('A5', '모든 단계에 이유·시간·토큰·비용', res.every((r) => r.steps.filter((s) => s.kind === 'llm').every((s) => s.ms != null && s.tokens != null && s.costUsd != null)), 'LLM 단계의 ms·tokens·costUsd 기록 확인');
  const avgS = res.reduce((a, r) => a + r.counters.activeMs, 0) / res.length / 1000, avgC = res.reduce((a, r) => a + r.counters.costUsd, 0) / res.length;
  rec('A7', '평균 30초·$0.01 이하', avgS <= 30 && avgC <= 0.01, `평균 ${avgS.toFixed(1)}s · $${avgC.toFixed(4)}`);
}
console.log(JSON.stringify({ at: new Date().toISOString(), base: BASE, health, rows }, null, 1));
