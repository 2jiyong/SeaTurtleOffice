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


class TitlesTest(unittest.TestCase):
    def test_reads_reserve_and_drafts_but_public_title_wins(self):
        import tempfile
        with tempfile.TemporaryDirectory() as root:
            base = Path(root) / "scenarios"
            for folder, slug, title in [("", "a", "공개 제목"), ("reserve", "a", "예비 제목"),
                                        ("reserve", "b", "예비로 옮긴 사건"), ("drafts", "c", "초안 사건")]:
                (base / folder).mkdir(parents=True, exist_ok=True)
                (base / folder / f"{slug}.md").write_text(f"---\ntitle: {title}\n---\n", encoding="utf-8")
            names = view.titles(Path(root))
        self.assertEqual(names, {"a": "공개 제목", "b": "예비로 옮긴 사건", "c": "초안 사건"})


if __name__ == "__main__":
    unittest.main()
