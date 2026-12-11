#!/bin/bash
# 직전 버전으로 되돌린다(서버에서). 꺼 둔 색을 다시 켜고 Caddy를 그쪽으로 넘긴 뒤 지금 색을 끈다.
# DB 변경은 되돌리지 않는다(DEVELOPMENT.md "DB·API 변경 규칙"). 환경 변수는 deploy.sh와 같다(ENV_FILE, DEPLOY_READY_TIMEOUT).
set -euo pipefail
cd "$(dirname "$0")/.."
source deploy/lib.sh
trap '' HUP

prepare_state_dir
lock_acquire

LIVE=$(state_get LIVE)
RUNNING=$(running_color)
if [[ -n $RUNNING && $RUNNING != "$LIVE" ]]; then
	echo "상태 파일(LIVE=$LIVE)과 Caddy가 넘기는 색($RUNNING)이 달라 Caddy 쪽을 따릅니다."
	LIVE=$RUNNING
	state_set LIVE "$LIVE"
fi
if [[ -z $LIVE || $LIVE == none ]]; then
	echo "운영 중인 색이 없습니다. 되돌릴 수 없습니다." >&2
	exit 1
fi
PREV=$(other_color "$LIVE")
PREV_VERSION=$(state_get "$(upper "$PREV")_VERSION")
if [[ -z $PREV_VERSION ]]; then
	echo "되돌릴 버전이 없습니다(${PREV}에 배포된 적이 없음)." >&2
	exit 1
fi
CADDY_TAG=$(state_get CADDY_TAG)
export CADDY_TAG
echo "되돌리기: $LIVE → $PREV($PREV_VERSION)"

compose up -d --no-deps "ai-$PREV" "backend-$PREV"
if ! wait_ready "$PREV"; then
	echo "${PREV}가 준비되지 않아 되돌리기를 멈춥니다. 운영 중인 ${LIVE}는 그대로입니다." >&2
	compose logs --tail 50 "backend-$PREV" >&2 || true
	stop_color "$PREV"
	exit 1
fi
if ! extract_web "$PREV_VERSION"; then
	echo "직전 버전의 화면 파일을 준비하지 못해 멈춥니다. 운영 중인 ${LIVE}는 그대로입니다." >&2
	stop_color "$PREV"
	exit 1
fi
write_live "$PREV" "$PREV_VERSION"
if ! apply_caddy "$PREV" keep; then
	echo "Caddy 전환이 실패했습니다. 운영 중인 ${LIVE}로 되돌립니다." >&2
	recover_caddy "$LIVE" "$(state_get "$(upper "$LIVE")_VERSION")" "$CADDY_TAG"
	stop_color "$PREV"
	exit 1
fi
state_set LIVE "$PREV"
echo "전환 완료: 지금 운영 $PREV($PREV_VERSION). ${LIVE}를 끕니다."
stop_color "$LIVE"

if [[ -n ${SKIP_SMOKE:-} ]]; then
	echo "smoke를 건너뜁니다(SKIP_SMOKE)."
elif ! run_smoke; then
	echo "되돌린 뒤 확인(smoke)이 실패했습니다." >&2
	exit 1
fi
echo "되돌리기 끝: $PREV $PREV_VERSION"
SCRIPT_DONE=1
