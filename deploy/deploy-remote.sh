#!/bin/bash
# 내 컴퓨터에서 운영 배포·되돌리기를 명령 한 번으로 한다.
# 사용법: deploy/deploy-remote.sh [deploy|rollback|status]   (기본 deploy)
#   deploy   origin/main을 블루-그린으로 올린다. GitHub Actions가 그 커밋의 이미지를 다 만든 뒤에 실행한다.
#   rollback 직전 버전(꺼 둔 색)으로 되돌린다.
#   status   지금 운영 중인 색·버전과 컨테이너 상태, 마지막 배포 기록 끝부분
# 서버에서는 배포를 nohup으로 떼어 돌리고 로그를 따라 읽는다. SSH가 끊겨도 서버 쪽 배포는 끝까지 간다.
# KEY, HOST 환경 변수로 접속 값을 바꿀 수 있다. DRY_RUN=1이면 서버에 보낼 명령만 보여 준다.
set -euo pipefail
cd "$(dirname "$0")/.."
KEY=${KEY:-$HOME/.ssh/seaturtle-office.pem}
HOST=${HOST:-ubuntu@www.seaturtleoffice.site}
REMOTE_DIR=/opt/seaturtle
action=${1:-deploy}

# 서버에서 스크립트를 떼어 돌리고, 끝날 때까지 로그를 보여 준 뒤 그 종료 코드로 끝난다.
detached() { # 서버 스크립트
	cat <<-REMOTE
	set -eu
	cd $REMOTE_DIR
	mkdir -p .deploy/logs
	# 진행 중인 배포가 있으면 여기서 멈춘다(그 배포가 쓰는 파일을 git pull이 바꾸지 않게). 잠금은 pid를 가리키는 링크다.
	p=\$(readlink .deploy/lock 2> /dev/null || true)
	if [ -n "\$p" ] && kill -0 "\$p" 2> /dev/null; then echo "배포가 이미 진행 중입니다(pid \$p)." >&2; exit 1; fi
	# 실행마다 다른 이름(같은 초에 두 번 실행해도 서로의 기록·종료 코드를 덮지 않게)
	log=\$(mktemp .deploy/logs/\$(date +%Y%m%d-%H%M%S)-$action-XXXXXX)
	nohup bash -c '$1; echo "EXIT=\$?"' > "\$log" 2>&1 < /dev/null &
	pid=\$!
	echo "서버 기록: $REMOTE_DIR/\$log"
	tail -n +1 -f --pid=\$pid "\$log"
	code=\$(sed -n 's/^EXIT=//p' "\$log" | tail -1)
	exit \${code:-1}
	REMOTE
}

case $action in
	deploy)
		git fetch -q origin main
		sha=$(git rev-parse --short=12 origin/main)
		echo "배포할 커밋: $(git log -1 --format='%h %s' origin/main)"
		if command -v gh > /dev/null; then
			ci=$(gh run list --branch main --commit "$(git rev-parse origin/main)" --limit 1 \
				--json status,conclusion --jq 'if length == 0 then "" else .[0] | "\(.status) \(.conclusion)" end' 2> /dev/null || true)
			echo "CI(GitHub Actions): ${ci:-기록 없음}"
		fi
		# 서버에서 먼저 pull하고 그 새 deploy.sh를 실행한다(옛 스크립트가 새 compose 파일을 다루지 않게).
		# 여기서 확인한 커밋과 다르면(그새 main이 바뀜) 배포하지 않는다.
		remote=$(detached "git pull -q --ff-only && NO_GIT_PULL=1 EXPECT_VERSION=$sha deploy/deploy.sh")
		;;
	rollback) remote=$(detached deploy/rollback.sh) ;;
	status)
		remote="cd $REMOTE_DIR && cat .deploy/state.env && docker compose -f compose.prod.yaml --env-file .env --env-file .deploy/state.env ps -a --format '{{.Service}}  {{.Status}}' && echo '--- 마지막 기록' && tail -5 \$(ls -t .deploy/logs/* | head -1)"
		;;
	*) echo "사용법: $0 [deploy|rollback|status]" >&2; exit 2 ;;
esac

if [[ -n ${DRY_RUN:-} ]]; then
	echo "--- 서버($HOST)에 보낼 명령"
	echo "$remote"
	exit 0
fi
code=0
ssh -i "$KEY" -o BatchMode=yes -o ServerAliveInterval=30 "$HOST" "$remote" || code=$?
if [[ $code == 255 ]]; then
	echo "SSH 연결이 끊겼습니다. 서버 쪽 작업은 계속됩니다. deploy/deploy-remote.sh status로 확인하세요." >&2
fi
exit $code
