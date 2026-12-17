# Clearance — 학생 조종사 비행 준비 에이전트

> 출발·도착 공항과 시각만 넣으면, 에이전트가 기상 · 활주로 측풍 · 경로 위험 · 일몰과 연료 · FAA 규정을 확인해 **Go / 조건부 / No-Go 브리핑**을 만들고 조종사의 승인을 기다립니다. 학생 솔로 비행이면 교관 서명까지 이어집니다.
>
> 원칙: **계산은 코드, 해석은 AI, 검사는 다시 코드.** 판정은 코드가 정하고 AI는 바꿀 수 없습니다.

- **배포 주소:** https://clearance-gt3e.onrender.com — 첫 접속은 서버가 깨어나느라 30초쯤 걸릴 수 있습니다
- **기획서:** [PRD.md](PRD.md) · **디자인 시안:** [design/mockup.html](design/mockup.html)
- AIFFEL 에이전트 3기 Main Quest 5 (내 도메인 에이전틱 워크플로 서비스)

![승인 화면](docs/screens/02-approval.jpg)

## 무엇을 하나

| 단계 | 누가 | 내용 |
|---|---|---|
| 계획 | Planner (Gemini) | 비행 계획을 보고 부를 도구와 순서를 고름. 빠뜨린 필수 계산은 서버가 보충 |
| 수집 | 도구 (API) | aviationweather.gov에서 METAR · TAF · 공항·활주로 · AIRMET/SIGMET · PIREP |
| 계산·판정 | 도구 (코드) | 활주로별 측풍(진방위), 밀도 고도, TAF의 TEMPO/PROB 구간, 일출·일몰(NOAA 식), 연료 예비, 개인 최저 기준·법정 최저와 비교 → 판정 |
| 대안 | 도구 (코드) | 판정이 나쁘면 `find_window`(출발 시각 ±30분 단위)·`find_alternates`(근처 공항)로 **같은 판정 코드**를 다시 돌려 Go가 되는 조건을 찾음 |
| 규정 근거 | MCP 서버 | 직접 만든 `faa-regs` MCP 서버(stdio)가 14 CFR·AIM 조항을 BM25로 검색 |
| 작성 | Writer (Gemini) | 도구 결과만으로 한국어 브리핑 초안(JSON) |
| 검사 | Checker (코드) → Reviewer (Gemini) | 초안의 숫자·시각·권고·인용을 도구 결과와 대조. 틀리면 되돌려 고쳐 쓰게 하고(최대 2회), 그래도 안 되면 계산 결과 표만 보여 줌 |
| 승인 | 조종사 | 권고보다 느슨하게 확정하면 사유 필수. NOTAM·TFR, 무게·균형은 직접 확인 체크 |
| 서명 | 교관 | 로그인 없는 링크(7일)로 서명·반려. 반려는 메모 필수. 개인 최저 기준을 잠그면 다음 실행부터 적용 |

실행 한 번에 도구 8~9회, LLM 8~11회, 약 20~45초, 약 $0.002~0.004 (토큰 기준 추정).

### 안전장치

| 장치 | 값 |
|---|---|
| 한 실행의 도구 호출 / LLM 호출 | 16회 / 12회 |
| 실제 작업 시간 / 비용 | 90초 / $0.05 |
| 같은 도구를 같은 인수로 반복 | 3회에서 중단 |
| 대안 찾기 | 실행마다 한 번씩 |
| 고쳐 쓰기 | 2회, 넘으면 표만 표시 |
| 외부 API | 재시도(1초·3초) 후 실패는 "확인 못함"으로 표시하고 판정에 반영 |
| 서버 재시작 | 실행 중이던 것을 마지막 저장 단계부터 이어감 |

## 화면

| 새 비행 | 실행 중 · 승인 (No-Go와 대안) |
|---|---|
| ![새 비행](docs/screens/01-new.jpg) | ![No-Go](docs/screens/03-nogo.jpg) |
| **브리핑 문서 (측풍 숫자를 누르면 TAF 원문과 계산식)** | **교관 서명** |
| ![브리핑](docs/screens/04-brief.jpg) | ![교관 서명](docs/screens/05-sign.jpg) |

![실행 기록](docs/screens/06-runs.jpg)

## 구조

```
브라우저 (public/: 빌드 없음, ES 모듈)
   app.js  새 비행 · 실행 기록 · 주소 라우터
   run.js  실행 중(SSE 실시간) · 승인 시트
   brief.js 브리핑 문서 · 교관 서명      map.js 경로 SVG 지도
        │  REST + SSE
서버 (server/: node:http)
   index.js   API · SSE · 정적 파일
   agent.js   오케스트레이터: Planner → 보충 → Writer → Checker → Reviewer → 사람 승인
   tools.js   도구 9개 선언·실행 (원자료는 서버에 두고 LLM에는 요약만)
   checker.js 초안 검사 (숫자·시각·권고·누락·인용)
   llm.js     Gemini REST 함수 호출
   wx.js      aviationweather.gov (재시도·캐시·녹화/재생)
   core/      순수 계산: 측풍·밀도 고도·TAF 구간·일몰·경로 기하·기준 비교·대안
   store.js / store-pg.js   JSON 파일 / Supabase(Postgres, cl_ 표)
mcp/faa-regs/  규정 검색 MCP 서버 (JSON-RPC stdio)
```

### 다음 행동은 누가 정하나 (LangGraph 용어로 보면)

프레임워크 없이 직접 만든 상태 기계지만, 구조는 LangGraph의 State·Node·Edge와 같다.

| LangGraph | Clearance | 다음 행동을 정하는 쪽 |
|---|---|---|
| State | `run` (plan · ctx · steps · counters · state/phase), Supabase `cl_runs`에 저장 → 서버가 다시 떠도 이어감 | — |
| Node: 에이전트 + ToolNode | Planner가 도구 9개 중 고름 → `tools.js`가 인자 검증 후 실행 | **AI** (대안·규정 검색 여부) |
| Node: 고정 단계 | 서버 보충: 기상 → 공항 → 조건 계산 → 경로 위험 → 일몰·연료 → 판정 | **코드** (빠지면 무조건 채움) |
| 조건부 Edge (게이트) | 없는 공항이면 ⓗ1로 멈춤 · 한도(도구 16·LLM 12·90초·$0.05) 넘으면 종료 | **코드** |
| 평가자-최적화자 패턴 | Writer → Checker(코드) → Reviewer, 최대 2회, 그래도 안 되면 표만 보여 줌 | **코드** (상한·사람 이관) |
| interrupt (사람 개입) | ⓗ1 입력 확인 · ⓗ2 조종사 승인 · ⓗ3 공유 확인 · ⓗ4 교관 서명 | **사람** |

## 실행 방법

```bash
npm install
cp .env.example .env    # GEMINI_API_KEY를 넣는다 (DATABASE_URL은 선택)
npm start               # http://localhost:5190
npm test                # 49개 테스트 (가짜 LLM·가짜 기상·가짜 MCP·메모리 Postgres)
```

- `DATABASE_URL`이 없으면 `data/` 폴더에 JSON으로 저장합니다. 있으면 시작할 때 `cl_runs` · `cl_briefs` · `cl_profiles` 표를 만들고 거기에 저장합니다.
- `WX_MODE=record` / `replay`로 기상 응답을 녹화·재생해 같은 조건으로 다시 평가할 수 있습니다.

## 배포 (Render)

`render.yaml` 블루프린트로 웹 서비스 하나(화면 + API)를 만듭니다. `GEMINI_API_KEY`와 `DATABASE_URL`은 Render 화면에서 직접 넣습니다. Render 무료 서버는 재시작 때 디스크가 지워지므로 배포에서는 Supabase를 씁니다.

## 정한 규칙 (요약, 자세한 것은 PRD 3-3)

- 측풍은 진방위로 계산합니다 (API의 활주로 방향과 METAR/TAF 바람이 모두 진방위).
- TEMPO/PROB 구간이 개인 기준만 넘으면 조건부, 법정 최저·뇌우·어는 강수·기종 시연 측풍을 넘으면 No-Go (PROB는 조건부).
- 현재 관측(METAR)은 출발이 1시간 안일 때만 판정에 씁니다. 그 밖에는 TAF로 판정하고, 오래된 관측은 참고로 알립니다.
- 학생 솔로: 일출 전 출발·일몰 후 착륙은 No-Go, 일몰까지 30분 미만이면 조건부. 연료 예비는 낮 30분 · 밤 45분.

## 평가

55개 시나리오(명확한 Go·No-Go, 경계, 도구 실패, 입력 문제, 경로 위험·일몰·연료, 대안)로 코드 판정과 실제 에이전트를 채점했다. 결과와 판정문은 [EVAL.md](EVAL.md).

- 정답 일치: 코드 판정 55/55, 실제 에이전트 55/55, **위험 오판(No-Go를 Go로) 0건**
- 세팅 비교(모델·검토 모델·Planner 유무, 같은 18개): 판정은 모두 같고, Planner를 빼면 5배 빠르지만 대안을 하나도 못 찾음 → Planner 유지
- 배포 URL 수용 기준: 승인 우회 불가·재시작 뒤 재개·교관 기준 잠금 확인 (EVAL 7장)

```
node eval/run.js --mode code      # LLM 없이 코드 판정만 (몇 초)
node eval/run.js --mode live      # 실제 Gemini + MCP (GEMINI_API_KEY 필요)
```

## 한계

- 학습용입니다. 실제 비행 판단은 조종사(PIC)와 교관이 공식 브리핑(1800wxbrief 등)으로 합니다.
- NOTAM · TFR · 무게와 균형은 확인하지 않습니다 (조종사 직접 확인 항목으로 표시).
- 일출·일몰은 NOAA 근사식이라 실제와 몇 분 차이가 날 수 있습니다.
- 비용은 토큰 수에 추정 단가를 곱한 값입니다.
- 교관 공유는 링크를 만들어 직접 보내는 방식입니다 (메일 발송 없음).

## 출처

- 기상: [aviationweather.gov Data API](https://aviationweather.gov/data/api/) (미국 정부 공개 자료)
- 규정: [eCFR 14 CFR](https://www.ecfr.gov/current/title-14) · FAA AIM (Main Quest 4에서 만든 조항 묶음 재사용)

MIT License
