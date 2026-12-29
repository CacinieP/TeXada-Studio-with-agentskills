"""Offline replay tests use the fixed corpus and a fake compiler."""
import json
from pathlib import Path
import subprocess
import tempfile
import unittest
from unittest.mock import patch

import replay_studio_ocr as replay


class ReplayTest(unittest.TestCase):
    def test_fixed_candidates_include_retry_and_keep_source(self):
        original = replay.ARCHIVE.read_bytes()
        documents = {}

        def build(content, tag):
            documents[tag] = content
            return {"compiled": True}

        report = replay._replay(build)
        self.assertEqual(len(report["rows"]), 12)
        self.assertEqual(report["summary"]["archived_ok"], 10)
        self.assertEqual(report["summary"]["probe_ok"], 9)
        self.assertIn("missing_lhs", report["rows"][2]["signals"])
        self.assertIn("E=1/2 mv^2", report["rows"][2]["missing"])
        self.assertTrue(all(r["integral_errors"] == [] for r in report["rows"]))
        self.assertEqual([r["id"] for r in report["rows"] if r["proposed"]], [3, 4, 8, 11])
        self.assertEqual(len(documents), 16)
        for index in (3, 4, 8, 11):
            before = documents[f"{index}-original"].splitlines()
            after = documents[f"{index}-columns"].splitlines()
            self.assertEqual(len(before), len(after))
            edits = [(x, y) for x, y in zip(before, after) if x != y]
            self.assertEqual(len(edits), 1)
            self.assertTrue(all(line.startswith(r"\begin{tabular}") for line in edits[0]))
        self.assertIn("total & 20", documents["8-columns"])
        self.assertEqual(replay.ARCHIVE.read_bytes(), original)
        json.dumps(report)

    def test_fixed_archive_rejected_on_change(self):
        with patch.object(replay, "ARCHIVE_SHA256", "invalid"):
            with self.assertRaises(ValueError):
                replay._records()

    def test_untrusted_offline_and_compiler_exit_required(self):
        def run(argv, **kwargs):
            self.assertTrue({"--only-cached", "--untrusted", "--keep-logs", "--keep-intermediates"} <= set(argv))
            self.assertEqual(kwargs["cwd"], Path(argv[-1]).parent)
            self.assertGreater(kwargs["timeout"], 0)
            (kwargs["cwd"] / "main.pdf").write_bytes(b"%PDF-1.5\n%%EOF")
            return subprocess.CompletedProcess(argv, 1, b"", b"error: main.tex:11: synthetic")

        with tempfile.TemporaryDirectory() as tmp, patch.object(replay.subprocess, "run", side_effect=run):
            result = replay._build("synthetic", Path(tmp) / "case", "tectonic", {}, True)
        self.assertEqual(result, {"compiled": False, "exit": 1, "error_line": 11})

    def test_skip_pdfinfo_when_missing_and_no_false_compilation(self):
        with tempfile.TemporaryDirectory() as tmp, patch.object(replay.subprocess, "run") as run:
            run.return_value = subprocess.CompletedProcess([], 0, b"", b"")
            result = replay._build("synthetic", Path(tmp) / "case", "tectonic", {}, True)
            self.assertFalse(result["compiled"])
            run.assert_called_once()


if __name__ == "__main__":
    unittest.main()
