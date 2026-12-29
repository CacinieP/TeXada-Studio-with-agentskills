# Studio OCR integration after mainline reconciliation

The current Studio already has a local image/PDF import workflow through
`/api/studio/import`, with image validation, page selection, preview, candidate
review and explicit document creation. Its existing version/dirty-document
guards remain authoritative. This change does not restore the older PNG-only
`/api/studio/ocr` endpoint or replace the current editor with the obsolete page.
See [local Studio](../local-studio.md) for the current interface and API.

For MiniCPM-V 4.7 1B, a standalone formula label immediately before a table
can trigger one additional transcription of the original page. Studio compares
the surrounding contents and selects one complete response for review.
If the comparison fails or the second request fails, Studio keeps the first
candidate and flags the gap. [Issue #124 observations](../evaluation-results/v47-1b-ocr-formula-01/README.md)
include both responses for every successful retry.

When there is no label gap, a single explicitly named definite integral with
a suspect sign or missing bound can trigger a focused image read. Only a
matching expression with both limits can supply the operator and bounds in
the editable candidate. The full-page `raw_response` stays intact, and
`integral_retry` records the focused response or error. Both retries use
greedy decoding and share a limit of one extra request per page. See the
[integral checks](../evaluation-results/v47-1b-ocr-integral-01/README.md).

The independent `skills/doc-ocr-extract/scripts/ocr_extract.py` CLI is retained
for MiniCPM-OCR experiments. It supports OpenAI-compatible transport and an
explicit Ollama fallback, with its own candidate-only contract and archived
synthetic source. It is not substituted for Studio's existing guarded importer.

The default local Studio profile is MiniCPM-V 4.7 35B-A3B Q4_K_M on a loopback
llama.cpp service. The earlier [three-variant comparison](../evaluation-results/v47-local-comparison-01/README.md)
used the old branch's prompt/provider and remains historical evidence; it must
not be presented as acceptance results for the newer mainline repair guards.
