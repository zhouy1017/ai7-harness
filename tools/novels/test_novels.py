"""只拿开发集测试计分器。留出集只做完整性校验。"""
import json
import tempfile
import unittest
from pathlib import Path

from edition import BASE, FIXTURES, ROOT, load_books, sha, verify_files
from check import check_version, read_version, replace
from score import evaluate, record_view, unique


class Novels(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.book = "pg23818"
        cls.info = load_books()[cls.book]
        cls.original = (BASE / f"{cls.book}.txt").read_text(encoding="utf8").splitlines()
        cls.text, cls.key = read_version(cls.book, "v1")
        cls.lines = cls.text.decode().splitlines()
        cls.rows = [json.loads(s) for s in cls.key.splitlines()]

    def data(self, *findings):
        return dict(book=self.book, variant="v1", sha256=sha(self.text), findings=list(findings))

    @staticmethod
    def fix(row, **changes):
        a, b = row["variant_range"]
        finding = dict(paragraph=row["para"], start=a, end=b, quote=row["new"], category=row["cat"],
                       replacement=row["old"], must_fix=True)
        return {**finding, **changes}

    def test_all_development_answers_score_once(self):
        for book, info in load_books().items():
            if info["set"] != "dev":
                continue
            for v in ("v1", "v2"):
                text, key = read_version(book, v)
                data = dict(book=book, variant=v, sha256=sha(text),
                            findings=[self.fix(json.loads(row)) for row in key.splitlines()])
                result = evaluate(data)
                self.assertEqual(len(data["findings"]), result["counts"]["hit"])
                self.assertEqual(result["unconfirmed"], [])

    def test_off_by_one_utf16_or_unmarked_change(self):
        self.assertEqual(replace("甲😀乙", [1, 3], "😀", "丙"), "甲丙乙")
        for span in ([1, 2], [2, 2], [-1, 0], [1, 5], [3, 2], [True, 3]):
            with self.assertRaises(ValueError):
                replace("甲😀乙", span, "", "丙")
        for t, k in [(b"x"+self.text, self.key), (self.text, self.key.split(b"\n", 1)[1]),
                     (self.text, self.key.replace(b'"v1"', b'"v2"', 1))]:
            with self.assertRaises(ValueError):
                check_version(self.book, self.info, self.original, "v1", t, k)

    def test_same_spot_different_issue_or_not_recommending_a_change(self):
        r = self.rows[0]
        fs = [self.fix(r, category="别的问题"), self.fix(r, replacement=None),
              self.fix(r, must_fix=False), self.fix(r, unsure=True), self.fix(r, check_source=True)]
        d = self.data(*fs)
        result = evaluate(d)
        self.assertEqual(result["counts"]["pending"], 5)
        self.assertIsNone(result["precision_on_judged_only"])
        self.assertEqual(0, result["counts"]["hit"] + result["counts"]["confirmed_false"])
        key = result["indices"]["pending"][1]["key"]
        d["reviews"] = {key: r["id"]}
        self.assertEqual(1, evaluate(d)["counts"]["hit"])
        d["reviews"] = {key: self.rows[1]["id"]}
        with self.assertRaises(ValueError):
            evaluate(d)

    def test_unseeded_is_pending_and_only_human_review_classifies_it(self):
        n = next(i for i, line in enumerate(self.lines)
                 if len(line) > 12 and self.original[i] == line)
        f = dict(paragraph=n, start=0, end=4, quote=self.lines[n][:4], category="文字", must_fix=True)
        d = self.data(f, {**f, "category": "语序"}, {**f, "category": "事实"}, {**f, "id": "duplicate", "confidence": "高",
                        "replacement": None, "unsure": False, "check_source": False},
                      {**f, "quote": "错引"}, {**f, "end": -1})
        initial = evaluate(d)
        self.assertEqual(initial["counts"]["pending"], 3)
        self.assertEqual(initial["counts"]["invalid_location"], 2)
        self.assertEqual(initial["counts"]["duplicate"], 1)
        self.assertEqual(initial["counts"]["confirmed_false"], 0)
        self.assertNotIn(f["quote"], json.dumps(initial, ensure_ascii=False))
        keys = [x["key"] for x in initial["indices"]["pending"]]
        d["reviews"] = dict(zip(keys, ["original_issue", "optional", "confirmed_false"]))
        reviewed = evaluate(d)
        self.assertEqual(reviewed["counts"]["original_issue"], 1)
        self.assertEqual(reviewed["counts"]["confirmed_false"], 1)
        self.assertEqual(reviewed["precision_on_judged_only"], 0.5)
        self.assertEqual(reviewed["confirmed_recall"], 0)
        d["findings"][0] = {**f, "replacement": "另一处"}
        # 第 3 号还是原来的发现，原裁决仍有效；新建议另行核实。
        revised = evaluate(d)
        self.assertEqual(revised["indices"]["original_issue"], [3])
        self.assertEqual(revised["indices"]["pending"][0]["index"], 0)
        del d["findings"][3]
        with self.assertRaises(ValueError):
            evaluate(d)

    def test_either_copy_removed_is_one_hit(self):
        r = next(r for r in self.rows if r["cat"] == "重字")
        a, b = r["variant_range"]
        result = evaluate(self.data(self.fix(r, start=2*a-b, end=a), self.fix(r), self.fix(r)))
        self.assertEqual(result["counts"]["hit"], 1)
        self.assertEqual(result["counts"]["duplicate"], 2)

    def test_different_variant_or_hidden_book_not_silently_accepted(self):
        for wrong in [dict(book="pg23962", sha256=sha(read_version("pg23962", "v1")[0])),
                      dict(variant="v2"), dict(book="../other"), dict(sha256="")]:
            with self.assertRaises(ValueError):
                evaluate({**self.data(), **wrong})

    def test_conflicting_review_entries_are_not_silently_overwritten(self):
        with self.assertRaises(ValueError):
            json.loads('{"reviews":{"x":"pending","x":"confirmed_false"}}', object_pairs_hook=unique)
        for bad in ({"x": None}, [["x", "pending"]]):
            with self.assertRaises(ValueError):
                evaluate({**self.data(), "reviews": bad})

    def test_wrong_finding_identity(self):
        for mismatch in ({"variant": "v2"}, {"book": "pg24042"}, {"sha256": "other"}):
            with self.assertRaises(ValueError):
                evaluate(self.data(self.fix(self.rows[0], **mismatch)))

    def test_view_counter_has_no_text_or_finding(self):
        temp = ROOT / ".runtime" / "T-308" / "tmp"
        temp.mkdir(parents=True, exist_ok=True)
        with tempfile.TemporaryDirectory(dir=temp) as td:
            for _ in range(2):
                record_view("example", "v1", Path(td))
            log = Path(td) / ".runtime" / "T-308" / "holdout.jsonl"
            records = log.read_text(encoding="utf8").splitlines()
            self.assertEqual(2, len(records))
            self.assertEqual({"at", "book", "variant"}, set(json.loads(records[0])))

    def test_replacing_a_file_or_self_declaring_a_new_digest_fails(self):
        temp = ROOT / ".runtime" / "T-308" / "tmp"
        temp.mkdir(parents=True, exist_ok=True)
        with tempfile.TemporaryDirectory(dir=temp) as td:
            here = Path(td)
            folder = here / "novels"
            folder.mkdir()
            with self.assertRaises(ValueError):
                verify_files(BASE, folder)
            path = folder / "sources.json"
            path.write_bytes((FIXTURES / "sources.json").read_bytes() + b" ")
            with self.assertRaises(ValueError):
                verify_files(BASE, folder)
            (folder / "catalog.json").write_bytes((BASE / "catalog.json").read_bytes())
            for book in load_books():
                (folder / (book + ".txt")).write_bytes(b"x")
            with self.assertRaises(ValueError):
                verify_files(folder, FIXTURES)
