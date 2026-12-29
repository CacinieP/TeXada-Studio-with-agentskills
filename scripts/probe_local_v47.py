#!/usr/bin/env python3
"""Explicit local model probe: repair arms, CLI and Studio PNG OCR checks.

No default endpoint or model: identity and output directory must be supplied.
This is a deployment/contract probe, never an accuracy benchmark.
"""
import argparse
import base64
import hashlib
import importlib.util
import json
from pathlib import Path
import re
import subprocess
import sys
import time
import urllib.request

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / 'webui'))
from local_runtime import LocalRuntime, LocalRuntimeError, validate_base_url

# Both fixed pages have the same integral. Check its sign and bounds separately
# from coverage so a surviving x^2 cannot hide a dropped limit or a misread f.
STUDIO_FIXTURES = {
    'inlines-01.png': {
        'output': 'studio-ocr.json',
        'anchors': ('Physics Course Notes: Synthetic OCR Source', 'The kinetic energy',
                    'The identity', 'A definite integral', 'The sequence rule',
                    'mv^2', 'a^2-b^2', 'a_{n+1}'),
        'integral_region': ('A definite integral', 'The sequence rule'),
        'rows': (('Alpha', '45'), ('Beta', '60'), ('Sum', '105')),
    },
    'beta4-acceptance/page.png': {
        'output': 'studio-ocr-beta4.json',
        'anchors': ('TeXada beta.4 validation sheet', 'SAMPLE-B4', 'Formula A', 'Formula B',
                    'End of original validation sheet'),
        'regions': (('Formula A', 'Formula B', r'\frac{5}{6}'),),
        'integral_region': ('Formula B', 'Reference table'),
        # The source deliberately prints 20, even though 12 + 7 = 19.
        'rows': (('Alpha', '12'), ('Beta', '7'), ('total', '20')),
    },
}


def sha256(path):
    h = hashlib.sha256()
    with path.open('rb') as handle:
        for chunk in iter(lambda: handle.read(1024 * 1024), b''):
            h.update(chunk)
    return h.hexdigest()


def get_json(url):
    with urllib.request.urlopen(url, timeout=10) as response:
        return json.load(response)


def probe_urls(base):
    server = base.rstrip('/')
    if server.endswith('/v1'):
        server = server[:-3]
    return {'health': server + '/health', 'v1/models': server + '/v1/models'}


def _compact(text):
    """Ignore layout, common TeX spacing and optional braces around one script token."""
    text = re.sub(r'\\(?:[,;:! ]|(?:quad|qquad|cdot)\b)', '', text)
    text = re.sub(r'\\[dt]frac\b', r'\\frac', text)
    text = ''.join(text.casefold().split())
    return re.sub(r'([_^])\{([a-z0-9])\}', r'\1\2', text)


def _integral_region(content, fixture):
    start, end = STUDIO_FIXTURES[fixture]['integral_region']
    before = _compact(content).partition(r'\begin{tabular}')[0]
    return before.partition(_compact(start))[2].partition(_compact(end))[0]


def studio_integral_errors(content, fixture='inlines-01.png'):
    """Check the operator on the fixture integrand. None means the region is missing."""
    prefix, anchor, _ = _integral_region(content, fixture).partition('x^2')
    if not anchor:
        return None
    # Match only adjacent scripts, in either order. Do not borrow the power
    # from x^2, a fraction elsewhere on the page or another integral.
    script = r'[_^](?:\{[^{}]*\}|[a-z0-9])'
    match = re.search(rf'(\\int|∫)?(?:\\(?:no)?limits)?((?:{script}){{0,2}})$', prefix)
    bounds = re.findall(script, match[2])
    errors = []
    if not match[1]:
        errors.append('sign')
    if '_0' not in bounds:
        errors.append('lower_limit')
    if '^1' not in bounds:
        errors.append('upper_limit')
    return errors


def missing_studio_ocr_anchors(content, fixture='inlines-01.png'):
    spec = STUDIO_FIXTURES[fixture]
    # Check cells only in the table. The prose also mentions Alpha, Beta and the totals.
    content = re.sub(r'\\(begin|end)\s+\{tabular\}', r'\\\1{tabular}', content)
    before, start, rest = content.partition(r'\begin{tabular}')
    table, end, after = rest.partition(r'\end{tabular}')
    body = _compact(before + '\n' + after)
    missing = [a for a in spec['anchors'] if _compact(a) not in body]
    # A matching expression elsewhere must not conceal a missing labeled formula.
    for heading, boundary, anchor in spec.get('regions', ()):
        region = _compact(before).partition(_compact(heading))[2].partition(_compact(boundary))[0]
        if _compact(anchor) not in region:
            missing.append(anchor)
    # Fixture-only equality check. In a real document we cannot infer the LHS.
    if fixture == 'inlines-01.png' and 'mv^2' not in missing:
        energy = _compact(before).partition('thekineticenergy')[2].partition('theidentity')[0]
        if not re.search(r'(?:(?<![a-z])|(?<=is))e=\\frac(?:1|\{1\})(?:2|\{2\})mv\^2(?!\d)', energy):
            missing.append('E=1/2 mv^2')
    if 'x^2' not in _integral_region(content, fixture):
        missing.append('x^2')
    if not start or not end:
        return missing + ['tabular']
    table = re.sub(r'\\(?:textbf|text|mathrm|mathbf)\{([^{}]*)\}', r'\1', table)
    rows = set()
    for row in re.split(r'\\\\|\\(?:hline|toprule|midrule|bottomrule)\b', table):
        cells = row.replace('$', '').strip().split('&')
        if len(cells) == 2:
            rows.add(tuple(_compact(cell) for cell in cells))
    for label, value in spec['rows']:
        if (label.casefold(), value) not in rows:
            missing.append(f'{label} & {value}')
    return missing


def probe_studio_ocr(base, model, fixture, out):
    image = ROOT / 'samples/ocr' / fixture
    runtime = LocalRuntime(out / 'studio-state', base_url=base, model=model)
    try:
        record = runtime.import_document({
            'name': image.name, 'mime_type': 'image/png',
            'data_base64': base64.b64encode(image.read_bytes()).decode(),
            'max_pages': 1, 'page_start': 1,
        })
    except LocalRuntimeError as exc:
        result = {'status': 'ERROR', 'source_name': image.name, 'reason': exc.code}
        detail = exc.code
    else:
        missing = missing_studio_ocr_anchors(record['content'], fixture)
        errors = studio_integral_errors(record['content'], fixture)
        status = 'INCOMPLETE' if missing else 'MISMATCH' if errors else 'OK'
        result = {'status': status, 'missing_anchors': missing, 'integral_errors': errors,
                  'review_status': 'pending', **record}
        page = record['pages'][0]
        first = page.get('formula_retry', {}).get('first_response', page['raw_response'])
        result['first_integral_errors'] = studio_integral_errors(first, fixture)
        detail = f'missing {missing}, integral errors {errors}'
    (out / STUDIO_FIXTURES[fixture]['output']).write_text(
        json.dumps(result, ensure_ascii=False, indent=2), encoding='utf-8')
    print(model, 'Studio OCR', fixture, result['status'], detail, flush=True)
    return result['status'] == 'OK'


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--base', required=True)
    parser.add_argument('--model', required=True)
    parser.add_argument('--model-file', type=Path, required=True)
    parser.add_argument('--projector', type=Path, required=True)
    parser.add_argument('--outdir', type=Path, required=True)
    args = parser.parse_args()
    args.base = validate_base_url(args.base)
    out = args.outdir
    out.mkdir(parents=True, exist_ok=False)
    failed = []
    meta = {'schema_version': 1, 'model': args.model,
            'model_file': args.model_file.name, 'model_sha256': sha256(args.model_file),
            'model_bytes': args.model_file.stat().st_size,
            'projector_file': args.projector.name, 'projector_sha256': sha256(args.projector),
            'base': args.base, 'created_at_unix': time.time(),
            'protocol': 'OpenAI-compatible', 'max_tokens': 4096,
            'purpose': 'deployment and candidate contract probe, semantic accuracy unmeasured'}
    for route, url in probe_urls(args.base).items():
        try:
            meta[route] = get_json(url)
        except Exception as exc:
            meta[route] = {'error_type': type(exc).__name__}
            failed.append(route)
    (out / 'identity.json').write_text(json.dumps(meta, indent=2))
    for catalog, folder in [('smoke_cases.json', 'repair-smoke'),
                            ('active_calculus_cases.json', 'repair-calculus')]:
        cmd = [sys.executable, str(ROOT / 'scripts/evaluate_skills.py'), 'run',
               '--cases', str(ROOT / 'samples/research' / catalog), '--outdir', str(out / folder),
               '--mode', 'model', '--base', args.base, '--model', args.model, '--max-tokens', '4096']
        result = subprocess.run(cmd, cwd=ROOT, capture_output=True, text=True)
        (out / (folder + '-process.json')).write_text(json.dumps(
            {'exit_code': result.returncode, 'stdout': result.stdout, 'stderr': result.stderr}, indent=2))
        print(args.model, folder, 'exit', result.returncode, flush=True)
        if result.returncode:
            failed.append(folder)
    spec = importlib.util.spec_from_file_location('probe_ocr', ROOT / 'skills/doc-ocr-extract/scripts/ocr_extract.py')
    ocr = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(ocr)
    image = ROOT / 'samples/ocr/inlines-01.png'
    status, reason, payload = ocr.extract(image.read_bytes(), model=args.model,
        base=args.base, prompt=ocr.DEFAULT_PROMPT, transport='openai', timeout=180)
    (out / 'ocr.json').write_text(json.dumps({'status': status, 'reason': reason,
        'source_sha256': sha256(image), 'review_status': 'pending', **payload}, ensure_ascii=False, indent=2),
        encoding='utf-8')
    print(args.model, 'OCR', status, reason, flush=True)
    if status != 'OK':
        failed.append('ocr')
    for fixture in STUDIO_FIXTURES:
        if not probe_studio_ocr(args.base, args.model, fixture, out):
            failed.append(fixture)
    if failed:
        print('Failed probes:', ', '.join(failed), file=sys.stderr)
        return 1
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
