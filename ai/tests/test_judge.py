import asyncio
import time
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from app.config import Settings, get_settings
from app.content import ContentRepository, parse_keywords
from app.judges import Completion, FakeJudge, make_judge
from app.main import app
from app.prompts import ANSWERS, GUESS_RULES, GUESS_SCHEMA, QUESTION_RULES, QUESTION_SCHEMA, HistoryItem, JudgePrompts, Prompt

CODES = ["YES", "NO", "PARTIAL_SOME", "PARTIAL_CONDITION", "IRRELEVANT_UNRELATED",
         "IRRELEVANT_UNDECIDED", "INVALID_FORM", "INVALID_TRUTH", "INVALID_RULE"]


@pytest.fixture(scope="module")
def content():
    return ContentRepository(get_settings().game_content_dir)


@pytest.fixture(scope="module")
def client(monkeypatch_module):
    monkeypatch_module.setenv("LLM_PROVIDER", "fake")
    get_settings.cache_clear()
    with TestClient(app) as c:
        yield c
    get_settings.cache_clear()


@pytest.fixture(scope="module")
def monkeypatch_module():
    mp = pytest.MonkeyPatch()
    yield mp
    mp.undo()


def test_loads_base_and_scenarios(content):
    assert len(content.base) == 10
    assert content.scenarios


def test_every_scenario_is_complete(content):
    for s in content.scenarios.values():
        assert s.title and s.problem and s.truth, s.slug
        assert s.keywords, f"{s.slug} 핵심 키워드"
        assert s.hints, f"{s.slug} 힌트"


def test_every_uses_id_exists_in_world(content):
    assert content.missing_uses() == {}


def test_prompt_carries_truth_but_not_detail_docs(content):
    s = content.scenario("boys-order")
    prompt = JudgePrompts(content, 40).question(s, [], "질문")
    assert s.truth in prompt.system
    # 상세 문서는 넣지 않는다. 필요한 사실은 사건 정보의 주요 개념에 있다.
    assert content.details["syndicate.fingers.index.history"].text not in prompt.system
    assert "## 출처" not in prompt.system
    assert "<question>\n이 사건에서 질문\n</question>" in prompt.user


def test_materials_carry_case_info(content):
    s = content.scenario("boys-order")
    assert "남자 열 명 (솔다토" in s.case_info
    m = JudgePrompts(content, 40).materials("boys-order")
    assert m.index("## [진상]") < m.index("## [사건 정보]") < m.index("## [핵심 키워드]")
    assert s.case_info in m


def test_fake_judge_flow(client):
    assert client.get("/health").json()["fake"] is True

    r = client.post("/judge/question", json={"scenario": "boys-order", "question": "세입자들은 죽었나요?"})
    assert r.status_code == 200
    assert r.json()["answer"] == "IRRELEVANT_UNRELATED"
    assert r.json()["proposition"] == "" and r.json()["reason"] == "가짜 판정기"

    r = client.post("/judge/guess", json={"scenario": "boys-order", "guess": "모르겠어요"})
    assert r.status_code == 200
    assert {k: v for k, v in r.json().items() if k != "metrics"} == {
        "matched": [], "total": 3, "bonus": [], "bonusTotal": 1, "story": False, "reason": "가짜 판정기",
        "keywords": ["넘겨진 아버지의 권위", "해낼 수 없는 지시", "엄지의 규율"]}


def test_unknown_scenario_is_404(client):
    r = client.post("/judge/question", json={"scenario": "nope", "question": "질문"})
    assert r.status_code == 404


def test_answers_are_nine_codes():
    assert ANSWERS == CODES
    # 명제를 먼저 쓰고 판정한다.
    assert QUESTION_SCHEMA["required"] == ["proposition", "reason", "answer"]
    assert "key" not in QUESTION_SCHEMA["properties"]


def test_rules_explain_every_code():
    for code in CODES:
        assert code in QUESTION_RULES


def test_history_uses_new_codes(content):
    s = content.scenario("boys-order")
    prompt = JudgePrompts(content, 40).question(s, [HistoryItem("건물주는 몇 살?", "IRRELEVANT_UNDECIDED")], "q")
    assert "- 건물주는 몇 살? → IRRELEVANT_UNDECIDED" in prompt.user


def test_history_carries_proposition_when_known(content):
    s = content.scenario("boys-order")
    history = [HistoryItem("꼬마는 엄지가 아닌가요?", "NO", "꼬마는 엄지가 아니다"),
               HistoryItem("왜 잘랐나요?", "INVALID_FORM")]
    user = JudgePrompts(content, 40).question(s, history, "q").user
    assert "- 꼬마는 엄지가 아닌가요? (명제: 꼬마는 엄지가 아니다) → NO" in user
    assert "- 왜 잘랐나요? → INVALID_FORM" in user


def test_history_accepts_entries_without_proposition(client):
    r = client.post("/judge/question", json={"scenario": "boys-order", "question": "q",
                                             "history": [{"text": "예전 질문", "answer": "YES"},
                                                         {"text": "새 질문", "answer": "NO", "proposition": "명제"}]})
    assert r.status_code == 200


def _answering(data):
    class Fixed:
        name, fake = "fixed", True

        async def complete(self, prompt):
            return Completion(data, "fixed", 0)

    return Fixed()


def test_question_returns_proposition_and_reason(client):
    saved = app.state.judge
    app.state.judge = _answering({"proposition": " 꼬마는 엄지가 아니다 ", "reason": "근거", "answer": "NO"})
    try:
        body = client.post("/judge/question", json={"scenario": "boys-order", "question": "꼬마는 엄지가 아닌가요?"}).json()
        assert (body["answer"], body["proposition"], body["reason"]) == ("NO", "꼬마는 엄지가 아니다", "근거")
    finally:
        app.state.judge = saved


def test_rejected_answer_has_no_proposition(client):
    saved = app.state.judge
    app.state.judge = _answering({"proposition": "왜 잘랐다", "reason": "왜 질문", "answer": "INVALID_FORM"})
    try:
        body = client.post("/judge/question", json={"scenario": "boys-order", "question": "왜 잘랐나요?"}).json()
        assert body["answer"] == "INVALID_FORM" and body["proposition"] == ""
    finally:
        app.state.judge = saved


def test_old_answer_code_is_rejected(client):
    class OldJudge:
        name, fake = "old", True

        async def complete(self, prompt):
            # 예전 형식 그대로(key 포함). 코드만 목록에 없어야 거부된다.
            return Completion({"proposition": "", "reason": "r", "answer": "PARTIAL", "key": False}, "old", 0)

    saved = app.state.judge
    app.state.judge = OldJudge()
    try:
        r = client.post("/judge/question", json={"scenario": "boys-order", "question": "q"})
        assert r.status_code == 502
    finally:
        app.state.judge = saved


def test_parses_keywords_and_bonuses(content):
    s = content.scenario("boys-order")
    assert [k.name for k in s.keywords] == ["넘겨진 아버지의 권위", "해낼 수 없는 지시", "엄지의 규율"]
    assert "꼬마가 무서웠다" in s.keywords[0].reject
    assert [b.name for b in s.bonuses] == ["검지의 습격"]


def test_parses_must_items_one_per_line(content):
    ks = parse_keywords("1. **가**: 설명\n   - 들어가야 할 것: 아빠가 상관이었다, 카포였다\n   - 들어가야 할 것: 권위를 넘겼다\n")
    assert ks[0].must == ["아빠가 상관이었다, 카포였다", "권위를 넘겼다"]
    s = content.scenario("boys-order")
    assert s.keywords[1].must == ["꼬마가 죽은 아빠를 살려 달라고 했다"]
    for scenario in (content.scenario(x) for x in ("boys-order", "one-week", "what-the-master-burned")):
        assert all(k.must for k in scenario.keywords), scenario.slug


def test_materials_carry_must_items(content):
    m = JudgePrompts(content, 40).materials("one-week")
    assert "   - 들어가야 할 것: 자기와 같은 사람(클론)들과 서로 죽였다\n" in m


def test_keyword_lines_in_any_order():
    ks = parse_keywords("1. **가**: 설명\n   - 빠졌을 때: 문장.\n   - 인정: a, b\n")
    assert ks[0].accept == ["a", "b"] and ks[0].missing == "문장."


def test_materials_carry_keywords_not_missing_lines(content):
    m = JudgePrompts(content, 40).materials("boys-order")
    assert "## [핵심 키워드]" in m and "## [보너스 키워드]" in m
    assert "불인정:" in m and "필수 용어" not in m
    assert "빠졌을 때" not in m and "## [핵심 포인트]" not in m


def test_guess_schema_has_bonus():
    assert GUESS_SCHEMA["required"] == ["reason", "matched", "bonus", "story"]


def test_guess_rules_mention_keyword_parts():
    for word in ["인정", "불인정", "[보너스 키워드]"]:
        assert word in GUESS_RULES
    # 용어를 글자 그대로 요구하지 않는다. 뜻이 같으면 다른 말이어도 충족이다.
    assert "필수 용어" not in GUESS_RULES


def test_guess_numbers_are_cleaned(client):
    class Messy:
        name, fake = "messy", True

        async def complete(self, prompt):
            return Completion({"reason": "r", "matched": [3, 3, 0, 99, 1], "bonus": [1, 5], "story": True}, "messy", 0)

    saved = app.state.judge
    app.state.judge = Messy()
    try:
        r = client.post("/judge/guess", json={"scenario": "boys-order", "guess": "g"})
        assert {k: v for k, v in r.json().items() if k != "metrics"} == {
            "matched": [1, 3], "total": 3, "bonus": [1], "bonusTotal": 1, "story": True, "reason": "r",
            "keywords": ["넘겨진 아버지의 권위", "해낼 수 없는 지시", "엄지의 규율"]}
    finally:
        app.state.judge = saved


def test_every_scenario_uses_new_format(content):
    for s in content.scenarios.values():
        assert s.keywords and 1 <= len(s.bonuses) <= 2, s.slug


def test_no_scenario_requires_exact_terms():
    # 필수 용어 줄은 없앴다. 남아 있으면 파서가 조용히 버리므로 파일에서 직접 찾는다(예비·초안 포함).
    root = Path(get_settings().game_content_dir) / "scenarios"
    left = [str(p) for p in root.rglob("*.md")
            if p.name != "README.md" and "필수 용어" in p.read_text(encoding="utf-8")]
    assert left == []


def test_openai_timeout_and_retries():
    # 평소 판정은 3초 안팎. 12초씩 최대 2번(재시도 1번) = 24초 안에 끝나야
    # 백엔드(28초)보다 먼저 포기해서 버려지는 요청이 없다.
    from app.config import Settings
    from app.judges import OpenAiJudge

    s = Settings(openai_api_key="test")
    assert s.openai_timeout == 12.0 and s.openai_max_retries == 1
    judge = OpenAiJudge(s)
    assert judge.client.max_retries == 1
    assert judge.client.timeout == 12.0


def test_question_and_guess_use_their_own_effort():
    # 기본값은 둘 다 low다. 질문과 추리 채점은 각자의 설정을 보낸다.
    import asyncio
    from types import SimpleNamespace

    from app.config import Settings
    from app.judges import OpenAiJudge
    from app.prompts import GUESS_SCHEMA, QUESTION_SCHEMA, Prompt

    defaults = Settings(openai_api_key="test")
    assert defaults.openai_question_reasoning_effort == "low"
    assert defaults.openai_guess_reasoning_effort == "low"

    s = Settings(openai_api_key="test", openai_question_reasoning_effort="minimal",
                 openai_guess_reasoning_effort="medium")
    judge = OpenAiJudge(s)
    sent = []

    async def fake_create(**kwargs):
        sent.append(kwargs.get("reasoning_effort"))
        message = SimpleNamespace(refusal=None, content='{"reason": "r", "answer": "YES"}')
        return SimpleNamespace(choices=[SimpleNamespace(message=message)])

    judge.client.chat.completions.create = fake_create
    asyncio.run(judge.complete(Prompt("s", "u", "question_judgement", QUESTION_SCHEMA)))
    asyncio.run(judge.complete(Prompt("s", "u", "guess_judgement", GUESS_SCHEMA)))
    assert sent == ["minimal", "medium"]


def test_service_tier_standard_by_default_and_priority_can_be_turned_on():
    # 기본은 표준 처리(service_tier를 보내지 않는다). priority로 바꾸면 그대로 보낸다.
    import asyncio
    from types import SimpleNamespace

    from app.config import Settings
    from app.judges import OpenAiJudge
    from app.prompts import GUESS_SCHEMA, QUESTION_SCHEMA, Prompt

    assert Settings(openai_api_key="test").openai_service_tier == ""
    for tier, expected in (("priority", "priority"), ("", None)):
        judge = OpenAiJudge(Settings(openai_api_key="test", openai_service_tier=tier))
        sent = []

        async def fake_create(**kwargs):
            sent.append(kwargs.get("service_tier", None))
            message = SimpleNamespace(refusal=None, content='{"reason": "r", "answer": "YES"}')
            return SimpleNamespace(choices=[SimpleNamespace(message=message)])

        judge.client.chat.completions.create = fake_create
        asyncio.run(judge.complete(Prompt("s", "u", "question_judgement", QUESTION_SCHEMA)))
        asyncio.run(judge.complete(Prompt("s", "u", "guess_judgement", GUESS_SCHEMA)))
        assert sent == [expected, expected]


def test_question_reason_is_short():
    # 근거는 화면에 보이지 않고 DB에만 남는다. 길면 응답이 느려지므로 짧게 쓰게 한다.
    assert "평서문 한 문장으로, 60자 안쪽으로" in QUESTION_RULES
    assert "판정 근거를 한두 문장으로" not in QUESTION_RULES


def test_hints_are_judging_facts(content):
    # 힌트는 화면에만 있던 단서다. 플레이어가 힌트에서 본 것을 물으면 진상처럼 판정할 수 있게 판정 자료에 넣는다.
    s = content.scenario("boys-order")
    prompt = JudgePrompts(content, 40).question(s, [], "꼬마의 배지는 아빠의 것인가요?")
    assert "## [힌트]" in prompt.system
    for hint in s.hints:
        assert hint in prompt.system
    assert "[힌트]" in QUESTION_RULES
    # 추리 채점도 같은 자료를 본다.
    assert "## [힌트]" in JudgePrompts(content, 40).guess(s, "답안").system


def test_background_goes_into_case(content):
    s = content.scenario("boys-order")
    assert "검지" in s.background
    prompt = JudgePrompts(content, 40).question(s, [], "질문").system
    # 규칙 문장에도 <사건>이 나오므로, 한 줄을 차지한 태그로 자료 구획을 찾는다.
    case = prompt[prompt.index("\n<사건>\n"):prompt.index("\n</사건>\n")]
    assert case.index("## [사건 정보]") < case.index("## [배경]") < case.index("## [힌트]")
    assert s.background in case


def test_fake_judge_waits_for_delay():
    judge = FakeJudge(delay_ms=200)
    prompt = Prompt("s", "u", "question_judgement", QUESTION_SCHEMA)
    started = time.perf_counter()
    asyncio.run(judge.complete(prompt))
    assert time.perf_counter() - started >= 0.2


def test_make_judge_passes_fake_delay():
    settings = Settings(llm_provider="fake", fake_judge_delay_ms=150)
    assert make_judge(settings).delay_ms == 150
