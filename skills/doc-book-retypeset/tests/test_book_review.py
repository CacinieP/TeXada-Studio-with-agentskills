import contextlib
import io
import json
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))
import book_review as book


class BookReviewTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.pdf = self.root / "proof.pdf"
        self.pdf.write_bytes(b"proof")
        self.tex = self.root / "book.tex"
        self.tex.write_text("".join(f"% Source page {n} — OCR candidate; review against original\n"
                                    f"body {n}\n" for n in (1, 2)), encoding="utf-8")
        self.prev = self.root / "review.json"
        self.batches = [self.batch(i) for i in (1, 2)]
        self.marks = ["--source-ok", "1", "--source-ok", "2", "--proof", "1:1-2",
                      "--proof", "2:2-3", "--join-ok", "1"]
        mock = patch.object(book, "count_pages", side_effect=lambda p: 3 if p == self.pdf else 2)
        mock.start()
        self.addCleanup(mock.stop)

    def batch(self, n):
        folder = self.root / str(n)
        (folder / "pages").mkdir(parents=True)
        image = folder / "pages" / f"page-{n:06d}.png"
        image.write_bytes(b"image")
        source = folder / "source.pdf"
        source.write_bytes(b"source")
        path = folder / "candidate.json"
        obj = {"source_mime_type": "application/pdf", "source_pages": 2,
               "source_sha256": book.digest(source),
               "pages": [{"page": n, "image_sha256": book.digest(image)}]}
        path.write_text(json.dumps(obj), encoding="utf-8")
        return path

    def check(self, *extra, code=0):
        out, err = io.StringIO(), io.StringIO()
        args = [*self.batches, "--tex", self.tex, "--pdf", self.pdf, *extra]
        with contextlib.redirect_stdout(out), contextlib.redirect_stderr(err):
            self.assertEqual(book.main(list(map(str, args))), code, err.getvalue())
        return json.loads((err if code == 2 else out).getvalue())

    def test_status_and_dual_coverage(self):
        self.assertFalse(self.check()["complete"])
        self.assertTrue(self.check("--strict", code=1)["pages"][0]["cross_batch"])
        self.assertTrue(self.check(*self.marks, "--strict")["complete"])
        report = self.check(*self.marks[:-2], "--strict", code=1)
        self.assertIn("continuation", report["pending"][0])
        self.marks[5] = "1:2"
        self.assertEqual(self.check(*self.marks, "--strict", code=1)["unmapped_output_pages"], [1])

    def test_stale_proof_and_changed_tex(self):
        self.prev.write_text(json.dumps(self.check(*self.marks)), encoding="utf-8")
        self.assertTrue(self.check("--previous", self.prev, "--strict")["complete"])
        self.pdf.write_bytes(b"changed proof")
        stale = self.check("--previous", self.prev, "--strict", code=1)
        self.assertEqual((stale["source_reviewed"], stale["proof_reviewed"]), (2, 0))
        self.tex.write_bytes(self.tex.read_bytes() + b"changed")
        changed = self.check("--previous", self.prev, "--strict", code=1)
        self.assertEqual(changed["source_reviewed"], 1)
        self.assertIsNone(changed["pages"][0]["join_ok"])

    def test_duplicate_batch_and_missing_page(self):
        self.batches[1] = self.batches[0]
        result = self.check("--strict", code=1)
        self.assertEqual([r["batches"] for r in result["pages"]], [[1, 2], []])
        self.check(*self.marks, code=2)

    def test_source_or_image_changed(self):
        folder = self.batches[1].parent
        (folder / "source.pdf").write_bytes(b"changed")
        self.check(code=2)
        (folder / "source.pdf").write_bytes(b"source")
        (folder / "pages" / "page-000002.png").write_bytes(b"changed")
        self.check(code=2)

    def test_bad_claims_and_reordered_pages(self):
        self.check("--proof", "1:1", code=2)
        self.check("--source-ok", "1", "--proof", "1:4", code=2)
        self.check("--join-ok", "2", code=2)
        self.tex.write_bytes(self.tex.read_bytes().replace(b"page 1", b"page 3")
                             .replace(b"page 2", b"page 1").replace(b"page 3", b"page 2"))
        self.assertFalse(self.check(*self.marks, "--strict", code=1)["complete"])

    def test_pdfinfo(self):
        result = type("Result", (), {"stdout": b"Title: example\r\nPages:  23\r\n"})()
        with patch.object(book, "count_pages", self.original_counter), \
                patch.object(book.subprocess, "run", return_value=result):
            self.assertEqual(book.count_pages(self.pdf), 23)
            result.stdout = b"Pages: 0\n"
            with self.assertRaises(ValueError):
                book.count_pages(self.pdf)

    original_counter = staticmethod(book.count_pages)
