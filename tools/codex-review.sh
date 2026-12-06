#!/bin/sh
# 지금 브랜치를 main과 비교해 Codex로 검토하고, 끝 커밋 이름으로 기록을 남긴다.
# main에 합칠 때 훅(.claude/hooks/require-codex-review.py)이 이 기록을 확인한다.
# 기록: .git/codex-reviews/<커밋>.md (저장소에는 올라가지 않는다)
set -eu

branch=$(git branch --show-current)
if [ "$branch" = "main" ] || [ -z "$branch" ]; then
	echo "기능 브랜치에서 실행하세요(지금: ${branch:-분리된 HEAD})." >&2
	exit 1
fi
if [ -n "$(git status --porcelain --untracked-files=no)" ]; then
	echo "커밋하지 않은 변경이 있습니다. 커밋한 뒤 검토하세요." >&2
	exit 1
fi

sha=$(git rev-parse HEAD)
dir="$(git rev-parse --git-common-dir)/codex-reviews"
mkdir -p "$dir"
out="$dir/$sha.md"
tmp="$out.tmp"

echo "Codex 검토: $branch ($(git rev-parse --short HEAD)) ← main" >&2
# --base와 검토 지시문(PROMPT)은 함께 쓸 수 없다(codex-cli 0.167).
codex review --base main --title "$branch" >"$tmp" 2>&1 || {
	echo "Codex 검토가 실패했습니다. 기록을 남기지 않습니다:" >&2
	tail -20 "$tmp" >&2
	rm -f "$tmp"
	exit 1
}
mv "$tmp" "$out"
cat "$out"
echo >&2
echo "기록: $out" >&2
