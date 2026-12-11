package com.seaturtle.office.game;

import java.util.ArrayList;
import java.util.List;
import java.util.Collection;
import java.util.Set;
import java.util.TreeSet;

import com.seaturtle.office.content.Scenario;

/**
 * 한 판의 진행 상태와 규칙. 저장은 GameStore가 맡는다.
 * 요청 하나 안에서만 쓰는 객체라 스레드 안전하지 않다. 두 요청이 같은 판을 바꾸면 저장할 때 version으로 막는다.
 */
public class Game {

	/** 한 판에 쓸 수 있는 사용 횟수. 질문 1, 틀린 추리 3(2026-11-28에 5에서 3으로). */
	public static final int LIMIT = 40;
	public static final int GUESS_COST = 3;
	/** 사용 10, 20, 30에서 힌트가 하나씩 열린다. */
	public static final int HINT_STEP = 10;
	/** 힌트는 한도 전까지만(10, 20, 30). 40에는 힌트가 없다. */
	public static final int MAX_HINTS = (LIMIT - 1) / HINT_STEP;

	/**
	 * 질문 하나. 반려(answer.rejected())된 질문은 번호(no)가 null이다.
	 * proposition: 진행자가 읽은 명제(화면에 보인다, 반려·예전 기록은 null).
	 * reason: 판정 근거. 진상이 담겨 있어 끝난 판에서만 화면에 보낸다(GameDtos.QuestionView).
	 * pinned: 플레이어가 단 표시(★). 판정·점수와는 상관없고, GameStore.pin으로만 바뀐다.
	 * reported, reportMemo: 끝난 판에서 플레이어가 답을 신고했는지와 그 메모. GameStore.report로만 바뀐다.
	 */
	public record QuestionRecord(Integer no, int seq, String text, Answer answer, String proposition, String reason,
			boolean pinned, boolean reported, String reportMemo) {
	}

	/** 힌트가 열린 순간의 순번(seq)과 함께 남긴다. 화면은 이 순서대로 질문 사이에 끼워 넣는다. */
	public record HintRecord(int no, int seq, String text) {
	}

	/**
	 * 추리 하나. 보너스는 담지 않는다(게임이 끝날 때 bonusFound로 공개한다).
	 * matched: 이 추리에서 맞힌 핵심 키워드 이름(추리할 때의 이름, 시나리오 순서, 중복 없음). 이 기능 이전 기록은 null.
	 * 번호가 아니라 이름으로 남겨, 시나리오의 키워드 순서가 나중에 바뀌어도 맞히지 않은 이름이 보이지 않게 한다.
	 * total: 추리할 때의 핵심 키워드 개수(화면의 분모). 시나리오가 나중에 바뀌어도 그 추리의 결과가 달라 보이지 않게 한다.
	 * 이 기능 이전 기록은 null.
	 * reason: 채점 근거. 진상이 담겨 있어 끝난 판에서만 화면에 보낸다(GameDtos.GuessView).
	 */
	public record GuessRecord(int seq, String text, boolean correct, Closeness closeness, List<String> matched,
			Integer total, String reason) {
	}

	private final String id;
	private final String clientId;
	private final Scenario scenario;
	private final List<QuestionRecord> questions = new ArrayList<>();
	private final List<GuessRecord> guesses = new ArrayList<>();
	private final List<HintRecord> hints = new ArrayList<>();
	/** 여러 추리에 걸쳐 맞힌 보너스 번호(1부터) */
	private final Set<Integer> bonusFound = new TreeSet<>();
	/** 여러 추리에 걸쳐 맞힌 핵심 키워드 번호(1부터). 게임이 끝나야 공개한다. */
	private final Set<Integer> keywordFound = new TreeSet<>();
	private GameStatus status = GameStatus.PLAYING;
	/** 사용 횟수. 열린 힌트 수와 등급은 모두 이 값에서 계산한다. */
	private int used;
	/** 질문과 답안을 한 줄로 늘어놓기 위한 순번 */
	private int seq;
	/** DB에서 읽었을 때의 버전. 새 판은 0. */
	private final long version;

	/** 새 판 */
	public Game(String id, String clientId, Scenario scenario) {
		this(id, clientId, scenario, 0);
	}

	private Game(String id, String clientId, Scenario scenario, long version) {
		this.id = id;
		this.clientId = clientId;
		this.scenario = scenario;
		this.version = version;
	}

	/** DB에 저장된 판을 되살린다. 규칙 확인 없이 값을 그대로 넣는다. */
	public static Game restore(String id, String clientId, Scenario scenario, GameStatus status, int used, int seq,
			List<QuestionRecord> questions, List<GuessRecord> guesses, List<HintRecord> hints,
			Collection<Integer> keywordFound, Collection<Integer> bonusFound, long version) {
		Game game = new Game(id, clientId, scenario, version);
		game.status = status;
		game.used = used;
		game.seq = seq;
		game.questions.addAll(questions);
		game.guesses.addAll(guesses);
		game.hints.addAll(hints);
		game.keywordFound.addAll(keywordFound);
		game.bonusFound.addAll(bonusFound);
		return game;
	}

	public String id() {
		return id;
	}

	public Scenario scenario() {
		return scenario;
	}

	public String clientId() {
		return clientId;
	}

	/** 마지막으로 쓴 순번 */
	public int seq() {
		return seq;
	}

	public long version() {
		return version;
	}

	public GameStatus status() {
		return status;
	}

	public int used() {
		return used;
	}

	/** 힌트가 열리는 사용 횟수 목록. 힌트가 2개면 [10, 20]. */
	public static List<Integer> hintStepsFor(int hintCount) {
		List<Integer> steps = new ArrayList<>();
		for (int i = 1; i <= Math.min(hintCount, MAX_HINTS); i++) {
			steps.add(i * HINT_STEP);
		}
		return List.copyOf(steps);
	}

	public List<Integer> hintSteps() {
		return hintStepsFor(scenario.hints().size());
	}

	/** 이 게임에서 쓸 수 있는 힌트 수(시나리오 힌트 수, 최대 MAX_HINTS) */
	private int hintCount() {
		return Math.min(scenario.hints().size(), MAX_HINTS);
	}

	public int hintsOpen() {
		return hints.size();
	}

	public List<HintRecord> hints() {
		return List.copyOf(hints);
	}

	/** 사용 횟수가 힌트 자리를 넘었으면, 아직 열리지 않은 힌트를 지금 순번으로 남긴다. */
	private void openHints() {
		int due = Math.min(hintCount(), used / HINT_STEP);
		while (hints.size() < due) {
			int no = hints.size() + 1;
			hints.add(new HintRecord(no, ++seq, scenario.hints().get(no - 1)));
		}
	}

	/** 힌트 받기를 누르면 올라갈 사용 횟수. 남은 힌트가 없으면 null. */
	public Integer nextHintAt() {
		int open = hintsOpen();
		return open < hintCount() ? (open + 1) * HINT_STEP : null;
	}

	/** 사용 횟수를 다 써서 마지막 추리 한 번만 남은 상태. */
	public boolean finalChance() {
		return status == GameStatus.PLAYING && used >= LIMIT;
	}

	/**
	 * 맞힌 보너스 하나가 덜어 주는 사용 횟수. 처음에는 틀린 추리 한 번만큼(5)이었고, 추리 비용을 3으로 내린 뒤에도 5로 둔다.
	 * 등급은 저장하지 않고 볼 때마다 계산하므로, 이 값을 바꾸면 이미 끝난 판의 등급도 바뀐다.
	 */
	public static final int BONUS_SAVE = 5;

	/** 맞힌 보너스가 덜어 준 사용 횟수. 해결한 판에만 있다. */
	public int bonusSaved() {
		return status == GameStatus.SOLVED ? BONUS_SAVE * bonusFound.size() : 0;
	}

	/** 등급을 매기는 사용 횟수: 해결하면 사용 − 보너스(0 아래로는 안 내려간다), 아니면 사용 그대로 */
	public int adjustedUsed() {
		return Math.max(0, used - bonusSaved());
	}

	/** 끝난 판의 등급. 진행 중이면 null. */
	public Grade grade() {
		return switch (status) {
			case PLAYING -> null;
			case SOLVED -> Grade.solved(adjustedUsed());
			case FAILED, GAVE_UP -> Grade.unsolved(keywordFound.size());
		};
	}

	/** 질문할 수 있는지 판정 전에 확인한다(한도를 넘으면 판정 비용을 쓰지 않는다). */
	public void requireQuestionAllowed() {
		requirePlaying();
		if (used >= LIMIT) {
			throw new IllegalStateException("질문을 모두 썼습니다. 마지막 추리만 남았습니다.");
		}
	}

	public List<QuestionRecord> questions() {
		return List.copyOf(questions);
	}

	public List<GuessRecord> guesses() {
		return List.copyOf(guesses);
	}

	public void requirePlaying() {
		if (status != GameStatus.PLAYING) {
			throw new GameEndedException();
		}
	}

	public QuestionRecord addQuestion(String text, Answer answer) {
		return addQuestion(text, answer, null, null);
	}

	/** 반려된 질문은 횟수를 쓰지 않고 번호 없이 남는다. 힌트도 열지 않는다. */
	public QuestionRecord addQuestion(String text, Answer answer, String proposition, String reason) {
		requireQuestionAllowed();
		boolean rejected = answer.rejected();
		Integer no = rejected ? null : (int) questions.stream().filter(q -> q.no() != null).count() + 1;
		String shown = rejected || proposition == null || proposition.isBlank() ? null : proposition.strip();
		var record = new QuestionRecord(no, ++seq, text, answer, shown, reason, false, false, null);
		questions.add(record);
		if (!rejected) {
			used++;
			openHints();
		}
		return record;
	}

	/** story: 답안 전체가 진상과 맞는 이야기인가. 기록에만 남기고 정답에는 쓰지 않는다(핵심을 모두 맞히면 정답). */
	public GuessRecord addGuess(String text, List<Integer> matched, List<Integer> bonus, boolean story) {
		return addGuess(text, matched, bonus, story, null);
	}

	public GuessRecord addGuess(String text, List<Integer> matched, List<Integer> bonus, boolean story,
			String reason) {
		return addGuess(text, matched, bonus, story, reason, true);
	}

	/**
	 * keepNames: 맞힌 키워드 이름과 개수를 기록에 남길지. 판정한 AI 서버와 키워드 순서가 같은지 확인할 수 없으면
	 * false로, 판정과 횟수는 그대로 하되 이름은 남기지 않는다(번호가 다른 키워드를 가리킬 수 있다).
	 */
	public GuessRecord addGuess(String text, List<Integer> matched, List<Integer> bonus, boolean story,
			String reason, boolean keepNames) {
		requirePlaying();
		boolean last = used >= LIMIT;
		int total = scenario.keywords().size();
		Set<Integer> hit = new TreeSet<>();
		matched.stream().filter(n -> n >= 1 && n <= total).forEach(hit::add);
		keywordFound.addAll(hit);
		bonus.stream().filter(n -> n >= 1 && n <= scenario.bonuses().size()).forEach(bonusFound::add);
		boolean allHit = total > 0 && hit.size() == total;
		// 2026-12-12부터 이야기 판정(story)은 정답에 쓰지 않는다. 핵심 키워드를 모두 맞히면 정답이다.
		boolean correct = allHit;
		var closeness = correct ? Closeness.CORRECT : Closeness.of(Math.max(1, total - hit.size()));
		List<String> names = hit.stream().map(n -> scenario.keywords().get(n - 1).name()).toList();
		var record = keepNames ? new GuessRecord(++seq, text, correct, closeness, names, total, reason)
				: new GuessRecord(++seq, text, correct, closeness, null, null, reason);
		guesses.add(record);
		// 추리는 틀렸을 때만 사용 횟수를 쓴다. 맞히면 그대로 끝난다.
		if (!last && !correct) {
			used = Math.min(LIMIT, used + GUESS_COST);
			openHints();
		}
		if (correct) {
			status = GameStatus.SOLVED;
		} else if (last) {
			// 마지막 추리까지 틀렸다.
			status = GameStatus.FAILED;
		}
		return record;
	}

	public void useHint() {
		requirePlaying();
		Integer next = nextHintAt();
		if (next == null) {
			throw new IllegalStateException("남은 힌트가 없습니다");
		}
		// 시나리오에 힌트가 늘어 이미 지난 자리의 힌트가 남았으면, 사용 횟수는 줄이지 않고 그 힌트만 연다.
		used = Math.max(used, next);
		openHints();
	}

	public void giveUp() {
		requirePlaying();
		status = GameStatus.GAVE_UP;
	}

	public Set<Integer> keywordFound() {
		return Set.copyOf(keywordFound);
	}

	public Set<Integer> bonusFound() {
		return Set.copyOf(bonusFound);
	}
}
