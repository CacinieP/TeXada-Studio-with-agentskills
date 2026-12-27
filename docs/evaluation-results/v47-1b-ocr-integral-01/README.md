# MiniCPM-V 4.7 1B integral signs and limits (#126)

The [inline source](../../../samples/ocr/source-inlines-01.tex#L14) prints
`\int_{0}^{1} x^2\,dx=\frac{1}{3}`. Five of the six
[previous unseeded responses](../v47-1b-ocr-formula-01/retest.json)
read the sign as `f`, and three of those also dropped the upper bound.
All six retained the integrand, so the old coverage check passed.

## Selection and evidence

The original full-page request stays unchanged. When the page explicitly
names one definite integral and the nearby operator is suspect, Studio can
read the formula once more from the original image. The second request
uses greedy decoding and supplies no prior output, numeric limits or
reference result. The existing empty-label retry takes priority. No page
gets more than one extra request.

The operator and both simple limits must be visible in the second response.
Any limits already seen must agree. The integrand, differential and printed
result must match after limited TeX spacing and script normalization.
Only the verbatim operator and limits from that read enter the candidate.
The full-page response remains in `raw_response`. A missing, conflicting or
unreadable response leaves the original candidate in place.

The [review dialog](review.png) shows a real path-mode candidate from
the preliminary run in an isolated Chrome rendering. A reviewer must still
compare every candidate against the image. Pages with multiple cues, no
explicit cue, unusual differentials or complex limits can bypass this check.

## Reading the results

[Sanitized records](retest.json) include the model and image hashes,
full-probe exit codes, individual raw responses, focused reads and candidates
when they differ from the raw page. Only synthetic pages were used.

- `missing_anchors` measures whole-page coverage, including the expected
  integrand in its own region, other formulas, table rows and the beta.4
  printed total of 20.
- `first_integral_errors` and `integral_errors` check the first read and
  editable candidate respectively. An empty array means the expected
  operator and both limits were present. A null value means the formula
  region lacked the integrand, so symbol quality could not be scored.
- `INCOMPLETE` indicates missing coverage. `MISMATCH` indicates an incorrect
  sign or limit on an otherwise covered page. Both fail the probe.
  Neither a passing check nor agreement between reads certifies the
  mathematics, delimiters or LaTeX table syntax.

## Preliminary runs

Two extra reminders added to the initial full-page prompt still produced
sign errors. A focused read without a formatting example returned
`[UNREADABLE]`. Supplying the generic form `\int_{...}^{...}` on the
focused read produced both printed limits without specifying their values.

In the first unseeded run, four of five misread signs were recovered.
Alias trial 2 had adjacent `x^2dx` in the first read and spaced `x^2 dx`
in the second. The comparison now accepts this difference. The record
includes the failed candidate and a separate offline replay with the fix.

Path trial 2 on beta.4 omitted the entire formula. Its second full-page
response restored the equation but changed the table declaration from
`\begin{tabular}[t]{|l|l|}` to `\begin{tabular}|l|l|`. The existing
guard retained the first page and flagged the omission. Both revisions
made the same selection when replayed. This run remains in the archive
as a coverage failure.

## Paired runs and controls

Using the same alias and server-reported GGUF path as the previous run,
we imported the inlines page with seeds 0–5 for each ID. Seed 0 lost the
sign and upper limit. Seed 4 lost the sign. The four focused reads
returned the same complete formula. All 12 selected candidates passed
the coverage and integral checks. The initial responses matched those
from the corresponding baseline seeds. These are paired observations
of the same model, with no estimate of general accuracy.

For beta.4 we repeated the known missing-formula seed 5 under each ID.
Both first reads skipped Formula B's equation. Both existing full-page
retries restored it, retained the source total of 20 and passed the sign
and limit checks. Neither page triggered a second retry.

The additional [function control](functions.tex) contains real subscripted
functions, an indefinite integral, a definite integral with different
limits (2 and 5), and a deliberately similar `f_0^1 x^2`. At seeds 0 and 4
under both IDs, all four imports preserved the initial response unchanged
and retained the integral from 2 to 5. The model itself misread the first
`f_0` as `f_6` and the final expression as an integral. This control checks
that Studio leaves those cases alone. They still need human correction.

## Repeat after the spacing fix

All six inline integrals passed the sign and limit checks. The fourth
focused read corrected the sign and upper limit on a page that still had
an unrelated coverage failure. Alias trial 3 placed the table data in a
math-mode `array`, so the probe flagged missing `tabular`. Path trial 1
on beta.4 skipped the entire equation twice. The path full probe returned
1 and the alias full probe returned 0. All 12 records are in
`before_display_change_imports`.

The final version also uses greedy decoding for the empty-label reread,
with a reminder to preserve visible integral signs and limits. It still
requires the rest of the page to match. No integral or bound is supplied
to the model. The first read keeps the original sampling and prompt.

## Final runs

| Default sampling | Correct signs before | Correct upper limits before | Both correct after | All checks after |
| --- | ---: | ---: | ---: | ---: |
| Path, inlines | 3/3 | 3/3 | 3/3 | 3/3 |
| Alias, inlines | 1/3 | 1/3 | 3/3 | 2/3 |
| Path, beta.4 | 3/3 | 3/3 | 3/3 | 3/3 |
| Alias, beta.4 | 3/3 | 3/3 | 3/3 | 2/3 |

Both initial full probes exited 0, including generic OCR and 4 smoke
plus 23 calculus model calls per ID. All 12 final default-sampling
imports retained the lower limit. The two additional focused reads each
recovered a sign and upper limit. Ten of 12 pages passed all checks.

Two later alias trials failed the separate table checks even though the
printed values survived. Inlines trial 2 used a math-mode `array`.
Beta.4 trial 3 placed `\hbox*{2pt}` before the Alpha row, so the row
matcher did not recognize `Alpha & 12`. Neither case triggered a retry.
The checks were left intact. Both appear as `INCOMPLETE` in the archive.
The original printed total of 20 survived all six beta.4 imports.

All eight final seeded imports passed. For each ID, seeds 0 and 4 recovered
the inline sign, seed 0 also recovered the upper limit, and seed 5 left
the correct inline page unchanged. On beta.4, seed 5 restored the missing
display through the full-page retry. These records are in
`final_seed_checks`. They reuse seeds from the paired series above.

## Reproduction

- Base commit `c90b00945a0320dcdc4d3fd945b12d73b55defff`, Apple Silicon,
  llama.cpp 1.2.0 build 13368, MiniCPM-V 4.7 1B Q4_K_M and F16 projector.
- Follow the [server and full probe instructions](../v47-1b-ocr-coverage-01/README.md#reproduction).
  Use a fresh output directory, once with the server-reported GGUF path
  and once with `--alias minicpm-v4.7-1b-q4_k_m`. For each server run
  two further passes over both `STUDIO_FIXTURES` via `probe_studio_ocr`.
  These runs set no seed. Each full probe also covers the generic CLI
  and two repair arms. The additional passes run Studio only.
- For the paired observations, use the [seed wrapper](../v47-1b-ocr-formula-01/README.md#reproduction)
  with `range(6)` and `inlines-01.png`, then seed 5 and
  `beta4-acceptance/page.png`. The wrapper adds the seed to real HTTP
  calls. Production requests do not set it. The initial seed series
  predates the change to the empty-label retry. Final seed checks
  use 0, 4 and 5 on inlines and 5 on beta.4 under each ID.
- To repeat the function control, copy `functions.tex` into a separate
  directory, run `tectonic functions.tex` and
  `pdftoppm -png -singlefile -r 150 functions.pdf functions`. Import the
  PNG through `LocalRuntime.import_document` with the same wrapper at
  seeds 0 and 4. Compare the raw text with the candidate and the source.
