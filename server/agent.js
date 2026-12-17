// Orchestrator: 상태 기계 + 한도 관리 (PRD 5장). 프레임워크 없이 직접 구현.
// 단계: planning → writing → waiting_human → done   (중간 상태는 매 단계 저장해 재시작 후 이어서 진행)
import { DECLARATIONS, ONCE_PER_RUN, newContext } from './tools.js';
import { PLANNER, WRITER, REVIEWER, DRAFT_SCHEMA, REVIEW_SCHEMA } from './prompts.js';
import { checkDraft } from './checker.js';
import { enforceLockedProfile, DEFAULT_PROFILE, LEVEL } from './core/minimums.js';
import { cleanIcao, InputError } from './wx.js';
import { costOf } from './llm.js';
import { newId } from './store.js';
import { randomBytes } from 'node:crypto';

export const LIMITS = { tools: 16, llm: 12, activeMs: 90e3, costUsd: 0.05, sameCall: 3, writeRounds: 2 };
const DATA_TOOLS = new Set(['get_weather', 'get_airport', 'compute_conditions', 'get_route_hazards', 'compute_daylight_fuel']);
const SIGN_DAYS = 7;

const stable = (o) => JSON.stringify(o, Object.keys(o || {}).sort());
const short = (v, n = 1200) => { const s = JSON.stringify(v); return s.length > n ? JSON.parse(JSON.stringify(v, (k, x) => (typeof x === 'string' && x.length > 200 ? x.slice(0, 200) + '…' : x))) : v; };

export class Orchestrator {
  constructor({ store, llm, tools, now = () => Date.now(), limits = LIMITS, onEvent = () => {} }) {
    Object.assign(this, { store, llm, tools, now, limits, onEvent });
    this.active = new Set();
  }

  // ── 시작 ──
  start(input) {
    const plan = this.#validate(input);
    const profileRec = this.store.getProfile(plan.pilotId);
    const { profile, violations } = enforceLockedProfile(input.profile || {}, profileRec?.locked || null);
    plan.profile = profile;
    const run = {
      id: newId('run'), createdAt: new Date(this.now()).toISOString(), input, plan,
      state: 'running', phase: 'planning', stopReason: null,
      ctx: newContext(plan), contents: [], steps: [], approvals: [], draft: null, tableOnly: false, writeRounds: 0, revise: null,
      counters: { tools: 0, llm: 0, tokens: 0, costUsd: 0, activeMs: 0 }, calls: {},
    };
    if (violations.length) this.#step(run, { actor: 'orchestrator', kind: 'code', name: '교관 기준 잠금', why: '학생이 교관이 정한 개인 기준보다 느슨한 값을 넣어 교관 값으로 되돌림', output: { violations }, badge: 'lock' });
    this.store.saveRun(run);
    this.drive(run.id);
    return run;
  }

  #validate(input = {}) {
    const dep = cleanIcao(input.dep), arr = cleanIcao(input.arr);
    const etd = Date.parse(input.etd);
    if (!Number.isFinite(etd)) throw new InputError('출발 예정 시각을 알 수 없습니다.');
    if (etd < this.now() - 10 * 60e3) throw new InputError('출발 예정 시각이 이미 지났습니다. 시각을 다시 넣어 주세요.');
    if (etd > this.now() + 30 * 3600e3) throw new InputError('예보(TAF)는 보통 24~30시간까지만 있어 30시간 넘게 남은 비행은 확인할 수 없습니다.');
    const durationMin = Math.round(Number(input.durationMin));
    if (!(durationMin >= 10 && durationMin <= 300)) throw new InputError('예상 비행 시간은 10~300분으로 넣어 주세요.');
    const fuel = input.fuelOnboardMin == null || input.fuelOnboardMin === '' ? null : Math.round(Number(input.fuelOnboardMin));
    return {
      dep, arr, etd, durationMin, aircraft: input.aircraft || 'C172S',
      isStudent: input.certificate !== 'private', pilotId: String(input.pilotId || 'demo').replace(/[^\w-]/g, '').slice(0, 40) || 'demo',
      fuelOnboardMin: Number.isFinite(fuel) ? fuel : null, profile: { ...DEFAULT_PROFILE },
    };
  }

  // ── 기록 ──
  #step(run, s) {
    const step = { n: run.steps.length + 1, phase: run.phase, at: new Date(this.now()).toISOString(), ...s };
    run.steps.push(step);
    this.onEvent(run.id, { type: 'step', step });
    return step;
  }
  #save(run) {
    this.store.saveRun(run);
    this.onEvent(run.id, { type: 'run', run: publicRun(run) });
  }
  #over(run) {
    const c = run.counters, L = this.limits;
    if (c.activeMs > L.activeMs) return `실행 시간 ${Math.round(L.activeMs / 1000)}초 초과`;
    if (c.costUsd > L.costUsd) return `실행 비용 $${L.costUsd} 초과`;
    if (c.llm >= L.llm) return `LLM 호출 ${L.llm}회 도달`;
    return null;
  }
  async #timed(run, fn) {
    const t = this.now();
    try { return await fn(); } finally { run.counters.activeMs += Math.max(0, this.now() - t); }
  }
  async #llm(run, actor, fn) {
    run.counters.llm++;
    const t = Date.now();
    const r = await this.#timed(run, fn);
    const cost = costOf(r.usage);
    const tokens = (r.usage?.totalTokenCount) || 0;
    run.counters.tokens += tokens;
    run.counters.costUsd += cost;
    return { r, meta: { ms: Date.now() - t, tokens, costUsd: cost, model: r.model } };
  }

  // ── 구동 (재시작 후에도 같은 함수로 이어감) ──
  async drive(id) {
    if (this.active.has(id)) return;
    this.active.add(id);
    const run = this.store.getRun(id);
    try {
      if (run.phase === 'planning') await this.#plan(run);
      if (run.state === 'running' && run.phase === 'backfill') await this.#backfill(run);
      if (run.state === 'running' && run.phase === 'writing') await this.#write(run);
    } catch (e) {
      run.state = 'failed';
      run.stopReason = e instanceof InputError ? e.message : `서버 오류: ${e.message}`;
      this.#step(run, { actor: 'orchestrator', kind: 'code', name: '실패', error: run.stopReason });
      this.#save(run);
    } finally {
      this.active.delete(id);
    }
  }

  // ① Planner 루프
  async #plan(run) {
    if (!run.contents.length) {
      const p = run.plan;
      run.contents.push({ role: 'user', parts: [{ text: `비행 계획:\n${JSON.stringify({ 출발: p.dep, 도착: p.arr, 출발시각UTC: new Date(p.etd).toISOString(), 도착예정UTC: new Date(p.etd + p.durationMin * 60e3).toISOString(), 비행시간분: p.durationMin, 기종: p.aircraft, 조종사: p.isStudent ? '학생 조종사(솔로)' : '자가용 조종사', 탑재연료분: p.fuelOnboardMin, 개인기준: p.profile })}\n필요한 확인을 시작해.` }] });
    }
    while (true) {
      const stop = this.#over(run);
      if (stop) { run.stopReason = `${stop} → 지금까지 결과로 작성 단계로 이동`; this.#step(run, { actor: 'orchestrator', kind: 'code', name: '한도', why: run.stopReason, badge: 'limit' }); break; }
      let r, meta;
      try {
        ({ r, meta } = await this.#llm(run, 'Planner', () => this.llm.plan({ system: PLANNER, contents: run.contents, tools: DECLARATIONS })));
      } catch (e) {
        run.stopReason = `Planner 호출 실패(${e.message}) → 서버가 필수 계산을 보충`;
        this.#step(run, { actor: 'Planner', kind: 'llm', name: 'plan', error: e.message, badge: 'error' });
        break;
      }
      run.contents.push(r.content);
      this.#step(run, { actor: 'Planner', kind: 'llm', name: r.calls.length ? 'plan' : 'decide', why: r.text || null, output: { calls: r.calls.map((c) => ({ name: c.name, args: c.args })) }, ...meta });
      this.#save(run);
      if (!r.calls.length) break;

      const responses = [];
      let halt = null;
      for (const call of r.calls) {
        const res = await this.#runTool(run, call, r.text);
        if (res.halt) halt = res.halt;
        responses.push({ functionResponse: { ...(call.id ? { id: call.id } : {}), name: call.name, response: res.error ? { error: res.error } : { result: res.result } } });
      }
      run.contents.push({ role: 'user', parts: responses });
      this.#save(run);
      if (run.state !== 'running') return; // 입력 확인(ⓗ1)으로 멈춤
      if (halt) { run.stopReason = halt; this.#step(run, { actor: 'orchestrator', kind: 'code', name: '루프 종료', why: halt, badge: 'limit' }); break; }
    }
    run.phase = 'backfill';
    this.#save(run);
  }

  async #runTool(run, call, why) {
    const L = this.limits;
    const key = `${call.name}:${stable(call.args)}`;
    run.calls[key] = (run.calls[key] || 0) + 1;
    const tool = this.tools[call.name];
    if (!tool) return { error: `없는 도구: ${call.name}` };
    if (run.counters.tools >= L.tools) return { error: `도구 호출 한도 ${L.tools}회에 도달했습니다. 도구를 더 부르지 말고 마무리하세요.`, halt: `도구 호출 ${L.tools}회 도달` };
    if (run.calls[key] >= L.sameCall) return { error: '같은 도구를 같은 인자로 3번 불러 루프를 멈춥니다.', halt: '같은 호출 3회 반복' };
    if (run.calls[key] === 2 && run.cache?.[key]) {
      this.#step(run, { actor: call.name, kind: 'tool', name: call.name, why, input: call.args, output: { cached: true }, badge: 'cache', ms: 0 });
      return { result: { ...run.cache[key], warning: '같은 호출이라 저장된 결과를 다시 줍니다. 다시 부르지 마세요.' } };
    }
    if (ONCE_PER_RUN.includes(call.name) && run.ctx.used[call.name]) return { error: `${call.name}은 실행당 한 번만 쓸 수 있습니다. 앞 결과를 쓰세요.` };
    run.counters.tools++;
    const t = Date.now();
    try {
      const result = await this.#timed(run, () => tool(run.ctx, call.args || {}));
      if (ONCE_PER_RUN.includes(call.name)) run.ctx.used[call.name] = true;
      if (DATA_TOOLS.has(call.name)) run.ctx.dirty = true;
      if (call.name === 'check_minimums') run.ctx.dirty = false;
      (run.cache ||= {})[key] = result;
      this.#step(run, { actor: call.name, kind: 'tool', name: call.name, why, input: call.args, output: short(result), ms: Date.now() - t, badge: badgeOf(call.name, result) });
      // ⓗ1: 출발·도착 공항을 못 찾으면 사람에게 묻고 멈춘다
      if (call.name === 'get_airport' && result.unknown?.some((x) => x === run.plan.dep || x === run.plan.arr)) this.#askInput(run, result.unknown);
      return { result };
    } catch (e) {
      this.#step(run, { actor: call.name, kind: 'tool', name: call.name, why, input: call.args, error: e.message, ms: Date.now() - t, badge: 'error' });
      return { error: e.message };
    }
  }

  // ①-b Planner가 빠뜨린 필수 단계는 서버(코드)가 보충한다 — 판정이 LLM의 기억력에 달리지 않게
  async #backfill(run) {
    const { ctx, plan } = run;
    const need = [];
    const ids = [plan.dep, plan.arr];
    if (ids.some((i) => !ctx.wx[i])) need.push(['get_weather', { icaos: ids }]);
    if (ids.some((i) => !ctx.airport[i])) need.push(['get_airport', { icaos: ids }]);
    for (const [name, args] of need) await this.#fill(run, name, args);
    if (run.state !== 'running') return;
    if (!ctx.conditions.dep || ctx.conditions.dep.icao !== plan.dep) await this.#fill(run, 'compute_conditions', { icao: plan.dep, role: 'dep' });
    if (!ctx.conditions.arr || ctx.conditions.arr.icao !== plan.arr) await this.#fill(run, 'compute_conditions', { icao: plan.arr, role: 'arr' });
    if (!ctx.route) await this.#fill(run, 'get_route_hazards', {});
    if (!ctx.daylight) await this.#fill(run, 'compute_daylight_fuel', {});
    if (!ctx.check || ctx.dirty) await this.#fill(run, 'check_minimums', {});
    // 조건부·No-Go인데 규정을 한 번도 안 찾았으면 서버가 찾는다 (평가 N01·N04·N08·A03에서 찾음: 근거 없는 브리핑, 지어낸 인용)
    if (ctx.check && ctx.check.verdict !== 'GO' && !ctx.regs.length) await this.#fill(run, 'search_regulations', { query: regQuery(ctx.check.flagged) });
    run.phase = 'writing';
    this.#save(run);
  }
  async #fill(run, name, args) {
    const t = Date.now();
    try {
      const result = await this.#timed(run, () => this.tools[name](run.ctx, args));
      if (DATA_TOOLS.has(name)) run.ctx.dirty = true;
      if (name === 'check_minimums') run.ctx.dirty = false;
      this.#step(run, { actor: 'orchestrator', kind: 'code', name, why: 'Planner가 부르지 않았거나 뒤에 자료가 바뀌어 서버가 보충', input: args, output: short(result), ms: Date.now() - t, badge: 'backfill' });
      // ⓗ1: 서버가 보충한 경우에도 출발·도착 공항을 못 찾으면 멈추고 묻는다 (평가 I01에서 찾음)
      if (name === 'get_airport' && result.unknown?.some((x) => x === run.plan.dep || x === run.plan.arr)) this.#askInput(run, result.unknown);
    } catch (e) {
      this.#step(run, { actor: 'orchestrator', kind: 'code', name, input: args, error: e.message, ms: Date.now() - t, badge: 'error' });
      if (name === 'check_minimums') throw e;
    }
  }

  // ② Writer → Checker(코드) → Reviewer
  async #write(run) {
    const facts = buildFacts(run.ctx);
    let feedback = run.revise ? [{ type: 'pilot', text: `조종사 수정 요청: ${run.revise}` }] : [];
    while (true) {
      const stop = this.#over(run);
      if (stop) { this.#tableOnly(run, `${stop} → 계산 결과 표만 보여 줌`); break; }
      const prompt = `사실:\n${JSON.stringify(facts)}\n${feedback.length ? `\n지난 초안의 문제(고쳐서 다시 써):\n${feedback.map((f) => `- ${f.text}`).join('\n')}` : ''}\n${run.draft && feedback.length ? `\n지난 초안:\n${JSON.stringify(run.draft)}` : ''}`;
      let r, meta;
      try {
        ({ r, meta } = await this.#llm(run, 'Writer', () => this.llm.json({ system: WRITER, prompt, schema: DRAFT_SCHEMA })));
      } catch (e) {
        this.#step(run, { actor: 'Writer', kind: 'llm', name: 'write', error: e.message, badge: 'error' });
        this.#tableOnly(run, `Writer 호출 실패(${e.message}) → 계산 결과 표만 보여 줌`);
        break;
      }
      run.draft = r.data;
      this.#step(run, { actor: 'Writer', kind: 'llm', name: 'write', why: feedback.length ? `고쳐 쓰기 ${run.writeRounds}회째` : '도구 결과로 초안 작성', output: { headline: r.data.headline, recommendation: r.data.recommendation }, ...meta });

      const chk = checkDraft(r.data, { facts, check: run.ctx.check, regs: run.ctx.regs });
      this.#step(run, { actor: 'Checker', kind: 'code', name: 'check', why: '초안의 숫자·시각·권고를 도구 결과와 대조', output: chk, badge: chk.ok ? 'pass' : 'fail', ms: 0 });
      let issues = chk.problems;
      if (chk.ok) {
        if (this.#over(run)) { issues = []; }
        else {
          try {
            const rv = await this.#llm(run, 'Reviewer', () => this.llm.json({ system: REVIEWER, prompt: `사실:\n${JSON.stringify(facts)}\n\n초안:\n${JSON.stringify(r.data)}`, schema: REVIEW_SCHEMA, temperature: 0 }));
            this.#step(run, { actor: 'Reviewer', kind: 'llm', name: 'review', why: '누락·과장·근거 없는 주장 확인', output: rv.r.data, badge: rv.r.data.ok ? 'pass' : 'fail', ...rv.meta });
            issues = rv.r.data.ok ? [] : rv.r.data.issues;
          } catch (e) {
            this.#step(run, { actor: 'Reviewer', kind: 'llm', name: 'review', error: e.message, badge: 'error' });
            run.reviewWarnings = [{ type: 'unsupported', text: `검토 에이전트 호출 실패(${e.message}) — 숫자 검사만 통과한 초안` }];
            issues = [];
          }
        }
      }
      this.#save(run);
      if (!issues.length) break;
      if (run.writeRounds >= this.limits.writeRounds) {
        if (!chk.ok) { this.#tableOnly(run, '숫자 검사를 2번 고쳐도 통과하지 못해 계산 결과 표만 보여 줌'); break; }
        run.reviewWarnings = issues; // 숫자는 맞지만 검토 의견이 남음 → 화면에 경고로 보여 주고 사람에게 넘김
        break;
      }
      run.writeRounds++;
      feedback = issues;
    }
    run.phase = 'approval';
    run.state = 'waiting_human';
    run.question = { kind: 'decision', verdict: run.ctx.check.verdict, text: '브리핑을 보고 결정해 주세요.' };
    this.#step(run, { actor: 'orchestrator', kind: 'human', name: '조종사 승인 대기 (ⓗ2)', why: `코드 판정 ${run.ctx.check.verdict}`, badge: 'human' });
    this.#save(run);
  }
  #askInput(run, unknown) {
    run.state = 'waiting_human';
    run.phase = 'input';
    run.question = { kind: 'input', text: `공항 ${unknown.join(', ')}을(를) 찾지 못했습니다. 코드를 확인해 새로 시작해 주세요.` };
    this.#step(run, { actor: 'orchestrator', kind: 'human', name: '입력 확인 (ⓗ1)', why: run.question.text, badge: 'human' });
    this.#save(run);
  }
  #tableOnly(run, why) {
    run.tableOnly = true;
    run.draft = null;
    run.stopReason = why;
    this.#step(run, { actor: 'orchestrator', kind: 'code', name: '표만 표시', why, badge: 'limit' });
  }

  // ── ⓗ2 사람 승인 ──
  approve(id, { decision, reason = '', comment = '' }) {
    const run = this.store.getRun(id);
    if (!run) throw new InputError('실행을 찾지 못했습니다.');
    if (run.state !== 'waiting_human' || run.phase !== 'approval') throw new InputError('지금은 승인할 수 있는 상태가 아닙니다.');
    const verdict = run.ctx.check.verdict;
    if (decision === 'REVISE') {
      if (!comment.trim()) throw new InputError('수정 요청 내용을 적어 주세요.');
      if (run.approvals.filter((a) => a.decision === 'REVISE').length >= 2) throw new InputError('수정 요청은 2번까지입니다. 결정을 골라 주세요.');
      run.approvals.push({ at: new Date(this.now()).toISOString(), decision, comment, shown: verdict });
      run.revise = comment.trim().slice(0, 500);
      run.writeRounds = 0;
      run.state = 'running';
      run.phase = 'writing';
      this.#step(run, { actor: '조종사', kind: 'human', name: '수정 요청', why: run.revise, badge: 'human' });
      this.#save(run);
      this.drive(id);
      return run;
    }
    if (!['GO', 'CONDITIONAL', 'NO_GO'].includes(decision)) throw new InputError('결정은 GO·CONDITIONAL·NO_GO·REVISE 중 하나입니다.');
    if (LEVEL[decision] < LEVEL[verdict] && reason.trim().length < 5) throw new InputError(`코드 판정(${verdict})보다 느슨하게 확정하려면 사유를 5자 이상 적어 주세요.`);
    run.approvals.push({ at: new Date(this.now()).toISOString(), decision, reason: reason.trim(), shown: verdict });
    this.#step(run, { actor: '조종사', kind: 'human', name: '결정', why: `${decision}${reason ? ` — ${reason}` : ''}`, badge: LEVEL[decision] < LEVEL[verdict] ? 'override' : 'human' });
    const brief = this.#saveBrief(run, decision, reason.trim());
    run.briefId = brief.id;
    run.state = 'done';
    run.phase = 'done';
    this.#save(run);
    return run;
  }

  // ⑧ save_brief: 승인 뒤에만, 서버가 직접 부른다(Planner 도구 목록에 없음)
  #saveBrief(run, decision, reason) {
    const t = Date.now();
    const brief = {
      id: newId('brf'), runId: run.id, createdAt: new Date(this.now()).toISOString(), plan: run.plan,
      verdict: run.ctx.check.verdict, decision, reason, draft: run.draft, tableOnly: run.tableOnly, reviewWarnings: run.reviewWarnings || null,
      facts: buildFacts(run.ctx), regs: run.ctx.regs, counters: run.counters,
      sign: run.plan.isStudent
        ? { status: 'pending', token: randomBytes(18).toString('base64url'), expiresAt: new Date(this.now() + SIGN_DAYS * 864e5).toISOString() }
        : { status: 'not_required' },
    };
    this.store.saveBrief(brief);
    this.#step(run, { actor: 'save_brief', kind: 'tool', name: 'save_brief', why: '조종사 확정 후 브리핑 저장', output: { briefId: brief.id, sign: brief.sign.status }, ms: Date.now() - t, badge: 'write' });
    return brief;
  }
}

// ── ⓗ4 교관 서명 (에이전트 도구가 아닌 서버 기능) ──
export function getSignView(store, token, now = Date.now()) {
  const b = store.findBriefByToken(token);
  if (!b) throw new InputError('서명 링크를 찾지 못했습니다.');
  const expired = Date.parse(b.sign.expiresAt) < now;
  const profile = store.getProfile(b.plan.pilotId);
  return { brief: publicBrief(b), expired, locked: profile?.locked || null };
}
export function signBrief(store, token, { action, memo = '', name = '', minimums = null }, now = Date.now()) {
  const b = store.findBriefByToken(token);
  if (!b) throw new InputError('서명 링크를 찾지 못했습니다.');
  if (Date.parse(b.sign.expiresAt) < now) throw new InputError('서명 링크가 만료됐습니다(7일).');
  if (b.sign.status !== 'pending') throw new InputError('이미 처리된 브리핑입니다.');
  if (!['sign', 'reject'].includes(action)) throw new InputError('서명 또는 반려를 골라 주세요.');
  if (action === 'reject' && memo.trim().length < 2) throw new InputError('반려할 때는 메모가 필요합니다.');
  if (name.trim().length < 2) throw new InputError('교관 이름·자격 번호를 적어 주세요.');
  b.sign = { ...b.sign, status: action === 'sign' ? 'signed' : 'rejected', memo: memo.trim(), by: name.trim(), at: new Date(now).toISOString() };
  if (minimums) {
    const clean = {};
    for (const k of ['ceilingFt', 'visSm', 'xwindKt', 'gustSpreadKt']) if (Number.isFinite(Number(minimums[k]))) clean[k] = Number(minimums[k]);
    const prev = store.getProfile(b.plan.pilotId) || { pilotId: b.plan.pilotId, history: [] };
    prev.locked = { ...DEFAULT_PROFILE, ...(prev.locked || {}), ...clean };
    prev.history = [...(prev.history || []), { at: b.sign.at, by: b.sign.by, set: clean }];
    store.saveProfile(prev);
    b.sign.minimums = clean;
  }
  store.saveBrief(b);
  return publicBrief(b);
}

// Writer·Reviewer·Checker가 같이 보는 사실 묶음
// 걸린 항목 → 규정 검색어 (영어, faa-regs BM25)
const REG_QUERY = [
  [/LEGAL|CEILING|VISIB|CAT|ENROUTE/, 'VFR weather minimums visibility cloud clearance'],
  [/XWIND|GUST|SPREAD|VRB/, 'student pilot solo crosswind limitations endorsement'],
  [/DAYLIGHT|NIGHT|SUNSET/, 'student pilot solo night flight limitations'],
  [/FUEL/, 'VFR fuel requirements reserve'],
  [/TS|ICE|PIREP|SIGMET|AIRMET|ROUTE/, 'preflight action weather reports forecasts hazards'],
];
export function regQuery(flagged = []) {
  const codes = flagged.filter((i) => i.level !== 'GO').map((i) => i.code).join(' ');
  const hit = REG_QUERY.find(([re]) => re.test(codes));
  return hit ? hit[1] : 'preflight action weather reports forecasts';
}

export function buildFacts(ctx) {
  const pickSnap = (s) => s && { source: s.source, change: s.change, when: s.from ? new Date(s.from).toISOString() : null, until: s.to ? new Date(s.to).toISOString() : null, category: s.category, windDirTrue: s.windDirTrue, windKt: s.windKt, gustKt: s.gustKt, visSm: s.visSm, ceilingFt: s.ceilingFt, runway: s.runway?.id, crossKt: s.worstCrossKt, formula: s.formula, windToken: s.windToken };
  const p = ctx.plan;
  return {
    plan: { dep: p.dep, arr: p.arr, etd: new Date(p.etd).toISOString(), eta: new Date(p.etd + p.durationMin * 60e3).toISOString(), durationMin: p.durationMin, aircraft: p.aircraft, student: p.isStudent, fuelOnboardMin: p.fuelOnboardMin, profile: p.profile },
    verdict: ctx.check?.verdict,
    flagged: (ctx.check?.flagged || []).map((i) => ({ icao: i.icao, code: i.code, when: i.when, value: i.value, limit: i.limit, level: i.level, text: i.text })),
    airports: Object.values(ctx.conditions).map((c) => ({ icao: c.icao, role: c.role, name: c.name, at: c.at, metar: c.metar?.raw || null, metarAgeMin: c.metar?.ageMin ?? null, taf: c.taf?.raw || null, densityAltFt: c.densityAltFt, current: pickSnap(c.current), forecast: c.taf?.base ? pickSnap(c.taf.base) : (c.taf?.outOfRange ? 'TAF 기간 밖' : null), tempo: (c.taf?.overlays || []).map(pickSnap) })),
    route: ctx.route && { distNm: ctx.route.distNm, corridorNm: ctx.route.corridorNm, advisories: ctx.route.advisories.filter((a) => a.intersects).map((a) => ({ type: a.type, label: a.label })), nearbyAdvisories: ctx.route.advisories.filter((a) => !a.intersects).length, pireps: ctx.route.pireps.slice(0, 3).map((x) => ({ summary: x.summary, severity: x.severity, distNm: x.distNm, ageMin: x.ageMin, lat: x.lat, lon: x.lon })), enroute: ctx.route.enroute.map((e) => ({ icao: e.icao, category: e.category, lat: e.lat, lon: e.lon })), unavailable: ctx.route.unavailable },
    daylight: ctx.daylight && { arrSunset: ctx.daylight.arrSunset, sunsetMarginMin: ctx.daylight.sunsetMarginMin, night: ctx.daylight.night, items: ctx.daylight.items.map((i) => ({ code: i.code, value: i.value, limit: i.limit, level: i.level, text: i.text })) },
    window: ctx.window && { original: ctx.window.original, windows: ctx.window.windows.map((w) => ({ etd: w.etd, eta: w.eta, verdict: w.verdict, shiftMin: w.shiftMin, maxCross: w.maxCross, sunsetMarginMin: w.sunsetMarginMin })), note: ctx.window.note },
    alternates: ctx.alternates && { alternates: ctx.alternates.alternates.map((a) => ({ icao: a.icao, name: a.name, distNm: a.distNm, verdict: a.verdict, runway: a.runway, crossKt: a.crossKt, durationMin: a.durationMin, densityAltFt: a.densityAltFt })), note: ctx.alternates.note },
    points: Object.fromEntries(Object.entries(ctx.airport).map(([k, a]) => [k, { lat: a.lat, lon: a.lon }])),
    regs: ctx.regs.map((r) => ({ id: r.id, section: r.section, url: r.url })),
    notChecked: ['NOTAM·TFR', '무게와 균형', '이륙·착륙 거리(POH)', '기체 상태'],
  };
}

function badgeOf(name, r) {
  if (name === 'check_minimums') return r.verdict;
  if (name === 'get_weather' && r.missing?.length) return 'missing';
  if (name === 'get_route_hazards' && r.unavailable?.length) return 'partial';
  return null;
}

export function publicRun(run) {
  const { ctx, contents, cache, calls, ...rest } = run;
  return { ...rest, verdict: ctx?.check?.verdict || null, facts: ctx?.check ? buildFacts(ctx) : null };
}
export function publicBrief(b) {
  const { sign, ...rest } = b;
  return { ...rest, sign: { status: sign.status, expiresAt: sign.expiresAt, memo: sign.memo, by: sign.by, at: sign.at, minimums: sign.minimums } };
}
