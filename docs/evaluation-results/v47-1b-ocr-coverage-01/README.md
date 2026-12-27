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

The original probe at `ccbbcbb` completed the repair arms (4 smoke and 23
calculus model HTTP calls), the generic OCR CLI probe, and the Studio OCR
probe. Studio reported `status=OK`, `missing_anchors=[]`, and
`request_profile=minicpm-v4.7-1b-instruct`. Its sanitized record is preserved in
[`studio-ocr.json`](studio-ocr.json).

Residual model errors were still observed during development, including an
integral sign transcribed as `f_0^1` and a malformed `tabular` preamble. These
are why the probe checks region-content anchors such as `x^2`, rather than
claiming formula-symbol accuracy. Human review remains mandatory.

## Follow-up on PR #123

With no `--alias`, llama-server reported the full GGUF path. At `ccbbcbb`,
the connection check succeeded but Studio used the generic request. The
result contained only the 113-character table. Studio now selects the 1B
profile from the final path component and preserves the server's exact ID.

For each prompt we started one server without an alias and one with
`--alias minicpm-v4.7-1b-q4_k_m`. Both used the files above and
`--ctx-size 8192 --parallel 1 -ngl 99 --jinja --reasoning off --no-webui`.
We imported each image three times per server. For each development prompt
we ran the full probe for the first pair on the alias server. For the final
prompt we ran the full probe for the first pair on **both** servers. All other
pairs used the same `probe_studio_ocr` function with fresh output directories.

| 1B request | Inlines | Beta.4 | Missed checks |
| --- | --- | --- | --- |
| Original PR prompt with model ID fix | 6/6 | 4/6 | Invalid table environments (`tabT`, `tabe`) |
| Detailed column and row instructions | 6/6 | 4/6 | Formula B heading present but integral omitted twice |
| Short table instructions and explicit display math reminder | 5/6 | 6/6 | One math-mode `array` in place of `tabular` |
| Final prompt specifying tables outside math mode | 6/6 | 5/6 | One missing integral after the Formula B heading |

The first full probe exited 1 on the malformed beta.4 table. The second
exited 0, but the extra trials exposed the missing integral. The third
exited 1 because Studio's table tools need a `tabular` environment. The final
prompt also asks for tables outside math mode. Sampling and the generic
request remain unchanged.

Both final full probes exited 0. Each completed 4 smoke and 23 calculus
model requests with no environment failures, generic CLI OCR and both
Studio imports. Across all final trials, the GGUF path passed 6/6 and the
alias passed 5/6. All twelve used the 1B profile and none returned just
a table. The third alias trial on beta.4 omitted the entire integral.
The probe reported `INCOMPLETE` with missing anchor `x^2`. The candidate
still requires review. Even passing candidates can contain incorrect
integral signs, missing math delimiters or invalid column specifications.

[Sanitized retest data](retest.json) includes all five failed development
responses and all twelve final responses. The prompt hash covers the UTF-8
text of `_MINICPM_V47_1B_PROMPT` before Studio adds the page number.
These are repeated stochastic observations on two synthetic inputs.
They do not establish a general success rate.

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

To test an unaliased server, pass the exact ID returned by `/v1/models`
as the quoted `--model` argument. Use a fresh output directory for each run.
Keep raw results local because the model ID can include a private path.

The command records generic CLI output in `ocr.json` and Studio imports in
`studio-ocr.json` and `studio-ocr-beta4.json`. The inlines check requires
all four math regions. The beta.4 check includes both formulas, the footer
and the printed total of 20. Both check label/value pairs inside a
`tabular` environment. The probe tolerates line wrapping, TeX spacing and
optional braces in single-token scripts.

A failed `/health` or `/v1/models` request, either repair process exiting
nonzero, a CLI status other than `OK`, or either Studio import failing its
checks produces a nonzero exit. Each stage retains its own result.
