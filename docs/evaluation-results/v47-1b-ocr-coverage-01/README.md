# MiniCPM-V 4.7 1B Studio OCR coverage fix (#122)

## Scope

This validation covers the table-only regression reported in #122. It checks
whole-page transcription coverage through the real Studio `LocalRuntime`
import path. It is not an OCR accuracy benchmark, and it does not claim that
all generated LaTeX compiles without review.

- Base commit: `e9d1342127a6ec8a153a87c874e7377ffa9e4c2a`
- Runtime: llama.cpp 1.2.0, build 13368, Apple Silicon
- Model: `MiniCPM-V-4_7-1B-Q4_K_M.gguf`, SHA256 `588c6c94c82f756b86dba35c42ed9ba9ec187d65824eb52f039c347df563e63d`
- Projector: `mmproj-model-f16.gguf`, SHA256 `fb9cc047a3cdad5317fd8433a4aeda2d22f00f02ca4bd93b34ad84165b25a900`
- Fixtures: `samples/ocr/inlines-01.png` and `samples/ocr/beta4-acceptance/page.png`

## Controlled observations

All requests used the same verified weights and local server. The first three
rows are repeated observations, not a statistical accuracy estimate.

| Request contract | Observations |
| --- | --- |
| Legacy Studio system prompt + `temperature=0` | 3/3 returned only the table on `inlines-01.png` |
| Legacy Studio system prompt + upstream instruct sampling | 2/3 full-page responses; 1/3 still returned only the table |
| New single-user full-page LaTeX prompt + upstream instruct sampling | 6/6 responses retained the required page regions across the two fixtures |

The new contract uses the upstream MiniCPM-V 4.7 instruct/OCR sampling values:
`temperature=0.7`, `top_p=0.95`, `top_k=100`, `min_p=0`,
`presence_penalty=0`, and llama.cpp `repeat_penalty=1.03`. Thinking remains
disabled. Other Studio models retain the previous request contract.

The final full probe completed the existing repair arms (4 smoke and 23
calculus model HTTP calls), the generic OCR CLI probe, and the Studio OCR
probe. Studio reported `status=OK`, `missing_anchors=[]`, and
`request_profile=minicpm-v4.7-1b-instruct`. Its sanitized record is preserved in
[`studio-ocr.json`](studio-ocr.json).

Residual model errors were still observed during development, including an
integral sign transcribed as `f_0^1` and a malformed `tabular` preamble. These
are why the probe checks region-content anchors such as `x^2`, rather than
claiming formula-symbol accuracy. Human review remains mandatory.

## Reproduction

With a compatible server and the verified files already present:

```bash
.venv/bin/python scripts/probe_local_v47.py \
  --base http://127.0.0.1:18081/v1 \
  --model minicpm-v4.7-1b-q4_k_m \
  --model-file /path/to/MiniCPM-V-4_7-1B-Q4_K_M.gguf \
  --projector /path/to/mmproj-model-f16.gguf \
  --outdir /tmp/v47-ocr-coverage-probe
```

The command writes separate `ocr.json` and `studio-ocr.json` records. It exits
nonzero when the Studio candidate lacks the fixed fixture's page-coverage
anchors. A fresh output directory is required for each run.
