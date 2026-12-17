// Checker(코드): 초안의 숫자·시각이 도구 결과에 있는지, 권고가 코드 판정과 같은지, 초과 항목을 빠뜨리지 않았는지.
const NUM_RE = /(\d{1,3}(?:,\d{3})+|\d+(?:\.\d+)?)\s*(kt|노트|ft|피트|SM|마일|nm|해리|분|°C|°|도|%|inHg)/gi;
const TIME_RE = /\b([01]\d|2[0-3]):?([0-5]\d)\s*Z\b/g;

function collect(value, nums, times) {
  if (value == null) return;
  if (typeof value === 'number') { addNum(nums, value); return; }
  if (typeof value === 'string') {
    // 7,500처럼 쉼표 있는 숫자는 하나로 읽는다 (평가 R03에서 7과 500으로 쪼개져 맞는 초안이 거부됨)
    for (const m of value.matchAll(/-?\d{1,3}(?:,\d{3})+|-?\d+(?:\.\d+)?/g)) addNum(nums, Number(m[0].replace(/,/g, '')));
    for (const m of value.matchAll(/T(\d{2}):(\d{2})/g)) times.add(`${m[1]}${m[2]}`);
    for (const m of value.matchAll(TIME_RE)) times.add(`${m[1]}${m[2]}`);
    // METAR·TAF 원문 조각: 25018G25KT → 250·18·25, FEW080 → 8000, 1517/1521 → 17·21시
    for (const m of value.matchAll(/(\d{3}|VRB)(\d{2,3})(?:G(\d{2,3}))?KT/g)) { if (m[1] !== 'VRB') addNum(nums, +m[1]); addNum(nums, +m[2]); if (m[3]) addNum(nums, +m[3]); }
    for (const m of value.matchAll(/(?:FEW|SCT|BKN|OVC|VV)(\d{3})/g)) addNum(nums, +m[1] * 100);
    return;
  }
  if (Array.isArray(value)) { for (const v of value) collect(v, nums, times); return; }
  if (typeof value === 'object') for (const v of Object.values(value)) collect(v, nums, times);
}
function addNum(set, n) {
  if (!Number.isFinite(n)) return;
  for (const v of [n, Math.abs(n)]) {
    set.add(String(v));
    set.add(String(Math.round(v)));
    set.add(v.toFixed(1).replace(/\.0$/, ''));
  }
}

// 숫자 하나를 허용 목록과 비교 (쉼표·반올림 표기 허용)
function allowed(set, raw) {
  // 초안 숫자를 반올림해 맞추지 않는다(7.5를 8로 보면 지어낸 숫자가 통과함). 사실 쪽 값의 반올림형은 addNum이 이미 넣었다.
  const n = raw.replace(/,/g, '');
  return set.has(n) || set.has(Number(n).toFixed(1).replace(/\.0$/, ''));
}

export function draftText(d) {
  return [d.headline, d.summary, ...(d.airports || []).map((a) => a.text), d.route, d.daylightFuel, ...(d.alternatives || []).map((a) => a.text), ...(d.reasons || []), ...(d.pilotChecks || [])].filter(Boolean).join('\n');
}

/**
 * facts: Writer에게 준 사실 묶음(도구 결과). check: checkMinimums 결과.
 * 반환: { ok, problems: [{ type, text }] }
 */
export function checkDraft(draft, { facts, check, regs = [] }) {
  const problems = [];
  const nums = new Set(), times = new Set();
  collect(facts, nums, times);
  // 기준 경계값·자주 쓰는 상수 (법정 최저·야간 연료 등)
  [1000, 3, 30, 45, 90, 50, 25, 5000, 10, 15, 6, 24].forEach((n) => addNum(nums, n));

  if (draft.recommendation !== check.verdict) problems.push({ type: 'verdict', text: `권고가 코드 판정과 다름: 초안 ${draft.recommendation}, 코드 ${check.verdict}` });

  const text = draftText(draft);
  const badNums = [...new Set([...text.matchAll(NUM_RE)].filter((m) => !allowed(nums, m[1])).map((m) => m[0]))];
  for (const b of badNums) problems.push({ type: 'number', text: `도구 결과에 없는 숫자: "${b}"` });
  const badTimes = [...new Set([...text.matchAll(TIME_RE)].filter((m) => !times.has(`${m[1]}${m[2]}`)).map((m) => m[0]))];
  for (const b of badTimes) problems.push({ type: 'time', text: `도구 결과에 없는 시각: "${b}"` });

  // 조건부·No-Go 항목은 숫자(있으면)가 초안에 나와야 한다
  for (const it of check.flagged.filter((i) => i.level !== 'GO')) {
    if (typeof it.value === 'number') {
      const v = Math.abs(it.value); // "일몰 9분 후"처럼 부호는 말로 쓰므로 절댓값으로 찾는다
      const forms = [...new Set([String(v), v.toFixed(1).replace(/\.0$/, ''), v.toLocaleString('en-US')])];
      // 다른 숫자 안(예: 142124Z 속 12)에 묻힌 것은 인정하지 않는다
      const found = forms.some((f) => new RegExp(`(^|[^\\d.,])${f.replace(/[.,]/g, '\\$&')}(?![\\d]|\\.\\d)`).test(text));
      if (!found) problems.push({ type: 'missing', text: `빠진 초과 항목: ${it.text} → 문장에 숫자 ${v}을(를) 그대로 넣을 것` });
    }
  }
  const regIds = new Set(regs.map((r) => r.id));
  for (const c of draft.citations || []) if (!regIds.has(c.id)) problems.push({ type: 'citation', text: `검색하지 않은 조항 인용: ${c.id}` });

  return { ok: problems.length === 0, problems };
}
