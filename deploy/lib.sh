# 배포 스크립트들이 함께 쓰는 값과 함수. source deploy/lib.sh 로 쓴다(저장소 루트에서).
# 서버(리눅스)와 로컬 시험(macOS) 양쪽에서 돌아야 한다: flock, mv -T, sed -i, readlink -f를 쓰지 않는다.

IMAGE_PREFIX=${IMAGE_PREFIX:-ghcr.io/2jiyong/seaturtle}

# 앱 이미지(backend, ai, web) 태그 = 커밋 해시 앞 12자리. CI는 ${GITHUB_SHA::12}로 같은 값을 쓴다.
# VERSION_OVERRIDE는 시험용(없는 태그로 배포가 멈추는지 볼 때).
app_version() {
	if [[ -n ${VERSION_OVERRIDE:-} ]]; then echo "$VERSION_OVERRIDE"; return; fi
	git rev-parse --short=12 HEAD
}

# Caddy 이미지 태그 = deploy/caddy/Dockerfile 내용의 해시 앞 12자리. Dockerfile이 바뀔 때만 바뀐다.
caddy_tag() {
	git hash-object deploy/caddy/Dockerfile | cut -c1-12
}

# ---- 블루-그린 상태와 동작 ----
# 상태 폴더 .deploy/(git 밖): state.env(LIVE, BLUE_VERSION, GREEN_VERSION, CADDY_TAG), live/live.caddy, web/, lock/
STATE_DIR=.deploy
STATE_FILE=$STATE_DIR/state.env
COMPOSE_PROJECT=sea-turtle-office-prod

prepare_state_dir() {
	mkdir -p "$STATE_DIR/live" "$STATE_DIR/web/releases" "$STATE_DIR/web/assets"
	touch "$STATE_FILE"
}

# .env(또는 ENV_FILE)와 상태 파일을 함께 읽는다. 셸에 export한 값이 두 파일보다 우선한다.
# 블루-그린 전 구성의 backend·ai 컨테이너는 cleanup_old_layout이 정리하므로 orphan 경고는 숨긴다.
compose() {
	COMPOSE_IGNORE_ORPHANS=True docker compose -f compose.prod.yaml --env-file "${ENV_FILE:-.env}" --env-file "$STATE_FILE" "$@"
}

env_file_value() { # 키: ENV_FILE(기본 .env)의 값
	grep -E "^$1=" "${ENV_FILE:-.env}" 2> /dev/null | tail -1 | cut -d= -f2- || true
}

state_get() {
	grep -E "^$1=" "$STATE_FILE" 2> /dev/null | tail -1 | cut -d= -f2- || true
}

state_set() { # 키 값: 임시 파일에 쓴 뒤 바꿔서 중간에 끊겨도 반쪽 파일이 남지 않게 한다.
	local tmp=$STATE_FILE.tmp
	{ grep -vE "^$1=" "$STATE_FILE" 2> /dev/null || true; echo "$1=$2"; } > "$tmp"
	mv "$tmp" "$STATE_FILE"
}

upper() { echo "$1" | tr '[:lower:]' '[:upper:]'; }

other_color() {
	if [[ $1 == blue ]]; then echo green; else echo blue; fi
}

# 잠금: mkdir은 원자적이다. 주인 프로세스가 죽은 잠금(kill -9 등)은 치우고 가져간다.
LOCK_DIR=$STATE_DIR/lock
lock_acquire() {
	if ! mkdir "$LOCK_DIR" 2> /dev/null; then
		local pid
		pid=$(cat "$LOCK_DIR/pid" 2> /dev/null || true)
		if [[ -n $pid ]] && kill -0 "$pid" 2> /dev/null; then
			echo "배포가 이미 진행 중입니다(pid $pid). 끝난 뒤 다시 실행하세요." >&2
			exit 1
		fi
		echo "남은 잠금을 치웁니다(pid ${pid:-없음}은 끝난 프로세스)."
		rm -rf "$LOCK_DIR"
		mkdir "$LOCK_DIR"
	fi
	echo $$ > "$LOCK_DIR/pid"
	# 원래 종료 코드를 지킨다. 끝까지 가지 못했는데(SCRIPT_DONE 없음) 0이면 1로 바꾼다:
	# macOS bash 3.2는 set -eu에서 변수 오류로 멈추면 트랩 안의 $?가 0이다(로컬 시험에서 실패가 성공으로 보인다).
	trap 'rc=$?; [[ $rc == 0 && -z ${SCRIPT_DONE:-} ]] && rc=1; lock_release; exit $rc' EXIT
}
lock_release() {
	[[ $(cat "$LOCK_DIR/pid" 2> /dev/null) == "$$" ]] && rm -rf "$LOCK_DIR"
	return 0
}

# 네 이미지가 있는지 본다. NO_IMAGE_PULL=1이면 받지 않고 로컬에 있는지만 본다.
ensure_images() { # 앱버전 caddy태그
	local image
	for image in "$IMAGE_PREFIX-backend:$1" "$IMAGE_PREFIX-ai:$1" "$IMAGE_PREFIX-web:$1" "$IMAGE_PREFIX-caddy:$2"; do
		if [[ -n ${NO_IMAGE_PULL:-} ]]; then
			docker image inspect "$image" > /dev/null 2>&1 || { echo "로컬에 이미지가 없습니다: $image" >&2; return 1; }
		else
			docker pull -q "$image" > /dev/null 2>&1 || { echo "이미지를 받지 못했습니다: $image" >&2; return 1; }
		fi
	done
}

# 그 색의 백엔드가 준비됐는가: health가 UP이고 /api/info가 판정 서버 연결됨을 돌려준다.
# 백엔드 이미지에는 curl이 없고 처음 배포 때는 Caddy가 없을 수 있어, 같은 색 AI 컨테이너의 파이썬으로 묻는다.
READY_CHECK='import sys, urllib.request
base = "http://backend-%s:8080" % sys.argv[1]
health = urllib.request.urlopen(base + "/actuator/health", timeout=3).read().decode()
info = urllib.request.urlopen(base + "/api/info", timeout=3).read().decode()
sys.exit(0 if "\"status\":\"UP\"" in health and "\"judgeOnline\":true" in info else 1)'
wait_ready() { # 색
	local deadline=$((SECONDS + ${DEPLOY_READY_TIMEOUT:-120}))
	while ((SECONDS < deadline)); do
		if compose exec -T "ai-$1" /app/.venv/bin/python -c "$READY_CHECK" "$1" > /dev/null 2>&1; then
			return 0
		fi
		sleep 2
	done
	return 1
}

# web 이미지에서 화면 파일을 꺼낸다. 해시 붙은 assets는 모든 버전 것을 한 폴더에 모은다(옛 화면을 연 사용자용).
extract_web() { # 버전
	local dir=$STATE_DIR/web/releases/$1 tmp cid f
	if [[ ! -d $dir ]]; then
		tmp=$STATE_DIR/web/releases/.tmp-$1
		rm -rf "$tmp"
		mkdir -p "$tmp"
		cid=$(docker create "$IMAGE_PREFIX-web:$1")
		docker cp -q "$cid:/web/." "$tmp"
		docker rm "$cid" > /dev/null
		mv "$tmp" "$dir"
	fi
	if [[ -d $dir/assets ]]; then
		cp -R "$dir/assets/." "$STATE_DIR/web/assets/"
		# 지금 쓰는 파일은 지울 대상(14일)에서 빠지게 시각을 새로 한다.
		for f in "$dir"/assets/*; do touch "$STATE_DIR/web/assets/$(basename "$f")"; done
	fi
}

# Caddy가 import하는 스니펫: API를 넘길 색과 화면 버전
write_live() { # 색 버전
	local tmp=$STATE_DIR/live/live.caddy.tmp
	cat > "$tmp" <<-CADDY
	(live_api) {
		reverse_proxy backend-$1:8080 {
			# 사용자가 보낸 요청 ID는 버리고 새로 만든다(로그 연결이 오염되지 않게).
			header_up X-Request-Id {http.request.uuid}
		}
	}
	(live_web) {
		root * /srv/web/releases/$2
	}
	CADDY
	mv "$tmp" "$STATE_DIR/live/live.caddy"
}

# 새 설정을 반영한다. Caddy 컨테이너의 compose 설정(이미지 포함)이 그대로면 reload(끊김 없음),
# 바뀌었으면 새로 만든다(잠깐 끊김). 비교는 compose가 컨테이너에 붙이는 설정 해시로 한다.
apply_caddy() {
	local id running want have
	id=$(compose ps -q caddy 2> /dev/null || true)
	want=$(compose config --hash caddy | awk '{print $2}')
	if [[ -n $id ]]; then
		have=$(docker inspect -f '{{index .Config.Labels "com.docker.compose.config-hash"}}' "$id")
		running=$(docker inspect -f '{{.State.Running}}' "$id")
	fi
	if [[ -n $id && ${running:-} == true && ${have:-} == "$want" ]]; then
		compose exec -T caddy caddy reload --config /etc/caddy/conf/Caddyfile --adapter caddyfile
	else
		echo "Caddy를 새로 만듭니다(설정이나 이미지가 바뀜). 이때는 잠깐 끊깁니다."
		compose up -d --no-deps caddy
	fi
}

# 백엔드를 먼저 끈다(진행 중 판정을 끝냄). AI를 먼저 끄면 그 판정이 끊긴다.
stop_color() { # 색
	compose stop -t 40 "backend-$1"
	compose stop -t 40 "ai-$1"
}

# 블루-그린 전의 구성(서비스 이름 backend, ai)이 남아 있으면 정리한다. 운영을 처음 옮길 때 한 번 쓰인다.
cleanup_old_layout() {
	local service ids
	for service in backend ai; do
		ids=$(docker ps -aq --filter "label=com.docker.compose.project=$COMPOSE_PROJECT" \
			--filter "label=com.docker.compose.service=$service")
		if [[ -n $ids ]]; then
			echo "옛 구성의 $service 컨테이너를 끄고 지웁니다."
			docker stop -t 40 $ids > /dev/null
			docker rm $ids > /dev/null
		fi
	done
}

# 14일 지난 assets와, 두 색 어느 쪽도 쓰지 않는 버전 폴더를 지운다.
prune_web() {
	local keep_blue keep_green dir
	keep_blue=$(state_get BLUE_VERSION)
	keep_green=$(state_get GREEN_VERSION)
	find "$STATE_DIR/web/assets" -type f -mtime +14 -delete
	for dir in "$STATE_DIR"/web/releases/*; do
		[[ -d $dir ]] || continue
		case $(basename "$dir") in "$keep_blue" | "$keep_green") ;; *) rm -rf "$dir" ;; esac
	done
}

# 공개 주소로 배포 뒤 확인. ENV_FILE(로컬 시험)이면 자체 인증서와 가짜 판정기를 허용한다.
run_smoke() {
	local extra=()
	[[ -n ${ENV_FILE:-} ]] && extra=(--insecure --allow-fake)
	deploy/smoke.sh "https://$(env_file_value SITE_DOMAIN)" "https://$(env_file_value APEX_DOMAIN)" \
		"https://$(env_file_value STATS_DOMAIN)" ${extra[@]+"${extra[@]}"} # 빈 배열: macOS bash 3.2의 set -u 대비
}
