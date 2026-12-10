package com.seaturtle.office.game;

import java.time.OffsetDateTime;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;
import java.util.Optional;
import java.util.UUID;

import org.springframework.orm.ObjectOptimisticLockingFailureException;
import org.springframework.stereotype.Component;
import org.springframework.transaction.annotation.Transactional;

import com.seaturtle.office.content.ContentRepository;
import com.seaturtle.office.content.Scenario;
import com.seaturtle.office.game.GameEntryEntity.Kind;

/**
 * 게임을 DB(games, game_entries)에 쓰고 되살린다. 기기(clientId)가 다르면 없는 판으로 본다.
 * 시나리오 파일이 사라진 판과 초기화로 숨긴 판도 없는 판으로 본다(지우지는 않는다).
 */
@Component
public class GameStore {

	private final GameEntityRepository repo;
	private final ContentRepository content;

	public GameStore(GameEntityRepository repo, ContentRepository content) {
		this.repo = repo;
		this.content = content;
	}

	/** 새 판. 이 기기에 같은 시나리오의 판이 있으면 DataIntegrityViolationException. */
	@Transactional
	public Game create(String clientId, Scenario scenario) {
		Game game = new Game(UUID.randomUUID().toString(), clientId, scenario);
		GameEntity entity = new GameEntity();
		entity.id = UUID.fromString(game.id());
		entity.clientId = UUID.fromString(clientId);
		entity.scenarioSlug = scenario.slug();
		entity.createdAt = OffsetDateTime.now();
		copy(game, entity);
		repo.saveAndFlush(entity);
		return game;
	}

	@Transactional(readOnly = true)
	public Optional<Game> find(String clientId, String gameId) {
		Optional<UUID> client = uuid(clientId);
		Optional<UUID> id = uuid(gameId);
		if (client.isEmpty() || id.isEmpty()) {
			return Optional.empty();
		}
		return repo.findByIdAndClientIdAndHiddenAtIsNull(id.get(), client.get()).flatMap(this::toGame);
	}

	@Transactional(readOnly = true)
	public Optional<Game> findByScenario(String clientId, String slug) {
		return uuid(clientId).flatMap(c -> repo.findByClientIdAndScenarioSlugAndHiddenAtIsNull(c, slug)).flatMap(this::toGame);
	}

	@Transactional(readOnly = true)
	public List<Game> list(String clientId) {
		return uuid(clientId).map(repo::findByClientIdAndHiddenAtIsNull).orElse(List.of()).stream()
				.flatMap(e -> toGame(e).stream())
				.toList();
	}

	/** 읽었을 때의 버전과 DB 버전이 다르면(그사이 다른 요청이 바꿨거나 지웠으면) GameConflictException. */
	@Transactional
	public void save(Game game) {
		GameEntity entity = repo.findLockedByIdAndClientIdAndHiddenAtIsNull(UUID.fromString(game.id()), UUID.fromString(game.clientId()))
				.orElseThrow(GameConflictException::new);
		if (entity.version != game.version()) {
			throw new GameConflictException();
		}
		copy(game, entity);
		int known = entity.lastEntrySeq();
		OffsetDateTime now = OffsetDateTime.now();
		for (GameEntryEntity entry : entries(game)) {
			if (entry.seq > known) {
				entry.game = entity;
				entry.createdAt = now;
				entity.entries.add(entry);
			}
		}
		try {
			repo.saveAndFlush(entity);
		} catch (ObjectOptimisticLockingFailureException e) {
			// 버전 확인과 저장 사이에 다른 트랜잭션이 먼저 저장했다.
			throw new GameConflictException();
		}
	}

	/** 판을 숨긴다(초기화). 판과 항목은 DB에 남는다. 이 기기의 판이 아니거나 시나리오가 사라진 판이면 false. */
	@Transactional
	public boolean hide(String clientId, String gameId) {
		Optional<UUID> client = uuid(clientId);
		Optional<UUID> id = uuid(gameId);
		if (client.isEmpty() || id.isEmpty()) {
			return false;
		}
		// 시나리오 파일이 사라진 판은 없는 판으로 본다(목록·조회와 같다). 숨기지 않고 그대로 둔다.
		boolean visible = repo.findByIdAndClientIdAndHiddenAtIsNull(id.get(), client.get())
				.filter(e -> content.scenario(e.scenarioSlug).isPresent())
				.isPresent();
		return visible && repo.hideOwned(id.get(), client.get(), OffsetDateTime.now()) > 0;
	}

	private static void copy(Game game, GameEntity entity) {
		entity.status = game.status();
		entity.used = game.used();
		entity.seq = game.seq();
		entity.keywordFound = game.keywordFound().stream().sorted().toArray(Integer[]::new);
		entity.bonusFound = game.bonusFound().stream().sorted().toArray(Integer[]::new);
		entity.updatedAt = OffsetDateTime.now();
	}

	/**
	 * 질문 하나의 표시를 바꾼다. 판의 version을 올리지 않고 그 줄만 바꿔, 판정 중인 질문·추리의 저장과 부딪히지 않는다.
	 * 판 행을 잠근 채 같은 트랜잭션에서 상태를 확인하므로, 그사이 다른 탭이 판을 끝내거나 숨겨도 표시가 바뀌지 않는다.
	 * 없는 판·다른 기기·숨긴 판·시나리오가 사라진 판은 GameNotFoundException("게임"), 끝난 판은 GameEndedException.
	 * 그 판에 그 seq의 질문이 없으면 false.
	 */
	@Transactional
	public boolean pin(String clientId, String gameId, int seq, boolean pinned) {
		GameEntity entity = lockOwned(clientId, gameId);
		if (entity.status != GameStatus.PLAYING) {
			throw new GameEndedException();
		}
		return repo.pinQuestion(entity.id, seq, Kind.QUESTION, pinned) == 1;
	}

	/**
	 * 끝난 판의 질문 하나를 신고한다(메모는 null일 수 있다). 판 행을 잠근 트랜잭션에서 상태를 확인하고,
	 * 아직 신고하지 않은 줄만 바꾼다. 없는 판·다른 기기·숨긴 판은 GameNotFoundException("게임"),
	 * 진행 중인 판과 이미 신고한 질문은 IllegalStateException(409). 그 판에 그 seq의 질문이 없으면 false.
	 */
	@Transactional
	public boolean report(String clientId, String gameId, int seq, String memo) {
		GameEntity entity = lockOwned(clientId, gameId);
		if (entity.status == GameStatus.PLAYING) {
			throw new IllegalStateException("진행 중인 판은 신고할 수 없습니다");
		}
		if (repo.reportQuestion(entity.id, seq, Kind.QUESTION, memo, OffsetDateTime.now()) == 1) {
			return true;
		}
		if (repo.questionExists(entity.id, seq, Kind.QUESTION)) {
			throw new IllegalStateException("이미 신고한 질문입니다");
		}
		return false;
	}

	/** 이 기기의 숨기지 않은 판을 잠그고 읽는다. 시나리오가 사라진 판도 없는 판으로 본다. */
	private GameEntity lockOwned(String clientId, String gameId) {
		Optional<UUID> client = uuid(clientId);
		Optional<UUID> id = uuid(gameId);
		if (client.isEmpty() || id.isEmpty()) {
			throw new GameNotFoundException("게임");
		}
		return repo.findLockedByIdAndClientIdAndHiddenAtIsNull(id.get(), client.get())
				.filter(e -> content.scenario(e.scenarioSlug).isPresent())
				.orElseThrow(() -> new GameNotFoundException("게임"));
	}

	/** save()는 새 줄(seq가 DB보다 큰 것)만 넣으므로, 이미 있는 질문의 표시(pinned)를 덮어쓰지 않는다. */
	private static List<GameEntryEntity> entries(Game game) {
		List<GameEntryEntity> result = new ArrayList<>();
		for (var q : game.questions()) {
			GameEntryEntity e = entry(Kind.QUESTION, q.seq(), q.text());
			e.no = q.no();
			e.answer = q.answer();
			e.proposition = q.proposition();
			e.reason = q.reason();
			result.add(e);
		}
		for (var g : game.guesses()) {
			GameEntryEntity e = entry(Kind.GUESS, g.seq(), g.text());
			e.correct = g.correct();
			e.closeness = g.closeness();
			e.matched = g.matched() == null ? null : g.matched().toArray(String[]::new);
			e.keywordTotal = g.total();
			e.reason = g.reason();
			result.add(e);
		}
		for (var h : game.hints()) {
			GameEntryEntity e = entry(Kind.HINT, h.seq(), h.text());
			e.no = h.no();
			result.add(e);
		}
		return result;
	}

	private static GameEntryEntity entry(Kind kind, int seq, String text) {
		GameEntryEntity e = new GameEntryEntity();
		e.kind = kind;
		e.seq = seq;
		e.text = text;
		return e;
	}

	private Optional<Game> toGame(GameEntity entity) {
		return content.scenario(entity.scenarioSlug).map(scenario -> {
			List<Game.QuestionRecord> questions = new ArrayList<>();
			List<Game.GuessRecord> guesses = new ArrayList<>();
			List<Game.HintRecord> hints = new ArrayList<>();
			for (GameEntryEntity e : entity.entries) {
				switch (e.kind) {
					case QUESTION -> questions.add(
							new Game.QuestionRecord(e.no, e.seq, e.text, e.answer, e.proposition, e.reason, e.pinned,
								e.reportedAt != null, e.reportMemo));
					case GUESS -> guesses.add(new Game.GuessRecord(e.seq, e.text, e.correct, e.closeness,
							e.matched == null ? null : List.of(e.matched), e.keywordTotal, e.reason));
					case HINT -> hints.add(new Game.HintRecord(e.no, e.seq, e.text));
				}
			}
			return Game.restore(entity.id.toString(), entity.clientId.toString(), scenario, entity.status,
					entity.used, entity.seq, questions, guesses, hints,
					Arrays.asList(entity.keywordFound), Arrays.asList(entity.bonusFound), entity.version);
		});
	}

	/** UUID가 아니면 빈 값. 대소문자만 다른 값도 같은 UUID로 읽는다. */
	private static Optional<UUID> uuid(String value) {
		try {
			return Optional.of(UUID.fromString(value));
		} catch (IllegalArgumentException | NullPointerException e) {
			return Optional.empty();
		}
	}
}
