"""Read-only checks on one isolated Studio build. Never execute TeX or follow inputs."""
from __future__ import annotations

import argparse
import hashlib
import json
import re
import shutil
import subprocess
import sys
from pathlib import Path

if __name__ == "__main__" or "docforensics" not in sys.modules:
    sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "harness"))
from docforensics.tex_context import mask_opaque

_TEXT_LIMIT = 4 * 1024 * 1024
_PDF_LIMIT = 64 * 1024 * 1024
_MAX_FINDINGS = 50
_KEY = r"[\w.:-]{1,128}"
_COMMAND = re.compile(
    r"\\\\|\\(?P<kind>label|ref|eqref|pageref|autoref|cref|Cref)\b\*?\s*"
    r"(?:\{(?P<keys>[^{}\r\n]{1,512})\})?|"
    r"\\(?P<opaque>if[A-Za-z@]*|input|include|catcode|endinput)\b|"
    r"\\end\s*\{document\}"
)
_AUX_LABEL = re.compile(r"^\s*\\newlabel\s*\{(" + _KEY + r")\}\s*\{\{([^{}\n]{0,96})\}")
_NUMBER = r"[0-9]+(?:\.[0-9]+)*"
_NAMED_NUMBER = re.compile(
    r"(?:eq|equation|prop|thm|theorem|lemma|lem|def|ex|fig|tab|sec|chapter|exercise):(" +
    _NUMBER + r")", re.I
)
_WARNINGS = (
    (r"^Missing character:", "missing_glyph", "编译器报告字体缺字，请核对成品字形。"),
    (r"^Overfull \\[hv]box", "overfull", "内容超出版心，请检查排版。"),
    (r"Warning: (?:Reference|Citation) .{1,256} undefined|There were undefined (?:references|citations)",
     "undefined_reference", "编译日志中仍有未解析的引用。"),
    (r"Warning: Label .{1,256} multiply defined|There were multiply-defined labels",
     "duplicate_label", "编译日志中有重复标签。"),
)


def _read(path: Path, limit: int = _TEXT_LIMIT) -> str | None:
    try:
        if path.is_symlink() or not path.is_file():
            return None
        with path.open("rb") as stream:
            data = stream.read(limit + 1)
        return data.decode("utf-8-sig") if len(data) <= limit else None
    except (OSError, UnicodeError):
        return None


def _pdf_digest(path: Path):
    """Validate the envelope and bind this report to the actual output bytes."""
    try:
        if path.is_symlink() or not path.is_file() or path.stat().st_size > _PDF_LIMIT:
            return None
        with path.open("rb") as stream:
            if not stream.read(8).startswith(b"%PDF-"):
                return ""
            stream.seek(max(0, path.stat().st_size - 1024))
            if not stream.read(1024).rstrip().endswith(b"%%EOF"):
                return ""
            stream.seek(0)
            digest = hashlib.sha256()
            for _ in range(_PDF_LIMIT // 65536 + 1):
                chunk = stream.read(65536)
                if not chunk:
                    return digest.hexdigest()
                digest.update(chunk)
    except OSError:
        return None


def audit_pdf(content: str, directory: Path, page_count: int) -> dict:
    """Inspect the current single-file build. Coordinates are 1-based source lines."""
    directory = Path(directory)
    checks = dict(pdf="ok", log="ok", references="ok", numbering="na")
    findings = []
    seen = set()

    def flag(area, code, message, line=None):
        checks[area] = "review"
        key = (code, line, message)
        if key in seen or len(seen) > _MAX_FINDINGS:
            return
        seen.add(key)
        if len(findings) < _MAX_FINDINGS:
            item = dict(code=code, message=message)
            if line:
                item["line"] = line
            findings.append(item)

    digest = _pdf_digest(directory / "main.pdf")
    if digest == "":
        flag("pdf", "invalid_pdf", "PDF 文件头或结束标记异常，请检查输出。")
    elif not digest or page_count < 1:
        checks["pdf"] = "partial"

    log = _read(directory / "main.log")
    if log is None:
        checks["log"] = "partial"
    else:
        # Never return raw log lines or build paths.
        for pattern, code, message in _WARNINGS:
            if re.search(pattern, log, re.MULTILINE):
                flag("log", code, message)

    aux = _read(directory / "main.aux")
    numbers = {}
    for row in (aux or "").splitlines():
        entry = _AUX_LABEL.match(row)
        if entry:
            numbers[entry[1]] = entry[2]
    labels, refs = {}, {}
    partial = len(content) > _TEXT_LIMIT
    source = mask_opaque(content[:_TEXT_LIMIT])
    line, previous = 1, 0
    for match in _COMMAND.finditer(source):
        if match["opaque"]:
            partial = True
            break
        if not match["kind"]:
            if match[0].startswith(r"\end"):
                break
            continue
        line += source.count("\n", previous, match.start())
        previous = match.start()
        keys = (match["keys"] or "").split(",")
        if len(keys) > 1 and match["kind"] not in {"cref", "Cref"}:
            partial = True
            continue
        for key in keys:
            key = key.strip()
            if not re.fullmatch(_KEY, key):
                partial = True
                continue
            if match["kind"] == "label":
                if key in labels:
                    flag("references", "duplicate_label", f"标签 {key} 重复，首次出现在第 {labels[key]} 行。", line)
                else:
                    labels[key] = line
            else:
                refs.setdefault(key, line)

    if not partial:
        for key, line in refs.items():
            if key not in labels and key not in numbers:
                flag("references", "missing_label", f"当前文件和可用的辅助记录中未找到标签 {key}。", line)
    elif checks["references"] == "ok":
        checks["references"] = "partial"

    compared = 0
    skipped = False
    for key, line in labels.items():
        expected = _NAMED_NUMBER.fullmatch(key)
        if not expected:
            continue
        actual = numbers.get(key, "")
        if not re.fullmatch(_NUMBER, actual) or expected[1].count(".") != actual.count("."):
            skipped = True
            continue
        compared += 1
        if actual != expected[1]:
            flag("numbering", "number_drift", f"标签 {key} 在本次编译中编号为 {actual}，请对照原稿。", line)
    if checks["numbering"] != "review":
        checks["numbering"] = "partial" if skipped or partial else ("ok" if compared else "na")
    status = "review" if findings else ("partial" if "partial" in checks.values() else "ok")
    return dict(status=status, checks=checks, findings=findings, compared_labels=compared,
                truncated=len(seen) > _MAX_FINDINGS, pdf_sha256=digest or None)


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("directory", type=Path, help="Studio build containing main.tex and main.pdf")
    directory = parser.parse_args().directory.resolve()
    source = _read(directory / "main.tex")
    if source is None:
        parser.error("main.tex must be a regular UTF-8 file up to 4 MiB")
    pdf = directory / "main.pdf"
    info = shutil.which("pdfinfo")
    pages = 0
    if info and pdf.is_file() and not pdf.is_symlink() and pdf.stat().st_size <= _PDF_LIMIT:
        try:
            output = subprocess.run([info, str(pdf)], stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
                                    timeout=8, check=True).stdout
            match = re.search(rb"^Pages:\s+(\d{1,9})\b", output, re.MULTILINE)
            if match:
                pages = int(match[1])
        except (OSError, subprocess.SubprocessError):
            pass
    report = audit_pdf(source, directory, pages)
    print(json.dumps(report))
    return {"ok": 0, "review": 1, "partial": 2}[report["status"]]


if __name__ == "__main__":
    raise SystemExit(main())
