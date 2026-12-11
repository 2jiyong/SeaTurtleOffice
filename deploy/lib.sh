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
