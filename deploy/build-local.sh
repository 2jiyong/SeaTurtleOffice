#!/bin/bash
# 로컬에서 네 이미지를 GHCR 이름과 태그 그대로 빌드한다(로컬 시험용. 운영 이미지는 CI가 만든다).
# 사용법: deploy/build-local.sh [태그]   태그를 비우면 지금 커밋(deploy/lib.sh app_version)
# web의 방문 통계 값은 ENV_FILE(기본 deploy/local.env)의 VITE_UMAMI_SRC, VITE_UMAMI_WEBSITE_ID를 쓴다.
set -euo pipefail
cd "$(dirname "$0")/.."
source deploy/lib.sh
tag=${1:-$(app_version)}
env_file=${ENV_FILE:-deploy/local.env}
env_value() { [[ -f $env_file ]] && grep -E "^$1=" "$env_file" | tail -1 | cut -d= -f2- || true; }

docker build -t "$IMAGE_PREFIX-backend:$tag" backend
docker build -t "$IMAGE_PREFIX-ai:$tag" ai
docker build -t "$IMAGE_PREFIX-web:$tag" \
	--build-arg VITE_UMAMI_SRC="$(env_value VITE_UMAMI_SRC)" \
	--build-arg VITE_UMAMI_WEBSITE_ID="$(env_value VITE_UMAMI_WEBSITE_ID)" frontend
docker build -t "$IMAGE_PREFIX-caddy:$(caddy_tag)" -f deploy/caddy/Dockerfile .
echo "빌드 끝: 앱 $tag, caddy $(caddy_tag)"
