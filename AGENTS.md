# AGENTS.md — 이 저장소에서 일하는 AI 코딩 에이전트에게

사람용 설명은 README.md, 설계와 결정은 PRD.md(15장 결정 기록)에 있다. 이 파일은 고칠 때 지킬 규칙만 적는다.

## 절대 규칙
1. **판정(Go·조건부·No-Go)은 `server/core/`의 코드만 정한다.** 프롬프트나 LLM 출력으로 판정을 바꾸는 코드를 넣지 않는다.
2. 판정 규칙을 바꾸면 `PRD.md` 3-3과 `eval/scenarios.js`의 정답을 **사람이 먼저** 정하고, 코드가 거기에 맞는지 본다. 코드 결과에 맞춰 정답을 고치지 않는다.
3. 키(`GEMINI_API_KEY`, `DATABASE_URL`)는 환경변수에만 둔다. 코드·문서·로그·커밋에 값을 쓰지 않는다.
4. 실패한 평가 결과 파일(`eval/results/`)을 지우거나 고치지 않는다. 새로 돌린 결과는 새 파일로 남긴다.

## 고친 뒤 확인
- `npm test` — 전부 통과해야 한다 (평가 55개의 코드 판정도 여기서 확인).
- `node eval/run.js --mode code` — 위험 오판 0건, 정답 일치 55/55.
- 화면을 고쳤으면 `npm start` 후 http://localhost:5190 에서 예시 버튼 하나를 끝까지 실행.

## 어디에 무엇이
- `server/core/` 순수 계산 (네트워크·LLM 없음) · `server/agent.js` 루프·한도·사람 개입 · `server/checker.js` 초안 검사
- `server/tools.js` 도구 선언·실행 · `server/prompts.js` Planner·Writer·Reviewer 지시
- `mcp/faa-regs/` 규정 검색 MCP 서버 · `eval/` 평가 세트·실행기 · `public/` 화면 (빌드 없음)

## 하지 말 것
- 무게·균형, NOTAM 판정을 추가하지 않는다 (PRD D09·D10, 검증 없이 넣으면 위험).
- 의존성을 늘리기 전에 꼭 필요한지 먼저 묻는다 (지금은 `pg` 하나).
