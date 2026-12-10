# 이상한 답변 신고 구현 계획

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**목표:** 결과 화면에서 질문의 답을 신고(선택 메모)하고, 운영 서버의 신고를 `tools/신고 보기.command`로 모아 본다.

**구조:** `game_entries`에 신고 칸(V8)과 신고 API를 더한다(★ 표시처럼 판 행을 잠그고 그 줄만 바꾼다). 프런트는 `ReceiveLog`에 `onReport`가 있을 때만 신고 버튼과 메모 칸을 그린다(결과 화면만). 도구는 `오늘 질문 보기`를 본뜬 파이썬 스크립트.

**기술:** Spring Boot + JPA + Flyway, React 19 + Vitest, Python 3(표준 라이브러리).

**설계 문서:** `docs/superpowers/specs/2026-12-11-answer-report-design.md`

## 전체 규칙
- 사용자에게 보이는 글·커밋 메시지는 한국어. 커밋 끝에 `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.
- 기능 브랜치 `answer-report`. 작업 트리에 무관한 변경과 미리 스테이지된 시나리오 이동이 있으므로 커밋은 항상 `git commit -- <경로>`로 한다.
- 문구: 버튼 "신고", 보낸 뒤 "신고됨", 메모 칸 이름 "신고 메모", 안내 "무엇이 이상한가요? (선택)", 보내기 "신고 보내기", 이미 신고 409 "이미 신고한 질문입니다".
- 메모 최대 200자.

## 검토 때 볼 것
1. 신고 메모 칸을 열고 쓰던 중 다른 질문의 "신고"를 누르면, 앞 칸은 닫히고 쓰던 메모는 버려진다(한 번에 하나).
2. 같은 질문을 두 탭에서 신고하면 뒤의 것은 409이고 앞의 메모가 남는다.
3. 메모가 공백뿐이면 null로 저장된다.
4. 결과 화면을 새로고침해도 "신고됨"이 남는다.
5. 도구가 메모·근거의 HTML을 이스케이프한다.

---

### Task 1: 백엔드 — 신고 저장과 API

**파일:** 새로 `backend/src/main/resources/db/migration/V8__entries_report.sql` · 고침 `GameEntryEntity.java`, `Game.java`(QuestionRecord), `GameStore.java`, `GameEntityRepository.java`, `GameService.java`, `GameController.java`, `GameDtos.java`, `ApiExceptionHandler.java`(필요하면) · 테스트 `GameFlowTests.java`

**인터페이스:**
- 만드는 것: `POST /api/games/{id}/questions/{seq}/report` 본문 `{"memo"?: string}` → 204. `GameView.questions[].reported: boolean`.
- `GameStore.report(String clientId, String gameId, int seq, String memo): boolean` — 판 행을 잠그고 상태 확인(진행 중이면 기존 409 처리기가 받는 `IllegalStateException("진행 중인 판은 신고할 수 없습니다")`), `reported_at is null`인 질문 줄만 바꾼다. 바뀐 줄이 0이면 그 seq가 질문으로 있는지 보고 있으면 `IllegalStateException("이미 신고한 질문입니다")`, 없으면 false.

- [ ] **1단계: 실패하는 테스트** (`GameFlowTests`, `post` 도우미 사용)
```java
@Test void reportAfterEndIsSavedOnce()          // give-up 뒤 신고 204, reload 질문 reported true·메모 DB 저장, GET에 reported true, 메모는 응답 본문에 없음
@Test void reportTwiceIs409AndKeepsFirstMemo()   // 두 번째 409 "이미 신고한 질문입니다", 첫 메모 유지
@Test void reportWhilePlayingIs409()
@Test void reportBlankMemoIsNull()               // {"memo":"   "} → 메모 null, {} 도 204
@Test void reportMemoOver200Is400()
@Test void reportOnlyQuestions()                 // 추리 seq·없는 seq 404
@Test void reportOtherDeviceOrHiddenIs404()
```
- [ ] **2단계:** `cd backend && ./gradlew test --tests '*GameFlowTests.report*'` → 컴파일 실패/404로 FAIL
- [ ] **3단계: 구현** — V8: `alter table game_entries add column reported_at timestamptz, add column report_memo text;`. 엔티티 두 칸. `QuestionRecord`에 `boolean reported`, `String reportMemo`(복원만, `addQuestion`은 false/null). 저장소 JPQL `update GameEntryEntity e set e.reportedAt = :now, e.reportMemo = :memo where e.game.id = :gameId and e.seq = :seq and e.kind = :kind and e.reportedAt is null`. `GameDtos.ReportRequest(@Size(max = 200) @Pattern(NO_NUL) String memo)`. 컨트롤러 `@PostMapping(".../report")` 204.
- [ ] **4단계:** `cd backend && ./gradlew test` → PASS
- [ ] **5단계: 커밋** "백엔드: 끝난 판의 질문 답을 신고할 수 있게 한다"

### Task 2: 프런트 — 결과 화면 신고 버튼

**파일:** 고침 `frontend/src/api.ts`, `GameRecords.tsx`, `ResultPage.tsx`, `index.css` · 테스트 `api.test.ts`, `ResultPage.test.tsx`, `GamePage.test.tsx`

**인터페이스:**
- 쓰는 것: Task 1의 API.
- 만드는 것: `QuestionRecord.reported?: boolean`, `api.report(id: string, seq: number, memo: string): Promise<void>`(빈 메모도 그대로 보냄, 서버가 null로), `ReceiveLog`의 `onReport?: (seq: number, memo: string) => Promise<void>`.

- [ ] **1단계: 실패하는 테스트**
  - `api.test.ts`: `report`는 POST `/api/games/g1/questions/3/report` 본문 `{"memo":"이상함"}`.
  - `ResultPage.test.tsx`(`api` 목에 `report` 추가):
    - 기록 탭 질문마다 "신고" 버튼, 누르면 textbox "신고 메모"(maxLength 200)와 "신고 보내기".
    - 메모를 쓰고 보내면 `api.report('g1', 1, '메모')`, 그 질문에 "신고됨"이 보이고 "신고" 버튼은 없다.
    - 이미 `reported: true`인 질문은 처음부터 "신고됨".
    - 보내기 실패하면 메모와 칸이 남고 오류(role alert)가 보인다.
    - 다른 질문의 "신고"를 누르면 앞 칸이 닫힌다(textbox 하나).
    - "취소"로 닫는다.
  - `GamePage.test.tsx`: 게임 화면에는 "신고" 버튼이 없다.
- [ ] **2단계:** `cd frontend && npx vitest run` → 새 테스트 FAIL
- [ ] **3단계: 구현** — `ReceiveLog`가 여는 칸의 seq를 상태로 든다. 칸은 `<form className="report-form">` 안 textarea(`aria-label="신고 메모"`, placeholder "무엇이 이상한가요? (선택)"), 버튼 "취소"/"신고 보내기"(보내는 중 "보내는 중"). `ResultPage`는 `onReport`에서 `api.report` 후 `setGame`으로 그 질문 `reported: true`. 오류는 칸 안 `role="alert"`. 스타일은 결과 화면 기록 톤에 맞춘 작은 버튼.
- [ ] **4단계:** `cd frontend && npx vitest run && npm run lint && npm run build` → 통과
- [ ] **5단계: 커밋** "결과 화면에서 이상한 답을 신고한다"

### Task 3: 도구 — 신고 보기

**파일:** 새로 `tools/신고 보기.command`(실행 권한) · 테스트 `tools/test_report_view.py`(표준 `unittest`)

**인터페이스:** `fetch(local: bool) -> dict`, `render(report: dict) -> str`. 보고서 모양 `{"as_of": "YYYY-MM-DD HH:MM:SS", "reports": [[reported_time, slug, game8, hidden, question, answer, proposition, reason, memo], ...]}`.

- [ ] **1단계: 실패하는 테스트** — `render`가 (a) 메모·근거·질문을 HTML 이스케이프한다(`<script>` → `&lt;script&gt;`), (b) 메모 없음은 "메모 없음", (c) 초기화된 판은 "초기화된 판" 표시, (d) 건수 "전체 N건".
- [ ] **2단계:** `python3 -I -m unittest tools/test_report_view.py` → FAIL(파일 없음)
- [ ] **3단계: 구현** — `오늘 질문 보기.command`의 ssh·psql·임시파일·`open` 방식을 따른다. SQL은 `reported_at is not null` 최신순, 읽기 전용 트랜잭션, 한국 시간. `--local`이면 `docker exec -i sea-turtle-office-postgres-1 psql …`. 출력 `.local-reports/신고된 질문.html`.
- [ ] **4단계:** 테스트 통과 + `--local`로 실제 로컬 신고 1건이 보이는지 확인(브라우저 결과 화면에서 시험용 판 신고)
- [ ] **5단계: 커밋** "신고된 질문을 모아 보는 도구"

### 마무리
- [ ] 설계·계획 문서 커밋, Codex 검토(한도가 풀렸으면) → 반영 → 사용자에게 합칠지 묻기.
