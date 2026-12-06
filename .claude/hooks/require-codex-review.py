#!/usr/bin/env python3
"""main에 기능 브랜치를 합치기 전에 Codex 검토를 거쳤는지 확인하는 PreToolUse 훅.

막는 명령:
- main 브랜치에서 `git merge <브랜치>` (--abort, --continue, --quit 제외)
- `gh pr merge [번호]`

합칠 브랜치 끝 커밋의 검토 기록(.git/codex-reviews/<커밋>.md)이 있으면 통과한다.
기록은 tools/codex-review.sh가 남긴다.
명령에 SKIP_REVIEW=1이 있으면 통과한다. 사용자가 생략하라고 했을 때만 쓴다.
"""
import json
import os
import re
import shlex
import subprocess
import sys


def git(*args):
    r = subprocess.run(["git", *args], capture_output=True, text=True)
    return r.stdout.strip() if r.returncode == 0 else None


def deny(reason):
    print(json.dumps({
        "hookSpecificOutput": {
            "hookEventName": "PreToolUse",
            "permissionDecision": "deny",
            "permissionDecisionReason": reason,
        }
    }, ensure_ascii=False))
    sys.exit(0)


def segments(command):
    """&&, ||, ;, | 로 나뉜 명령 조각마다 낱말 목록."""
    for part in re.split(r"&&|\|\||;|\|", command):
        try:
            yield shlex.split(part)
        except ValueError:
            yield part.split()


def merge_target(words):
    """git merge 조각이면 합칠 커밋(없으면 ''), 아니면 None."""
    if len(words) < 2 or words[0] != "git" or words[1] != "merge":
        return None
    rest = words[2:]
    if any(w in ("--abort", "--continue", "--quit") for w in rest):
        return None
    skip_next = False
    for w in rest:
        if skip_next:
            skip_next = False
            continue
        if w in ("-m", "-F", "-s", "-X", "--strategy", "--strategy-option", "--file"):
            skip_next = True
            continue
        if w.startswith("-"):
            continue
        sha = git("rev-parse", "--verify", "--quiet", w + "^{commit}")
        if sha:
            return sha
    return ""


def pr_head(words):
    """gh pr merge 조각이면 PR 끝 커밋(못 찾으면 ''), 아니면 None."""
    if len(words) < 3 or words[:3] != ["gh", "pr", "merge"]:
        return None
    args = [w for w in words[3:] if not w.startswith("-")]
    cmd = ["gh", "pr", "view", *args[:1], "--json", "headRefOid", "-q", ".headRefOid"]
    r = subprocess.run(cmd, capture_output=True, text=True)
    return r.stdout.strip() if r.returncode == 0 else ""


def main():
    data = json.load(sys.stdin)
    command = (data.get("tool_input") or {}).get("command") or ""
    if "SKIP_REVIEW=1" in command:
        return
    os.chdir(data.get("cwd") or os.environ.get("CLAUDE_PROJECT_DIR") or ".")
    on_main = git("branch", "--show-current") == "main"
    common = git("rev-parse", "--git-common-dir")
    if common is None:
        return
    for words in segments(command):
        words = [w for w in words if not re.fullmatch(r"[A-Z_]+=.*", w)]
        sha = merge_target(words) if on_main else None
        if sha is None:
            sha = pr_head(words)
        if sha is None:
            continue
        if sha and os.path.exists(os.path.join(common, "codex-reviews", sha + ".md")):
            continue
        short = sha[:7] if sha else "(알 수 없음)"
        deny(
            f"main에 합치기 전에 Codex 검토가 필요합니다. 합칠 커밋 {short}의 검토 기록이 없습니다.\n"
            "기능 브랜치에서 `tools/codex-review.sh`를 실행해 검토하고, 지적을 반영한 뒤 다시 합치세요"
            "(반영 커밋을 더하면 끝 커밋이 바뀌어 다시 검토해야 합니다).\n"
            "사용자가 검토를 생략하라고 직접 말한 경우에만 명령 앞에 `SKIP_REVIEW=1`을 붙입니다."
        )


if __name__ == "__main__":
    main()
