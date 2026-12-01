# Studio OCR source-image review (issue #103 / PR #104)

2026-12-01, macOS arm64 / Chrome 158. This is a real browser CDP render check of
the Studio OCR review dialog using the original synthetic
[beta.4 validation page](../../../samples/ocr/beta4-acceptance/page.png). The page
was imported into a temporary `LocalRuntime` state with a stubbed transcription
response, so no model inference or OCR-quality claim is made.

## Actual CDP check

A temporary Uvicorn instance served the merged Studio build on `127.0.0.1`. Chrome
ran headless with remote debugging; CDP navigated to `/studio`, opened the OCR
review dialog and called the same `presentOcrPages()` path used after a real
import. The persisted image was fetched through the new authenticated evidence
endpoint.

Desktop viewport `1440×1000`:

- Dialog width: `1080px`; grid columns: `504.5px 504.5px`.
- Source image loaded completely at `1275×1650`.
- Status: `第 1 页原图`.
- No uncaught JavaScript exceptions and no horizontal page overflow.

Mobile viewport `700×1000`:

- Dialog width: `670px`; grid columns: `636px` (single column).
- Source image loaded completely.
- `document.body.scrollWidth == innerWidth == 700`; no horizontal overflow.

Screenshots: [desktop](desktop-1440x1000.png) ·
[mobile](mobile-700x1000.png).

## Automated coverage

- `webui` Python suite: 274 tests passed, including token enforcement, exact
  response bytes/headers, changed-evidence rejection, missing pages and invalid
  import ids.
- `node webui/test_studio.cjs`: passed, including image mounting, page switching,
  visible failure state and review cleanup.
- `node webui/test_latex.cjs`: passed.
- `node webui/test_templates.cjs`: passed.
- PR #104 CI: Ubuntu and Windows regression plus macOS and Windows bundle jobs
  all passed.

## Boundaries

This verifies that the persisted source image is usable beside the candidate in a
real browser. It does not perform automatic region detection, bbox annotation,
confidence calibration or independent human OCR/semantic review. Issue #24 stays
open for those remaining acceptance items.
