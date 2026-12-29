"""Small synthetic tests for a single immutable build directory."""
import hashlib
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

import pdf_audit


class PdfAuditTest(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.pdf = self.root / "main.pdf"
        self.pdf.write_bytes(b"%PDF-1.5\n%%EOF\n")
        (self.root / "main.log").write_text("ok", encoding="utf-8")

    def audit(self, source="", pages=1):
        return pdf_audit.audit_pdf(source, self.root, pages)

    def test_existing_aux_numbers_and_hash_no_write(self):
        labels = r"\newlabel{eq:4.20}{{4.20}{9}{title}{equation.4.20}{}}"
        (self.root / "main.aux").write_text(labels, encoding="utf-8")
        before = {p: p.read_bytes() for p in self.root.iterdir()}
        report = self.audit(r"\eqref{eq:4.20} \label{eq:4.20}")
        self.assertEqual(report["status"], "ok")
        self.assertEqual(report["compared_labels"], 1)
        self.assertEqual(report["pdf_sha256"], hashlib.sha256(before[self.pdf]).hexdigest())
        self.assertEqual(before, {p: p.read_bytes() for p in self.root.iterdir()})

    def test_named_number_drift_and_missing_key(self):
        (self.root / "main.aux").write_text(r"\newlabel{prop:4.21}{{4.20}{1}}", encoding="utf-8")
        result = self.audit("中文😀\r\n" + r"\label{prop:4.21}" + "\n" + r"\cref{prop:4.21,missing}")
        self.assertEqual(result["status"], "review")
        self.assertEqual({x["code"]: x["line"] for x in result["findings"]},
                         {"number_drift": 2, "missing_label": 3})
        self.assertIn("4.20", str(result["findings"]))

    def test_no_assumptions_about_arbitrary_label_numbers(self):
        (self.root / "main.aux").write_text(r"\newlabel{data2026}{{9}{1}}", encoding="utf-8")
        self.assertEqual(self.audit(r"\label{data2026}")["checks"]["numbering"], "na")
        (self.root / "main.aux").unlink()
        self.assertEqual(self.audit(r"\label{thm:3.1}")["checks"]["numbering"], "partial")
        (self.root / "main.aux").write_text(r"\newlabel{thm:3.1}{{3}{1}}", encoding="utf-8")
        self.assertEqual(self.audit(r"\label{thm:3.1}")["checks"]["numbering"], "partial")

    def test_comments_escaped_commands_raw_blocks_and_duplicate(self):
        src = r"""% \label{a} \ref{x}
\newcommand{\test}{\label{a}}
\verb|\ref{q}|
\begin{verbatim}\ref{bad}\end{verbatim}
\\ref{escaped}
\pageref*{a}
\label{a}
\label{a}
\end{document}
\ref{unused}"""
        findings = self.audit(src)["findings"]
        self.assertEqual(len(findings), 1)
        self.assertEqual(findings[0]["code"], "duplicate_label")
        self.assertEqual(findings[0]["line"], 8)

    def test_dynamic_or_multifile_scope_left_for_review(self):
        for source in (r"\ref{in-other-file}\input{file}", r"\ref{\name}", r"\iffalse\ref{ghost}\fi"):
            with self.subTest(source=source):
                report = self.audit(source)
                self.assertEqual(report["status"], "partial")
                self.assertFalse(report["findings"])

    def test_log_does_not_leak_local_paths(self):
        (self.root / "main.log").write_text(
            "Missing character: xyz (/private/example)\n"
            "Overfull \\hbox (1.2pt too wide)\nLaTeX Warning: Label `key' multiply defined.\n"
            "LaTeX Warning: There were undefined references.\n", encoding="utf-8")
        report = self.audit()
        self.assertEqual(report["checks"]["log"], "review")
        self.assertEqual({x["code"] for x in report["findings"]},
                         {"overfull", "missing_glyph", "duplicate_label", "undefined_reference"})
        self.assertNotIn("/private", json.dumps(report))

    def test_pdf_and_logs_have_bounded_fallbacks(self):
        self.pdf.write_bytes(b"%PDF-1.5\n")
        self.assertEqual(self.audit()["findings"][0]["code"], "invalid_pdf")
        self.pdf.unlink()
        (self.root / "main.log").write_bytes(b"\xff\xfe")
        result = self.audit()
        self.assertEqual(result["checks"]["pdf"], "partial")
        self.assertEqual(result["checks"]["log"], "partial")
        self.assertIsNone(result["pdf_sha256"])
        self.pdf.write_bytes(b"%PDF-1.5\n%%EOF")
        with patch.object(pdf_audit, "_PDF_LIMIT", 10):
            self.assertIsNone(self.audit()["pdf_sha256"])
        self.assertEqual(self.audit(pages=0)["checks"]["pdf"], "partial")

    def test_findings_are_capped(self):
        result = self.audit("\n".join(r"\ref{item:%s}" % i for i in range(100)))
        self.assertEqual(len(result["findings"]), 50)
        self.assertTrue(result["truncated"])


if __name__ == "__main__":
    unittest.main()
