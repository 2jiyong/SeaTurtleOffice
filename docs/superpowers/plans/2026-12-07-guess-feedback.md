# 추리 결과에 맞힌 키워드 보여 주기 구현 계획

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 틀린 추리마다 그 추리에서 맞힌 핵심 개수와 맞힌 키워드 이름을 보여 주고, 핵심을 다 맞혔는데 이야기가 어긋난 경우 안내 문장을 붙인다.

**Architecture:** 백엔드가 추리마다 맞힌 핵심 번호를 `game_entries.matched`에 저장하고, 화면 응답(`GuessView`)에는 그 번호를 키워드 이름으로 바꿔 보낸다. 화면은 응시자 한마디 아래에 `핵심 n / m`, 맞힌 이름, `???` 칸을 그린다. 판정 규칙과 AI 서버는 바뀌지 않는다.

**Tech Stack:** Spring Boot(Java, JPA, Flyway, PostgreSQL `int[]`), React + TypeScript + Vitest.

**Spec:** `docs/superpowers/specs/2026-12-07-guess-feedback-design.md`

## Global Constraints

- 화면 응답에는 **맞힌** 키워드의 이름만 싣는다. 못 맞힌 키워드의 이름, 키워드 설명, 필수 용어, 인정 예시, `reason`은 진행 중인 판의 응답에 싣지 않는다.
- 맞힌 이름을 먼저, `???`를 뒤에 둔다(시나리오 순서를 드러내지 않는다). 맞힌 이름끼리는 시나리오 순서.
- 응시자 한마디(`CLOSENESS_LINES`)와 음성은 바꾸지 않는다.
- 이야기 어긋남 안내는 안내 말투: `핵심 키워드는 모두 담겼지만, 이야기가 진상과 맞지 않습니다.`
- 맞힌 추리(`correct`)에는 개수·이름을 표시하지 않는다.
- 예전 추리(`matched`가 null)는 지금처럼 한마디만 보여 준다.
- 보너스는 추리 결과에 표시하지 않는다.
- 사용자에게 보이는 글, 주석, 커밋 메시지는 한국어.

## Review Focus

1. 이 기능 이전에 낸 추리가 섞인 판: DB의 `matched`가 null이어도 저장·복원·응답·화면이 깨지지 않고 한마디만 보인다. → Task 1 `roundTripKeepsNullMatched`, Task 3 `예전 추리는 한마디만`.
2. AI가 범위 밖·중복·순서 뒤섞인 번호를 줄 때: 저장되는 `matched`는 범위 안 번호만, 중복 없이, 오름차순. → Task 1 `matchedIsSortedUniqueInRange`.
3. 시나리오 핵심이 줄어든 뒤 저장된 번호가 범위를 넘을 때: 응답이 실패하지 않고 그 번호만 건너뛴다. → Task 2 `guessViewSkipsNumbersOutsideScenario`.
4. 못 맞힌 키워드 이름이 응답 어디에도 새지 않는다. → Task 2 `wrongGuessShowsMatchedKeywordNamesOnly`.
5. 추리가 여러 개인 판: 각 추리는 자기 결과만 보여 주고(누적 아님), 이야기 어긋남 안내는 해당 추리에만 붙는다. → Task 3 `추리마다 자기 결과만`.

---

### Task 1: 추리마다 맞힌 핵심 번호 저장

**Files:**
- Create: `backend/src/main/resources/db/migration/V6__entries_matched.sql`
- Modify: `backend/src/main/java/com/seaturtle/office/game/Game.java` (`GuessRecord`, `addGuess`)
- Modify: `backend/src/main/java/com/seaturtle/office/game/GameEntryEntity.java`
- Modify: `backend/src/main/java/com/seaturtle/office/game/GameStore.java` (`entries`, `toGame`)
- Modify: `backend/src/main/java/com/seaturtle/office/game/Closeness.java` (주석)
- Test: `backend/src/test/java/com/seaturtle/office/GameStoreTests.java`

**Interfaces:**
- Produces: `public record Game.GuessRecord(int seq, String text, boolean correct, Closeness closeness, List<Integer> matched, String reason)`. `matched`는 이번 추리에서 맞힌 핵심 번호(1부터, 오름차순, 중복 없음, 범위 안). 이 기능 이전 기록은 null.

- [ ] **Step 1: 실패하는 테스트 쓰기** (`GameStoreTests`)

```java
@Test
void matchedIsSortedUniqueInRange() {
	Game game = store.create(client, scenario()); // boys-order, 핵심 3개
	game.addGuess("g", List.of(3, 1, 3, 9, 0), List.of(), false);
	store.save(game);
	Game loaded = store.find(client, game.id()).orElseThrow();
	assertThat(loaded.guesses().getFirst().matched()).containsExactly(1, 3);
}

@Test
void roundTripKeepsNullMatched() {
	// 이 기능 이전에 저장된 추리: matched가 없다.
	Game game = store.create(client, scenario());
	Game old = Game.restore(game.id(), game.clientId(), scenario(), GameStatus.PLAYING, Game.GUESS_COST, 1,
			List.of(), List.of(new Game.GuessRecord(1, "g", false, Closeness.FAR, null, null)), List.of(),
			List.of(), List.of(), game.version());
	store.save(old);
	assertThat(store.find(client, game.id()).orElseThrow().guesses().getFirst().matched()).isNull();
}
```

기존 `roundTripKeepsEverything`은 `guesses` 동등 비교로 `matched` 왕복도 확인한다. 그대로 둔다.

- [ ] **Step 2: 실패 확인**

Run: `cd backend && ./gradlew test --tests GameStoreTests` (Docker 필요)
Expected: 컴파일 실패(`matched()` 없음)

- [ ] **Step 3: 구현**
- `V6__entries_matched.sql`: `alter table game_entries add column matched int[];` 위에 주석: 추리에서 맞힌 핵심 번호(1부터). 이 기능 이전 기록은 null.
- `GameEntryEntity`: `@JdbcTypeCode(SqlTypes.ARRAY) Integer[] matched;` (`GameEntity.keywordFound`와 같은 방식, nullable).
- `Game.addGuess`: 이미 만드는 `hit`(TreeSet)을 `List.copyOf(hit)`로 `GuessRecord.matched`에 넣는다.
- `GameStore.entries`: `e.matched = g.matched() == null ? null : g.matched().toArray(Integer[]::new)`. `toGame`: null이면 null, 아니면 `List.of(e.matched)`.
- 주석 고치기: `GuessRecord`("맞힌 개수는 담지 않는다" → matched 설명), `Closeness`("맞힌 개수와 빠진 항목은 알려 주지 않는다" → "한마디를 고르는 데 쓴다. 맞힌 키워드는 GuessRecord.matched").

- [ ] **Step 4: 통과 확인**

Run: `cd backend && ./gradlew test --tests GameStoreTests --tests GameFlowTests`
Expected: PASS

- [ ] **Step 5: 커밋**

```bash
git add backend/src
git commit -m "백엔드: 추리마다 맞힌 핵심 번호를 저장한다"
```

### Task 2: 응답에 맞힌 키워드 이름 싣기

**Files:**
- Modify: `backend/src/main/java/com/seaturtle/office/game/GameDtos.java` (`GuessView`, `GameView.of`)
- Test: `backend/src/test/java/com/seaturtle/office/GameFlowTests.java`

**Interfaces:**
- Consumes: `Game.GuessRecord.matched()` (Task 1)
- Produces: `public record GuessView(int seq, String text, boolean correct, Closeness closeness, List<String> matched)`, `public static GuessView of(Game.GuessRecord g, List<Keyword> keywords)`. JSON의 `guesses[i].matched`: 맞힌 키워드 이름 배열(시나리오 순서) 또는 null.

- [ ] **Step 1: 실패하는 테스트 쓰기** (`GameFlowTests`)

`wrongGuessShowsOnlyCloseness`를 아래로 바꾼다. 가짜 판정기에서 `"모르겠어요"`는 핵심 1·3을 맞힌다.

```java
@Test
void wrongGuessShowsMatchedKeywordNamesOnly() throws Exception {
	var game = games.start(client, "boys-order").game();
	String body = mvc.perform(post("/api/games/" + game.id() + "/guesses").contentType(APPLICATION_JSON)
			.content("{\"text\":\"모르겠어요\"}"))
			.andExpect(jsonPath("$.guesses[0].closeness").value("ONE_SHORT"))
			.andExpect(jsonPath("$.guesses[0].matched[0]").value("넘겨진 아버지의 권위"))
			.andExpect(jsonPath("$.guesses[0].matched[1]").value("엄지의 규율"))
			.andExpect(jsonPath("$.guesses[0].matched.length()").value(2))
			.andExpect(jsonPath("$.guesses[0].missing").doesNotExist())
			.andReturn().getResponse().getContentAsString(java.nio.charset.StandardCharsets.UTF_8);
	// 못 맞힌 키워드의 이름과 맞힌 키워드의 설명은 응답 어디에도 없다.
	assertThat(body).doesNotContain("해낼 수 없는 지시").doesNotContain("카포");
}

@Test
void guessViewSkipsNumbersOutsideScenario() {
	// 시나리오 핵심이 줄어든 뒤 예전 번호가 남은 경우
	var keywords = List.of(new Keyword("가", "a"), new Keyword("나", "b"));
	var g = new Game.GuessRecord(1, "t", false, Closeness.ONE_SHORT, List.of(2, 3), null);
	assertThat(GameDtos.GuessView.of(g, keywords).matched()).containsExactly("나");
	var old = new Game.GuessRecord(1, "t", false, Closeness.FAR, null, null);
	assertThat(GameDtos.GuessView.of(old, keywords).matched()).isNull();
}
```

`"카포"`는 boys-order 1번 키워드 설명에만 있고 문제 본문에는 없다(2026-12-07 확인). 시작 직후라 열린 힌트도 없다.

- [ ] **Step 2: 실패 확인**

Run: `cd backend && ./gradlew test --tests GameFlowTests`
Expected: 컴파일 실패(`GuessView.of(g, keywords)` 없음)

- [ ] **Step 3: 구현**: `GuessView`에 `matched`를 더하고 `of`를 public으로. 번호를 `keywords.get(n - 1).name()`으로 바꾸고 범위 밖은 건너뛴다. `GameView.of`에서 `GuessView.of(g, s.keywords())`. `GuessView` 주석: 맞힌 키워드 이름만 싣고 설명·reason은 싣지 않는다.

- [ ] **Step 4: 통과 확인**

Run: `cd backend && ./gradlew test`
Expected: 전체 PASS

- [ ] **Step 5: 커밋**

```bash
git add backend/src
git commit -m "백엔드: 추리 응답에 맞힌 키워드 이름을 싣는다"
```

### Task 3: 화면에 맞힌 개수·이름과 이야기 어긋남 안내

**Files:**
- Modify: `frontend/src/api.ts` (`GuessRecord`, `Closeness` 주석)
- Modify: `frontend/src/GameRecords.tsx` (추리 항목)
- Modify: `frontend/src/index.css`
- Modify: `DEVELOPMENT.md` 168줄
- Test: `frontend/src/GamePage.test.tsx` (`추리 결과와 진상 공개`)

**Interfaces:**
- Consumes: JSON `guesses[i].matched: string[] | null` (Task 2)
- Produces: `GuessRecord.matched?: string[] | null` (기존 테스트 데이터에 없어도 되도록 선택 항목, undefined는 null과 같게 다룬다)

- [ ] **Step 1: 실패하는 테스트 쓰기**

기존 `it.each(... '개수와 보너스는 보여 주지 않는다')`를 아래로 바꾼다. 테스트 데이터의 `keywordCount`는 3. 키워드 줄은 수신 기록 목록 안에서 찾는다.

```tsx
it('오답 추리에는 한마디 아래에 맞힌 개수와 맞힌 이름, 못 맞힌 칸을 보여 준다', async () => {
  await openGame({ guesses: [{ seq: 1, text: 't', correct: false, closeness: 'ONE_SHORT', matched: ['가', '다'] }] })
  const log = screen.getByRole('list', { name: '수신 기록 목록' })
  expect(log.textContent).toContain('거의 다 왔구나.')
  expect(log.textContent).toContain('핵심 2 / 3')
  // 맞힌 이름 먼저, 못 맞힌 칸은 뒤
  expect(log.textContent).toMatch(/가.*다.*\?\?\?/)
  expect(log.textContent).not.toContain('보너스')
  expect(log.textContent).not.toContain('이야기가 진상과 맞지 않습니다')
})

it('핵심을 모두 맞혔는데 틀리면 안내 문장을 붙인다', async () => {
  await openGame({ guesses: [{ seq: 1, text: 't', correct: false, closeness: 'ONE_SHORT', matched: ['가', '나', '다'] }] })
  const log = screen.getByRole('list', { name: '수신 기록 목록' })
  expect(log.textContent).toContain('핵심 3 / 3')
  expect(log.textContent).toContain('핵심 키워드는 모두 담겼지만, 이야기가 진상과 맞지 않습니다.')
  expect(log.textContent).not.toContain('???')
})

it('예전 추리는 한마디만 보여 준다', async () => {
  await openGame({ guesses: [{ seq: 1, text: 't', correct: false, closeness: 'FAR', matched: null }] })
  const log = screen.getByRole('list', { name: '수신 기록 목록' })
  expect(log.textContent).toContain('아직 멀었단다.')
  expect(log.textContent).not.toMatch(/핵심 \d/)
})

it('추리마다 자기 결과만 보여 준다', async () => {
  await openGame({ guesses: [
    { seq: 1, text: 'a', correct: false, closeness: 'TWO_SHORT', matched: ['가'] },
    { seq: 2, text: 'b', correct: false, closeness: 'ONE_SHORT', matched: ['가', '나', '다'] },
  ] })
  const items = screen.getAllByText(/핵심 \d \/ 3/)
  expect(items.map((el) => el.textContent)).toEqual(['핵심 1 / 3', '핵심 3 / 3'])
  expect(screen.getAllByText('핵심 키워드는 모두 담겼지만, 이야기가 진상과 맞지 않습니다.')).toHaveLength(1)
})
```

`핵심 n / m`은 다른 글자와 떨어진 자기 요소(예: `<span>`)에 넣어 `getAllByText`로 잡히게 한다. 맞힌 추리(`correct: true`)에는 이 줄이 없다는 것은 기존 정답 테스트(370줄 근처)에 `expect(log.textContent).not.toMatch(/핵심 \d/)`를 더해 확인한다.

- [ ] **Step 2: 실패 확인**

Run: `cd frontend && npx vitest run src/GamePage.test.tsx`
Expected: 새 테스트 FAIL

- [ ] **Step 3: 구현**
- `api.ts`: `GuessRecord`에 `matched?: string[] | null` (주석: 이 추리에서 맞힌 핵심 키워드 이름, 시나리오 순서. 이 기능 이전 추리는 null). `Closeness` 주석에서 "맞힌 개수는 알려 주지 않는다"를 뺀다.
- `GameRecords.tsx`: 추리 항목에서 `Transmission` 다음에, `!correct && matched`일 때만 키워드 줄을 그린다. `total = game.scenario.keywordCount`, `missing = Math.max(0, total - matched.length)`. 내용: `핵심 n / total` 칸, 맞힌 이름마다 `✓ 이름`, `???` 칸 `missing`개(각 `aria-label="못 맞힌 핵심"`). `matched.length >= total`이면 그 아래에 안내 문장. `CLOSENESS_LINES` 위 주석을 "한마디는 빠진 개수로 고르고, 맞힌 키워드는 그 아래 따로 보여 준다"로 고친다.
- `index.css`: 키워드 줄과 안내 문장 스타일. 지금 수신 기록의 `.stamp-note`·`.proposition` 결에 맞추고, 좁은 화면(966·971줄 근처 미디어 쿼리)에서 줄바꿈되게 한다. 새 추리(`fresh`)는 기존 등장 효과를 따른다.
- `DEVELOPMENT.md` 168줄: "맞힌 개수와 어떤 키워드가 빠졌는지는 알려 주지 않는다. 백엔드도 화면에 단계(`closeness`)만 보낸다." → "한마디 아래에 그 추리에서 맞힌 핵심 개수와 맞힌 키워드 이름을 보여 준다(못 맞힌 칸은 `???`, 빠진 키워드의 이름·설명은 보내지 않는다). 핵심을 모두 맞혔는데 이야기가 어긋나면 안내 문장을 붙인다."

- [ ] **Step 4: 통과 확인**

Run: `cd frontend && npm test && npx tsc -b && npm run lint`
Expected: 모두 통과

- [ ] **Step 5: 눈으로 확인**: 개발 서버에서 boys-order 판을 열고 틀린 추리를 하나 내, 넓은 화면과 좁은 화면(모바일 폭)에서 키워드 줄이 한마디 아래에 자연스럽게 보이는지 본다.

- [ ] **Step 6: 커밋**

```bash
git add frontend/src DEVELOPMENT.md
git commit -m "화면: 틀린 추리에 맞힌 키워드와 이야기 어긋남 안내를 보여 준다"
```
