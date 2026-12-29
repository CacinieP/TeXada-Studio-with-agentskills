"""Read-only checks on one OCR page. All proposed edits require review."""

import re
import sys
from pathlib import Path

_HARNESS = str(Path(__file__).resolve().parents[1] / "harness")
if _HARNESS not in sys.path:
    sys.path.insert(0, _HARNESS)
from docforensics.tex_context import extract_math, mask_opaque  # noqa: E402


_ENERGY = re.compile(r"(?:\bkinetic\s+energy\b|动能)[^。.!?；;\n]{0,150}(?:\bis|为|是|[：:])\s*$", re.I)
_HEADER = re.compile(r"(\s*\\begin\{tabular\}(?:\[[tbc]\])?)([ \t]*)(.*?)([ \t]*)")
_RULES = {r"\hline", r"\toprule", r"\midrule", r"\bottomrule"}
_MATH_GLYPHS = {
    "le": "≤", "leq": "≤", "ge": "≥", "geq": "≥", "ne": "≠", "neq": "≠",
    "int": "∫", "iint": "∬", "iiint": "∭", "oint": "∮",
    "pm": "±", "mp": "∓", "approx": "≈", "equiv": "≡",
}
_LIMIT = 40


def _compact(tex):
    tex = re.sub(r"\\(?:[,;:! ]|(?:quad|qquad|cdot|displaystyle)\b)", "", tex)
    tex = re.sub(r"\\[dt]frac(?![A-Za-z])", r"\\frac", tex)
    tex = re.sub(r"\\([a-zA-Z]+)", lambda m: _MATH_GLYPHS.get(m[1], m[0]), tex)
    return "".join(tex.split()).replace("−", "-")


def _symbols(expr):
    # Keep short script arguments, including their values, alongside operators.
    pattern = r"[=<>+\-±∓'≤≥≠≈≡∫∬∭∮]|[_^](?:\{[^{}]{1,60}\}|\\[a-zA-Z]+|.)?"
    return [re.sub(r"^([_^])\{(.)\}$", r"\1\2", token) for token in re.findall(pattern, expr)]


def _simple_width(lines):
    """Accept only a rectangular grid of plain cells with explicit row endings."""
    rows = 0
    width = None
    ended = True
    for line in lines:
        line = line.strip()
        if not line or line in _RULES:
            continue
        if not ended:
            return None
        ended = line.endswith(r"\\")
        body = line.removesuffix(r"\\")
        if re.search(r"[\\{}%$#^_~]", body):
            return None
        cells = body.split("&")
        if not 2 <= len(cells) <= 16 or not all(c.strip() for c in cells):
            return None
        if width is not None and width != len(cells):
            return None
        width = len(cells)
        rows += 1
    return width if rows >= 2 else None


def _table_header(line, width):
    """Return (code, explanation, proposed header) or None for a simple valid spec."""
    match = _HEADER.fullmatch(line.rstrip("\r\n"))
    if not match:
        return "table_complex", "请核对表格的列声明和列宽。", None
    prefix, space, spec, trailing = match.groups()
    if re.fullmatch(r"\{[lcr| ]+\}", spec):
        if width and len(re.findall("[lcr]", spec)) != width:
            return "table_width", "声明列数与数据列数不一致，请对照原图。", None
        return None
    if spec and not re.fullmatch(r"[lcr| ]+", spec):
        return "table_complex", "请核对复杂列格式及所需宏包，保留原声明。", None
    if not width or (spec and len(re.findall("[lcr]", spec)) != width):
        return "table_uncertain", "表格列声明可能不完整，无法可靠推断列数。", None
    columns = spec or "l" + "r" * (width - 1)
    ending = line[len(line.rstrip("\r\n")):]
    candidate = prefix + space + "{" + columns + "}" + trailing + ending
    return "table_declaration", f"列声明可能缺失或缺少花括号，请核对 {width} 列的对齐方式。", candidate


def inspect_page(text: str, previous: str | None = None) -> dict:
    """Return review signals and, if safe, a proposed page with table headers only."""
    findings = []

    def flag(code, message, line):
        if len(findings) < _LIMIT:
            findings.append({"code": code, "message": message, "line": line})

    visible = mask_opaque(text)
    nodes = extract_math(visible)
    before = None
    if previous is not None and previous != text:
        before = extract_math(mask_opaque(previous))
        if len(before) != len(nodes):
            flag("formula_count", f"两次转写的公式数不同（{len(before)} 与 {len(nodes)}），请逐式核对。", 1)
            before = None  # Do not pair unrelated regions after an insertion or omission.
    for i, node in enumerate(nodes):
        expr = _compact(node["latex"])
        context = visible[max(0, node["start"] - 180):node["start"]]
        if expr.startswith("=") or (_ENERGY.search(context) and re.fullmatch(
                r"\\frac(?:1|\{1\})(?:2|\{2\})mv\^(?:2|\{2\})[.,。]?", expr)):
            flag("missing_lhs", "公式可能缺少左端或等号，请核对原图。", node["line"])
        if before is not None and _symbols(_compact(before[i]["latex"])) != _symbols(expr):
            flag("symbol_difference", "两次转写的关系符、正负号、积分号或上下标等有差异，请核对原图。", node["line"])
        if len(findings) >= _LIMIT:
            break

    lines = text.split("\n")
    start = None
    nested = False
    changed = False
    for i, line in enumerate(visible.split("\n")):
        if len(findings) >= _LIMIT:
            break
        if r"\begin{tabular}" in line:
            if start is None:
                start = i
            else:
                nested = True
        if start is None or r"\end{tabular}" not in line:
            continue
        if nested or line.strip() != r"\end{tabular}" or start == i:
            flag("table_complex", "请人工核对嵌套表格或非独立行的表格声明。", start + 1)
        else:
            issue = _table_header(lines[start], _simple_width(lines[start + 1:i]))
            if issue:
                code, message, header = issue
                flag(code, message, start + 1)
                if header:
                    lines[start] = header
                    changed = True
        start, nested = None, False
    if start is not None:
        flag("table_unclosed", "未找到表格结束命令，请核对原图及下一页。", start + 1)
    return {"findings": findings, "candidate": "\n".join(lines) if changed else None}


if __name__ == "__main__":
    import argparse
    import json

    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("page", type=Path)
    parser.add_argument("--previous", type=Path)
    args = parser.parse_args()
    old = args.previous.read_bytes().decode("utf-8") if args.previous else None
    result = inspect_page(args.page.read_bytes().decode("utf-8"), old)
    print(json.dumps(result, ensure_ascii=False, indent=2))
