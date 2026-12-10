# 추리 쓰는 화면 다듬기 구현 계획

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**목표:** 질문에 ★ 표시(DB 저장)와 "★ 표시만" 보기를 더하고, 추리 팝업을 송신 단말의 추리 작성 모드로 바꿔 수신 기록을 보며 쓰게 하고, 추리 안내문을 둔다.

**구조:** 백엔드는 `game_entries.pinned` 칸과 표시 API 하나를 더한다. 표시는 판의 `version`을 올리지 않고 그 줄만 UPDATE한다. 프런트는 `ReceiveLog`에 ★ 버튼과 보기 전환을 넣고, `GuessDialog`(팝업)를 `GuessComposer`(송신 단말 자리에 들어가는 작성 모드)로 바꾼다.

**기술:** Spring Boot + JPA + Flyway(PostgreSQL, Testcontainers 테스트), React 19 + Vitest + Testing Library.

**설계 문서:** `docs/superpowers/specs/2026-12-10-guess-workspace-design.md`

## 전체 규칙
- 사용자에게 보이는 글, 커밋 메시지는 한국어. 커밋 끝에 `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.
- 기능 브랜치 `guess-workspace`에서 작업한다. 작업 트리에 이 일과 상관없는 변경(`scenarios/`, `world/`, `.claude/skills/`)이 있으니 `git add`는 항상 파일을 하나하나 지정한다. `git add -A`, `git add .` 금지.
- 이름: "핵심"이라는 말을 표시 기능에 쓰지 않는다. 버튼 ★/☆, 전환 "전체" / "★ 표시만".
- 추리 안내문(그대로): `문제 속 이상한 점마다 그 이유를 모두 작성해야 합니다. 알고 있어도 쓰지 않은 내용은 밝히지 않은 것으로 봅니다.`
- 표시는 판정·점수·사용 횟수에 영향이 없다.
- 백엔드 테스트: `cd backend && ./gradlew test`. 프런트: `cd frontend && npm test`, `npm run lint`, `npm run build`.

## 검토 때 볼 것
1. 질문 판정이 진행 중일 때(`pending`) ★를 눌러도 막히지 않고, 판정 응답이 와도 표시가 사라지지 않는다(저장 시 기존 줄을 덮어쓰지 않는가).
2. 추리 작성 모드에서 Enter는 줄바꿈이고, 질문으로도 추리로도 보내지 않는다.
3. "★ 표시만" 보기에서 질문을 보내면 판정 중인 줄은 보인다(보낸 것이 사라진 것처럼 보이지 않게).
4. 표시 요청이 실패하면 ★가 원래대로 돌아가고 오류가 보인다.
5. 다른 기기 쿠키, 숨긴(초기화한) 판, 끝난 판에는 표시를 바꿀 수 없다.

---

### Task 1: 백엔드 — 질문 표시 저장과 API

**파일:**
- 새로: `backend/src/main/resources/db/migration/V7__entries_pinned.sql`
- 고침: `backend/src/main/java/com/seaturtle/office/game/GameEntryEntity.java`, `Game.java`(QuestionRecord), `GameStore.java`, `GameEntityRepository.java`, `GameService.java`, `GameController.java`, `GameDtos.java`
- 테스트: `backend/src/test/java/com/seaturtle/office/GameFlowTests.java`

**인터페이스:**
- 만드는 것: `PUT /api/games/{id}/questions/{seq}/pin`, 본문 `{"pinned": boolean}`, 성공 204. 응답 `GameView.questions[].pinned: boolean`.

- [ ] **1단계: 실패하는 테스트 쓰기** (`GameFlowTests`, 기존 `post`/`get`/`status(int)` 도우미를 따라 `put(String url)` 도우미를 더한다)

```java
@Test
void pinQuestionIsSavedAndShown() throws Exception {
	var game = games.start(client, "boys-order").game();
	games.ask(client, game.id(), "첫 질문");
	mvc.perform(put("/api/games/" + game.id() + "/questions/1/pin").contentType(APPLICATION_JSON)
			.content("{\"pinned\":true}")).andExpect(status(204));
	mvc.perform(get("/api/games/" + game.id())).andExpect(jsonPath("$.questions[0].pinned").value(true));
	// 같은 값을 다시 보내도 같다, 끄면 꺼진다
	mvc.perform(put(".../questions/1/pin").content("{\"pinned\":true}")).andExpect(status(204));
	mvc.perform(put(".../questions/1/pin").content("{\"pinned\":false}")).andExpect(status(204));
	assertThat(reload(game).questions().getFirst().pinned()).isFalse();
}

@Test
void pinDoesNotChangeVersionOrUsage() // 표시 전후 reload(game).version(), used() 같음

@Test
void pinSurvivesNextQuestion() // 1번 표시 → games.ask 한 번 더 → 1번 pinned true, 2번 false

@Test
void rejectedQuestionCanBePinned() // "반려될 질문"(seq 1) 표시 → 204, pinned true

@Test
void pinOnlyQuestions() // 추리의 seq → 404, 없는 seq(99) → 404

@Test
void pinOtherDeviceOrHiddenGameIs404() // 다른 쿠키 → 404, DELETE로 초기화한 판 → 404

@Test
void pinEndedGameIs409() // give-up 뒤 → 409, 결과 GameView에는 pinned가 실려 있다

@Test
void pinRequiresBoolean() // 본문 {} → 400
```

- [ ] **2단계: 실패 확인**
Run: `cd backend && ./gradlew test --tests '*GameFlowTests.pin*'`
Expected: 컴파일 오류 또는 404/405로 FAIL.

- [ ] **3단계: 구현**
- V7: `alter table game_entries add column pinned boolean not null default false;` 위에 한 줄 설명 주석(한국어).
- `GameEntryEntity`: `boolean pinned;` (질문에만 쓴다는 주석).
- `Game.QuestionRecord`에 마지막 필드 `boolean pinned` 추가. `addQuestion`은 `false`, `GameStore.toGame`은 `e.pinned`. `GameStore.entries()`는 새 줄만 넣으므로 pinned를 옮기지 않는다(기존 줄을 덮어쓰지 않는 것이 1번 검토 항목의 근거라 주석으로 남긴다).
- `GameEntityRepository.pinQuestion(UUID gameId, int seq, Kind kind, boolean pinned): int` — `@Modifying(clearAutomatically = true, flushAutomatically = true)` JPQL `update GameEntryEntity e set e.pinned = :pinned where e.game.id = :gameId and e.seq = :seq and e.kind = :kind`. `version`을 건드리지 않는다.
- `GameStore.pin(String gameId, int seq, boolean pinned): boolean` — `@Transactional`, 바뀐 줄이 1이면 true.
- `GameService.pin(String clientId, String id, int seq, boolean pinned): void` — `get()`(없는 판·다른 기기·숨긴 판 404) → `game.requirePlaying()`(409) → `store.pin`이 false면 `GameNotFoundException("질문")`.
- `GameDtos`: `PinRequest(@NotNull Boolean pinned)`, `QuestionView`에 `boolean pinned`(진행 중·끝난 판 모두).
- `GameController`: `@PutMapping("/games/{id}/questions/{seq}/pin")`, `@ResponseStatus(NO_CONTENT)`.

- [ ] **4단계: 통과 확인**
Run: `cd backend && ./gradlew test`
Expected: 전부 PASS.

- [ ] **5단계: 커밋**
```bash
git add backend/src/main/resources/db/migration/V7__entries_pinned.sql backend/src/main/java/com/seaturtle/office/game/*.java backend/src/test/java/com/seaturtle/office/GameFlowTests.java
git commit -m "백엔드: 플레이어가 질문에 표시를 하고 끌 수 있게 한다"
```

---

### Task 2: 프런트 — ★ 표시와 "★ 표시만" 보기

**파일:**
- 고침: `frontend/src/api.ts`, `frontend/src/GameRecords.tsx`, `frontend/src/GamePage.tsx`, `frontend/src/index.css`
- 테스트: `frontend/src/GamePage.test.tsx`, `frontend/src/ResultPage.test.tsx`, `frontend/src/api.test.ts`

**인터페이스:**
- 쓰는 것: 작업 1의 `PUT /api/games/{id}/questions/{seq}/pin`.
- 만드는 것:
  - `QuestionRecord.pinned?: boolean` (예전 응답은 없을 수 있다 → 없으면 false로 본다)
  - `api.pin(id: string, seq: number, pinned: boolean): Promise<void>` — `request`의 `method` 인자를 `'DELETE' | 'PUT'`으로 넓힌다.
  - `ReceiveLog`의 새 prop `onTogglePin?: (seq: number, pinned: boolean) => void`. 있으면 ★ 버튼, 없으면(결과 화면) 표시한 질문에만 ★ 글자.

- [ ] **1단계: 실패하는 테스트 쓰기**

`api.test.ts`:
```ts
it('pin은 PUT으로 표시 값을 보낸다', ...) // fetch 호출: '/api/games/g1/questions/3/pin', method 'PUT', body '{"pinned":true}'
```

`GamePage.test.tsx` (`vi.mock`의 api 목록에 `pin: vi.fn()` 추가), `describe('질문 표시')`:
```ts
it('질문마다 표시 버튼이 있고, 누르면 바로 켜지고 서버에 보낸다')
// questions: [{ no: 1, seq: 1, text: '질문', answer: 'YES', pinned: false }]
// getByRole('button', { name: 'Q1 표시' }) aria-pressed 'false' → 클릭 → 'true', api.pin('g1', 1, true)
it('표시한 질문을 다시 누르면 끈다') // pinned: true → 클릭 → api.pin('g1', 1, false)
it('반려된 질문에도 표시 버튼이 있다') // name: '반려 질문 표시'
it('표시 요청이 실패하면 되돌리고 오류를 보여 준다')
// api.pin.mockRejectedValue(new ApiError('이미 끝난 게임입니다', 409)) → aria-pressed 'false'로 돌아옴, 오류 문장 보임
it('질문 판정 중에도 표시할 수 있다') // api.ask never → 표시 버튼 enabled, 클릭 시 api.pin 호출
it('★ 표시만을 켜면 표시한 질문만 보이고 추리는 숨긴다')
// 질문 2개(하나만 pinned) + 추리 1개 → getByRole('button', { name: '★ 표시만' }) 클릭 → 표시한 질문만, '.entry-guess' 없음
// '전체' 클릭 → 모두 보임. 두 버튼은 aria-pressed로 지금 보기를 알린다
it('표시한 질문이 없으면 표시만 보기에서 안내한다')
// 텍스트: '표시한 질문이 없습니다. 질문 옆 ☆를 눌러 표시하세요.'
it('표시만 보기에서도 판정 중인 질문은 보인다')
```

`ResultPage.test.tsx`:
```ts
it('기록 탭은 표시한 질문에 ★를 보여 주지만 바꿀 수는 없다')
// queryByRole('button', { name: /표시$/ }) 없음, 표시한 질문 줄에 role img name '표시한 질문'
it('기록 탭에서도 ★ 표시만으로 거를 수 있다')
```

- [ ] **2단계: 실패 확인**
Run: `cd frontend && npm test`
Expected: 새 테스트 FAIL.

- [ ] **3단계: 구현**
- `api.ts`: 위 인터페이스대로.
- `GameRecords.tsx` `ReceiveLog`:
  - 보기 상태 `const [onlyPinned, setOnlyPinned] = useState(false)`는 `ReceiveLog` 안에 둔다(저장하지 않음).
  - 전환은 `transcript-head` 안 `<div className="log-filter" role="group" aria-label="수신 기록 보기">`에 버튼 "전체", "★ 표시만" (`aria-pressed`).
  - 표시만: 질문 중 `pinned`만, 추리 숨김, `pending` 줄은 그대로. 표시한 질문이 0개면 `<li className="empty">` 안내(위 문구. 결과 화면은 `표시한 질문이 없습니다.`만).
  - 질문 줄 `entry-no` 옆에 버튼 `className="pin"`, `aria-pressed`, `aria-label`은 `Q{no} 표시`(반려는 `반려 질문 표시`), 글자 ★(켜짐)/☆(꺼짐). `onTogglePin`이 없으면 버튼 대신 표시한 질문에만 `<span className="pin on" role="img" aria-label="표시한 질문">★</span>`.
- `GamePage.tsx`: `togglePin(seq, next)` — `setGame`으로 그 질문의 `pinned`를 바로 바꾸고 `api.pin` 호출, 실패하면 `setGame`으로 되돌리고 `setError(message)`, `reloadIfStale(err)`. `busy`여도 막지 않는다. `ReceiveLog`에 `onTogglePin={togglePin}`.
- `index.css`: `.log-filter`, `.pin` 스타일. 지금 무전기 머리 색과 글꼴을 따른다. 켜진 ★는 강조색.

- [ ] **4단계: 통과 확인**
Run: `cd frontend && npm test && npm run lint && npm run build`
Expected: 전부 통과.

- [ ] **5단계: 커밋**
```bash
git add frontend/src/api.ts frontend/src/api.test.ts frontend/src/GameRecords.tsx frontend/src/GamePage.tsx frontend/src/GamePage.test.tsx frontend/src/ResultPage.test.tsx frontend/src/index.css
git commit -m "질문에 ★ 표시를 하고 표시한 질문만 모아 본다"
```

---

### Task 3: 프런트 — 추리 작성 모드와 안내문

**파일:**
- 이름 바꿈: `frontend/src/GuessDialog.tsx` → `frontend/src/GuessComposer.tsx` (`git mv`)
- 고침: `frontend/src/GamePage.tsx`, `frontend/src/index.css`(`.guess-dialog` 스타일을 작성 모드용으로)
- 테스트: `frontend/src/GamePage.test.tsx`의 `describe('추리 창')`과 마지막 기회 테스트 두 개(`'마지막 기회에는 질문을 막고 추리 창을 바로 연다'`, `'마지막 기회에 추리 창을 닫아도…'`)

**인터페이스:**
- 쓰는 것: 지금 `GuessDialog`의 props(`text`, `onText`, `costNote`, `pending`, `error`, `onSubmit`, `onClose`)를 그대로 쓴다.
- 만드는 것: `export default function GuessComposer(props 같음)`. 루트는 `<section className="composer guess-composer" aria-labelledby="guess-title">`(접근성 역할 region, 이름 "추리 작성"). 머리 `송신 단말 // 추리 작성`, 제목 `<h2 id="guess-title">추리 작성</h2>`, 안내문 `<p className="guess-notice" role="note">`, 추리 칸(`aria-label="추리"`, `maxLength` 1000), 버튼 "돌아가기"와 "추리 송신".

- [ ] **1단계: 테스트를 새 동작으로 고치기** (`dialog` '추리 제출'을 찾던 곳은 `region` '추리 작성'으로, '취소'는 '돌아가기'로)

```ts
it('추리 제출을 누르면 송신 단말이 추리 작성 모드가 되고, 수신 기록은 그대로 보인다')
// region '추리 작성' 있음, textbox '질문' 없음, heading '수신 기록'과 기존 질문 줄 그대로, dialog 없음
// 추리 칸에 초점, maxLength 1000, '추리가 틀리면 사용 3을 씁니다.'
it('추리 작성 모드는 이상한 점마다 이유를 쓰라고 안내한다')
// role note 텍스트 === 전체 규칙의 안내문 그대로. 예전 문구('알아낸 사실을 빠짐없이…')는 없다
it('추리 칸에서 Enter는 줄바꿈이고 보내지 않는다')
// user.type(추리, '첫 줄{Enter}둘째 줄') → value '첫 줄\n둘째 줄', api.guess·api.ask 호출 없음
it('돌아가기를 누르면 질문 입력으로 돌아가고 초점이 질문 칸에 간다')
it('Esc로 돌아간다. 한글 조합 중의 Esc로는 돌아가지 않는다') // 기존 조합 테스트를 옮긴다
```
그대로 살리되 이름만 바꾸는 기존 테스트: 보내면 작성 모드가 닫히고 질문 칸으로 초점, 실패하면 글과 오류를 두고 작성 모드 유지, 보내는 즉시 닫히고 수신 중 줄이 보이며 질문·추리가 막힘, 돌아갔다 다시 열어도 글이 남고 보낸 뒤 비움, 마지막 기회에 자동으로 열림·돌아가도 다시 열 수 있음.
지우는 테스트: `'글을 쓰는 중에는 바깥을 눌러도 닫지 않는다(빈 창은 닫는다)'`(바깥이 없다).

- [ ] **2단계: 실패 확인**
Run: `cd frontend && npm test -- GamePage`
Expected: 고친 테스트 FAIL.

- [ ] **3단계: 구현**
- `GuessComposer.tsx`: 팝업 바탕(`confirm-backdrop`), `role="dialog"`, `aria-modal`, Tab 가두기를 없앤다. Esc(조합 중 제외, 송신 중 제외)로 `onClose`. 열릴 때 추리 칸에 초점, 실패 시 초점 복귀는 그대로. 추리 칸에 Enter 처리기를 달지 않는다(기본 줄바꿈). 위의 안내문이 예전 `guess-guide` 문장을 대신한다. 파일 머리 주석을 새 동작에 맞게 고친다.
- `GamePage.tsx`: `playing`일 때 `guessOpen`이면 `<form className="composer">` 대신 `<GuessComposer …/>`를 `ReceiveLog`의 children 자리에 넣는다(아래쪽 팝업 렌더링은 지운다). `closeGuess`의 초점 처리는 질문 칸이 다시 그려진 뒤에 해야 하므로 `requestAnimationFrame` 또는 `useEffect`로 옮긴다(테스트 '돌아가기…초점'이 기준).
- `index.css`: 작성 모드는 질문 모드와 한눈에 다르게. 머리 띠와 테두리를 추리 강조색(지금 `.entry-guess`/`s-guess` 계열 색)으로, 안내문은 테두리 있는 상자. 추리 칸 높이는 데스크톱 8줄 안팎, 좁은 화면에서는 줄여 수신 기록이 최소 몇 줄은 보이게.

- [ ] **4단계: 통과 확인**
Run: `cd frontend && npm test && npm run lint && npm run build`
Expected: 전부 통과.

- [ ] **5단계: 화면 확인**
`npm run dev`(이미 켜져 있으면 그대로)로 `http://localhost:5173`에서 사건을 열고: 추리 제출 → 수신 기록을 스크롤하며 쓰기, ★ 표시만 켠 채 쓰기, 돌아가기, 좁은 창 폭. 스크린숏을 남긴다.

- [ ] **6단계: 커밋**
```bash
git add frontend/src/GuessComposer.tsx frontend/src/GuessDialog.tsx frontend/src/GamePage.tsx frontend/src/GamePage.test.tsx frontend/src/index.css
git commit -m "추리를 팝업 대신 송신 단말에서 쓰게 해 수신 기록을 보며 쓴다"
```

---

### 마무리
- [ ] 설계·계획 문서 커밋: `git add docs/superpowers/specs/2026-12-10-guess-workspace-design.md docs/superpowers/plans/2026-12-10-guess-workspace.md`
- [ ] `tools/codex-review.sh`로 Codex 검토 → 반영 커밋 → 끝 커밋이 바뀌면 다시 검토.
- [ ] 로컬 서버 재시작(백엔드 마이그레이션 V7 적용 확인) 후 사용자에게 main 병합 여부를 묻는다.
