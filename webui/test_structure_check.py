"""Read-only paired-command diagnostics at the editor's HTTP boundary."""
import unittest
from unittest.mock import patch

from fastapi.testclient import TestClient
from test_static_assets import studio


class StructureCheckTest(unittest.TestCase):
    def setUp(self):
        self.client = TestClient(studio.app)
        self.addCleanup(self.client.close)

    def analyze(self, body):
        source = "\\documentclass{article}\r\n\\begin{document}\r\n" + body + "\r\n\\end{document}"
        with patch.object(studio, "_new_provider", side_effect=AssertionError("model call")), \
             patch.object(studio, "_documents", side_effect=AssertionError("document store access")):
            response = self.client.post("/api/studio/analyze", params={"token": studio.TOKEN},
                                        json={"name": "check.tex", "content": source})
        self.assertEqual(response.status_code, 200)
        data = response.json()
        problems = data["problems"]
        self.assertEqual(data["summary"]["structure"], sum(p["type"] == "structure" for p in problems))
        return problems

    def test_crossed_and_wrong_names_report_once_at_both_endpoints(self):
        for body, end, opening in [
            ("\\begin{quote}\n中文😀\\begin{center}x\n  \\end{quote}\n\\end{center}", (5, 3), (4, 5)),
            (r"\begin{quote}x\end{quotation}", (3, 15), (3, 1)),
        ]:
            with self.subTest(body=body):
                problem, = self.analyze(body)
                self.assertEqual(problem["kind"], "environment_mismatch")
                self.assertEqual((problem["line"], problem["column"]), end)
                self.assertEqual(problem["related"], dict(zip(("line", "column"), opening)))
                self.assertEqual(problem["status"], "NEEDS_HUMAN")

    def test_extra_end_has_no_invented_opener(self):
        for ending, kind in [(r"\endgroup", "unexpected_endgroup"), (r"\end{quote}", "unexpected_end")]:
            problem, = self.analyze("x" + ending)
            self.assertEqual((problem["kind"], problem["line"], problem["column"]), (kind, 3, 2))
            self.assertNotIn("related", problem)

    def test_existing_checks_remain_single_diagnostics(self):
        for body, expected in [(r"\begin{center}x", "cleanup"), (r"\(x\]", "formula")]:
            problem, = self.analyze(body)
            self.assertEqual(problem["type"], expected)

    def test_paired_delimiters_and_scalar_parser_coverage(self):
        for body in [r"$\left[0,1\right)$", r"$\left( a \middle| b \right)$", r"$\left. x^2 \right|_0^1$"]:
            with self.subTest(body=body):
                for problem in self.analyze(body):
                    self.assertEqual((problem["type"], problem["status"]), ("formula", "NEEDS_HUMAN"))
                    self.assertEqual(problem["code"], "parser_coverage_unsupported")
        problem, = self.analyze(r"$\left( x$")
        self.assertIn("unclosed", problem["reason"])

    def test_literal_regions_and_uncertain_boundaries(self):
        for body in [
            r"\begingroup{\begingroup x\endgroup}\endgroup",
            r"\verb|\end{quote}| x % \begingroup",
            "\\begin{verbatim}\n\\endgroup\\end{quote}\n\\end{verbatim}",
            r"\newcommand{\opengrp}{\begingroup}\opengrp x\endgroup",
            r"\newcommand{\ending}{\endgroup}\newcommand{\start}{\begingroup}\start x\ending",
            r"\iffalse \end{quote}\fi x",
            r"\iffalse \begin{quote}\fi x",
            r"\newcommand{\ignore}[1]{}\ignore{\end{quote}\endgroup}",
            r"\end{document}\endgroup",
            r"\input{opening}x\end{quote}",
            r"\begin{\envname}x\end{quote}",
            r"\DeclarePairedDelimiter{\abs}{\lvert}{\rvert} \abs{x}",
        ]:
            with self.subTest(body=body):
                self.assertEqual(self.analyze(body), [])
        coverage, = self.analyze(r"\catcode65=12 x\endgroup")
        self.assertEqual(coverage["code"], "category_codes_unsupported")


if __name__ == "__main__":
    unittest.main()
