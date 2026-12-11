# CI 이미지 빌드와 블루-그린 무중단 배포 구현 계획

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**목표:** GitHub Actions가 테스트를 돌리고 ARM 이미지를 GHCR에 올린다. 운영 서버는 그 이미지를 받아 블루-그린으로 끊김 없이 배포하고, 직전 버전으로 되돌릴 수 있다.

**구조:** 백엔드와 AI 서버를 색 묶음 두 개(`backend-blue`/`ai-blue`, `backend-green`/`ai-green`)로 둔다. 새 묶음이 준비되면 배포 스크립트가 Caddy가 읽는 작은 설정 파일(어느 색의 API, 어느 버전의 화면 파일)을 다시 쓰고 `caddy reload`로 전환한다. 옛 묶음은 진행 중인 요청을 끝낸 뒤 꺼진다. 프런트 파일과 Caddyfile은 Caddy 이미지 밖(서버 폴더)에 둔다.

**기술:** GitHub Actions(`ubuntu-24.04-arm`, buildx `type=gha` 캐시), GHCR, Docker Compose, Caddy 2.11.9 + caddy-ratelimit, Spring Boot Actuator, uvicorn graceful shutdown, bash.

**설계:** `docs/superpowers/specs/2026-12-12-zero-downtime-deploy-design.md`

## 전체 제약

- **개발 중 운영 서버(`www.seaturtleoffice.site`)를 건드리지 않는다.** SSH 접속, 배포, 컨테이너 조작을 하지 않는다. 모든 시험은 로컬(`ENV_FILE=deploy/local.env`, 프로젝트 이름 `sea-turtle-office-prod`, 80/443 포트)에서 한다. 운영 옮기기는 Task 9이고, 사용자가 시간을 정해 승인한 뒤에만 한다.
- 이미지 이름: `ghcr.io/2jiyong/seaturtle-backend`, `-ai`, `-web`, `-caddy`. 공개 이미지에 비밀값을 넣지 않는다.
- 앱 이미지(backend, ai, web) 태그 = 커밋 해시 앞 12자리. 로컬은 `git rev-parse --short=12 HEAD`, CI는 `${GITHUB_SHA::12}`.
- Caddy 이미지 태그 = `git hash-object deploy/caddy/Dockerfile`의 앞 12자리. Dockerfile이 바뀔 때만 태그가 바뀌므로 Caddy 컨테이너도 그때만 다시 만들어진다.
- 시간 값: 판정 제한 28초(기존), 백엔드 종료 대기 `35s`, uvicorn 종료 대기 `35`초, compose `stop_grace_period: 40s`, 준비 대기 기본 120초, 옛 `assets` 보관 14일.
- 서버의 스크립트는 리눅스(GNU)와 macOS(BSD) 양쪽에서 돌아야 한다. 로컬 시험이 Mac이기 때문이다. `flock`, `mv -T`, `sed -i`, `readlink -f`를 쓰지 않는다.
- 사용자에게 보이는 출력, 주석, 커밋 메시지, 문서는 한국어로 쓴다(CLAUDE.md). 커밋 끝에 `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`를 붙인다.
- main에 병합하기 전에 `tools/codex-review.sh` 검토를 받는다(CLAUDE.md).

## 검토 초점

1. **CI가 아직 그 커밋의 이미지를 만들지 않았는데 배포를 실행함**: 아무것도 바꾸지 않고, "이미지가 아직 없다"고 말하며 실패로 끝나야 한다. 테스트는 Task 6의 "없는 태그" 시험이다.
2. **배포 도중 SSH가 끊김(노트북 덮개 닫기, 와이파이 끊김)**: 서버 쪽 배포는 끝까지 가거나 안전하게 멈춰야 하고, 잠금이 남아 다음 배포를 막으면 안 된다. 테스트는 Task 6의 HUP 시험과 Task 7이다.
3. **전환 직전에 화면을 연 사용자가 옛 JS·CSS를 요청함**: 전환한 뒤에도 옛 `assets` 파일이 200으로 와야 한다. 테스트는 Task 5다.
4. **배포 두 개가 동시에 돎**: 두 번째는 바로 거절해야 한다. 앞 배포가 `kill -9`로 죽어 잠금만 남았다면, 그 잠금은 주인 프로세스가 없음을 확인하고 넘어가야 한다. 테스트는 Task 6이다.
5. **새 버전이 뜨지 않음(시작 실패, DB 연결 실패)**: 운영 중인 색이 그대로 서비스하고, 탐침 실패 수가 0이어야 한다. 테스트는 Task 6이다.

---

## 파일 구조

| 파일 | 하는 일 |
|---|---|
| `ai/app/config.py`, `ai/app/judges.py` | 가짜 판정기 지연(`fake_judge_delay_ms`) |
| `ai/Dockerfile` | uvicorn `--timeout-graceful-shutdown 35` |
| `backend/build.gradle.kts`, `backend/src/main/resources/application.yml` | actuator health, graceful shutdown |
| `frontend/Dockerfile`, `frontend/.dockerignore` (새 파일) | `-web` 이미지: `/web`에 빌드 결과만 담는다 |
| `deploy/caddy/Dockerfile` | Caddy 바이너리만(프런트·Caddyfile 빼기) |
| `deploy/caddy/Caddyfile` | `live.caddy`를 import하고, `/assets/*`는 공유 폴더에서 준다 |
| `compose.prod.yaml` | `image:` 사용, 색 묶음 네 서비스, 설정 파일 연결 |
| `deploy/lib.sh` (새 파일) | 배포 스크립트들이 함께 쓰는 함수 |
| `deploy/build-local.sh` (새 파일) | 로컬에서 네 이미지를 GHCR 이름과 태그로 빌드 |
| `deploy/deploy.sh` | 블루-그린 배포(다시 씀) |
| `deploy/rollback.sh` (새 파일) | 꺼 둔 색으로 되돌리기 |
| `deploy/deploy-remote.sh` (새 파일) | 내 컴퓨터에서 SSH로 배포·되돌리기 |
| `deploy/probe.sh` (새 파일) | 배포 중 끊김 측정 |
| `.github/workflows/ci.yml` (새 파일) | 테스트와 이미지 빌드 |
| `.gitignore` | `.deploy/` 추가 |
| `DEVELOPMENT.md`, `deploy/local.env.example`, `deploy/maintenance.sh`, `docs/backlog.md` | 문서 |

서버 상태 폴더 `.deploy/`(저장소 루트, git 제외):
- `.deploy/state.env`: `LIVE=blue|green`, `BLUE_VERSION=…`, `GREEN_VERSION=…`, `CADDY_TAG=…`
- `.deploy/live/live.caddy`: Caddy가 import하는 스니펫 두 개(`live_api`, `live_web`)
- `.deploy/web/releases/<버전>/`: 버전별 화면 파일
- `.deploy/web/assets/`: 모든 버전의 해시 붙은 파일을 모아 둔 곳
- `.deploy/lock/`: 잠금 폴더(`pid` 파일 포함)
- `.deploy/last-deploy.log`: 마지막 배포 출력

---

### Task 1: 가짜 판정기 지연과 AI 서버 종료 대기

**Files:**
- Modify: `ai/app/config.py` (Settings에 필드 추가)
- Modify: `ai/app/judges.py:53-64` (`FakeJudge`), `ai/app/judges.py` `make_judge`
- Modify: `ai/Dockerfile` (CMD)
- Test: `ai/tests/test_judge.py`

**Interfaces:**
- Produces: 환경 변수 `FAKE_JUDGE_DELAY_MS`(정수, 기본 0). 0보다 크면 가짜 판정기가 그만큼 기다렸다 답한다. Task 2와 Task 8의 측정에서 쓴다.

- [ ] **Step 1: 실패하는 테스트 쓰기**

```python
def test_fake_judge_waits_for_delay():
    judge = FakeJudge(delay_ms=200)
    prompt = Prompt("s", "u", "question_judgement", QUESTION_SCHEMA)
    started = time.perf_counter()
    asyncio.run(judge.complete(prompt))
    assert time.perf_counter() - started >= 0.2

def test_make_judge_passes_fake_delay():
    settings = Settings(llm_provider="fake", fake_judge_delay_ms=150)
    assert make_judge(settings).delay_ms == 150
```

`Prompt`의 실제 생성자 인자는 `ai/app/prompts.py`를 보고 맞춘다.

- [ ] **Step 2: 실패 확인** — `cd ai && uv run pytest tests/test_judge.py -k "fake_judge_waits or passes_fake_delay" -v` → `TypeError`(delay_ms 없음)로 FAIL

- [ ] **Step 3: 구현**
  - `Settings.fake_judge_delay_ms: int = 0`. 주석에 "시험용: 배포 중 진행 중인 판정이 끝까지 처리되는지 볼 때"를 적는다.
  - `FakeJudge.__init__(self, delay_ms: int = 0)`. `complete`는 `delay_ms > 0`이면 `await asyncio.sleep(delay_ms / 1000)`한 뒤 지금과 같은 답을 한다.
  - `make_judge`는 `FakeJudge(settings.fake_judge_delay_ms)`를 만든다.
  - `ai/Dockerfile` CMD에 `"--timeout-graceful-shutdown", "35"`를 더한다. 주석: "SIGTERM 뒤 진행 중 판정을 최대 35초 끝내고 꺼진다(compose stop_grace_period 40초보다 짧게)".

- [ ] **Step 4: 통과 확인** — `cd ai && uv run pytest -v` → 전부 PASS

- [ ] **Step 5: 커밋** — `git commit -m "가짜 판정기에 시험용 지연을 두고, AI 서버가 진행 중 판정을 끝내고 꺼지게 한다"`

---

### Task 2: 끊김 측정 스크립트와 옛 방식 기준값

**Files:**
- Create: `deploy/probe.sh`
- Modify: `compose.prod.yaml` (`ai` 서비스 environment에 `FAKE_JUDGE_DELAY_MS: ${FAKE_JUDGE_DELAY_MS:-0}`만 추가)
- Modify: `deploy/local.env.example` (`FAKE_JUDGE_DELAY_MS=5000`, 주석: 로컬 시험에서 판정이 실제처럼 몇 초 걸리게)

**Interfaces:**
- Produces: `deploy/probe.sh <사이트 주소> [--insecure] [--seconds N] [--interval S] [--judge]`
  - `--interval` 기본 `0.6`. Caddy `/api/*` 한도가 IP당 분당 120회이므로 0.5보다 짧으면 스스로 막힌다. 0.5보다 작게 주면 거절한다.
  - 매 간격마다 `GET /api/info`와 `GET /`를 보낸다.
  - `--judge`면 따로 반복한다: 시나리오 목록의 첫 시나리오로 `POST /api/games` → `POST /api/games/{id}/questions {"text":"탐침 질문입니까?"}` → `DELETE /api/games/{id}`. 쿠키 파일을 쓴다.
  - 끝(시간이 다 되거나 Ctrl-C)에 요약을 출력한다: `요청 N, 실패 N(코드별), 가장 긴 끊김 S초, 판정 N건 중 실패 N, 응답 p50/p95/최대`. 실패는 2xx가 아니거나 연결 실패인 것이다(판정 409·429도 실패로 센다).
  - 요청마다 `시각 종류 코드 걸린시간` 한 줄을 `--log 파일`(기본 없음)에 남긴다.

- [ ] **Step 1: 스크립트를 쓰고, 혼자 동작하는지 확인**

```bash
cp -n deploy/local.env.example deploy/local.env   # 이미 있으면 FAKE_JUDGE_DELAY_MS=5000만 더한다
docker compose -f compose.prod.yaml --env-file deploy/local.env up -d --build
deploy/probe.sh https://www.localhost --insecure --seconds 30 --judge
```
기대: `실패 0`, 판정 응답이 5초쯤이고 성공한다. `--interval 0.3`은 거절 메시지를 내며 끝난다.

- [ ] **Step 2: 옛 방식 기준값 재기** (이 시점의 `deploy/deploy.sh`는 아직 옛 것)

```bash
mkdir -p .local-reports/deploy
deploy/probe.sh https://www.localhost --insecure --seconds 240 --judge --log .local-reports/deploy/before.log > .local-reports/deploy/before.txt &
sleep 10; time (ENV_FILE=deploy/local.env SKIP_PULL=1 deploy/deploy.sh); wait
```
기대: `before.txt`에 실패가 1건 이상 있고, 가장 긴 끊김이 수 초 이상이다. 배포 시간(`time` 출력)도 `before.txt` 끝에 손으로 덧붙인다. **이 숫자가 포트폴리오의 "개선 전" 값이다.**

- [ ] **Step 3: 커밋** — `git add deploy/probe.sh compose.prod.yaml deploy/local.env.example` → `git commit -m "배포 중 끊김을 재는 탐침 스크립트를 더한다"` (`.local-reports/`는 git 밖이다)

---

### Task 3: 백엔드 헬스체크와 종료 대기

**Files:**
- Modify: `backend/build.gradle.kts` (`implementation("org.springframework.boot:spring-boot-starter-actuator")`)
- Modify: `backend/src/main/resources/application.yml`
- Test: `backend/src/test/java/com/seaturtle/office/HealthTests.java` (새 파일, `RequestIdTests`와 같은 어노테이션: `@SpringBootTest @AutoConfigureMockMvc @Import(TestcontainersConfiguration.class)`)

**Interfaces:**
- Produces: `GET /actuator/health` → 200, 본문에 `"status":"UP"`. 다른 actuator 주소는 열지 않는다. Task 6의 준비 확인이 이 주소를 쓴다.

- [ ] **Step 1: 실패하는 테스트 쓰기**

```java
@Test void healthIsUp() throws Exception {
    mvc.perform(get("/actuator/health")).andExpect(status().isOk())
       .andExpect(jsonPath("$.status").value("UP"));
}
@Test void otherActuatorEndpointsAreClosed() throws Exception {
    for (String path : new String[] { "/actuator/env", "/actuator/beans", "/actuator/info" }) {
        mvc.perform(get(path)).andExpect(status().isNotFound());
    }
}
```

- [ ] **Step 2: 실패 확인** — `cd backend && ./gradlew test --tests HealthTests` → `healthIsUp` 404로 FAIL

- [ ] **Step 3: 구현** — 의존성을 추가하고, `application.yml`에 아래를 넣는다.
  - `management.endpoints.web.exposure.include: health`
  - `server.shutdown: graceful`
  - `spring.lifecycle.timeout-per-shutdown-phase: 35s`
  - 주석: "배포 스크립트가 새 묶음의 준비를 이 주소로 본다. Caddy는 /api/*만 넘기므로 밖에서는 안 보인다" / "판정 제한 28초보다 길게 기다려 진행 중 판정을 끝내고 꺼진다. compose stop_grace_period(40초)보다 짧게"
  - `/actuator`에 기기 쿠키(`ClientIdFilter`)나 접근 로그가 붙는다면 그대로 둔다. 동작에 영향이 없다.

- [ ] **Step 4: 통과 확인** — `cd backend && ./gradlew test` → 전부 PASS

- [ ] **Step 5: 커밋** — `git commit -m "백엔드에 헬스체크를 열고, 진행 중 판정을 끝내고 꺼지게 한다"`

---

### Task 4: 이미지 네 개로 나누기와 로컬 빌드 스크립트

**Files:**
- Create: `frontend/Dockerfile`, `frontend/.dockerignore` (`node_modules`, `dist`)
- Modify: `deploy/caddy/Dockerfile` (frontend 단계, Caddyfile COPY, maintenance.html COPY를 지운다. xcaddy 빌드와 최종 `caddy:2.11.9`만 남긴다)
- Modify: `backend/Dockerfile` ("서버에서 직접 빌드한다", 2GB 메모리 주석과 `GRADLE_OPTS` 줄을 지우고 "CI(GitHub Actions)가 빌드한다"로 고친다)
- Modify: `ai/Dockerfile` (주석 "서버에서 직접 빌드한다" → "CI가 빌드한다")
- Create: `deploy/lib.sh` (이 Task에서는 아래 세 함수만)
- Create: `deploy/build-local.sh`

**Interfaces:**
- Produces (`deploy/lib.sh`, `source`해서 쓴다):
  - `IMAGE_PREFIX=ghcr.io/2jiyong/seaturtle`
  - `app_version` → `git rev-parse --short=12 HEAD` 출력
  - `caddy_tag` → `git hash-object deploy/caddy/Dockerfile | cut -c1-12` 출력
- Produces: `deploy/build-local.sh [태그]`. 네 이미지를 `$IMAGE_PREFIX-{backend,ai,web}:<태그 또는 app_version>`과 `$IMAGE_PREFIX-caddy:<caddy_tag>`로 빌드한다. web은 `ENV_FILE`(기본 `deploy/local.env`)의 `VITE_UMAMI_SRC`, `VITE_UMAMI_WEBSITE_ID`를 build-arg로 넘긴다.
- Produces: web 이미지는 `FROM busybox:1.37`, 빌드 결과가 `/web/`에 있다(`/web/index.html`, `/web/assets/…`, `/web/favicon.svg`, `/web/voice/…`). Task 6의 화면 파일 꺼내기가 이 경로를 쓴다.

- [ ] **Step 1: 빌드하고 확인**

```bash
deploy/build-local.sh
docker run --rm ghcr.io/2jiyong/seaturtle-web:$(git rev-parse --short=12 HEAD) ls /web /web/assets
docker run --rm ghcr.io/2jiyong/seaturtle-caddy:$(git hash-object deploy/caddy/Dockerfile | cut -c1-12) caddy list-modules | grep rate_limit
```
기대: `/web`에 `index.html`과 `assets/`가 있다. Caddy 모듈 목록에 `http.handlers.rate_limit`이 있다. web 이미지에 `.env` 같은 비밀 파일이 없다(`docker run --rm … find /web -name '.env*'`의 출력이 비어 있음).

- [ ] **Step 2: 커밋** — `git commit -m "이미지를 backend·ai·web·caddy 넷으로 나누고 로컬 빌드 스크립트를 더한다"`

---

### Task 5: 블루-그린 compose와 Caddy 설정

**Files:**
- Modify: `compose.prod.yaml`
- Modify: `deploy/caddy/Caddyfile`
- Modify: `.gitignore` (`.deploy/` 추가)

**Interfaces:**
- Consumes: Task 4의 이미지 이름과 태그.
- Produces (compose):
  - `backend-blue`, `backend-green`: `image: ${IMAGE_PREFIX:-ghcr.io/2jiyong/seaturtle}-backend:${BLUE_VERSION:-none}`(green은 `GREEN_VERSION`). `AI_BASE_URL`은 자기 색(`http://ai-blue:8000`)이고, `APP_VERSION`은 자기 색 버전이다. 나머지 설정은 지금의 `backend`와 같고 YAML 앵커 하나로 공유한다. `stop_grace_period: 40s`. `depends_on`은 `postgres`(healthy)만 둔다.
  - `ai-blue`, `ai-green`: 같은 방식이다. healthcheck는 지금 것을 유지하고, `stop_grace_period: 40s`.
  - `caddy`: `image: …-caddy:${CADDY_TAG:-none}`, `build:`는 지운다. `depends_on: [umami]`만 둔다. 추가로 연결하는 것: `./deploy/caddy/Caddyfile:/etc/caddy/Caddyfile:ro`, `./deploy/caddy/maintenance.html:/maintenance-page/index.html:ro`, `./.deploy/live:/etc/caddy/live:ro`, `./.deploy/web:/srv/web:ro`.
  - 어떤 서비스에도 `build:`를 남기지 않는다.
- Produces (`.deploy/live/live.caddy`의 형식, Task 6이 이대로 쓴다):

```
(live_api) {
	reverse_proxy backend-blue:8080 {
		header_up X-Request-Id {http.request.uuid}
	}
}
(live_web) {
	root * /srv/web/releases/<버전>
}
```

- Caddyfile에서 바뀌는 곳:
  - 맨 위에 `import /etc/caddy/live/live.caddy`
  - `handle /api/*` 안의 `reverse_proxy …`를 `import live_api`로 바꾼다.
  - 정적 파일: `handle /assets/*`는 `root * /srv/web` + 1년 `immutable` + `file_server`. 나머지 `handle`은 `import live_web` + 지금의 `no-cache` 헤더 + `file_server`.
  - 전역 옵션에 `grace_period 40s`. reload 때 옛 설정의 진행 중 요청이 끝날 때까지 기다린다.

- [ ] **Step 1: 손으로 띄워 설정 확인** (배포 스크립트 없이)

```bash
V=$(git rev-parse --short=12 HEAD); C=$(git hash-object deploy/caddy/Dockerfile | cut -c1-12)
docker compose -f compose.prod.yaml --env-file deploy/local.env down   # Task 2 스택 정리(볼륨은 둔다)
mkdir -p .deploy/live .deploy/web/releases/$V .deploy/web/assets
cid=$(docker create ghcr.io/2jiyong/seaturtle-web:$V) && docker cp $cid:/web/. .deploy/web/releases/$V && docker rm $cid
cp -R .deploy/web/releases/$V/assets/. .deploy/web/assets/
# live.caddy를 위 형식으로 blue와 $V로 쓴다
BLUE_VERSION=$V CADDY_TAG=$C docker compose -f compose.prod.yaml --env-file deploy/local.env up -d postgres umami ai-blue backend-blue caddy
deploy/smoke.sh https://www.localhost https://localhost https://stats.localhost --insecure --allow-fake
curl -sk -o /dev/null -w '%{http_code}\n' https://www.localhost/actuator/health
```
기대: smoke가 모두 통과한다. `/actuator/health`는 백엔드로 가지 않는다(화면 파일 쪽에서 404 또는 index). 응답 본문에 `"status"`가 없다.

- [ ] **Step 2: 옛 assets 보관 확인** (검토 초점 3)

```bash
echo 'old' > .deploy/web/assets/index-OLDHASH.js
curl -sk -o /dev/null -w '%{http_code}\n' https://www.localhost/assets/index-OLDHASH.js
```
기대: `200`

- [ ] **Step 3: 커밋** — `git commit -m "compose와 Caddy를 블루-그린 두 묶음과 바깥 설정 파일 구조로 바꾼다"`

---

### Task 6: 블루-그린 배포 스크립트

**Files:**
- Modify: `deploy/lib.sh` (함수 추가)
- Rewrite: `deploy/deploy.sh`
- Create: `deploy/rollback.sh`

**Interfaces:**
- Consumes: Task 4의 `IMAGE_PREFIX`, `app_version`, `caddy_tag`. Task 5의 서비스 이름과 `live.caddy` 형식. Task 3의 `/actuator/health`.
- Produces (`deploy/lib.sh`):
  - `compose …`: `docker compose -f compose.prod.yaml --env-file ${ENV_FILE:-.env} --env-file .deploy/state.env …` (`state.env`가 없으면 빈 파일을 먼저 만든다)
  - `state_get KEY`, `state_set KEY VALUE`: `.deploy/state.env`를 임시 파일에 쓴 뒤 `mv`로 바꾼다.
  - `other_color COLOR` → blue↔green. `none`이면 blue.
  - `lock_acquire`, `lock_release`: `mkdir .deploy/lock`으로 잠그고 `pid` 파일을 남긴다. 이미 있으면 그 pid가 살아 있는지(`kill -0`) 본다. 살아 있으면 "배포가 이미 진행 중입니다(pid N)"를 출력하고 종료 코드 1로 끝난다. 죽었으면 "남은 잠금을 치웁니다"를 출력하고 가져간다.
  - `wait_ready COLOR`: `DEPLOY_READY_TIMEOUT`(기본 120초) 동안 2초마다 `compose exec -T ai-COLOR /app/.venv/bin/python -c …`로 `http://backend-COLOR:8080/actuator/health`와 `/api/info`를 읽는다. health에 `"status":"UP"`이 있고 info에 `"judgeOnline":true`가 있으면 0을 반환한다. 시간이 지나면 1을 반환한다. AI 컨테이너 안에서 묻는 이유는 백엔드 이미지에 curl이 없고, 처음 배포 때는 Caddy가 아직 없을 수 있기 때문이다.
  - `extract_web VERSION`: 그 버전 폴더가 없으면 web 이미지에서 `.deploy/web/releases/VERSION/`으로 꺼낸다(임시 폴더에 받은 뒤 `mv`). 그 버전의 `assets/*`를 `.deploy/web/assets/`로 복사하고 `touch`한다.
  - `write_live COLOR VERSION`: `live.caddy`를 임시 파일에 쓴 뒤 `mv`로 바꾼다.
  - `apply_caddy`: caddy 컨테이너가 돌고 있고 이미지 태그가 `CADDY_TAG`와 같으면 `compose exec -T caddy caddy reload --config /etc/caddy/Caddyfile --adapter caddyfile`. 아니면 "Caddy를 새로 만듭니다. 잠깐 끊깁니다"를 출력하고 `compose up -d --no-deps caddy`.
  - `stop_color COLOR`: `compose stop -t 40 backend-COLOR`, 그다음 `compose stop -t 40 ai-COLOR`.
  - `cleanup_old_layout`: 옛 구성의 `backend`, `ai` 서비스 컨테이너(라벨 `com.docker.compose.service=backend|ai`, 같은 프로젝트)가 있으면 `docker stop -t 40` 후 `docker rm`.
  - `prune_web`: `.deploy/web/assets`에서 14일 지난 파일을 지운다. `releases/`에서 `BLUE_VERSION`, `GREEN_VERSION`이 아닌 폴더도 지운다.
- Produces (`deploy/deploy.sh`, 환경 변수: `ENV_FILE`, `NO_GIT_PULL=1`이면 git pull 생략, `NO_IMAGE_PULL=1`이면 이미지를 받지 않고 로컬 이미지 사용, `DEPLOY_READY_TIMEOUT`, `VERSION_OVERRIDE`(시험용: `app_version` 대신 쓸 태그)):
  1. `trap '' HUP`(SSH가 끊겨도 계속). 출력은 `.deploy/last-deploy.log`에도 `tee`로 남긴다. `lock_acquire`, 끝나면(EXIT trap) `lock_release`.
  2. git pull(생략 가능). `VERSION=$(app_version)`, `CADDY=$(caddy_tag)`. `LIVE=$(state_get LIVE)`(없으면 `none`), `TARGET=$(other_color $LIVE)`.
  3. `NO_IMAGE_PULL`이 아니면 `docker pull`로 네 이미지를 받는다. 하나라도 실패하면 "이 커밋($VERSION)의 이미지가 아직 없습니다. GitHub Actions가 끝났는지 확인하세요"를 출력하고 종료 코드 1로 끝난다. **이 단계까지는 아무것도 바꾸지 않는다.**
  4. `compose up -d postgres umami`(이미 떠 있으면 그대로). 대상 색의 버전 변수(`BLUE_VERSION` 또는 `GREEN_VERSION`)를 `$VERSION`으로 export해 state.env 값을 덮고(셸 환경 변수가 env-file보다 우선) `compose up -d --no-deps --force-recreate ai-$TARGET backend-$TARGET`.
  5. `wait_ready $TARGET`가 실패하면: `stop_color $TARGET`, "새 버전이 준비되지 않아 배포를 멈춥니다. 운영 중인 $LIVE는 그대로입니다"를 출력하고, 대상 색 백엔드 로그 마지막 50줄을 보여 주고, 종료 코드 1로 끝난다. state는 바꾸지 않는다.
  6. `extract_web $VERSION`, `write_live $TARGET $VERSION`, `state_set CADDY_TAG $CADDY`, `apply_caddy`.
  7. `state_set ${TARGET^^}_VERSION $VERSION`, `state_set LIVE $TARGET`. bash 3.2(macOS)에는 `^^`가 없으므로 대문자 변환은 `tr`로 한다.
  8. `LIVE`가 `none`이 아니면 `stop_color $LIVE`. 이어서 `cleanup_old_layout`.
  9. `deploy/smoke.sh`: `ENV_FILE`이 있으면 로컬 주소와 `--insecure --allow-fake`, 없으면 운영 주소. 실패하면 "되돌리려면 deploy/rollback.sh"를 출력하고 종료 코드 1로 끝난다.
  10. `prune_web`. `ENV_FILE`이 없을 때만 `docker image prune -af --filter until=168h`(지금 정리 규칙 유지).
- Produces (`deploy/rollback.sh`): 잠금, `LIVE`와 `PREV=other_color`를 읽는다. `PREV_VERSION`이 비어 있으면 "되돌릴 버전이 없습니다"로 끝난다. `compose up -d --no-deps ai-$PREV backend-$PREV` → `wait_ready`(실패 시 멈추고 운영 중인 색 유지) → `extract_web $PREV_VERSION` → `write_live` → `apply_caddy` → `state_set LIVE $PREV` → `stop_color` 이전 운영 색 → smoke.

- [ ] **Step 1: 처음 배포(빈 상태 → blue)**

```bash
docker compose -f compose.prod.yaml --env-file deploy/local.env down; rm -rf .deploy
deploy/build-local.sh
ENV_FILE=deploy/local.env NO_GIT_PULL=1 NO_IMAGE_PULL=1 deploy/deploy.sh
cat .deploy/state.env
```
기대: smoke 통과, `LIVE=blue`, `BLUE_VERSION=<12자리>`.

- [ ] **Step 2: 무중단 전환(blue → green)과 탐침** (`deploy/local.env`의 `FAKE_JUDGE_DELAY_MS=5000`)

```bash
deploy/probe.sh https://www.localhost --insecure --seconds 120 --judge > .local-reports/deploy/switch.txt &
sleep 10; ENV_FILE=deploy/local.env NO_GIT_PULL=1 NO_IMAGE_PULL=1 deploy/deploy.sh; wait; cat .local-reports/deploy/switch.txt
docker compose -f compose.prod.yaml --env-file deploy/local.env --env-file .deploy/state.env ps -a
```
기대: `LIVE=green`. 탐침 실패 0, 판정 실패 0. `backend-blue`와 `ai-blue`는 Exited로 남아 있다(지워지지 않음).

- [ ] **Step 3: 되돌리기(green → blue)** — 탐침을 켠 채 `ENV_FILE=deploy/local.env deploy/rollback.sh`. 기대: `LIVE=blue`, 탐침 실패 0.

- [ ] **Step 4: 실패하는 배포** (검토 초점 5) — `.deploy/state.env`를 보관해 두고, 탐침을 켠 채 `DEPLOY_READY_TIMEOUT=3 ENV_FILE=… NO_GIT_PULL=1 NO_IMAGE_PULL=1 deploy/deploy.sh`. 기대: 종료 코드 1, "운영 중인 blue는 그대로입니다", `state.env`가 그대로, 탐침 실패 0, 대상 색 컨테이너는 멈춰 있다.

- [ ] **Step 5: 없는 이미지** (검토 초점 1) — `VERSION_OVERRIDE=doesnotexist0`으로 `NO_IMAGE_PULL` 없이 실행한다. 기대: "이미지가 아직 없습니다", 종료 코드 1, 컨테이너와 state 변화 없음.

- [ ] **Step 6: 잠금** (검토 초점 4) — 배포 하나를 백그라운드로 돌리는 동안 하나를 더 실행한다. 기대: 두 번째가 "이미 진행 중"으로 바로 끝난다. 그다음 `mkdir -p .deploy/lock && echo 999999 > .deploy/lock/pid` 뒤 배포. 기대: "남은 잠금을 치웁니다" 뒤 정상 진행.

- [ ] **Step 7: HUP** (검토 초점 2) — 배포를 백그라운드로 실행하고 5초 뒤 그 프로세스에 `kill -HUP`. 기대: 배포가 끝까지 가고(`last-deploy.log` 끝이 smoke 통과), 잠금이 풀린다.

- [ ] **Step 8: 커밋** — `git commit -m "블루-그린 배포·되돌리기 스크립트를 쓴다"`

---

### Task 7: 내 컴퓨터에서 명령 한 번으로 배포

**Files:**
- Create: `deploy/deploy-remote.sh`

**Interfaces:**
- Consumes: Task 6의 `deploy/deploy.sh`, `deploy/rollback.sh`.
- Produces: `deploy/deploy-remote.sh [deploy|rollback|status]`(기본 deploy). `deploy/usage.sh`와 같은 접속 값(키 `~/.ssh/seaturtle-office.pem`, `ubuntu@www.seaturtleoffice.site`, `BatchMode=yes`)을 쓰고, `KEY`, `HOST` 환경 변수로 바꿀 수 있다.
  - deploy: 먼저 로컬에서 `git fetch origin main`. 배포될 커밋(`origin/main` 짧은 해시와 제목)과, 있으면 `gh run list --branch main --commit <해시> --limit 1`의 CI 상태를 출력한다. 그다음 `ssh … 'cd /opt/seaturtle && deploy/deploy.sh'`.
  - rollback: `ssh … deploy/rollback.sh`.
  - status: `ssh … 'cat .deploy/state.env; docker compose … ps'`.
  - SSH가 끊기면 "서버 쪽 배포는 계속됩니다. deploy-remote.sh status 또는 서버의 .deploy/last-deploy.log로 확인하세요"를 출력한다.

- [ ] **Step 1: 로컬에서 흉내 내기** — 운영에 접속하지 않는다. `HOST`를 로컬로 바꿀 수 없으므로, 스크립트에 `DRY_RUN=1`을 두어 실행할 ssh 명령만 출력하게 하고 확인한다. 기대: deploy, rollback, status 각각 위 명령이 출력된다. `bash -n deploy/deploy-remote.sh` 통과.

- [ ] **Step 2: 커밋** — `git commit -m "내 컴퓨터에서 명령 한 번으로 배포·되돌리기하는 스크립트를 더한다"`

---

### Task 8: GitHub Actions

**Files:**
- Create: `.github/workflows/ci.yml`

**Interfaces:**
- Consumes: Task 4의 Dockerfile 네 개, 태그 규칙.
- Produces: main 푸시마다 GHCR에 `seaturtle-{backend,ai,web}:${GITHUB_SHA::12}`와 `seaturtle-caddy:<caddy_tag>`가 생긴다.

워크플로 내용:
- `on: pull_request`, `push: branches: [main]`. `concurrency`로 같은 브랜치의 이전 실행을 취소한다.
- 작업 `backend`(ubuntu-latest): `actions/setup-java`(temurin 25), `gradle/actions/setup-gradle`, `cd backend && ./gradlew test`.
- 작업 `ai`: `astral-sh/setup-uv`, `cd ai && uv run pytest`.
- 작업 `frontend`: `actions/setup-node`(22, npm 캐시, `frontend/package-lock.json`), `npm ci`, `npm run lint`, `npm test`, `npm run build`.
- 작업 `images`: `needs: [backend, ai, frontend]`, `if: github.event_name == 'push'`, `runs-on: ubuntu-24.04-arm`, `permissions: { contents: read, packages: write }`. 단계는 태그 계산(`app=${GITHUB_SHA::12}`, `caddy=$(git hash-object deploy/caddy/Dockerfile | cut -c1-12)`) → `docker/setup-buildx-action` → `docker/login-action`(ghcr.io, `github.actor`, `secrets.GITHUB_TOKEN`) → 이미지별 `docker/build-push-action`(`platforms: linux/arm64`, `push: true`, `cache-from/to: type=gha,scope=<이름>`, `mode=max`, 라벨 `org.opencontainers.image.source=https://github.com/2jiyong/SeaTurtleOffice`).
  - web: context `frontend`, build-args `VITE_UMAMI_SRC=${{ vars.VITE_UMAMI_SRC }}`, `VITE_UMAMI_WEBSITE_ID=${{ vars.VITE_UMAMI_WEBSITE_ID }}`
  - caddy: context `.`, file `deploy/caddy/Dockerfile`
  - backend: context `backend`, ai: context `ai`

- [ ] **Step 1: 문법 확인** — `actionlint`가 있으면 `actionlint .github/workflows/ci.yml`, 없으면 `brew install actionlint` 대신 `docker run --rm -v "$PWD:/repo" -w /repo rhysd/actionlint:latest`. 기대: 오류 없음.

- [ ] **Step 2: 커밋** — `git commit -m "GitHub Actions로 테스트와 ARM 이미지 빌드를 돌린다"`

- [ ] **Step 3: 브랜치 푸시로 테스트 작업 확인** — **푸시 전에 사용자에게 묻는다.** 승인되면 `git push -u origin zero-downtime-deploy` 후 PR을 만든다. 기대: backend, ai, frontend 작업이 통과하고, images 작업은 건너뛴다. 이미지 작업은 main 병합 뒤에 처음 돈다(Task 10).

---

### Task 9: 개선 후 측정과 문서

**Files:**
- Modify: `DEVELOPMENT.md` ("배포" 절 전체: 처음 한 번, 새 버전 올리기, 되돌리기, 로그와 상태의 서비스 이름, 로컬에서 배포 구성 시험, 운영을 새 방식으로 옮기기, "DB·API 변경 규칙")
- Modify: `deploy/maintenance.sh` (주석의 `stop backend ai` → `stop backend-blue ai-blue backend-green ai-green`)
- Modify: `deploy/bootstrap.sh` (스왑 주석 "서버에서 빌드할 때" → "배포 중 두 묶음이 겹칠 때", 마지막 안내 문구)
- Modify: `docs/backlog.md` (측정 결과 한 줄)

- [ ] **Step 1: 개선 후 값 재기** — Task 2와 같은 조건(240초, `--judge`, 지연 5000ms)으로 blue→green 배포를 잰다. `.local-reports/deploy/after.txt`에 저장하고 배포 시간도 덧붙인다. 배포 중 겹칠 때의 메모리도 `docker stats --no-stream` 출력으로 같은 파일에 덧붙인다. 기대: 실패 0.

- [ ] **Step 2: 옛 구성 → 새 구성 옮기기 리허설** — `git worktree add /tmp/sto-main main`, 그 폴더에서 `docker compose -f compose.prod.yaml --env-file <이 저장소>/deploy/local.env up -d --build`로 옛 구성을 띄운다(같은 프로젝트 이름). 이 저장소에서 `rm -rf .deploy`, 탐침을 켜고 `ENV_FILE=deploy/local.env NO_GIT_PULL=1 NO_IMAGE_PULL=1 deploy/deploy.sh`. 기대: 옛 `backend`, `ai` 컨테이너가 정리되고 `LIVE=blue`가 된다. 탐침의 가장 긴 끊김이 Caddy를 새로 만든 1~2초 정도다. 이 절차와 끊김 시간을 DEVELOPMENT.md "운영을 새 방식으로 옮기기"에 적는다. 끝나면 `git worktree remove /tmp/sto-main`.

- [ ] **Step 3: 문서 쓰기** — 위 파일들을 고친다. DB·API 규칙은 설계 문서 "제약"의 두 항목을 옮긴다. backlog 한 줄 형식: `- (완료 2026-12-1x) 무중단 배포: 로컬 측정 배포 중 실패 N→0건, 가장 긴 끊김 N초→0초, 서버 빌드 제거(.local-reports/deploy/)`.

- [ ] **Step 4: 정리와 커밋** — `docker compose -f compose.prod.yaml --env-file deploy/local.env --env-file .deploy/state.env down -v`, `rm -rf .deploy`. `git commit -m "무중단 배포 문서와 측정 결과를 적는다"`

- [ ] **Step 5: Codex 검토** — `tools/codex-review.sh compose.prod.yaml deploy/caddy/Caddyfile deploy/smoke.sh deploy/usage.sh backend/src/main/java/com/seaturtle/office/game/GameController.java`. 지적을 반영하고, 반영 커밋을 더했으면 다시 검토한다.

---

### Task 10: main 병합과 운영 옮기기 (사용자 승인 뒤)

이 Task의 단계는 모두 사용자와 함께 한다. 각 단계 전에 확인을 받는다.

- [ ] **Step 1:** main에 병합하고 푸시한다. Actions의 `images` 작업이 끝나 GHCR에 네 이미지가 생겼는지 확인한다.
- [ ] **Step 2:** GitHub 화면에서 네 패키지를 공개로 바꾼다. 저장소 Actions 변수 `VITE_UMAMI_SRC`, `VITE_UMAMI_WEBSITE_ID`를 등록한다. 값은 서버 `.env`에 있다. 변수를 처음 이미지 빌드 전에 등록하지 못했다면 Actions를 다시 실행한다.
- [ ] **Step 3:** 사용자가 정한 한가한 시간에 `deploy/deploy-remote.sh`. 내 컴퓨터에서 운영 주소로 탐침을 함께 켠다(`--judge` 없이, 실제 OpenAI 비용이 들지 않게). 기대: 끊김은 Caddy를 새로 만들 때 1~2초 한 번뿐이고, smoke가 통과한다.
- [ ] **Step 4:** 며칠 뒤 다음 배포 때 탐침으로 운영 무중단을 확인하고, `.local-reports/deploy/prod-after.txt`에 남긴다.
