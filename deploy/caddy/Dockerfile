# 배포용 Caddy 이미지: 요청 제한 플러그인을 넣은 Caddy 바이너리만 담는다. CI(GitHub Actions)가 빌드한다.
# Caddyfile·점검 안내·화면 파일은 서버 폴더를 연결한다(compose.prod.yaml). 그래서 이 이미지는 Caddy나 플러그인 버전을 올릴 때만 바뀌고,
# 태그는 이 파일의 해시다(deploy/lib.sh caddy_tag). 이 파일이 바뀌면 배포 때 Caddy 컨테이너를 새로 만들어 잠깐 끊긴다.

# 버전을 고정한다. 요청 제한 플러그인은 1.0 전이라 설정 문법이 바뀔 수 있다. 올릴 때는 로컬 시험(DEVELOPMENT.md)부터.
FROM caddy:2.11.9-builder AS caddy
RUN xcaddy build --with github.com/mholt/caddy-ratelimit@5625512f24f6f59d6f64fb3aafe5eecff0b286db

FROM caddy:2.11.9
COPY --from=caddy /usr/bin/caddy /usr/bin/caddy
