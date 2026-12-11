#!/bin/bash
# 새 버전을 블루-그린으로 올린다(서버에서). 보통은 내 컴퓨터에서 deploy/deploy-remote.sh로 부른다.
# CI(GitHub Actions)가 main의 이미지를 GHCR에 올려 두었어야 한다. 서버는 빌드하지 않고 받기만 한다.
# 순서: 꺼져 있는 색을 새 버전으로 띄움 → 준비 확인 → Caddy 전환(reload, 끊김 없음) → 옛 색은 진행 중 요청을 끝내고 꺼짐.
# 새 버전이 준비되지 않으면 운영 중인 색은 그대로 두고 실패로 끝난다. 되돌리기는 deploy/rollback.sh.
#
# 환경 변수
#   ENV_FILE=deploy/local.env  로컬 시험(값 파일, smoke에 자체 인증서 허용)
#   NO_GIT_PULL=1              git pull을 건너뛴다(로컬 시험)
#   NO_IMAGE_PULL=1            이미지를 받지 않고 로컬 이미지를 쓴다(deploy/build-local.sh로 만든 것)
#   DEPLOY_READY_TIMEOUT=120   새 버전 준비를 기다리는 시간(초)
#   VERSION_OVERRIDE=태그      지금 커밋 대신 이 태그로 배포(시험용)
#   EXPECT_VERSION=태그        pull한 커밋이 이것과 다르면 멈춘다(deploy-remote.sh가 확인한 커밋만 올리게)
#   FORCE=1                    이미 운영 중인 버전이어도 반대 색에 다시 올린다(보통은 확인만 하고 끝낸다)
#   SKIP_SMOKE=1               끝의 smoke를 건너뛴다(탐침으로 측정할 때. smoke의 요청 제한 검사가 같은 IP의 탐침을 막는다)
set -euo pipefail
cd "$(dirname "$0")/.."
source deploy/lib.sh
# SSH가 끊겨도 멈추지 않는다(전환 도중에 끊기면 반쪽 상태가 남는다).
trap '' HUP

prepare_state_dir
lock_acquire

[[ -n ${NO_GIT_PULL:-} ]] || git pull --ff-only
VERSION=$(app_version)
if [[ -n ${EXPECT_VERSION:-} && $VERSION != "$EXPECT_VERSION" ]]; then
	echo "서버의 커밋($VERSION)이 배포하려던 커밋($EXPECT_VERSION)과 다릅니다. 바꾼 것은 없습니다." >&2
	exit 1
fi
CADDY_TAG=$(caddy_tag)
PREV_CADDY_TAG=$(state_get CADDY_TAG)
sync_live
LIVE_VERSION=$( [[ $LIVE != none ]] && state_get "$(upper "$LIVE")_VERSION" || true)
TARGET=$(other_color "$LIVE")

# 이미 운영 중인 버전을 다시 올리면 반대 색(직전 정상 버전)을 덮어써 되돌릴 곳이 사라진다. 확인만 하고 끝낸다.
if [[ $VERSION == "$LIVE_VERSION" && -z ${FORCE:-} ]]; then
	echo "${VERSION}은 이미 운영 중입니다($LIVE). 확인만 합니다. 반대 색에 다시 올리려면 FORCE=1."
	# 운영 색이 꺼져 있으면(점검 중에 멈춘 경우 등) 켜고 준비를 확인한다. 도는 컨테이너는 다시 만들지 않는다(start).
	compose start "ai-$LIVE" "backend-$LIVE" > /dev/null 2>&1 || true
	if ! wait_ready "$LIVE"; then
		echo "운영 중인 ${LIVE}가 준비되지 않았습니다." >&2
		compose logs --tail 50 "backend-$LIVE" >&2 || true
		exit 1
	fi
	# 전환 직후 중단된 배포였다면 옛 색이 아직 돌고 있다. 마저 끈다.
	if [[ -n $(compose ps -q "backend-$TARGET" "ai-$TARGET" 2> /dev/null) ]]; then
		echo "${TARGET}가 아직 돌고 있어 끕니다(중단된 배포의 마무리)."
		stop_color "$TARGET"
	fi
	cleanup_old_layout
	if [[ -z ${SKIP_SMOKE:-} ]] && ! run_smoke; then
		echo "확인(smoke)이 실패했습니다. 되돌리려면 deploy/rollback.sh" >&2
		exit 1
	fi
	SCRIPT_DONE=1
	exit 0
fi
echo "배포 버전 $VERSION → $TARGET (지금 운영: $LIVE ${LIVE_VERSION})"

# 여기까지는 아무것도 바꾸지 않는다.
if ! ensure_images "$VERSION" "$CADDY_TAG"; then
	echo "이 커밋($VERSION)의 이미지가 아직 없습니다. GitHub Actions가 끝났는지 확인하세요. 바꾼 것은 없습니다." >&2
	exit 1
fi

export "$(upper "$TARGET")_VERSION=$VERSION" CADDY_TAG
compose up -d postgres umami
compose up -d --no-deps --force-recreate "ai-$TARGET" "backend-$TARGET"
echo "$TARGET 준비를 기다립니다(최대 ${DEPLOY_READY_TIMEOUT:-120}초)."
if ! wait_ready "$TARGET"; then
	echo "새 버전이 준비되지 않아 배포를 멈춥니다. 운영 중인 ${LIVE}는 그대로입니다." >&2
	compose logs --tail 50 "backend-$TARGET" >&2 || true
	stop_color "$TARGET"
	exit 1
fi

if ! extract_web "$VERSION"; then
	echo "화면 파일을 준비하지 못해 배포를 멈춥니다. 운영 중인 ${LIVE}는 그대로입니다." >&2
	stop_color "$TARGET"
	exit 1
fi
# 전환 중이라고 먼저 적는다. 전환 직후 중단되면 다음 실행(sync_live)이 Caddy가 넘기는 색과 맞춰 확정하거나 버린다.
state_set PENDING "$TARGET:$VERSION"
write_live "$TARGET" "$VERSION"
if ! apply_caddy "$TARGET"; then
	echo "Caddy 전환이 실패했습니다. 운영 중인 ${LIVE}로 되돌립니다." >&2
	if recover_caddy "$LIVE" "$LIVE_VERSION" "$PREV_CADDY_TAG" "$TARGET"; then
		stop_color "$TARGET"
		state_set PENDING ""
	else
		echo "Caddy가 아직 ${TARGET}로 넘기고 있어 ${TARGET}를 끄지 않습니다. 두 색이 함께 돕니다. 확인한 뒤 다시 배포하세요." >&2
	fi
	exit 1
fi
state_set "$(upper "$TARGET")_VERSION" "$VERSION"
state_set PENDING ""
state_set CADDY_TAG "$CADDY_TAG"
state_set LIVE "$TARGET"
echo "전환 완료: 지금 운영 $TARGET($VERSION)"

if [[ $LIVE != none ]]; then
	echo "${LIVE}를 끕니다(진행 중 요청을 끝낸 뒤, 최대 40초)."
	stop_color "$LIVE"
fi
cleanup_old_layout

if [[ -n ${SKIP_SMOKE:-} ]]; then
	echo "smoke를 건너뜁니다(SKIP_SMOKE)."
elif ! run_smoke; then
	echo "배포 뒤 확인(smoke)이 실패했습니다. 되돌리려면 deploy/rollback.sh" >&2
	exit 1
fi
prune_web
# 옛 이미지 정리. 꺼 둔 색의 컨테이너가 쓰는 이미지는 남는다. 로컬 시험에서는 내 컴퓨터의 다른 이미지를 건드리지 않는다.
if [[ -z ${ENV_FILE:-} ]]; then
	docker image prune -af --filter until=168h > /dev/null
	docker builder prune -f --filter until=168h > /dev/null
fi
echo "배포 끝: $TARGET $VERSION"
SCRIPT_DONE=1
