"""Offline Studio book review. Decisions are explicit and scoped to the reviewed inputs."""
import argparse
import hashlib
import json
from pathlib import Path
import re
import subprocess
import sys


def digest(path):
    with path.open("rb") as f:
        return hashlib.file_digest(f, "sha256").hexdigest()


def key(*values):
    return hashlib.sha256(json.dumps(values, separators=(",", ":")).encode()).hexdigest()


def count_pages(path):
    info = subprocess.run(["pdfinfo", str(path.resolve())], capture_output=True, timeout=30, check=True)
    match = re.search(rb"^Pages:\s*([1-9]\d*)\s*$", info.stdout, re.M)
    if not match or int(match[1]) > 100000:
        raise ValueError("Expected a readable PDF with 1–100000 pages")
    return int(match[1])


def read(path):
    record = json.loads(path.read_text(encoding="utf-8-sig"))
    if not isinstance(record, dict):
        raise ValueError("Expected a JSON object")
    return record


def inventory(paths):
    source, total, batches = None, None, {}
    for batch, path in enumerate(paths, 1):
        obj = read(path)
        pdf = path.parent / "source.pdf"
        if pdf.is_symlink() or obj["source_mime_type"] != "application/pdf":
            raise ValueError("Expected Studio PDF import")
        actual = digest(pdf)
        if source is None:
            source, total = actual, count_pages(pdf)
        if (actual != source or actual != obj["source_sha256"]
                or type(obj["source_pages"]) is not int or obj["source_pages"] != total):
            raise ValueError("Mixed or changed source PDF")
        pages = obj["pages"]
        if not isinstance(pages, list) or not pages:
            raise ValueError("Empty batch")
        for item in pages:
            n = item["page"]
            if type(n) is not int or not 1 <= n <= total:
                raise ValueError("Invalid source page")
            image = path.parent / "pages" / f"page-{n:06d}.png"
            if (image.parent.is_symlink() or image.is_symlink()
                    or digest(image) != item["image_sha256"]):
                raise ValueError(f"Changed image for page {n}")
            batches.setdefault(n, []).append((batch, item["image_sha256"]))
    return source, total, batches


def review(args):
    source, total, batches = inventory(args.batches)
    tex = args.tex.read_bytes()
    lines = tex.decode("utf-8-sig").splitlines(keepends=True)
    markers = []
    for i, line in enumerate(lines):
        match = re.fullmatch(r"% Source page ([1-9]\d*) — OCR candidate; review against original", line.strip())
        if match:
            markers.append((int(match[1]), i))
    if any(n > total for n, _ in markers):
        raise ValueError("TeX marker outside source")
    spans = {}
    header = key(lines[:markers[0][1]]) if markers else None
    for (n, start), (_, stop) in zip(markers, markers[1:] + [(None, len(lines))]):
        spans.setdefault(n, []).append((start + 1, key(header, lines[start:stop])))
    problems = []
    if [n for n, _ in markers] != sorted(spans):
        problems.append("duplicate or out-of-order TeX markers")

    pdf = digest(args.pdf) if args.pdf else None
    output_count = count_pages(args.pdf) if args.pdf else 0
    version = key(hashlib.sha256(tex).hexdigest(), pdf)
    old = {}
    if args.previous:
        prev = read(args.previous)
        if prev["schema"] != 1 or prev["source_sha256"] != source:
            raise ValueError("Ledger belongs to another source or schema")
        old = {row["page"]: row for row in prev["pages"]}
    proofs = {}
    for spec in args.proof:
        match = re.fullmatch(r"([1-9]\d*):([1-9]\d*)(?:-([1-9]\d*))?", spec)
        if not match:
            raise ValueError("Expected --proof SOURCE:FIRST[-LAST]")
        n, first, last = int(match[1]), int(match[2]), int(match[3] or match[2])
        if n in proofs or not 1 <= first <= last <= output_count:
            raise ValueError("Duplicate or invalid proof page range")
        proofs[n] = [first, last]

    rows, keys = [], {}
    for n in range(1, total + 1):
        imports, anchors = batches.get(n, []), spans.get(n, [])
        row = {"page": n, "batches": [b for b, _ in imports], "tex_lines": [i for i, _ in anchors]}
        rows.append(row)
        if len(imports) != 1 or len(anchors) != 1:
            problems.append(f"p{n}: imports={len(imports)}, anchors={len(anchors)}")
            continue
        keys[n] = key(source, n, imports[0][1], anchors[0][1])
    if (set(args.source_ok) | proofs.keys()) - keys.keys() or any(
            n not in keys or n + 1 not in keys for n in args.join_ok):
        raise ValueError("Only uniquely mapped pages or adjacent pairs can be reviewed")

    covered = set()
    for row in rows:
        n = row["page"]
        if n not in keys:
            continue
        was = old.get(n, {})
        ok = n in args.source_ok or was.get("source_ok") == keys[n]
        row["source_ok"] = keys[n] if ok else None
        if not ok:
            problems.append(f"p{n}: compare source and TeX")
        if n + 1 in keys:
            join = key(keys[n], keys[n + 1])
            row["cross_batch"] = row["batches"] != rows[n]["batches"]
            row["join_ok"] = join if n in args.join_ok or was.get("join_ok") == join else None
            if not row["join_ok"]:
                problems.append(f"p{n}–{n+1}: check continuation")
        target = proofs.get(n, was.get("output_pages"))
        stamp = key(version, keys[n], target)
        if n in proofs and not ok:
            raise ValueError("Compare source before confirming output")
        if pdf and ok and (n in proofs or was.get("proof_ok") == stamp):
            first, last = target
            if type(first) is not int or type(last) is not int or not 1 <= first <= last <= output_count:
                raise ValueError("Invalid saved output pages")
            row.update(output_pages=target, proof_ok=stamp)
            covered.update(range(first, last + 1))
        else:
            row.update(output_pages=None, proof_ok=None)
            problems.append(f"p{n}: check current output PDF")
    missing = sorted(set(range(1, output_count + 1)) - covered)
    if missing:
        problems.append("Unreviewed output pages")
    return {"schema": 1, "source_sha256": source, "pdf_sha256": pdf, "source_pages": total,
            "output_count": output_count, "unmapped_output_pages": missing, "pages": rows,
            "source_reviewed": sum(bool(r.get("source_ok")) for r in rows),
            "proof_reviewed": sum(bool(r.get("proof_ok")) for r in rows),
            "pending": problems, "complete": not problems}


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("batches", type=Path, nargs="+", help="Studio candidate.json files")
    parser.add_argument("--tex", required=True, type=Path)
    parser.add_argument("--pdf", type=Path)
    parser.add_argument("--previous", type=Path)
    parser.add_argument("--source-ok", action="append", type=int, default=[], help="checked source page")
    parser.add_argument("--join-ok", action="append", type=int, default=[], help="checked page N into N+1")
    parser.add_argument("--proof", action="append", default=[], help="checked SOURCE:FIRST[-LAST]")
    parser.add_argument("--strict", action="store_true", help="exit 1 if review is incomplete")
    args = parser.parse_args(argv)
    try:
        result = review(args)
    except (OSError, subprocess.SubprocessError, ValueError, TypeError, KeyError, AttributeError) as exc:
        print(json.dumps({"error": str(exc)}), file=sys.stderr)
        return 2
    print(json.dumps(result, indent=2))
    return int(args.strict and not result["complete"])


if __name__ == "__main__":
    sys.exit(main())
