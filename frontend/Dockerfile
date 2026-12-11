# 화면 파일 이미지(-web). CI(GitHub Actions)가 빌드한다.
# 서버는 이 이미지에서 /web을 꺼내 Caddy가 읽는 폴더(.deploy/web)에 놓는다(deploy/lib.sh extract_web).
FROM node:22-alpine AS build
WORKDIR /src
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY . ./
# 방문 통계. 비어 있으면 프론트가 통계 스크립트를 넣지 않는다.
ARG VITE_UMAMI_SRC=""
ARG VITE_UMAMI_WEBSITE_ID=""
ENV VITE_UMAMI_SRC=$VITE_UMAMI_SRC VITE_UMAMI_WEBSITE_ID=$VITE_UMAMI_WEBSITE_ID
RUN npm run build

# 파일만 담는다. busybox는 docker create로 꺼낼 때 필요한 최소한의 기반이다.
FROM busybox:1.37
COPY --from=build /src/dist /web
