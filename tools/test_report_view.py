"""신고 보기 도구의 HTML 만들기 시험: python3 -I tools/test_report_view.py"""
import importlib.machinery
import importlib.util
import unittest
from pathlib import Path

PATH = Path(__file__).with_name("신고 보기.command")
loader = importlib.machinery.SourceFileLoader("report_view", str(PATH))
spec = importlib.util.spec_from_loader("report_view", loader)
view = importlib.util.module_from_spec(spec)
loader.exec_module(view)

ROW = ["12-11 01:27", "one-week", "8713b16f", False, "질문 <i>", "NO", "명제 &", "근거 <b>", "<script>alert(1)</script>"]


class RenderTest(unittest.TestCase):
    def render(self, *rows):
        return view.render({"as_of": "2026-12-11 01:30:00", "reports": list(rows)})

    def test_escapes_question_reason_and_memo(self):
        page = self.render(ROW)
        self.assertNotIn("<script>alert(1)</script>", page)
        self.assertIn("&lt;script&gt;alert(1)&lt;/script&gt;", page)
        self.assertIn("질문 &lt;i&gt;", page)
        self.assertIn("근거 &lt;b&gt;", page)
        self.assertIn("명제 &amp;", page)

    def test_blank_memo_shows_no_memo(self):
        page = self.render(ROW[:8] + [None])
        self.assertIn("메모 없음", page)

    def test_hidden_game_is_marked(self):
        self.assertIn("초기화된 판", self.render(ROW[:3] + [True] + ROW[4:]))
        self.assertNotIn("초기화된 판", self.render(ROW))

    def test_counts_reports(self):
        self.assertIn("전체 2건", self.render(ROW, ROW))

    def test_answer_is_shown_in_words(self):
        self.assertIn("아니오", self.render(ROW))


if __name__ == "__main__":
    unittest.main()
