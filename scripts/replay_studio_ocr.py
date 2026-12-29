"""Replay the twelve archived PR #127 candidates offline, without running a model."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import tempfile

from probe_local_v47 import ROOT, missing_studio_ocr_anchors, studio_integral_errors
from local_runtime import _document, _page_body
from ocr_fidelity import inspect_page
from pdf_audit import audit_pdf

ARCHIVE = ROOT / "docs/evaluation-results/v47-1b-ocr-integral-01/retest.json"
ARCHIVE_SHA256 = "545ce2be9f74b7aa71ba07e47e69e9084479d8fe7d833bbcf0c2ec1f480a3eba"
BUNDLE = Path("/Applications/TeXada Studio.app/Contents/Resources")


def _records():
    raw = ARCHIVE.read_bytes().replace(b"\r\n", b"\n")
    if hashlib.sha256(raw).hexdigest() != ARCHIVE_SHA256:
        raise ValueError("Expected the original PR #127 retest.json")
    return json.loads(raw)["default_imports"]


def _build(text, directory, compiler, env, inspect_pdf):
    directory.mkdir()
    source = directory / "main.tex"
    source.write_text(text, encoding="utf-8")
    run = subprocess.run([compiler, "--untrusted", "--only-cached", "--keep-logs",
                          "--keep-intermediates", "-o", directory, source],
                         cwd=directory, env=env, capture_output=True, timeout=120)
    pdf = directory / "main.pdf"
    result = {"compiled": run.returncode == 0 and pdf.is_file(), "exit": run.returncode}
    if not result["compiled"]:
        match = re.search(rb"main\.tex:(\d{1,6}):", run.stderr + run.stdout)
        if match:
            result["error_line"] = int(match[1])
    elif inspect_pdf:
        pages = 0
        try:
            info = subprocess.run(["pdfinfo", str(pdf)], cwd=directory, env=env,
                                  capture_output=True, timeout=10, check=True)
            match = re.search(rb"^Pages:\s+(\d{1,8})\b", info.stdout, re.MULTILINE)
            if match:
                pages = int(match[1])
        except (OSError, subprocess.SubprocessError):
            pass
        result["pdf"] = audit_pdf(text, directory, pages)
    return result


def _replay(build):
    rows = []
    for index, row in enumerate(_records(), 1):
        body = _page_body(row.get("candidate", row["raw_response"]))
        content = _document([{"page": 1, "text": body}])
        image = row["image"]
        missing = missing_studio_ocr_anchors(content, image)
        errors = studio_integral_errors(content, image)
        review = inspect_page(body, _page_body(row["raw_response"]))
        proposed = review["candidate"]
        original = build(content, f"{index}-original")
        trial = None
        if proposed is not None:
            trial = build(_document([{"page": 1, "text": proposed}]), f"{index}-columns")
        rows.append({
            "id": index, "image": image, "model_id_form": row["model_id_form"], "trial": row["trial"],
            "archived": row["status"], "probe": "INCOMPLETE" if missing else "MISMATCH" if errors else "OK",
            "missing": missing, "integral_errors": errors,
            "signals": [item["code"] for item in review["findings"]],
            "original": original, "proposed": trial,
        })
    return {"archive_sha256": ARCHIVE_SHA256, "rows": rows, "summary": {
        "archived_ok": sum(r["archived"] == "OK" for r in rows),
        "probe_ok": sum(r["probe"] == "OK" for r in rows),
        "compiled": sum(r["original"]["compiled"] for r in rows),
        "proposals": sum(r["proposed"] is not None for r in rows),
        "recovered": sum(not r["original"]["compiled"] and r["proposed"]["compiled"]
                         for r in rows if r["proposed"] is not None),
        "compiled_with_proposals": sum((r["proposed"] or r["original"])["compiled"] for r in rows),
        "probe_and_build_with_proposals": sum(r["probe"] == "OK" and (r["proposed"] or r["original"])["compiled"]
                                              for r in rows),
    }}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--audit-pdf", action="store_true", help="Also check rendered PDF and build log")
    args = parser.parse_args()
    cache = Path(os.environ.get("TECTONIC_CACHE_DIR", BUNDLE / "tex-cache")).resolve()
    bundled = BUNDLE / "bin/tectonic"
    compiler = os.environ.get("TECTONIC") or (bundled if bundled.is_file() else shutil.which("tectonic"))
    if not compiler or not cache.is_dir():
        parser.error("Set TECTONIC and TECTONIC_CACHE_DIR to an offline Studio installation")
    with tempfile.TemporaryDirectory(prefix="studio-ocr-") as temp:
        root = Path(temp)
        local_cache = shutil.copytree(cache, root / "cache")
        env = dict(os.environ, TECTONIC_CACHE_DIR=str(local_cache))
        if bundled.is_file() and compiler == bundled:
            env["PATH"] = str(bundled.parent) + os.pathsep + env.get("PATH", "")

        def build(text, tag):
            return _build(text, root / tag, compiler, env, args.audit_pdf)

        control = _document([{"page": 1, "text": r"$\int_0^1 x^2 dx=\frac13$"}])
        if not build(control, "control")["compiled"]:
            parser.error("Control build failed. Check compiler and CJK package cache.")
        print(json.dumps(_replay(build), indent=2))


if __name__ == "__main__":
    main()
