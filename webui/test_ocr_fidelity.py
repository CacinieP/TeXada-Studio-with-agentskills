"""Regression tests for local OCR review signals and table suggestions."""
import json
from pathlib import Path
import unittest

from ocr_fidelity import inspect_page


def grid(spec=""):
    return "\\begin{tabular}" + spec + r"""
\toprule
Item & Value \\
\midrule
Alpha & 12 \\
Beta & 7 \\
total & 20 \\
\bottomrule
\end{tabular}"""


class FidelityReview(unittest.TestCase):
    def test_motion_context_flags_lost_lhs_without_reconstructing_it(self):
        for source in (r"The kinetic energy of a body with mass $m$ and velocity $v$ is $\frac{1}{2}mv^2$.",
                       r"动能为 \(\tfrac12 m v^{2}\)", r"\[=u+v\]"):
            result = inspect_page("note\n" + source)
            self.assertEqual([(x["code"], x["line"]) for x in result["findings"]], [("missing_lhs", 2)])
            self.assertIsNone(result["candidate"])

    def test_unrelated_expression_and_valid_equation(self):
        self.assertFalse(inspect_page(r"The kinetic energy is $E=\frac12 mv^2$. Compute $\frac12 mv^2$.")["findings"])

    def test_disagreeing_symbols_are_warnings_only(self):
        for a, b in [(r"a<b", r"a>b"), (r"a\le b", r"a\ge b"), ("x+y", "x-y"),
                     (r"\int x", r"f x"), (r"\int_0^1 x", r"\int_0 x"),
                     ("a_n", "a_m"), ("x^{12}", "x^{13}"), ("A", "A^*"), ("y", "y'")]:
            with self.subTest(a=a, b=b):
                result = inspect_page("\n$" + a + "$", "$" + b + "$")
                self.assertEqual(result["findings"][0]["code"], "symbol_difference")
                self.assertEqual(result["findings"][0]["line"], 2)
                self.assertIsNone(result["candidate"])

    def test_layout_and_macro_spelling_do_not_change_symbols(self):
        a = r"\[\int_{0}^{1} x^{2}\,dx \geq 0\]"
        b = r"$∫_0^1 x^2 dx \ge 0$"
        self.assertFalse(inspect_page(a, b)["findings"])

    def test_missing_formula_does_not_shift_all_comparisons(self):
        self.assertEqual([x["code"] for x in inspect_page("$y_1$", "$x^2$ $y_1$")["findings"]], ["formula_count"])

    def test_only_declarations_change_and_original_total_survives(self):
        original = ("  " + grid("[t]") + "\n" + grid("|l|l|") + "\n").replace("\n", "\r\n")
        expected = ("  " + grid("[t]{lr}") + "\n" + grid("{|l|l|}") + "\n").replace("\n", "\r\n")
        result = inspect_page(original)
        self.assertEqual(result["candidate"], expected)
        self.assertEqual([x["code"] for x in result["findings"]], ["table_declaration"] * 2)
        self.assertEqual(inspect_page(expected), {"candidate": None, "findings": []})

    def test_ambiguous_rows_and_nontrivial_specs_are_not_replaced(self):
        for page in [grid("[c]{|m{2cm}|m{3cm}|}"), grid("{ccc}"), grid("lc|l"),
                     grid().replace("Alpha", r"A\&B"), grid().replace("Alpha", r"\multicolumn{2}{c}{A}"),
                     grid().replace("Alpha & 12", "Alpha & 12 & 3"), grid().replace(" & 7", " & "),
                     grid().replace("Item", "% Item"), grid().replace(r"\end{tabular}", ""),
                     grid().replace("Alpha", grid()), grid().replace(" 12", r" $12$")]:
            with self.subTest(page=page):
                result = inspect_page(page)
                self.assertIsNone(result["candidate"])
                self.assertTrue(result["findings"])

    def test_comments_verbatim_and_definitions_are_opaque(self):
        text = "% " + grid().replace("\n", "\n% ") + "\n\\begin{verbatim}\n" + grid()
        text += "\n\\end{verbatim}\n\\newcommand{\\fake}{\n" + grid() + "\n}"
        self.assertEqual(inspect_page(text), {"candidate": None, "findings": []})

    def test_cap_bounds_suggestions_together_with_findings(self):
        result = inspect_page((grid() + "\n") * 80)
        self.assertEqual(len(result["findings"]), 40)
        self.assertEqual(result["candidate"].count("{lr}"), 40)

    def test_default_imports_in_integral_archive(self):
        archive = (Path(__file__).resolve().parents[1] / "docs" / "evaluation-results"
                   / "v47-1b-ocr-integral-01" / "retest.json")
        rows = json.loads(archive.read_text(encoding="utf-8"))["default_imports"]
        audits = [inspect_page(row.get("candidate", row["raw_response"]), row["raw_response"])
                  for row in rows]
        self.assertEqual([i for i, a in enumerate(audits, 1) if a["candidate"]], [3, 4, 8, 11])
        self.assertIn("missing_lhs", [f["code"] for f in audits[2]["findings"]])
        self.assertIn("table_complex", [f["code"] for f in audits[6]["findings"]])
        self.assertIn("symbol_difference", [f["code"] for f in audits[10]["findings"]])
