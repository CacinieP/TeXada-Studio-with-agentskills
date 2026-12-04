# Multi-page OCR correction and export

On macOS arm64, Chrome opened Studio from source in an empty workspace. A local llama-server loaded MiniCPM-V 4.7 1B Q4_K_M with its vision projector. The [two-page PDF](source.pdf) was generated for this check. Both imports below used actual inference through the Studio file picker.

1. Select the PDF and allow three pages. The two source images opened. The model returned `First page: a + 1 = 3.` and `Second page: b + 2 = 5.`.
2. In the page editor, enter `Reviewed alpha: $a+1=3$.` on page 1 and `Reviewed beta: $b+2=5$.` on page 2. Switch pages, exclude page 1, then include it again. [Review dialog](review.png).
3. Name the output `review-split.tex` and split it. Read the two saved files from the workspace. Each contained its own corrected body.
4. Open the import panel and select the same file again. Chrome emitted a file-input cancel event. The panel stayed open. Repeat the corrections, switch to full-document mode, and change `Reviewed alpha` to `Merged alpha`. Split became disabled.
5. Save as `review-merged.tex`. The saved source contained the two corrections with one page break. Export the compiled PDF through the toolbar. Poppler reported two pages and extracted “Merged alpha: a + 1 = 3.” on page 1 and “Reviewed beta: b + 2 = 5.” on page 2.

Chrome reported no uncaught page errors. The input exercises correction persistence and PDF output. OCR accuracy on complex or handwritten material remains open in #24. Run `node webui/test_studio.cjs` for the offline checks including save-conflict retry and confirmation before discarding full-document edits.
