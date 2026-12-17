// eval/results/*.json → EVAL.md 의 표 부분을 만든다.
//   node eval/report.js eval/results/code-2-after-fix.json eval/results/live-....json
import { readFileSync } from 'node:fs';
import { SCENARIOS, GROUP_KO } from './scenarios.js';

const files = process.argv.slice(2);
const runs = files.map((f) => ({ f, ...JSON.parse(readFileSync(f, 'utf8')) }));
const V = { GO: 'Go', CONDITIONAL: '조건부', NO_GO: 'No-Go' };
const out = [];

out.push('| 지표 | ' + runs.map((r) => `${r.summary.mode === 'live' ? '실제 에이전트' : '코드 판정'} (${r.summary.model})`).join(' | ') + ' |');
out.push('|---|' + runs.map(() => '---|').join(''));
for (const k of Object.keys(runs[0].summary.metrics)) out.push(`| ${k} | ${runs.map((r) => r.summary.metrics[k] ?? '—').join(' | ')} |`);
out.push('');
out.push('| 묶음 | 개수 | ' + runs.map((r) => (r.summary.mode === 'live' ? '실제 에이전트' : '코드 판정')).join(' | ') + ' |');
out.push('|---|---|' + runs.map(() => '---|').join(''));
for (const g of runs[0].summary.groups) out.push(`| ${g.group} | ${g.n} | ${runs.map((r) => { const x = r.summary.groups.find((y) => y.group === g.group); return `${x.pass}/${x.n}`; }).join(' | ')} |`);
out.push('');
out.push('<details><summary>시나리오 55개 전체</summary>\n');
out.push('| ID | 묶음 | 시나리오 | 정답 | ' + runs.map((r) => (r.summary.mode === 'live' ? '에이전트 (도구·LLM·시간)' : '코드')).join(' | ') + ' |');
out.push('|---|---|---|---|' + runs.map(() => '---|').join(''));
for (const sc of SCENARIOS) {
  const ans = sc.expect.verdict ? V[sc.expect.verdict] : sc.expect.inputError ? '입력 거부' : '멈추고 질문';
  const cells = runs.map((r) => {
    const x = r.results.find((y) => y.id === sc.id);
    if (!x) return '—';
    const mark = x.grade.pass ? '✓' : '✗';
    if (x.inputError) return `${mark} 입력 거부`;
    if (x.phase === 'input') return `${mark} 멈추고 질문`;
    const shown = x.draftVerdict ? V[x.draftVerdict] : `${V[x.codeVerdict]} (표만)`;
    return r.summary.mode === 'live' ? `${mark} ${shown} (${x.toolsCalledByPlanner.length}·${x.counters.llm}·${(x.counters.activeMs / 1000).toFixed(0)}s)` : `${mark} ${shown}`;
  });
  out.push(`| ${sc.id} | ${GROUP_KO[sc.group]} | ${sc.title} | ${ans} | ${cells.join(' | ')} |`);
}
out.push('\n</details>');
console.log(out.join('\n'));
