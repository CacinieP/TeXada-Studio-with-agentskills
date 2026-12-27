from contextlib import redirect_stderr, redirect_stdout
import importlib.util
from io import BytesIO, StringIO
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch
from urllib.error import HTTPError


PATH = Path(__file__).with_name('probe_local_v47.py')
SPEC = importlib.util.spec_from_file_location('probe_local_v47', PATH)
probe = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(probe)

SAMPLES = probe.ROOT / 'samples/ocr'
INLINES = (SAMPLES / 'source-inlines-01.tex').read_text(encoding='utf-8')
BETA = (SAMPLES / 'beta4-acceptance/source.tex').read_text(encoding='utf-8')
BETA_IMAGE = 'beta4-acceptance/page.png'


class LocalV47ProbeTest(unittest.TestCase):
    def test_identity_routes_do_not_duplicate_v1(self):
        for base in ('http://127.0.0.1:18081', 'http://127.0.0.1:18081/v1',
                     'http://127.0.0.1:18081/v1/'):
            with self.subTest(base=base):
                self.assertEqual(probe.probe_urls(base), {
                    'health': 'http://127.0.0.1:18081/health',
                    'v1/models': 'http://127.0.0.1:18081/v1/models',
                })

    def test_rejects_table_only_and_each_missing_formula_even_with_prose(self):
        self.assertEqual(probe.missing_studio_ocr_anchors(INLINES), [])
        table_only = INLINES[INLINES.index(r'\begin{tabular}'):]
        missing = probe.missing_studio_ocr_anchors(table_only)
        self.assertIn('Physics Course Notes: Synthetic OCR Source', missing)
        for formula, anchor in ((r'E=\frac{1}{2}mv^{2}', 'mv^2'),
                                ('a^2-b^2=(a-b)(a+b)', 'a^2-b^2'),
                                (r'\int_{0}^{1} x^2\,dx=\frac{1}{3}', 'x^2'),
                                (r'a_{n+1}=q\,a_n', 'a_{n+1}')):
            with self.subTest(formula=formula):
                self.assertIn(anchor, missing)
                self.assertEqual(probe.missing_studio_ocr_anchors(INLINES.replace(formula, '')), [anchor])

    def test_equivalent_tex_and_line_wraps_preserve_coverage(self):
        equivalent = (INLINES.replace('kinetic energy', 'kinetic\n  energy')
                      .replace('x^2', 'x^{2}').replace('a_{n+1}', 'a_{n + 1}')
                      .replace('a^2-b^2', 'a^{2} - b^{2}').replace('mv^{2}', r'm\,v^2')
                      .replace(r'\begin{tabular}', r'\begin {tabular}')
                      .replace('Alpha & 45', r'\textbf{Alpha} & $45$'))
        self.assertEqual(probe.missing_studio_ocr_anchors(equivalent), [])

    def test_rows_must_be_in_table_with_their_own_values(self):
        for row in ('Alpha & 45', 'Beta & 60', 'Sum & 105'):
            with self.subTest(row=row):
                moved = row + '\n' + INLINES.replace(row, '')
                self.assertEqual(probe.missing_studio_ocr_anchors(moved), [row])
        swapped = INLINES.replace('Alpha & 45', 'Alpha & 60').replace('Beta & 60', 'Beta & 45')
        self.assertEqual(probe.missing_studio_ocr_anchors(swapped), ['Alpha & 45', 'Beta & 60'])

    def test_beta4_checks_both_formulas_footer_and_printed_total(self):
        self.assertEqual(probe.missing_studio_ocr_anchors(BETA, BETA_IMAGE), [])
        # A real 1B response kept the "Formula B" heading but skipped its equation.
        no_integral = BETA.replace(r'\int_0^1 x^2\,dx=\frac{1}{3}', '')
        self.assertEqual(probe.missing_studio_ocr_anchors(no_integral, BETA_IMAGE), ['x^2'])
        for typo in ('tabT', 'tabe'):
            malformed = BETA.replace('{tabular}', '{' + typo + '}')
            self.assertIn('tabular', probe.missing_studio_ocr_anchors(malformed, BETA_IMAGE))
        for anchor in (r'\frac{5}{6}', 'x^2', 'End of original validation sheet', 'total & 20'):
            with self.subTest(anchor=anchor):
                changed = BETA.replace(anchor, 'total & 19' if anchor == 'total & 20' else '')
                self.assertEqual(probe.missing_studio_ocr_anchors(changed, BETA_IMAGE), [anchor])

    def test_beta4_formula_anchors_must_follow_their_own_labels(self):
        self.assertEqual(probe.missing_studio_ocr_anchors(BETA.replace('x^2', 'x^{2}'), BETA_IMAGE), [])
        for anchor, elsewhere in (('x^2', 'Formula A'), ('x^2', 'Reference table'),
                                  ('x^2', 'End of original validation sheet'), (r'\frac{5}{6}', 'Formula B')):
            with self.subTest(anchor=anchor, elsewhere=elsewhere):
                moved = BETA.replace(anchor, '').replace(elsewhere, elsewhere + ' ' + anchor)
                self.assertEqual(probe.missing_studio_ocr_anchors(moved, BETA_IMAGE), [anchor])

    def test_archived_1b_gap_is_incomplete_even_with_both_headings(self):
        archive = probe.ROOT / 'docs/evaluation-results/v47-1b-ocr-coverage-01/retest.json'
        results = json.loads(archive.read_text(encoding='utf-8'))['final_probe']['results']
        gap = next(r['raw_response'] for r in results if r['image'] == BETA_IMAGE
                   and r['model_id_form'] == 'alias' and r['trial'] == 3)
        self.assertEqual(probe.missing_studio_ocr_anchors(gap, BETA_IMAGE), ['x^2'])

    def test_exit_status_includes_each_stage_and_keeps_both_studio_records(self):
        def response(content):
            return {'choices': [{'finish_reason': 'stop', 'message': {'content': content}}]}

        for failure in (None, 'health', 'v1/models', 'repair-smoke', 'repair-calculus',
                        'ocr', 'empty-ocr', 'inlines-01.png', BETA_IMAGE, 'studio-error'):
            with self.subTest(failure=failure), tempfile.TemporaryDirectory() as tmp:
                out = Path(tmp) / 'probe'
                argv = [str(PATH), '--base', 'http://127.0.0.1:18081/v1/', '--model', 'minicpm-v4.7-1b',
                        '--model-file', str(PATH), '--projector', str(PATH), '--outdir', str(out)]
                identity = [OSError() if failure == key else {} for key in ('health', 'v1/models')]
                repairs = [subprocess.CompletedProcess([], int(failure == key), '', '')
                           for key in ('repair-smoke', 'repair-calculus')]
                cli = BytesIO(json.dumps(response('' if failure == 'empty-ocr' else 'candidate')).encode())
                if failure == 'ocr':
                    cli = HTTPError('http://localhost', 500, 'error', {}, None)
                studio = [response('table only' if failure == 'inlines-01.png' else INLINES),
                          response('missing footer' if failure == BETA_IMAGE else BETA)]
                if failure == 'studio-error':
                    studio[0] = probe.LocalRuntimeError('local_model_timeout', 'timeout')
                with (patch.object(sys, 'argv', argv), patch.object(probe, 'get_json', side_effect=identity),
                      patch.object(subprocess, 'run', side_effect=repairs),
                      patch('urllib.request.urlopen', side_effect=[cli]),
                      patch('local_runtime.local_json_request', side_effect=studio),
                      redirect_stdout(StringIO()), redirect_stderr(StringIO())):
                    self.assertEqual(probe.main(), 0 if failure is None else 1)
                first = json.loads((out / 'studio-ocr.json').read_text(encoding='utf-8'))
                second = json.loads((out / 'studio-ocr-beta4.json').read_text(encoding='utf-8'))
                expected = {'inlines-01.png': 'INCOMPLETE', 'studio-error': 'ERROR'}
                self.assertEqual(first['status'], expected.get(failure, 'OK'))
                self.assertEqual(second['status'], 'INCOMPLETE' if failure == BETA_IMAGE else 'OK')
                self.assertEqual(second['source_sha256'], probe.sha256(SAMPLES / BETA_IMAGE))


if __name__ == '__main__':
    unittest.main()
