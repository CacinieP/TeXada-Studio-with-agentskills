# MiniCPM-V 4.7 1B and missing labeled formulas (#124)

In the [original failure](../v47-1b-ocr-coverage-01/retest.json), beta.4
alias trial 3 retained “Formula B” but jumped straight to “Reference table”.
The regression tests replay that response. The [printed page](../../../samples/ocr/beta4-acceptance/page.png)
has a definite integral between those two headings.

## What changed

Studio keeps the first prompt and decoding settings. A standalone labeled
formula followed directly by a table, optionally with a short table heading,
triggers one more full-page read on the 1B profile. Only the original image,
page number and a generic instruction to read equations with their labels
are used. No sample answer, source LaTeX or previous OCR text is supplied.

The second response must add one display in the gap and match the surrounding
content after limited layout normalization. Studio keeps one whole candidate
for human review. On a mismatch or request error it keeps the first candidate
and shows the page number and label. The [warning screenshot](warning.png)
uses the actual review dialog in an isolated Chrome rendering with the
archived incomplete response replayed twice. It illustrates the fallback.

## Paired runs

We used Apple Silicon, llama.cpp 1.2.0 build 13368, the same 1B Q4_K_M
weights and F16 projector as [the previous run](../v47-1b-ocr-coverage-01/README.md).
[Sanitized results](retest.json) record the hashes, prompts, IDs and individual
raw responses. Both the model path and the alias resolved to the same weights.

For beta.4, a diagnostic wrapper added only the integer `seed` field to
the outgoing JSON for seeds 0 through 11. It forwarded each request to the
real server and used the same seed for both attempts. Production requests
leave the seed unset. Running the alternate instruction alone moved the
omission from seed 5 to seed 7. That is why we retained the original first
request and only reread pages with a gap.

| Beta.4 run | Missing before retry | Missing after retry | Final page checks |
| --- | ---: | ---: | ---: |
| Alias, seeds 0–11 | 1 | 0 | 12/12 |
| Path, seeds 0–11 | 1 | 0 | 12/12 |

Both seed 5 responses went directly from the label to the table. On both
rereads the model returned `\int_{0}^{1} x^2 \, dx = \frac{1}{3}` in that
location. The other 22 imports made one call each. The first responses
matched the original baseline byte for byte for each seed. The two IDs
replay the same seeds, so these observations are paired.

## Default sampling

| Model ID | Inlines complete | Beta.4 complete | Extra reads | Full probe exit |
| --- | ---: | ---: | ---: | ---: |
| GGUF path | 3/3 | 3/3 | 0 | 0 |
| Alias | 3/3 | 3/3 | 0 | 0 |

Both full runs included the CLI OCR check and 4 smoke plus 23 calculus
model calls each. All 12 Studio imports retained their page anchors.
The beta.4 probe checks the two formula regions separately, including
`x^2` or `x^{2}` after Formula B and before the reference table. It checks
the footer and the printed rows Alpha 12, Beta 7 and total **20**.

**Symbol errors remain.** Five of six unseeded inlines responses rendered
the integral sign as `f`, three of those also omitted the upper bound.
All six unseeded beta.4 responses contained `\int`. Some outputs still
lacked a valid table column specification. A passing coverage check says
nothing about compilation or exact symbol accuracy. The detector relies
on a visible label and table and can miss other layouts or multiple gaps.
Every import remains pending human review.

## Reproduction

Use the [server settings and full command](../v47-1b-ocr-coverage-01/README.md#reproduction)
once with the server-reported GGUF path and once with
`--alias minicpm-v4.7-1b-q4_k_m`. For each ID, make two additional passes
over `STUDIO_FIXTURES` with `probe_studio_ocr` using fresh directories.

For the paired diagnostic, set `BASE` to the loopback API root ending in
`/v1`, `MODEL` to that server's exact ID and `OUT` to a new private directory.
Run the following from the repository root once per ID. The wrapper passes
the actual HTTP response through unchanged.

```bash
PYTHONPATH=scripts python - <<'PY'
from pathlib import Path
from unittest.mock import patch
import os
import probe_local_v47 as probe
import local_runtime

send = local_runtime.local_json_request
for seed in range(12):
    def seeded(url, payload, **kwargs):
        return send(url, dict(payload, seed=seed), **kwargs)

    out = Path(os.environ['OUT']) / str(seed)
    out.mkdir(parents=True)
    with patch.object(local_runtime, 'local_json_request', seeded):
        probe.probe_studio_ocr(os.environ['BASE'], os.environ['MODEL'],
                               'beta4-acceptance/page.png', out)
PY
```

Compare `pages[0].raw_response` and, on a successful retry,
`pages[0].formula_retry.first_response` in each `studio-ocr-beta4.json`.
Local output can include a private model path. The archive uses a redacted
path and omits local identifiers. Exact generations can vary across runs.
