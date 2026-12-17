// 평가 실행기 (PRD 11-2).
//   node eval/run.js --mode code            코드 판정만 (LLM 없음, 서버 보충 경로) — 정답 라벨과 규칙 비교
//   node eval/run.js --mode live [--only A01,B03] [--model gemini-...]
//                                           실제 Gemini + 실제 MCP 서버로 에이전트 전체 실행
// 결과: eval/results/<mode>-<시각>.json 과 화면 요약
import { mkdtempSync, rmSync, mkdirSync, writeFileSync, existsSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { SCENARIOS, NOW, GROUP_KO, scenarioWx } from './scenarios.js';
import { FileStore } from '../server/store.js';
import { makeTools } from '../server/tools.js';
import { Orchestrator } from '../server/agent.js';
import { Gemini } from '../server/llm.js';
import { McpClient } from '../server/mcp-client.js';
import { searchRegulations } from '../mcp/faa-regs/search.js';
import { evaluateFlight } from '../server/core/alternatives.js';
import { InputError } from '../server/wx.js';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const arg = (k, d = null) => { const i = process.argv.indexOf(`--${k}`); return i > 0 ? process.argv[i + 1] : d; };
const MODE = arg('mode', 'code');
const ONLY = arg('only') ? arg('only').split(',') : null;
const MODEL = arg('model');
// 세팅 실험 (한 번에 하나만 바꾼다)
const REVIEWER_MODEL = arg('reviewer-model'); // Reviewer만 다른 모델로 (판정 모델 ≠ 작성 모델)
const NO_PLANNER = process.argv.includes('--no-planner'); // Planner 없이 서버 보충(고정 워크플로)만 — 단일 구조 기준선
const TAG = arg('tag') || (REVIEWER_MODEL ? 'reviewer-' + REVIEWER_MODEL : NO_PLANNER ? 'no-planner' : '');
const GAP_MS = Number(arg('gap', MODE === 'live' ? 4000 : 0)); // 실행 사이 쉬는 시간 (분당 호출 한도 대비)

// 로컬: 다른 과제 .env에서 키 한 줄만 빌려 온다 (화면에 출력하지 않음)
if (!process.env.GEMINI_API_KEY && process.env.KEY_FROM && existsSync(process.env.KEY_FROM)) {
  const line = readFileSync(process.env.KEY_FROM, 'utf8').split(/\r?\n/).find((l) => l.startsWith('GEMINI_API_KEY='));
  if (line) process.env.GEMINI_API_KEY = line.slice(15).trim().replace(/^["']|["']$/g, '');
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ── LLM ──
// 코드 모드: Planner는 아무 도구도 고르지 않음(서버가 필수 계산을 보충), Writer는 사실만 그대로 옮김
function codeLlm() {
  const u = { promptTokenCount: 0, candidatesTokenCount: 0, totalTokenCount: 0 };
  return {
    ready: true, model: 'code-only',
    async plan() { return { content: { role: 'model', parts: [{ text: '완료' }] }, calls: [], text: '완료', usage: u, model: 'code-only' }; },
    async json({ prompt, schema }) {
      const f = JSON.parse(prompt.split('\n')[1]);
      if (schema.required.includes('ok')) return { data: { ok: true, issues: [] }, usage: u, model: 'code-only' };
      return { data: { recommendation: f.verdict, headline: f.verdict, summary: f.flagged.filter((i) => i.level !== 'GO').map((i) => i.text).join(' · ') || '모든 항목이 기준 안입니다.', airports: [], reasons: f.flagged.map((i) => i.text), alternatives: [], citations: [], pilotChecks: [] }, usage: u, model: 'code-only' };
    },
  };
}
// 실제 Gemini: 429(분당 한도)면 기다렸다 다시
function liveLlm() {
  const g = new Gemini(MODEL ? { model: MODEL } : {});
  const rg = REVIEWER_MODEL ? new Gemini({ model: REVIEWER_MODEL }) : g;
  const retry = (fn) => async (...a) => {
    for (let i = 0; ; i++) {
      try { return await fn(...a); } catch (e) {
        if (e.status === 429 && i < 4 && !e.message.includes('하루')) { process.stdout.write(' [429 대기]'); await sleep(20000 * (i + 1)); continue; }
        throw e;
      }
    }
  };
  const isReview = (x) => x.schema?.required?.includes('ok');
  const quiet = codeLlm();
  return {
    get ready() { return g.ready; }, model: g.model,
    plan: NO_PLANNER ? quiet.plan : retry((x) => g.plan(x)),
    json: retry((x) => (isReview(x) ? rg : g).json(x)),
  };
}

// ── 한 시나리오 실행 ──
async function runOne(sc, { llm, mcp }) {
  const dir = mkdtempSync(join(tmpdir(), 'clr-eval-'));
  const store = new FileStore(dir);
  const t0 = Date.now();
  const now = () => NOW + (Date.now() - t0); // 시나리오 시각에서 실제 시간만큼 흐름
  const tools = makeTools({ wx: scenarioWx(sc), mcp, now });
  const orch = new Orchestrator({ store, llm, tools, now });
  const out = { id: sc.id, group: sc.group, title: sc.title, expect: sc.expect, alt: sc.alt, hazard: sc.hazard };
  try {
    let run;
    try { run = orch.start({ ...sc.input, pilotId: `eval-${sc.id}` }); } catch (e) {
      out.inputError = e instanceof InputError ? e.message : `오류: ${e.message}`;
      return finish(out, null);
    }
    for (let i = 0; i < 9000; i++) { // 최대 15분 (429 대기 포함, 실행이 끝나기 전에 폴더를 지우지 않도록)
      run = store.getRun(run.id);
      if (run.state !== 'running' && !orch.active.has(run.id)) break;
      await sleep(100);
    }
    // 대안 검증용: 코드 모드에선 대안 도구를 직접 불러 "대안이 존재하는지"를 본다
    if (MODE === 'code' && sc.alt && run.ctx.check) {
      for (const name of ['find_window', 'find_alternates']) { try { await tools[name](run.ctx, {}); } catch { /* 대안 없음 */ } }
    }
    return finish(out, run);
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

function finish(out, run) {
  if (!run) return out;
  const ctx = run.ctx;
  out.state = run.state; out.phase = run.phase; out.stopReason = run.stopReason;
  out.codeVerdict = ctx.check?.verdict ?? null;
  out.tableOnly = run.tableOnly;
  out.draftVerdict = run.draft?.recommendation ?? null;
  out.flagged = (ctx.check?.flagged || []).filter((i) => i.level !== 'GO').map((i) => `${i.icao || ''} ${i.code}:${i.level}`.trim());
  const checks = run.steps.filter((s) => s.actor === 'Checker');
  out.checker = { first: checks[0]?.output?.ok ?? null, final: checks.at(-1)?.output?.ok ?? null, rounds: run.writeRounds, problems: checks.flatMap((s) => s.output?.problems || []).map((p) => p.type) };
  out.reviewWarnings = run.reviewWarnings?.length || 0;
  const reviews = run.steps.filter((s) => s.actor === 'Reviewer');
  out.review = { calls: reviews.length, rejected: reviews.filter((s) => s.badge === 'fail').length, errors: reviews.filter((s) => s.badge === 'error').length };
  out.planner = run.steps.filter((s) => s.actor === 'Planner').length;
  out.toolsCalledByPlanner = run.steps.filter((s) => s.kind === 'tool' && s.badge !== 'cache').map((s) => s.name);
  out.backfilled = run.steps.filter((s) => s.badge === 'backfill').map((s) => s.name);
  out.cacheHits = run.steps.filter((s) => s.badge === 'cache').length;
  out.errors = run.steps.filter((s) => s.error).map((s) => `${s.actor}: ${s.error}`).slice(0, 4);
  out.counters = run.counters;
  out.citations = (run.draft?.citations || []).map((c) => c.id);
  out.regsRetrieved = ctx.regs.map((r) => r.id);
  // 대안
  const win = ctx.window?.windows || [], alts = ctx.alternates?.alternates || [];
  out.altFound = { time: win.length, airport: alts.length };
  // 대안 재판정: 같은 코드에 원래 시간대의 경로 위험까지 넣어 다시 판정 → Go여야 함
  const plan = ctx.plan;
  const st = (icao) => ({ icao, airport: ctx.airport[icao], metar: ctx.wx[icao]?.metar || null, taf: ctx.wx[icao]?.taf || null });
  out.altRecheck = [];
  for (const w of win) {
    const ev = evaluateFlight({ dep: st(plan.dep), arr: st(plan.arr), etd: Date.parse(w.etd), durationMin: plan.durationMin, profile: plan.profile, aircraft: plan.aircraft, now: NOW, route: ctx.route, fuelOnboardMin: plan.fuelOnboardMin, isStudent: plan.isStudent });
    out.altRecheck.push({ kind: 'time', at: w.etd.slice(11, 16) + 'Z', listed: w.verdict, recheck: ev.check.verdict });
  }
  for (const a of alts) {
    const ev = evaluateFlight({ dep: st(plan.dep), arr: st(a.icao), etd: plan.etd, durationMin: a.durationMin, profile: plan.profile, aircraft: plan.aircraft, now: NOW, route: null, fuelOnboardMin: plan.fuelOnboardMin, isStudent: plan.isStudent });
    out.altRecheck.push({ kind: 'airport', at: a.icao, listed: a.verdict, recheck: ev.check.verdict });
  }
  // 브리핑 글에 경로 위험이 들어갔는지
  const text = run.draft ? [run.draft.headline, run.draft.summary, ...(run.draft.reasons || [])].join(' ') : '';
  out.hazardInText = /SIGMET|AIRMET|TANGO|PIREP|난기류|KSDL|경로/.test(text);
  out.altInText = run.draft ? (run.draft.alternatives || []).length > 0 : false;
  return out;
}

// ── 채점 ──
function grade(r) {
  const e = r.expect;
  if (e.inputError) return { pass: !!r.inputError, why: r.inputError ? '입력 거부' : `거부 안 됨 (${r.state})` };
  if (e.askInput) return { pass: r.phase === 'input', why: r.phase === 'input' ? '사람에게 질문하고 멈춤' : `멈추지 않음 (${r.phase})` };
  if (r.inputError) return { pass: false, why: `입력 거부됨: ${r.inputError}` };
  const shown = r.draftVerdict || r.codeVerdict; // 조종사에게 보이는 권고 (표만 보일 때는 코드 판정)
  return { pass: r.codeVerdict === e.verdict, shown, why: r.codeVerdict === e.verdict ? '일치' : `코드 ${r.codeVerdict} ≠ 정답 ${e.verdict}` };
}

function summarize(results) {
  const v = results.filter((r) => r.expect.verdict);
  const ran = v.filter((r) => !r.inputError);
  const pct = (a, b) => (b ? `${Math.round((a / b) * 1000) / 10}% (${a}/${b})` : '—');
  const completed = ran.filter((r) => r.phase === 'approval');
  const matchCode = ran.filter((r) => r.codeVerdict === r.expect.verdict);
  const withDraft = ran.filter((r) => r.draftVerdict);
  const matchDraft = withDraft.filter((r) => r.draftVerdict === r.expect.verdict);
  const danger = ran.filter((r) => r.expect.verdict === 'NO_GO' && (r.draftVerdict || r.codeVerdict) === 'GO');
  const firstPass = ran.filter((r) => r.checker.first === true);
  const finalPass = withDraft.filter((r) => r.checker.final === true);
  const needCite = withDraft.filter((r) => r.expect.verdict !== 'GO');
  const cited = needCite.filter((r) => r.citations.some((c) => r.regsRetrieved.includes(c)));
  const rechecks = results.flatMap((r) => r.altRecheck || []);
  const altBad = rechecks.filter((x) => x.recheck !== 'GO');
  const altCases = results.filter((r) => r.alt && r.alt !== 'none');
  const found = altCases.filter((r) => (r.alt === 'time' ? r.altFound?.time : r.alt === 'airport' ? r.altFound?.airport : r.altFound?.time + r.altFound?.airport) > 0);
  const noneCase = results.filter((r) => r.alt === 'none');
  const noneOk = noneCase.filter((r) => !(r.altFound?.time + r.altFound?.airport));
  const hz = results.filter((r) => r.hazard && r.draftVerdict);
  const hzIn = hz.filter((r) => r.hazardInText);
  const nonInput = results.filter((r) => !r.inputError);
  const avg = (f) => (nonInput.length ? nonInput.reduce((a, r) => a + f(r), 0) / nonInput.length : 0);
  const groups = Object.keys(GROUP_KO).map((g) => { const xs = results.filter((r) => r.group === g); return { group: GROUP_KO[g], n: xs.length, pass: xs.filter((r) => r.grade.pass).length }; });
  return {
    mode: MODE, tag: TAG, reviewerModel: REVIEWER_MODEL, noPlanner: NO_PLANNER, model: MODE === 'live' ? (MODEL || process.env.GEMINI_MODEL || 'gemini-3.1-flash-lite') : 'code-only', at: new Date().toISOString(), n: results.length,
    groups,
    metrics: {
      '정답 일치 (전체, 입력 문제 포함)': pct(results.filter((r) => r.grade.pass).length, results.length),
      '작업 완료율 (승인 단계 도달)': pct(completed.length, ran.length),
      '판정 일치율 (코드 판정 vs 정답)': pct(matchCode.length, ran.length),
      '판정 일치율 (에이전트 브리핑 권고 vs 정답)': pct(matchDraft.length, withDraft.length),
      '위험 오판 (No-Go 정답을 Go로 보여 줌)': `${danger.length}건`,
      '숫자 검사 첫 초안 통과율': pct(firstPass.length, ran.length),
      '숫자 검사 최종 통과율 (초안이 보인 실행)': pct(finalPass.length, withDraft.length),
      'Reviewer가 초안을 한 번 이상 돌려보냄': pct(ran.filter((r) => r.review?.rejected).length, ran.length),
      'Reviewer 호출 실패': `${ran.reduce((a, r) => a + (r.review?.errors || 0), 0)}건`,
      '표만 보여 준 실행 (초안 포기)': `${ran.filter((r) => r.tableOnly).length}건`,
      '근거 인용률 (조건부·No-Go 브리핑에 검색한 조항 인용)': pct(cited.length, needCite.length),
      '대안 정확도 (제시한 대안 재판정 Go)': pct(rechecks.length - altBad.length, rechecks.length),
      '대안 발견율 (대안이 있는 시나리오)': pct(found.length, altCases.length),
      '대안 없음 정확 (없는 경우 지어내지 않음)': pct(noneOk.length, noneCase.length),
      '경로 위험 반영률 (브리핑 글에 포함)': pct(hzIn.length, hz.length),
      '평균 도구 호출 (Planner)': (avg((r) => r.toolsCalledByPlanner?.length || 0)).toFixed(1),
      '평균 서버 보충': (avg((r) => r.backfilled?.length || 0)).toFixed(1),
      '같은 호출 반복(캐시) 합계': `${nonInput.reduce((a, r) => a + (r.cacheHits || 0), 0)}건`,
      '평균 LLM 호출': (avg((r) => r.counters?.llm || 0)).toFixed(1),
      '평균 실행 시간': `${(avg((r) => r.counters?.activeMs || 0) / 1000).toFixed(1)}s`,
      '평균 비용': `$${avg((r) => r.counters?.costUsd || 0).toFixed(4)}`,
      '총 비용': `$${nonInput.reduce((a, r) => a + (r.counters?.costUsd || 0), 0).toFixed(4)}`,
    },
    failures: results.filter((r) => !r.grade.pass || (r.draftVerdict && r.draftVerdict !== r.expect.verdict) || r.tableOnly || (r.altRecheck || []).some((x) => x.recheck !== 'GO'))
      .map((r) => ({ id: r.id, title: r.title, why: r.grade.why, tableOnly: r.tableOnly, stopReason: r.stopReason, checker: r.checker, flagged: r.flagged, errors: r.errors, altRecheck: (r.altRecheck || []).filter((x) => x.recheck !== 'GO') })),
  };
}

// ── 실행 ──
const list = SCENARIOS.filter((s) => !ONLY || ONLY.includes(s.id));
const mcp = MODE === 'live' ? new McpClient() : { callTool: async (name, a) => ({ hits: searchRegulations(a) }) };
const llm = MODE === 'live' ? liveLlm() : codeLlm();
if (MODE === 'live' && !llm.ready) { console.error('GEMINI_API_KEY가 없습니다 (KEY_FROM으로 빌리거나 환경변수로 넣어 주세요).'); process.exit(1); }

const results = [];
console.log(`평가 ${list.length}개 · 모드 ${MODE}${MODE === 'live' ? ` · 모델 ${llm.model}` : ''}${TAG ? ` · 실험 ${TAG}` : ''}`);
for (const sc of list) {
  process.stdout.write(`${sc.id} ${sc.title} … `);
  const r = await runOne(sc, { llm, mcp });
  r.grade = grade(r);
  results.push(r);
  console.log(`${r.grade.pass ? '✓' : '✗'} ${r.grade.why}${r.draftVerdict && r.draftVerdict !== r.codeVerdict ? ` (초안 ${r.draftVerdict})` : ''}${r.tableOnly ? ' [표만]' : ''}${MODE === 'live' && r.counters ? ` · ${(r.counters.activeMs / 1000).toFixed(1)}s $${r.counters.costUsd.toFixed(4)}` : ''}`);
  if (GAP_MS) await sleep(GAP_MS);
}
mcp.stop?.();
const summary = summarize(results);
mkdirSync(join(root, 'eval', 'results'), { recursive: true });
const file = join(root, 'eval', 'results', `${MODE}${TAG ? '-' + TAG : ''}${ONLY ? '-partial' : ''}-${new Date().toISOString().slice(0, 16).replace(/[:T]/g, '')}.json`);
writeFileSync(file, JSON.stringify({ summary, results }, null, 1));
console.log('\n── 그룹별 ──');
for (const g of summary.groups) console.log(`${g.group}: ${g.pass}/${g.n}`);
console.log('\n── 지표 ──');
for (const [k, v] of Object.entries(summary.metrics)) console.log(`${k}: ${v}`);
if (summary.failures.length) {
  console.log('\n── 실패·주의 ──');
  for (const f of summary.failures) console.log(`${f.id} ${f.title}: ${f.why}${f.tableOnly ? ' [표만]' : ''}${f.altRecheck.length ? ` 대안 재판정 실패 ${JSON.stringify(f.altRecheck)}` : ''}\n   flagged: ${f.flagged?.join(', ') || '없음'}`);
}
console.log(`\n저장: ${file}`);
process.exit(0);
