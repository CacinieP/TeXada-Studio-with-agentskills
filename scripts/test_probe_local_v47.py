import importlib.util
from pathlib import Path
import unittest


PATH = Path(__file__).with_name('probe_local_v47.py')
SPEC = importlib.util.spec_from_file_location('probe_local_v47', PATH)
probe = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(probe)


class LocalV47ProbeTest(unittest.TestCase):
    def test_identity_routes_do_not_duplicate_v1(self):
        for base in ('http://127.0.0.1:18081', 'http://127.0.0.1:18081/v1',
                     'http://127.0.0.1:18081/v1/'):
            with self.subTest(base=base):
                self.assertEqual(probe.probe_urls(base), {
                    'health': 'http://127.0.0.1:18081/health',
                    'v1/models': 'http://127.0.0.1:18081/v1/models',
                })

    def test_studio_coverage_rejects_table_only_and_missing_formula(self):
        table_only = '\\begin{tabular}{lr}Alpha & 45 \\\\ Sum & 105\\end{tabular}'
        missing = probe.missing_studio_ocr_anchors(table_only)
        self.assertIn('Physics Course Notes: Synthetic OCR Source', missing)
        self.assertIn('x^2', missing)
        self.assertIn('a_{n+1}', missing)

        complete = '\n'.join(probe.STUDIO_OCR_ANCHORS)
        self.assertEqual(probe.missing_studio_ocr_anchors(complete), [])
        without_formula = complete.replace('x^2', 'x')
        self.assertEqual(probe.missing_studio_ocr_anchors(without_formula), ['x^2'])


if __name__ == '__main__':
    unittest.main()
