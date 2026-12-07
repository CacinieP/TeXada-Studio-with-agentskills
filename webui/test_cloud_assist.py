"""Opt-in disclosure, source guards and rollback for ModelBest repair jobs."""
from pathlib import Path
import json
import tempfile
import unittest
from unittest.mock import Mock, patch

from fastapi.testclient import TestClient
from test_static_assets import studio


class CloudAssistTest(unittest.TestCase):
    def test_only_unresolved_permitted_original_occurrences_are_sent(self):
        original = r"Private note. $(x\right)$ $a_+b$ $x+1$ $(y\right)$"
        provider = Mock(last_trace={"finish_reason": "stop", "reason": "ok"})
        provider.repair_formula.return_value = r"\left(x\right)"
        with patch.object(studio, "_verify_formula", return_value={"status": "OK"}):
            fixed, edits, calls = studio.cloud_assist.propose(
                original, original, attempted_nodes={"f-001-1", "f-001-2", "f-001-3"},
                provider=provider, verify=lambda s: {"status": "OK" if s == "x+1" else "RETRY"},
                check_candidate=studio._check_formula_candidate, emit=Mock())
        self.assertEqual(calls, 1)
        self.assertEqual(len(edits), 1)
        self.assertEqual(fixed, original.replace(r"(x\right)", r"\left(x\right)"))
        sent = provider.repair_formula.call_args.args[0]["data"]
        self.assertEqual(sent["latex"], r"(x\right)")
        self.assertNotIn("Private note", json.dumps(sent))

    def test_budget_bounds_and_truncated_or_changed_candidates_are_not_applied(self):
        source = "$" + "x" * 513 + "$ " + " ".join(r"$(x\right)$" for _ in range(5))
        for finish, candidate in [("length", r"\left(x\right)"), ("stop", r"\left(7\right)")]:
            with self.subTest(finish=finish):
                provider = Mock(last_trace={"finish_reason": finish, "reason": "ok"})
                provider.repair_formula.return_value = candidate
                with patch.object(studio, "_verify_formula", return_value={"status": "OK"}):
                    fixed, edits, calls = studio.cloud_assist.propose(
                        source, source, attempted_nodes=None, provider=provider,
                        verify=lambda s: {"status": "RETRY"}, check_candidate=studio._check_formula_candidate,
                        emit=Mock())
                self.assertEqual((fixed, edits, calls), (source, [], 3))
                self.assertTrue(all(call.args[0]["data"]["latex"] == r"(x\right)"
                                    for call in provider.repair_formula.call_args_list))

    def test_transport_failure_keeps_source_and_stops_further_requests(self):
        source = r"$(x\right)$ $(y\right)$"
        provider = Mock(last_trace={"reason": "http_error"})
        provider.repair_formula.return_value = None
        fixed, edits, calls = studio.cloud_assist.propose(
            source, source, attempted_nodes=None, provider=provider, verify=lambda s: {"status": "RETRY"},
            check_candidate=Mock(side_effect=AssertionError), emit=Mock())
        self.assertEqual((fixed, edits, calls), (source, [], 1))

    def test_opt_in_is_per_job_and_key_stays_out_of_state(self):
        with tempfile.TemporaryDirectory() as temp, patch.object(studio, "STUDIO_STATE", temp), \
                patch.object(studio, "_is_local_mode", return_value=True), patch.dict(studio._jobs, clear=True), \
                patch.object(studio, "threading") as threading_module, TestClient(studio.app) as client:
            thread = threading_module.Thread
            def post(**options):
                return client.post("/api/studio/fix", params={"token": studio.TOKEN},
                                   json={"name": "demo.tex", "content": "$x$", **options})
            key = "fixture-ephemeral"
            self.assertEqual(post(cloud_assist="true").status_code, 400)
            self.assertEqual(post(cloud_assist=True).status_code, 400)
            self.assertEqual(post(cloud_api_key=key).status_code, 200)
            self.assertEqual(len(thread.call_args.kwargs["args"]), 3)
            self.assertEqual(post(cloud_assist=True, cloud_api_key=key).status_code, 200)
            self.assertEqual(thread.call_args.kwargs["args"][-1], key)
            self.assertNotIn(key, repr(studio._jobs))
            for f in Path(temp).rglob("*.json"):
                self.assertNotIn(key, f.read_text())

    def test_failed_compile_rolls_back_cloud_only(self):
        source, local = "original", "valid local change"
        job_id = "a" * 32
        fake_provider = Mock(name="provider")
        fake_provider.name = "local-openai-compatible"
        fake_provider.model = "local"
        fake_provider.fingerprint.return_value = {}
        cloud_edit = {"line": 1, "node_id": "f-001-1", "before": "before", "after": "after"}
        def compile_document(content, name, tag):
            return {"ok": content != "invalid cloud change", "log": ""}
        with tempfile.TemporaryDirectory() as temp, patch.object(studio, "STUDIO_STATE", temp), \
                patch.dict(studio._jobs, {job_id: {"done": False, "log": [], "result": None}}, clear=True), \
                patch.object(studio, "_new_provider", return_value=fake_provider), \
                patch.object(studio, "_model_service_status", return_value=(True, "")), \
                patch.object(studio, "_apply_fixes", return_value=(local, [])), \
                patch.object(studio.cloud_assist, "make_provider"), \
                patch.object(studio.cloud_assist, "propose", return_value=("invalid cloud change", [cloud_edit], 1)), \
                patch.object(studio, "_studio_compile", side_effect=compile_document):
            studio._studio_job("a.tex", source, job_id, "fixture")
            r = studio._jobs[job_id]["result"]
            self.assertEqual((r["fixed_content"], r["cloud_calls"], r["cloud_edits"]), (local, 1, 0))
            self.assertTrue(r["compile_after"]["ok"])
