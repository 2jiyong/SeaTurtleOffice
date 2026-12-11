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
# 상태 폴더 .deploy/(git 밖): state.env(LIVE, BLUE_VERSION, GREEN_VERSION, CADDY_TAG, 전환 중이면 PENDING), live/live.caddy, caddy/(검사를 통과한 Caddy 설정), web/, lock, logs/
STATE_DIR=.deploy
STATE_FILE=$STATE_DIR/state.env
COMPOSE_PROJECT=sea-turtle-office-prod

prepare_state_dir() {
	mkdir -p "$STATE_DIR/live" "$STATE_DIR/web/releases" "$STATE_DIR/web/assets" "$STATE_DIR/caddy"
	# 처음엔 저장소 설정으로 채운다(Caddy가 뜰 때 읽을 파일이 있어야 한다). 이후로는 apply_caddy만 바꾼다.
	[[ -f $STATE_DIR/caddy/Caddyfile ]] || cp deploy/caddy/Caddyfile deploy/caddy/maintenance.html "$STATE_DIR/caddy/"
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

# 잠금: 심볼릭 링크 하나를 pid를 가리키게 만든다. 만들기와 pid 쓰기가 한 번에 일어나서(원자적),
# 동시에 시작한 두 배포 중 하나만 잡는다. 주인 프로세스가 죽은 잠금(kill -9 등)은 치우고 가져간다.
LOCK_FILE=$STATE_DIR/lock
lock_acquire() {
	local pid
	if ! ln -s "$$" "$LOCK_FILE" 2> /dev/null; then
		pid=$(readlink "$LOCK_FILE" 2> /dev/null || true)
		if [[ -n $pid ]] && kill -0 "$pid" 2> /dev/null; then
			echo "배포가 이미 진행 중입니다(pid $pid). 끝난 뒤 다시 실행하세요." >&2
			exit 1
		fi
		echo "남은 잠금을 치웁니다(pid ${pid:-없음}은 끝난 프로세스)."
		# 그새 다른 배포가 치우고 새로 잡았으면 지우지 않는다.
		[[ $(readlink "$LOCK_FILE" 2> /dev/null) == "$pid" ]] && rm -f "$LOCK_FILE"
		if ! ln -s "$$" "$LOCK_FILE" 2> /dev/null; then
			echo "다른 배포가 먼저 잠금을 잡았습니다. 끝난 뒤 다시 실행하세요." >&2
			exit 1
		fi
	fi
	# 원래 종료 코드를 지킨다. 끝까지 가지 못했는데(SCRIPT_DONE 없음) 0이면 1로 바꾼다:
	# macOS bash 3.2는 set -eu에서 변수 오류로 멈추면 트랩 안의 $?가 0이다(로컬 시험에서 실패가 성공으로 보인다).
	trap 'rc=$?; [[ $rc == 0 && -z ${SCRIPT_DONE:-} ]] && rc=1; lock_release; exit $rc' EXIT
}
lock_release() {
	[[ $(readlink "$LOCK_FILE" 2> /dev/null) == "$$" ]] && rm -f "$LOCK_FILE"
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
# 운영에서는 가짜 판정기(OPENAI_API_KEY 빠짐)도 준비 실패다. 로컬 시험(ENV_FILE)에서만 허용한다.
# 백엔드 이미지에는 curl이 없고 처음 배포 때는 Caddy가 없을 수 있어, 같은 색 AI 컨테이너의 파이썬으로 묻는다.
READY_CHECK='import sys, urllib.request
base = "http://backend-%s:8080" % sys.argv[1]
allow_fake = sys.argv[2] == "1"
health = urllib.request.urlopen(base + "/actuator/health", timeout=3).read().decode()
info = urllib.request.urlopen(base + "/api/info", timeout=3).read().decode()
ok = "\"status\":\"UP\"" in health and "\"judgeOnline\":true" in info
sys.exit(0 if ok and (allow_fake or "\"fakeJudge\":false" in info) else 1)'
wait_ready() { # 색
	local deadline=$((SECONDS + ${DEPLOY_READY_TIMEOUT:-120})) allow_fake=0
	[[ -n ${ENV_FILE:-} ]] && allow_fake=1
	while ((SECONDS < deadline)); do
		if compose exec -T "ai-$1" /app/.venv/bin/python -c "$READY_CHECK" "$1" "$allow_fake" > /dev/null 2>&1; then
			return 0
		fi
		sleep 2
	done
	return 1
}

# web 이미지에서 화면 파일을 꺼낸다. 해시 붙은 assets는 모든 버전 것을 한 폴더에 모은다(옛 화면을 연 사용자용).
# 같은 태그를 CI가 다시 만들었을 수 있어, 꺼낸 이미지 ID(.image-id)가 다르면 다시 꺼낸다.
# 이미지가 정리돼 없어도(되돌리기) 꺼내 둔 폴더가 있으면 그것을 쓴다. 실패하면 1을 돌려준다(set -e에 기대지 않는다).
extract_web() { # 버전
	local dir=$STATE_DIR/web/releases/$1 tmp cid image_id old ok=0
	image_id=$(docker image inspect -f '{{.Id}}' "$IMAGE_PREFIX-web:$1" 2> /dev/null || true)
	if [[ -z $image_id ]]; then
		[[ -d $dir ]] || { echo "화면 이미지도, 꺼내 둔 화면 파일도 없습니다: $1" >&2; return 1; }
	elif [[ ! -d $dir || $(cat "$dir/.image-id" 2> /dev/null) != "$image_id" ]]; then
		tmp=$STATE_DIR/web/releases/.tmp-$1
		rm -rf "$tmp"
		mkdir -p "$tmp" || return 1
		cid=$(docker create "$IMAGE_PREFIX-web:$1") || return 1
		docker cp -q "$cid:/web/." "$tmp" && ok=1
		docker rm "$cid" > /dev/null || true
		[[ $ok == 1 ]] || { echo "화면 파일을 꺼내지 못했습니다: $1" >&2; rm -rf "$tmp"; return 1; }
		echo "$image_id" > "$tmp/.image-id" || return 1
		if [[ -d $dir ]]; then old=$STATE_DIR/web/releases/.old-$1; rm -rf "$old"; mv "$dir" "$old"; fi
		mv "$tmp" "$dir" || return 1
		rm -rf "${old:-}"
	fi
	publish_assets "$dir/assets" || return 1
	touch_assets "$1"
}

# 해시 붙은 파일을 공유 폴더에 더한다. 이미 있는 파일(같은 이름 = 같은 내용)은 덮어쓰지 않고,
# 새 파일은 임시 이름으로 다 쓴 뒤 이름을 바꿔 공개한다(받는 중인 사용자가 반쯤 쓰인 파일을 받지 않게).
publish_assets() { # 원본폴더
	local f name dest=$STATE_DIR/web/assets
	[[ -d $1 ]] || return 0
	for f in "$1"/*; do
		[[ -f $f ]] || continue
		name=$(basename "$f")
		[[ -e $dest/$name ]] && continue
		cp "$f" "$dest/.tmp-$name" && mv "$dest/.tmp-$name" "$dest/$name" || return 1
	done
}

# 그 버전이 쓰는 assets의 시각을 새로 해서 지울 대상(14일)에서 빠지게 한다.
touch_assets() { # 버전
	local f
	for f in "$STATE_DIR/web/releases/$1"/assets/*; do
		[[ -e $f ]] && touch "$STATE_DIR/web/assets/$(basename "$f")"
	done
	return 0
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

# Caddy가 지금 실제로 API를 넘기는 색. 관리 API(컨테이너 안 127.0.0.1:2019. busybox wget은 localhost를 IPv6로 찾아 닿지 않는다)에 묻는다.
# 상태 파일보다 이 값이 진실이다(전환 직후 배포가 죽어 상태 파일을 못 쓴 경우). Caddy가 없으면 빈 값.
running_color() {
	compose exec -T caddy wget -qO- http://127.0.0.1:2019/config/ 2> /dev/null \
		| grep -o 'backend-\(blue\|green\):8080' | head -1 | sed 's/backend-\(.*\):8080/\1/' || true
}

# Caddy가 읽는 설정 폴더(.deploy/caddy)는 저장소 파일(deploy/caddy)을 바로 연결하지 않는다.
# git pull이 운영 Caddy의 설정을 먼저 바꾸지 않게, 검사를 통과한 것만 여기로 옮긴다. 재부팅 때도 마지막 성공한 설정을 읽는다.
CADDY_CONF_FILES="Caddyfile maintenance.html"
stage_caddy_conf() {
	local f
	mkdir -p "$STATE_DIR/caddy" "$STATE_DIR/caddy-prev"
	for f in $CADDY_CONF_FILES; do
		[[ -f $STATE_DIR/caddy/$f ]] && cp "$STATE_DIR/caddy/$f" "$STATE_DIR/caddy-prev/$f"
		cp "deploy/caddy/$f" "$STATE_DIR/caddy/$f.tmp" && mv "$STATE_DIR/caddy/$f.tmp" "$STATE_DIR/caddy/$f"
	done
}
restore_caddy_conf() {
	local f
	for f in $CADDY_CONF_FILES; do
		[[ -f $STATE_DIR/caddy-prev/$f ]] && cp "$STATE_DIR/caddy-prev/$f" "$STATE_DIR/caddy/$f"
	done
	return 0
}

# 새 설정을 반영한다. 먼저 새 이미지로 설정 전체를 검사한다(틀리면 아무것도 바꾸지 않는다).
# Caddy 컨테이너의 compose 설정(이미지 포함)이 그대로면 reload(끊김 없음), 바뀌었으면 새로 만든다(잠깐 끊김).
# 끝나면 Caddy가 실제로 목표 색으로 넘기는지 확인한다. 아니면 실패를 돌려준다(부르는 쪽이 직전 설정·이미지로 되살린다).
# keep: 저장소 설정을 옮기지 않고 마지막으로 성공한 설정을 그대로 쓴다(되돌리기. 실패한 배포의 Caddyfile이 남아 있어도 된다).
apply_caddy() { # 목표색 [keep]
	local target=$1 id running want have i
	if [[ ${2:-} == keep ]]; then
		mkdir -p "$STATE_DIR/caddy-prev"
		cp "$STATE_DIR"/caddy/* "$STATE_DIR/caddy-prev/" 2> /dev/null || true
	else
		stage_caddy_conf
	fi
	if ! compose run --rm --no-deps -T caddy caddy validate --config /etc/caddy/conf/Caddyfile --adapter caddyfile \
		> "$STATE_DIR/caddy-validate.log" 2>&1; then
		echo "새 Caddy 설정 검사에 실패했습니다(전체: $STATE_DIR/caddy-validate.log):" >&2
		grep -v '"level":"info"' "$STATE_DIR/caddy-validate.log" | tail -3 >&2 || true
		restore_caddy_conf
		return 1
	fi
	id=$(compose ps -q caddy 2> /dev/null || true)
	want=$(compose config --hash caddy | awk '{print $2}')
	if [[ -n $id ]]; then
		have=$(docker inspect -f '{{index .Config.Labels "com.docker.compose.config-hash"}}' "$id")
		running=$(docker inspect -f '{{.State.Running}}' "$id")
	fi
	if [[ -n $id && ${running:-} == true && ${have:-} == "$want" ]]; then
		compose exec -T caddy caddy reload --config /etc/caddy/conf/Caddyfile --adapter caddyfile || { restore_caddy_conf; return 1; }
	else
		echo "Caddy를 새로 만듭니다(설정이나 이미지가 바뀜). 이때는 잠깐 끊깁니다."
		# 블루-그린 전 구성의 Caddy는 화면 파일을 이미지 안(/srv/assets)에 가지고 있다. 그 화면을 연 사용자용으로 가져오고,
		# 시각을 새로 해서 이번 배포의 정리(14일)에서 빠지게 한다.
		if [[ -n $id ]] && docker cp -q "$id:/srv/assets/." "$STATE_DIR/web/assets/" 2> /dev/null; then
			find "$STATE_DIR/web/assets" -type f -exec touch {} +
		fi
		if ! compose up -d --no-deps caddy; then
			echo "Caddy를 새로 만들지 못했습니다." >&2
			restore_caddy_conf
			return 1
		fi
	fi
	# 옛 Caddy가 아직 응답하는 경우에 속지 않게, 실제로 넘기는 색까지 확인한다.
	for i in 1 2 3 4 5 6 7 8 9 10; do
		[[ $(running_color) == "$target" ]] && return 0
		sleep 1
	done
	echo "Caddy가 $target로 넘기지 않습니다." >&2
	restore_caddy_conf
	return 1
}

# Caddy 컨테이너가 돌고 있고 관리 API가 응답하는가
caddy_alive() {
	compose exec -T caddy wget -qO /dev/null http://127.0.0.1:2019/config/ > /dev/null 2>&1
}

# apply_caddy가 실패한 뒤: 설정을 운영 색으로 되돌려 다시 읽히고, Caddy가 죽었으면 직전 이미지로 다시 띄운다.
# 돌려주는 값 0: Caddy가 대상 색으로 넘기지 않으니 대상 색을 꺼도 된다. 1: 아직 대상 색으로 넘기고 있어 끄면 안 된다.
# (전환은 됐는데 확인만 실패한 경우, 운영 중인 색을 끄지 않기 위해서다.)
recover_caddy() { # 운영색 운영버전 직전caddy태그 대상색
	local i
	if [[ $1 != none ]]; then
		write_live "$1" "$2"
		if caddy_alive; then
			compose exec -T caddy caddy reload --config /etc/caddy/conf/Caddyfile --adapter caddyfile > /dev/null 2>&1 || true
		fi
	fi
	if ! caddy_alive; then
		if [[ -n $3 ]]; then
			echo "Caddy를 직전 이미지($3)와 설정으로 다시 띄웁니다." >&2
			CADDY_TAG=$3 compose up -d --no-deps --force-recreate caddy || true
			for i in 1 2 3 4 5 6 7 8 9 10; do caddy_alive && break; sleep 1; done
		else
			echo "Caddy가 응답하지 않는데 되돌릴 직전 이미지가 없습니다. 직접 확인하세요." >&2
		fi
	fi
	# 조회가 안 되면(빈 값) 안전하다고 보지 않는다.
	local now
	caddy_alive || return 1
	now=$(running_color)
	[[ $now != "$4" && ( -n $now || $1 == none ) ]]
}

# 지금 운영 색(LIVE)을 정한다. 상태 파일보다 Caddy가 실제로 넘기는 색이 진실이다.
# 중단된 전환(PENDING="색:버전")은, Caddy가 그 색으로 넘기고 있으면 확정하고 아니면 버린다.
# Caddy가 떠 있는데 물어볼 수 없으면 멈춘다(처음 배포로 착각해 운영 중인 색을 다시 만들지 않게).
sync_live() {
	local id running pending pcolor pver
	id=$(compose ps -q caddy 2> /dev/null || true)
	running=$(running_color)
	if [[ -n $id && $(docker inspect -f '{{.State.Running}}' "$id" 2> /dev/null) == true ]] && ! caddy_alive; then
		echo "Caddy가 떠 있는데 관리 API에 묻지 못해 운영 중인 색을 알 수 없습니다. 바꾼 것은 없습니다." >&2
		return 1
	fi
	pending=$(state_get PENDING)
	if [[ -n $pending ]]; then
		pcolor=${pending%%:*}
		pver=${pending#*:}
		if [[ $running == "$pcolor" ]]; then
			echo "중단된 전환($pcolor $pver)이 이미 반영돼 있어 확정합니다."
			state_set "$(upper "$pcolor")_VERSION" "$pver"
		fi
		state_set PENDING ""
	fi
	LIVE=$(state_get LIVE)
	LIVE=${LIVE:-none}
	if [[ -n $running && $running != "$LIVE" ]]; then
		echo "상태 파일(LIVE=$LIVE)과 Caddy가 넘기는 색($running)이 달라 Caddy 쪽을 따릅니다."
		LIVE=$running
		state_set LIVE "$LIVE"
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

# 두 색 어느 쪽도 쓰지 않는 버전 폴더와, 14일 지난 assets를 지운다. 두 색이 쓰는 assets는 먼저 시각을 새로 해서 남긴다
# (한 버전을 14일 넘게 운영한 뒤 바꿔도 직전 화면의 파일이 남는다).
prune_web() {
	local keep_blue keep_green dir
	keep_blue=$(state_get BLUE_VERSION)
	keep_green=$(state_get GREEN_VERSION)
	for dir in "$STATE_DIR"/web/releases/*; do
		[[ -d $dir ]] || continue
		case $(basename "$dir") in "$keep_blue" | "$keep_green") ;; *) rm -rf "$dir" ;; esac
	done
	[[ -n $keep_blue ]] && touch_assets "$keep_blue"
	[[ -n $keep_green ]] && touch_assets "$keep_green"
	find "$STATE_DIR/web/assets" -type f -mtime +14 -delete
}

# 공개 주소로 배포 뒤 확인. ENV_FILE(로컬 시험)이면 자체 인증서와 가짜 판정기를 허용한다.
# 점검 안내가 켜져 있으면 공개 주소가 503이라 건너뛴다(새 버전의 준비는 wait_ready가 이미 확인했다).
run_smoke() {
	local extra=()
	if [[ -e maintenance/on ]]; then
		echo "점검 안내가 켜져 있어 smoke를 건너뜁니다."
		return 0
	fi
	[[ -n ${ENV_FILE:-} ]] && extra=(--insecure --allow-fake)
	deploy/smoke.sh "https://$(env_file_value SITE_DOMAIN)" "https://$(env_file_value APEX_DOMAIN)" \
		"https://$(env_file_value STATS_DOMAIN)" ${extra[@]+"${extra[@]}"} # 빈 배열: macOS bash 3.2의 set -u 대비
}
