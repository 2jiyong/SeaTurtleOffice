#!/usr/bin/env python3
import json
import os
import subprocess
import tempfile
from html import escape
from pathlib import Path


ROOT = Path(__file__).resolve().parents[1]
SQL = """
BEGIN READ ONLY;
SET LOCAL TIME ZONE 'Asia/Seoul';
SELECT json_build_object(
    'as_of', to_char(now(), 'YYYY-MM-DD HH24:MI:SS'),
    'questions', coalesce(json_agg(json_build_array(
        to_char(e.created_at, 'HH24:MI:SS'), g.scenario_slug, e.text, e.answer,
        e.proposition, e.reason
    ) ORDER BY e.created_at DESC, e.id DESC), '[]'::json)
)
FROM game_entries e JOIN games g ON g.id = e.game_id
WHERE e.kind = 'QUESTION'
  AND e.created_at >= current_date AND e.created_at < current_date + 1;
COMMIT;
"""
ANSWERS = {
    "YES": "예", "NO": "아니오",
    "PARTIAL_SOME": "일부 맞음", "PARTIAL_CONDITION": "조건부로 맞음",
    "IRRELEVANT_UNRELATED": "사건과 무관", "IRRELEVANT_UNDECIDED": "정해지지 않음",
    "INVALID_FORM": "반려 · 질문 형식", "INVALID_TRUTH": "반려 · 진상 요청",
    "INVALID_RULE": "반려 · 규칙 위반",
}


def fetch():
    command = [
        "ssh", "-o", "BatchMode=yes", "-o", "StrictHostKeyChecking=yes",
        "-o", "ConnectTimeout=10", "-i", str(Path.home() / ".ssh/seaturtle-office.pem"),
        "ubuntu@www.seaturtleoffice.site",
        "cd /opt/seaturtle && docker compose -f compose.prod.yaml exec -T postgres "
        "psql -XqAt -v ON_ERROR_STOP=1 -U seaturtle -d seaturtle",
    ]
    result = subprocess.run(command, input=SQL, stdout=subprocess.PIPE,
                            encoding="utf-8", timeout=60, check=True)
    return json.loads(result.stdout)


def render(report):
    titles = {}
    for path in (ROOT / "scenarios").glob("*.md"):
        for line in path.read_text(encoding="utf-8").splitlines()[:10]:
            if line.startswith("title: "):
                titles[path.stem] = line[7:].strip()
                break
    rows = []
    for time, slug, question, answer, proposition, reason in report["questions"]:
        title = escape(titles.get(slug, slug))
        verdict = escape(ANSWERS.get(answer, answer or "미기록"))
        rows.append(f"<li><div><time>{escape(time)}</time> · {title}</div>"
                    f"<p>{escape(question)}</p><span>{verdict}</span>"
                    f"<dl><dt>AI가 해석한 질문 의도</dt><dd>{escape(proposition or '미기록')}</dd>"
                    f"<dt>판정 근거</dt><dd>{escape(reason or '미기록')}</dd></dl></li>")
    date, clock = report["as_of"].split()
    return f"""<!doctype html>
<html lang="ko"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="referrer" content="no-referrer"><title>{date} · 오늘의 게임 질문</title>
<style>
*{{box-sizing:border-box}}body{{margin:0;background:#f5f6f2;color:#192c26;font:16px/1.55 system-ui,sans-serif}}
main{{max-width:840px;margin:auto;padding:32px 20px 64px}}h1{{font-size:2rem;margin:4px 0}}
header p,li div,#count{{color:#52665d}}header p{{margin:0 0 24px}}
input{{width:100%;background:white;border:1px solid #899b92;border-radius:8px;padding:12px;font:inherit}}
ul{{list-style:none;padding:0}}li{{background:white;border:1px solid #d4dfd7;border-radius:10px;padding:16px;margin:10px 0}}
li div,li span{{font-size:.86rem}}li p{{white-space:pre-wrap;overflow-wrap:anywhere;margin:8px 0;font-weight:600}}
li span{{display:inline-block;color:#245642;background:#e6f3ea;border-radius:5px;padding:2px 8px}}
dl{{margin:12px 0 0}}dt{{font-size:.86rem;color:#52665d}}dd{{margin:2px 0 8px;white-space:pre-wrap;overflow-wrap:anywhere}}
</style><main><header><h1>오늘의 게임 질문</h1><p>{date} · 한국 시간 {clock} 조회</p></header>
<label for="search">질문 · 사건명 · 판정 · 의도 · 근거 검색</label>
<input type="search" id="search" autocomplete="off">
<p id="count" role="status">전체 {len(rows):,}건 · 최신순</p>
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
    report = fetch()
    directory = ROOT / ".local-reports"
    directory.mkdir(mode=0o700, exist_ok=True)
    output = directory / "오늘의 질문.html"
    with tempfile.NamedTemporaryFile(mode="w", encoding="utf-8", dir=directory, delete=False) as temp:
        temp.write(render(report))
    os.replace(temp.name, output)
    print(f"{report['as_of']} KST · {len(report['questions'])}건")
    subprocess.run(["open", str(output)], check=True)
