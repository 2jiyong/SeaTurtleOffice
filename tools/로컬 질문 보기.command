#!/usr/bin/env python3
"""(내 컴퓨터에서만) 로컬 DB의 질문과 판정 근거를 보는 페이지: http://127.0.0.1:5175

근거에는 진상이 들어 있다. 127.0.0.1에서만 열고, DB는 읽기만 한다. 운영 서버와는 관계없다.
"""
import json
import subprocess
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

PORT = 5175
HOSTS = {f"127.0.0.1:{PORT}", f"localhost:{PORT}"}
SQL = """
BEGIN READ ONLY;
SET LOCAL TIME ZONE 'Asia/Seoul';
SELECT coalesce(json_agg(t), '[]'::json) FROM (
    SELECT e.id, to_char(e.created_at, 'MM-DD HH24:MI:SS') AS time, g.scenario_slug AS scenario,
           left(g.id::text, 8) AS game, g.hidden_at IS NOT NULL AS hidden, e.text AS question,
           e.answer, e.proposition, e.reason
    FROM game_entries e JOIN games g ON g.id = e.game_id
    WHERE e.kind = 'QUESTION' ORDER BY e.id DESC LIMIT 300
) t;
COMMIT;
"""
COMMAND = ["docker", "exec", "-i", "sea-turtle-office-postgres-1",
           "psql", "-XqAt", "-v", "ON_ERROR_STOP=1", "-U", "seaturtle", "-d", "seaturtle"]

PAGE = """<!doctype html>
<html lang="ko"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="referrer" content="no-referrer"><title>로컬 질문과 근거</title>
<style>
*{box-sizing:border-box}body{margin:0;background:#f5f6f2;color:#192c26;font:16px/1.55 system-ui,sans-serif}
main{max-width:840px;margin:auto;padding:24px 20px 64px}h1{font-size:1.5rem;margin:0 0 12px}
.bar{display:flex;gap:8px;flex-wrap:wrap}select,input{padding:9px;font:inherit}input{flex:1}
#state,.meta,dt{color:#52665d;font-size:.86rem}ul{list-style:none;padding:0}
li{background:#fff;border:1px solid #d4dfd7;border-radius:10px;padding:14px;margin:10px 0}
.q{margin:6px 0;font-weight:600;overflow-wrap:anywhere}.a{border-radius:5px;padding:2px 8px;background:#e8e8e8}
.YES{background:#dcf1e3}.NO{background:#f8dfdc}.PARTIAL{background:#fbefcf}
dl{margin:10px 0 0}dd{margin:0 0 6px;overflow-wrap:anywhere}
</style><main><h1>로컬 질문과 판정 근거</h1>
<div class="bar"><select id="scenario" aria-label="사건"><option value="">모든 사건</option>
<option value="boys-order">열 개의 손목</option><option value="one-week">일주일 연수</option>
<option value="what-the-master-burned">한 장뿐인 설계도</option></select>
<select id="answer" aria-label="판정"><option value="">모든 판정</option><option value="YES">예</option>
<option value="NO">아니오</option><option value="PARTIAL">부분</option><option value="IRRELEVANT">상관없음</option>
<option value="INVALID">반려</option></select><input id="search" type="search" placeholder="검색" aria-label="검색"></div>
<p id="state" role="status">불러오는 중…</p><ul id="list"></ul></main>
<script>
const NAMES = {'boys-order': '열 개의 손목', 'one-week': '일주일 연수', 'what-the-master-burned': '한 장뿐인 설계도'}
const ANSWERS = {YES: '예', NO: '아니오', PARTIAL_SOME: '일부만 맞다', PARTIAL_CONDITION: '조건이 붙으면 예',
  IRRELEVANT_UNRELATED: '사건과 무관', IRRELEVANT_UNDECIDED: '정해지지 않음',
  INVALID_FORM: '반려 · 형식', INVALID_TRUTH: '반려 · 진상 요청', INVALID_RULE: '반려 · 규칙'}
const $ = id => document.getElementById(id)
const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; e.textContent = text; return e }
const kind = a => (a || '').split('_')[0]
let rows = [], last = ''
function draw() {
  const s = $('scenario').value, a = $('answer').value, q = $('search').value.trim().toLowerCase()
  const shown = rows.filter(r => (!s || r.scenario === s) && (!a || kind(r.answer) === a) &&
    (!q || [r.question, r.proposition, r.reason].join(' ').toLowerCase().includes(q)))
  $('list').replaceChildren(...shown.map(r => {
    const li = document.createElement('li'), dl = document.createElement('dl')
    li.append(el('div', 'meta', `${r.time} · ${NAMES[r.scenario] || r.scenario} · 판 ${r.game}${r.hidden ? ' (초기화됨)' : ''}`),
      el('p', 'q', r.question), el('span', 'a ' + kind(r.answer), ANSWERS[r.answer] || r.answer || '미기록'))
    for (const [k, v] of [['명제', r.proposition], ['근거', r.reason]]) dl.append(el('dt', '', k), el('dd', '', v || '—'))
    li.append(dl); return li
  }))
  $('state').textContent = `${shown.length}개 · 최근 300개까지 · 2초마다 새로 고침`
}
async function load() {
  try {
    const res = await fetch('/data'), text = await res.text()
    if (!res.ok) throw new Error(text)
    if (text !== last) { last = text; rows = JSON.parse(text); draw() }
    else if ($('state').dataset.bad) draw()
    delete $('state').dataset.bad
  } catch (e) { $('state').dataset.bad = '1'; $('state').textContent = '불러오지 못했습니다: ' + e.message }
  setTimeout(load, 2000)
}
for (const id of ['scenario', 'answer', 'search']) $(id).addEventListener('input', draw)
load()
</script></html>"""


class Handler(BaseHTTPRequestHandler):
    def do_GET(self):
        # 다른 사이트가 주소를 속여 근거를 읽어 가지 못하게 한다.
        if self.headers.get("Host") not in HOSTS:
            return self.reply(403, "text/plain", "로컬에서만 볼 수 있습니다")
        if self.path == "/":
            return self.reply(200, "text/html", PAGE)
        if self.path != "/data":
            return self.reply(404, "text/plain", "없는 주소입니다")
        try:
            done = subprocess.run(COMMAND, input=SQL, capture_output=True, encoding="utf-8", timeout=10, check=True)
            self.reply(200, "application/json", json.dumps(json.loads(done.stdout), ensure_ascii=False))
        except (subprocess.SubprocessError, OSError, ValueError) as e:
            detail = (getattr(e, "stderr", None) or str(e))
            self.reply(500, "text/plain", f"로컬 DB를 읽지 못했습니다: {str(detail)[:200]}")

    def reply(self, status, kind, body):
        data = body.encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", f"{kind}; charset=utf-8")
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(data)

    def log_message(self, *args):
        pass


if __name__ == "__main__":
    server = ThreadingHTTPServer(("127.0.0.1", PORT), Handler)
    print(f"http://127.0.0.1:{PORT}  (끄려면 Ctrl+C)", flush=True)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
