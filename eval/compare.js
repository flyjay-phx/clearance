// 세팅 비교 표: 여러 결과 파일을 "모두에 있는 시나리오"만 골라 같은 기준으로 비교한다.
//   node eval/compare.js 이름=eval/results/a.json 이름=eval/results/b.json ...
import { readFileSync } from 'node:fs';

const runs = process.argv.slice(2).map((a) => { const [name, f] = a.split('='); return { name, d: JSON.parse(readFileSync(f, 'utf8')) }; });
const ids = runs.map((r) => new Set(r.d.results.map((x) => x.id))).reduce((a, b) => new Set([...a].filter((x) => b.has(x))));
const pct = (a, b) => (b ? `${Math.round((a / b) * 100)}% (${a}/${b})` : '—');
const avg = (xs, f) => xs.reduce((a, x) => a + f(x), 0) / (xs.length || 1);

const M = {
  '정답 일치': (rs) => pct(rs.filter((r) => r.grade.pass).length, rs.length),
  '위험 오판 (No-Go를 Go로)': (rs) => `${rs.filter((r) => r.expect.verdict === 'NO_GO' && (r.draftVerdict || r.codeVerdict) === 'GO').length}건`,
  'AI 브리핑까지 완료 (표만 아님)': (rs) => pct(rs.filter((r) => r.draftVerdict && !r.tableOnly).length, rs.length),
  '숫자 검사 첫 초안 통과': (rs) => { const w = rs.filter((r) => r.checker?.first != null); return pct(w.filter((r) => r.checker.first).length, w.length); },
  'Reviewer가 초안을 돌려보냄': (rs) => (rs.some((r) => r.review) ? pct(rs.filter((r) => r.review?.rejected).length, rs.filter((r) => r.review?.calls).length) : '— (기록 전)'),
  '근거 인용률 (조건부·No-Go)': (rs) => { const w = rs.filter((r) => r.draftVerdict && r.expect.verdict !== 'GO'); return pct(w.filter((r) => r.citations.some((c) => r.regsRetrieved.includes(c))).length, w.length); },
  '대안 발견 (대안 있는 시나리오)': (rs) => { const w = rs.filter((r) => r.alt && r.alt !== 'none'); return pct(w.filter((r) => r.altFound.time + r.altFound.airport > 0).length, w.length); },
  '제시 대안 재판정 Go': (rs) => { const x = rs.flatMap((r) => r.altRecheck || []); return pct(x.filter((a) => a.recheck === 'GO').length, x.length); },
  '평균 Planner 도구 호출': (rs) => avg(rs, (r) => r.toolsCalledByPlanner?.length || 0).toFixed(1),
  '평균 서버 보충': (rs) => avg(rs, (r) => r.backfilled?.length || 0).toFixed(1),
  '평균 LLM 호출': (rs) => avg(rs, (r) => r.counters?.llm || 0).toFixed(1),
  '평균 토큰': (rs) => Math.round(avg(rs, (r) => r.counters?.tokens || 0)).toLocaleString('en-US'),
  '평균 실행 시간': (rs) => `${(avg(rs, (r) => r.counters?.activeMs || 0) / 1000).toFixed(1)}s`,
  '평균 비용': (rs) => `$${avg(rs, (r) => r.counters?.costUsd || 0).toFixed(4)}`,
};
const pick = (r) => r.d.results.filter((x) => ids.has(x.id));
console.log(`시나리오 ${ids.size}개 공통: ${[...ids].join(', ')}\n`);
console.log('| 지표 | ' + runs.map((r) => r.name).join(' | ') + ' |');
console.log('|---|' + runs.map(() => '---|').join(''));
for (const [k, f] of Object.entries(M)) console.log(`| ${k} | ${runs.map((r) => f(pick(r))).join(' | ')} |`);
