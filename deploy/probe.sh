#!/bin/bash
# 배포하는 동안 사이트를 계속 두드려 끊김을 잰다.
# 사용법: deploy/probe.sh <사이트 주소> [--insecure] [--seconds N] [--interval S] [--judge] [--log 파일]
#   예) deploy/probe.sh https://www.localhost --insecure --seconds 240 --judge --log .local-reports/deploy/before.log
#   --seconds: 잴 시간(기본 120). Ctrl-C로 일찍 끝내도 요약을 낸다.
#   --interval: /api/info와 첫 화면을 두드리는 간격(초, 기본 1). Caddy가 /api/*를 IP당 분당 120회로 막으므로 0.5보다 짧게 줄 수 없다.
#              --judge와 함께 쓰면 판정 반복도 같은 한도를 나눠 쓰므로 기본값을 그대로 두는 편이 낫다.
#   --judge: 따로 "판 시작 → 질문 → 판 지우기"를 반복한다. 판정이 배포 도중에 걸리게 하려는 것이다.
#            운영에서는 쓰지 않는다(진짜 OpenAI 비용이 든다). 로컬은 FAKE_JUDGE_DELAY_MS로 판정을 늦춘다.
#   --log: 요청마다 "시각 종류 코드 걸린시간" 한 줄을 남긴다.
# 실패: 2xx가 아니거나 연결이 안 된 요청(판정의 409·429도 실패로 센다).
set -uo pipefail
SITE=${1:?사이트 주소}
shift
CURL=(curl -s --max-time 40)
seconds=120 interval=1 judge="" log=""
while [[ $# -gt 0 ]]; do
	case $1 in
		--insecure) CURL+=(-k) ;;
		--seconds) seconds=$2; shift ;;
		--interval) interval=$2; shift ;;
		--judge) judge=1 ;;
		--log) log=$2; shift ;;
		*) echo "알 수 없는 옵션: $1" >&2; exit 2 ;;
	esac
	shift
done
if awk -v i="$interval" 'BEGIN { exit !(i < 0.5) }'; then
	echo "--interval은 0.5초 이상이어야 합니다(Caddy /api/* 한도 분당 120회)." >&2
	exit 2
fi

work=$(mktemp -d)
records=$work/records
touch "$records"
jar=$work/cookies
now() { perl -MTime::HiRes=time -e 'printf "%.3f\n", time'; }

# 결과 한 줄을 남긴다: 시각 종류 코드 걸린시간
hit() { # 종류 메서드 경로 [본문]
	local kind=$1 method=$2 path=$3 body=${4:-} started out rc=0
	started=$(now)
	if [[ -n $body ]]; then
		out=$("${CURL[@]}" -b "$jar" -c "$jar" -X "$method" -H 'Content-Type: application/json' \
			--data "$body" -o "$work/body.$kind" -w '%{http_code} %{time_total}' "$SITE$path") || rc=$?
	else
		out=$("${CURL[@]}" -b "$jar" -c "$jar" -X "$method" -o "$work/body.$kind" -w '%{http_code} %{time_total}' "$SITE$path") || rc=$?
	fi
	[[ -n $out ]] || out="000 0"
	# 헤더(200)를 받은 뒤 본문이 끊겨도 curl은 코드 200을 남긴다. 전송이 끝나지 않은 요청은 실패(000)로 센다.
	[[ $rc == 0 ]] || out="000 ${out#* }"
	echo "$started $kind $out" >> "$records"
	[[ $out == 2* ]]
}

judge_loop() {
	local slug id
	jar=$work/judge-cookies # 따로 도는 반복이라 쿠키 파일을 나눈다
	slug=$("${CURL[@]}" "$SITE/api/scenarios" | grep -o '"slug":"[^"]*"' | head -1 | cut -d'"' -f4)
	[[ -n $slug ]] || { echo "시나리오 목록을 받지 못했습니다" >&2; echo "0 judge_start 000 0" >> "$records"; return; }
	while [[ ! -e $work/stop ]]; do
		# 실패하면 4초 쉰다. 쉬지 않고 다시 보내면 /api/* 한도를 탐침이 다 써 버린다.
		hit judge_start POST /api/games "{\"scenario\":\"$slug\"}" || { sleep 4; continue; }
		id=$(grep -o '"id":"[^"]*"' "$work/body.judge_start" | head -1 | cut -d'"' -f4)
		hit judge POST "/api/games/$id/questions" '{"text":"탐침 질문입니까?"}' || sleep 4
		hit judge_end DELETE "/api/games/$id"
		# 판정이 바로 끝나는 환경(지연 없는 가짜 판정기)에서도 한도를 넘지 않게 한 바퀴마다 쉰다.
		sleep 2
	done
}

summary() {
	[[ -n $log ]] && cp "$records" "$log"
	sort -n "$records" | awk '
		{ t = $1; kind = $2; code = $3; secs = $4; ok = (code ~ /^2/) }
		kind == "info" || kind == "page" {
			total++
			if (!ok) { fail++; codes[code]++; if (!(kind in down)) down[kind] = t }
			else if (kind in down) { gap = t - down[kind]; if (gap > longest) longest = gap; delete down[kind] }
			times[++n] = secs
		}
		kind == "judge" { jt++; if (!ok) { jf++; jcodes[code]++ } ; if (secs > jmax) jmax = secs }
		kind ~ /^judge/ { judging = 1 }
		kind == "judge_start" || kind == "judge_end" { if (!ok) sf++ }
		END {
			for (k in down) { gap = t - down[k]; if (gap > longest) longest = gap }
			split("", sorted); m = n
			for (i = 1; i <= n; i++) sorted[i] = times[i]
			for (i = 2; i <= m; i++) { v = sorted[i]; j = i - 1; while (j > 0 && sorted[j] > v) { sorted[j+1] = sorted[j]; j-- } sorted[j+1] = v }
			p50 = m ? sorted[int((m - 1) * 0.5) + 1] : 0
			p95 = m ? sorted[int((m - 1) * 0.95) + 1] : 0
			printf "요청 %d, 실패 %d", total, fail
			if (fail) { printf "("; sep = ""; for (c in codes) { printf "%s%s: %d", sep, (c == "000" ? "연결 실패" : c), codes[c]; sep = ", " } printf ")" }
			printf ", 가장 긴 끊김 %.1f초\n", longest
			printf "응답 p50 %.3f초 / p95 %.3f초 / 최대 %.3f초\n", p50, p95, (m ? sorted[m] : 0)
			if (judging) {
				if (jt - jf == 0) printf "측정 실패: 끝난 판정이 하나도 없다. "
				printf "판정 %d건 중 실패 %d", jt, jf
				if (jf) { printf "("; sep = ""; for (c in jcodes) { printf "%s%s: %d", sep, (c == "000" ? "연결 실패" : c), jcodes[c]; sep = ", " } printf ")" }
				printf ", 가장 오래 걸린 판정 %.1f초, 판 시작·지우기 실패 %d\n", jmax, sf
			}
		}'
}

judge_pid=""
finish() {
	# 진행 중인 판정의 결과까지 기록하도록, 멈춤 표시를 두고 지금 바퀴가 끝나기를 기다린다(최대 45초).
	if [[ -n $judge_pid ]]; then
		touch "$work/stop"
		for _ in $(seq 1 45); do kill -0 "$judge_pid" 2> /dev/null || break; sleep 1; done
		kill "$judge_pid" 2> /dev/null
		wait "$judge_pid" 2> /dev/null
	fi
	summary
	local failed=0
	if [[ -n $judge ]] && ! awk '$2 == "judge" && $3 ~ /^2/ { found = 1 } END { exit !found }' "$records"; then failed=1; fi
	rm -rf "$work"
	exit $failed
}
trap finish INT TERM

[[ -n $judge ]] && { judge_loop & judge_pid=$!; }
end=$(awk -v s="$(now)" -v d="$seconds" 'BEGIN { printf "%.3f", s + d }')
while awk -v n="$(now)" -v e="$end" 'BEGIN { exit !(n < e) }'; do
	hit info GET /api/info
	hit page GET /
	sleep "$interval"
done
finish
