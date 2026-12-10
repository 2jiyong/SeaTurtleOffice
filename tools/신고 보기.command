#!/usr/bin/env python3
"""플레이어가 신고한 질문의 답을 모아 보는 페이지(.local-reports/신고된 질문.html)를 만들어 연다.

운영 서버 DB를 ssh로 읽기 전용 조회한다. `--local`을 주면 내 컴퓨터의 docker DB를 읽는다(만들고 시험할 때).
근거에는 진상이 들어 있으므로 파일은 .local-reports(깃에 올리지 않는 곳)에만 둔다.
"""
import json
import os
import subprocess
import sys
import tempfile
from html import escape
from pathlib import Path


ROOT = Path(__file__).resolve().parents[1]
SQL = """
BEGIN READ ONLY;
SET LOCAL TIME ZONE 'Asia/Seoul';
SELECT json_build_object(
    'as_of', to_char(now(), 'YYYY-MM-DD HH24:MI:SS'),
    'reports', coalesce(json_agg(json_build_array(
        to_char(e.reported_at, 'YYYY-MM-DD HH24:MI'), g.scenario_slug, left(g.id::text, 8),
        g.hidden_at IS NOT NULL, e.text, e.answer, e.proposition, e.reason, e.report_memo
    ) ORDER BY e.reported_at DESC, e.id DESC), '[]'::json)
)
FROM game_entries e JOIN games g ON g.id = e.game_id
WHERE e.kind = 'QUESTION' AND e.reported_at IS NOT NULL;
COMMIT;
"""
REMOTE = [
    "ssh", "-o", "BatchMode=yes", "-o", "StrictHostKeyChecking=yes",
    "-o", "ConnectTimeout=10", "-i", str(Path.home() / ".ssh/seaturtle-office.pem"),
    "ubuntu@www.seaturtleoffice.site",
    "cd /opt/seaturtle && docker compose -f compose.prod.yaml exec -T postgres "
    "psql -XqAt -v ON_ERROR_STOP=1 -U seaturtle -d seaturtle",
]
LOCAL = ["docker", "exec", "-i", "sea-turtle-office-postgres-1",
         "psql", "-XqAt", "-v", "ON_ERROR_STOP=1", "-U", "seaturtle", "-d", "seaturtle"]
ANSWERS = {
    "YES": "예", "NO": "아니오",
    "PARTIAL_SOME": "일부 맞음", "PARTIAL_CONDITION": "조건부로 맞음",
    "IRRELEVANT_UNRELATED": "사건과 무관", "IRRELEVANT_UNDECIDED": "정해지지 않음",
    "INVALID_FORM": "반려 · 질문 형식", "INVALID_TRUTH": "반려 · 진상 요청",
    "INVALID_RULE": "반려 · 규칙 위반",
}


def fetch(local):
    result = subprocess.run(LOCAL if local else REMOTE, input=SQL, stdout=subprocess.PIPE,
                            encoding="utf-8", timeout=60, check=True)
    return json.loads(result.stdout)


def titles(root=ROOT):
    """사건 제목. 신고 뒤 예비·초안으로 옮긴 사건도 읽고, 같은 이름이면 공개 사건의 제목을 쓴다."""
    found = {}
    for folder in ("", "reserve", "drafts"):
        for path in sorted((root / "scenarios" / folder).glob("*.md")):
            for line in path.read_text(encoding="utf-8").splitlines()[:10]:
                if line.startswith("title: "):
                    found.setdefault(path.stem, line[7:].strip())
                    break
    return found


def render(report, names=None):
    names = names or {}
    rows = []
    for when, slug, game, hidden, question, answer, proposition, reason, memo in report["reports"]:
        title = escape(names.get(slug, slug))
        verdict = escape(ANSWERS.get(answer, answer or "미기록"))
        mark = " · <em>초기화된 판</em>" if hidden else ""
        note = escape(memo) if memo else '<span class="none">메모 없음</span>'
        rows.append(f"<li><div><time>{escape(when)}</time> · {title} · 판 {escape(game)}{mark}</div>"
                    f'<blockquote class="memo">{note}</blockquote>'
                    f"<p>{escape(question)}</p><span>{verdict}</span>"
                    f"<dl><dt>AI가 해석한 질문 의도</dt><dd>{escape(proposition or '미기록')}</dd>"
                    f"<dt>판정 근거</dt><dd>{escape(reason or '미기록')}</dd></dl></li>")
    date, clock = report["as_of"].split()
    return f"""<!doctype html>
<html lang="ko"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="referrer" content="no-referrer"><title>신고된 질문</title>
<style>
*{{box-sizing:border-box}}body{{margin:0;background:#f5f6f2;color:#192c26;font:16px/1.55 system-ui,sans-serif}}
main{{max-width:840px;margin:auto;padding:32px 20px 64px}}h1{{font-size:2rem;margin:4px 0}}
header p,li div,#count{{color:#52665d}}header p{{margin:0 0 24px}}
input{{width:100%;background:white;border:1px solid #899b92;border-radius:8px;padding:12px;font:inherit}}
ul{{list-style:none;padding:0}}li{{background:white;border:1px solid #d4dfd7;border-radius:10px;padding:16px;margin:10px 0}}
li div,li span{{font-size:.86rem}}li p{{white-space:pre-wrap;overflow-wrap:anywhere;margin:8px 0;font-weight:600}}
li span{{display:inline-block;color:#245642;background:#e6f3ea;border-radius:5px;padding:2px 8px}}
li em{{color:#9a3b2e;font-style:normal}}
.memo{{margin:10px 0;padding:8px 12px;border-left:4px solid #c9892c;background:#fbf3e4;white-space:pre-wrap;overflow-wrap:anywhere}}
.memo .none{{color:#8a8a7a;background:none;padding:0}}
dl{{margin:12px 0 0}}dt{{font-size:.86rem;color:#52665d}}dd{{margin:2px 0 8px;white-space:pre-wrap;overflow-wrap:anywhere}}
</style><main><header><h1>신고된 질문</h1><p>{escape(date)} · 한국 시간 {escape(clock)} 조회 · 신고 최신순</p></header>
<label for="search">질문 · 사건명 · 판정 · 메모 · 근거 검색</label>
<input type="search" id="search" autocomplete="off">
<p id="count" role="status">전체 {len(rows):,}건</p>
<ul>{''.join(rows)}</ul></main>
<script>
const search = document.querySelector('#search'), count = document.querySelector('#count');
const rows = Array.from(document.querySelectorAll('li'));
const total = count.textContent;
search.addEventListener('input', () => {{
  const query = search.value.trim().toLocaleLowerCase();
  let matches = 0;
  for (const row of rows) {{
    row.hidden = !row.textContent.toLocaleLowerCase().includes(query);
    if (!row.hidden) matches++;
  }}
  count.textContent = query ? '검색 결과 ' + matches.toLocaleString() + '건' : total;
}});
</script></html>"""


if __name__ == "__main__":
    local = "--local" in sys.argv[1:]
    report = fetch(local)
    directory = ROOT / ".local-reports"
    directory.mkdir(mode=0o700, exist_ok=True)
    output = directory / ("신고된 질문(로컬).html" if local else "신고된 질문.html")
    with tempfile.NamedTemporaryFile(mode="w", encoding="utf-8", dir=directory, delete=False) as temp:
        temp.write(render(report, titles()))
    os.replace(temp.name, output)
    print(f"{report['as_of']} KST · 신고 {len(report['reports'])}건{' (로컬)' if local else ''}")
    subprocess.run(["open", str(output)], check=True)
