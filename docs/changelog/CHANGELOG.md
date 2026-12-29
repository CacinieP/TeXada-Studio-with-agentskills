# Changelog

> 中文版本矩阵、各版本独立发布说明与子模块变更索引见 **[版本发布与变更日志总览](README.md)**；最新正式版说明见 **[TeXada Studio v0.1.9](../releases/v0.1.9.md)**。

## 0.1.9 — 2026-12-30

- Improve MiniCPM-V 4.7 1B full-page OCR, missing labeled equations and definite integrals (#123, #125, #127).
- Flag possible omissions and symbol disagreements. Offer reviewable column declarations for simple OCR tables without changing printed values (#128).
- Check compiled PDF files, logs, references and comparable label numbers. Preview pages beyond 60 on demand.
- Add an offline OCR replay and a CLI for reconciling source batches and proof pages.

## 0.1.8 — 2026-12-13

- Locate both ends of crossed LaTeX environments and report stray group endings (#112).
- Batch formula checks, isolate individual failures and distinguish parser limits from repairable syntax (#121).
- Restrict render and crop artifact names to their output directories (#120).

## 0.1.7 — 2026-12-07

- Use the ModelBest API name consistently in the Agent panel, key prompts, activity logs and exported review reports.

## 0.1.6 — 2026-12-07

- Add per-job ModelBest MiniCPM5-15B-A2.5B assistance for unresolved formula fragments, with local validation, offline compilation and review before adoption (#113).
- Restore inline math boundaries in editable OCR candidates for isolated simple equations while retaining the original transcription and image (#113).
- Bundle offline fonts for standard article sizes, including large headings (#109).

- Multi-page OCR review keeps page corrections when merging or splitting selected pages. Custom edits to the combined document can be saved separately (#107).

## 0.1.5 — 2026-12-01

### Added

- **Studio OCR source-image review (#103)**: The OCR review dialog now displays the exact persisted input image beside the LaTeX candidate, with page switching for multi-page imports. A token-protected `/api/studio/import/{import_id}/page/{page}/evidence` endpoint reuses `LocalRuntime.get_page_evidence()` and its hash/dimension/path checks, returns `Cache-Control: no-store` and `X-Content-Type-Options: nosniff`, and never calls the model or regenerates evidence. Missing, changed or unreadable evidence is shown explicitly instead of silently falling back to re-recognition.

### Fixed

- **macOS Homebrew fallback discovery and desktop ready-tool controls (#101)**: `webui/tool_fetch.py` now falls back to `/opt/homebrew/bin` and `/usr/local/bin` when a macOS GUI app starts under `launchd`'s stripped `PATH`, returns `method: "existing"` when Poppler is already bundled/available without Homebrew, and returns the resolved Homebrew `bin` directory so `/api/studio/tools/install` activates it in the current session immediately; `webui/studio.html` synchronizes `#btnInstallTools`, `#btnInstallPoppler`, and `#installToolsHint` with `config.tools` so bundled/ready desktop tools display `Tectonic 已就绪` / `Poppler 已就绪` (disabled) instead of misleading install prompts.

### Changed

- Bump desktop bundle metadata to `0.1.5` (macOS `CFBundleShortVersionString` `0.1.5`, build `10`; Windows `0.1.5.0`).

## 0.1.4 — 2026-11-26

### Fixed

- **Conservative TeX cleanup: stop `unexpected_math_close` from hiding unclosed commands, preserve deterministic zero-width stripping alongside structural deficits, and forward full cleanup diagnostics (#96)**: `harness/docforensics/tex_cleanup.py` now suppresses `unclosed_commands` only when tail-masking math diagnostics (`unclosed_math`, `mismatched_environment`) are present so unclosed single-line prose/preamble commands (`\author{...`, `\section{...`) are still detected and repairable alongside stray `\]` delimiters. Added `strip_zero_width_candidate` and `assess_zero_width_cleanup` so conservative zero-width format noise (`\ufeff`, `\u200b`, `\u200c`, `\u200d`) outside comments, opaque blocks, and math spans is stripped before model cleanup (avoiding false `unauthorized_cleanup_change` rejections on invisible echoes) and retained deterministically when model cleanup is unavailable or rejected; `repair_context.checker.reason` now summarizes all detected cleanup issues rather than only the first item.
- **MiniCPM 1B Skill routing, JSON Schema enforcement, and bounded structural cleanup choices (#96)**: When running against the `1b` GGUF runtime (`minicpm-v4.7-1b-q4_k_m`, including externally reused `llama-server` processes), `webui/local_runtime.py` constrains `select_skill` via numbered choices (`select_skill_choice` with strict `json_schema`), attaches strict `json_schema` `response_format` contracts to `repair_table` and `repair_cleanup`, and resolves multi-deficit or unclosed-environment cleanup through bounded per-deficit closure choices (`studio_cleanup_choices`, preserving inner-before-outer `\end{...}` order for nested environments) while keeping full zero-trust host verification in `assess_cleanup_candidate`.
- **Compiler log path redaction and upgrade-safe static asset revalidation (#96, #97)**: `webui/app.py:_studio_compile` strips internal `STUDIO_STATE/builds/...` host directory prefixes from compiler logs after extracting line diagnostics so local filesystem paths never leak into `#pvLog`, `#joblog`, or exported `.audit.md` reports, and `/static/editor/*` + `/static/brand/*` now emit `Cache-Control: no-cache` so persistent desktop WebView caches revalidate CSS/JS assets across `.app` upgrades.
- **Studio review lifecycle, historical report export, Undo/Redo synchronization, connection badge persistence, and keyboard navigation (#97)**: Editing source text after candidate generation now disposes the expired `diffEditor` and hides `#tab-diff`; clicking historical jobs whose source changed or already has a review decision updates the read-only compile/review summary and exports that job's `.audit.md` report under its own document name without auto-opening a closed Agent drawer; opening or switching documents immediately resets stale `#probCount`, `scrollTop`, and cursor position (`1:1`) with Monaco `stickyScroll` disabled; adopting a candidate focuses the editor and wires `⌘/Ctrl+Z` + `⌘/Ctrl+⇧+Z` (`⌘/Ctrl+Y`) to re-sync `#reviewHint` and re-run `analyze()`; `保存设置` preserves verified `已连接` / `未连接` availability when `base_url` and `model` are unchanged; Command Palette (`⌘⇧P`) `Enter` swallows synthetic `keyup` button activation so newly opened dialogs (`转到章节` / `从模板新建`) stay open with `ArrowUp`/`ArrowDown` list navigation; and `#btnRefreshJobs` renders as a compact inline `24px` icon button.

### Changed

- Bump desktop bundle metadata to `0.1.4` (macOS `CFBundleShortVersionString` `0.1.4`, build `9`; Windows `0.1.4.0`).

## 0.1.3 — 2026-11-25

### Fixed

- **Model runtime: ship self-contained `llama-server` backends on macOS, gate out-of-bundle dylib leaks, and surface fresh startup errors (#90, #92)**: `desktop/build_bundle.py --with-llama-server` detects Homebrew dynamic-backend `ggml` builds (whose `libggml-*.so` plugins live under `/opt/homebrew/.../libexec` and fail under Hardened Runtime or on clean Macs) and stages the SHA-256-pinned official `llama.cpp` `b12631` macOS arm64 runtime (`libggml-metal`, `libggml-blas`, `libggml-cpu` linked directly into `tools-lib`), then verifies `llama-server --list-devices` under `DYLD_PRINT_LIBRARIES=1` to reject both `(none)` backends and any out-of-bundle library load. When a managed model fails to start, `webui/managed_models.py` scans only the `model-server.log` bytes written during that launch attempt so stale errors from earlier runs are never misreported.
- **A missing or dying model endpoint no longer silently burns the planner or default repair budget (#91, #92, #93, #94)**: `/api/studio/fix` probes the configured loopback model first; when it is unavailable the job logs `模型服务不可用：…` and continues with deterministic repairs only. Mid-job transport failures abort both constrained planning (`provider_unavailable`, `PLANNER_ABORTED`) and the default non-planner repair pipeline (`_apply_fixes` / `_apply_table_fixes` / `_apply_cleanup_fixes`, emitting `PROVIDER_ABORTED` while preserving subsequent deterministic repairs) after two consecutive errors, recording sanitized HTTP status + provider messages (redacting URLs, credentials, and long tokens). `_studio_job` exposes a structured `model_warning` that Studio surfaces directly in `#reviewHint` and toast notifications even while the bottom log drawer is collapsed.
- **Broader offline macro coverage and complete TeX cache upgrade seeding (#92, #93, #94)**: `scripts/prepare-local-tex.py` gains a `packages` specimen that pre-warms geometry, hyperref, xcolor, enumitem, mathtools, booktabs, longtable, array, multirow, tabularx, makecell, caption/subcaption, cleveref, float, setspace, fancyhdr, titlesec, parskip, ragged2e, listings, ulem, microtype, etoolbox, csquotes, textcomp, lmodern, bm, mathrsfs, cancel and tikz, and the offline check now names the missing `.sty` files. `desktop/app.py:seed_tex_cache()` now also atomically seeds missing `bundles/data/*.index`, `bundles/data/*.prefetch`, `bundles/hashes/*`, and `formats/*.fmt` into pre-existing cache directories without overwriting user files.
- **Windows non-UTF-8 subprocess decoding hardening (#93, #94)**: Enforce `encoding="utf-8", errors="replace"` across `pdfinfo`, `llama-server --version`, `_compile_latex`, and `_run_pipeline` (plus Windows `CREATE_NO_WINDOW` in `_run_pipeline`) so non-ASCII PDF metadata or compiler logs never trigger unhandled `UnicodeDecodeError` HTTP 500 errors.

### Changed

- Bump desktop bundle metadata to `0.1.3` (macOS `CFBundleShortVersionString` `0.1.3`, build `8`; Windows `0.1.3.0`).

## 0.1.2 — 2026-11-24

### Fixed

- **Desktop native exports, persistent preferences, unsaved-close guard, and macOS Edit Undo/Redo (#54, #81, #85)**: Enable `pywebview` download handling and expose a minimal `_DesktopBridge` (`save_file` with native save dialog and atomic overwrite; `set_edit_state` for unsaved-close protection and menu validation); persist WebView preferences in a private `0o700` `webview-storage` directory with Chinese desktop localization; inject macOS native `Edit → 撤销 (⌘Z)` / `重做 (⇧⌘Z)` menu items routing to `window.TeXadaStudioHistory` (distinguishing Monaco vs native inputs vs open modal dialogs) while preserving bounded `SIGTERM` exit (`returncode == 0`), cleaning up the POSIX wakeup pipe, and caching PyObjC helper classes.
- **Complete offline TeX pre-warming and clean built-in templates/samples (#82, #86)**: Expand `scripts/prepare-local-tex.py` to pre-warm `ctexart`, `ctexbeamer`, `article` (`10pt`/`11pt`/`12pt`), `amsthm`, `geometry`, `amsmath`, `amssymb`, `graphicx`, `booktabs`, and 11pt/12pt scriptsize math fonts (`cmmi8`/`cmsy8`/`cmmi6`); switch `samples/docs/exam-01.tex` and `samples/docs/report-01.tex` to `\documentclass[UTF8,fontset=fandol]{ctexart}` so bundled offline TeX compiles them without missing system fonts; clean built-in templates (`lecture-notes`, `exam-paper`, `english-article`) so all 5 templates analyze with zero false-positive warnings; and expand macOS and Windows isolated CI smoke tests to compile all 5 built-in templates plus representative samples strictly offline (`--untrusted --only-cached`).
- **Studio diagnostics, candidate compile feedback, model selector sync, and board diff (#83, #88)**: Label `cleanup` problems as `"文档清洗"` instead of `"表格合计"`; drive candidate compile status and report export from `compile_ok ?? ok` with neutral styling for `NOT_CHECKED`, PDF-only preview fallback when `pdftoppm` is absent, and explicit compile-error surfacing on candidate failure; synchronize the Settings managed-model selector (`#managedModel`) with the active running profile without overwriting manual selections; and fix the reversed `diffSpans` argument order in `webui/index.html` so the repaired-formula column displays repaired tokens instead of original tokens.
- **Cross-platform runtime, Windows diagnostics, UTF-8 stdio, corrupt-config recovery, and CLI routing (#84, #87)**: Parse Windows drive-letter and relative TeX error locations in `_source_compile_error`, merge non-empty `stderr` + `stdout` in `_studio_compile`, strip `.tex` safely via `removesuffix(".tex")`, enforce UTF-8 decoding with `errors="replace"` and `CREATE_NO_WINDOW` across formula/table/harness checker subprocesses plus `sys.stdin` UTF-8 setup in `desktop/windows_entry.py`, recover cleanly from corrupt `local-runtime.json` in `scripts/run-local-studio.py`, and initialize `self.skill_root` in `LocalProvider`.

### Changed

- Bump desktop bundle metadata to `0.1.2` (macOS `CFBundleShortVersionString` `0.1.2`, build `7`; Windows `0.1.2.0`).

## 0.1.1 — 2026-11-22

### Added

- Land the source-preserving AgentSkills repair execution pipeline across `doc-formula-verify` (`1.4.0`), `doc-table-audit`, and `latex-cleanup` (`0.2.3`): deficit-gated order-preserving structural delimiter insertion in `assess_candidate`, Studio model-assisted table repair (`repair_table`) for incomplete total rows, and `latex-cleanup` catalog/planner integration (`check-cleanup` → `cleanup-document`) for zero-width noise removal and unclosed non-math command/environment repairs (#76, #78).
- Add Windows x64 full-stack runtime bootstrap, dual-OS CI matrix (`ubuntu-latest` + `windows-latest`), `scripts/start-local-studio.bat`, and self-contained Windows portable desktop bundle (`desktop/build_windows_bundle.py`, `desktop/windows_entry.py`, and `.github/workflows/windows-bundle.yml`) shipping PyInstaller + Edge WebView2 + pinned `tectonic.exe` (`0.17.0`), prewarmed `tex-cache`, Poppler Windows (`26.09.0-0` with `Library/bin` and `share/poppler` CJK maps), and `llama-server.exe` (`b12631`) (#77, #79).

### Fixed

- Block math-meaning tampering in structural delimiter insertion (digit/decimal literal splitting, operator precedence inversion after `\cdot`/`*`, interior boundary guessing across juxtaposed atoms, and mismatched `\left`/`\right` pairs), enforce single-line non-math command closures with `mask_opaque` tabular range isolation in `tex_cleanup`, and dynamically scale `max_tokens` for table and full-document cleanup completions (#78).
- Replace Windows-unsafe `os.kill(pid, 0)` and static `os.getppid()` orphan checks with Win32 `OpenProcess(SYNCHRONIZE)` + `WaitForSingleObject`, use Winsock `socket.socketpair()` for the Windows desktop termination watchdog while keeping `os.pipe()` on POSIX, reject NTFS reserved device names (`CON`, `PRN`, `AUX`, `NUL`, `COM1..9`, `LPT1..9`) and `st_ino == 0` false alias matches in `document_store`, and suppress console flashes (`CREATE_NO_WINDOW`) for Windows background tool invocations (#79).

### Changed

- Bump desktop bundle metadata to `0.1.1` (macOS `CFBundleShortVersionString` `0.1.1`, build `6`; Windows `0.1.1.0`) and update Studio's Poppler install controls and documentation for both macOS and Windows.

## 0.1.0 — 2026-11-22

### Fixed

- Bundle a Poppler C++ page renderer and `poppler-data` character maps in the self-contained macOS app so Chinese and CJK PDF previews render without external Homebrew data (#61, #62), and combine Poppler and optional `llama-server` dylib relocation in a single signing pass.
- Tighten formula, matrix, and scanner checks (`\left`/`\right` pairing, duplicate scripts, matrix/`cases` outer and cell syntax, nested `$` inside `\text{...}`, one-sided limit superscripts `0^+`/`0^-`, immediate stop on model abstention, and anchor-guard exit codes) and align post-planner deterministic fallback node IDs and line numbers after multi-line edits (#63, #71, #73).
- Match table-total row labels (`合计` / `总计` / `total`) exactly without substring false positives, preserve comment-masked table edits, fix multi-row Monaco LaTeX snippet backslash escaping, normalize macOS APFS/NFD filenames, and isolate per-document Studio build directories (#64, #65).
- Harden macOS desktop and managed-model process hygiene: preflight loopback port availability, capture `SystemExit`, write `0o600` `session.json` and `model-server.log`, scrub credentials/proxies from spawned `llama-server` environments, route active managed models in image/PDF imports, and skip `destroy()` on unshown `pywebview` windows during early `SIGTERM` (#66, #73, #74).
- Studio PDF imports now save selected pages as one batch when splitting. A filename conflict leaves the current review and every existing document intact. Saving advances the next import to the following source page.
- Show the relevant TeX error and source location when compilation fails, and keep the complete log available. Select a diagnostic to jump to its source line (#57, #58).
- Keep the editor open when Agent repair makes no changes. Show the actual check result and keep the report available for export (#55, #56).
- Stabilize model settings when discovery requests finish out of order, and bundle loader-relative native library dependencies with the macOS tools.
- Studio's repair line now honors `REPAIR_MODEL` with priority over `VLM_MODEL`, matching the harness CLI routing contract, and `/api/nodeinfo` exposes the resolved `repair_model` and `ocr_model` so CLI and Studio report the same per-task models (issue #23).
- Exit within a bounded time when the macOS app receives SIGTERM/SIGINT while its Cocoa event loop is running. Python-level signal handlers only run when the main thread executes Python bytecode, so `webview.start()` could swallow the signal and leave the process alive after termination (#50). An NSTimer signal pump now lets `_on_terminate` close the window through the normal cleanup path, and a `signal.set_wakeup_fd` watchdog cleans up and force-exits as a fallback.
- SIGTERM during app startup (after the backend answers but before the window registers its closer) used to re-raise the signal and exit with code -15, breaking the bounded `returncode == 0` termination contract; the termination action now runs the cleanup hook and exits 0 for SIGTERM at any point after handlers are installed, while SIGINT keeps its default semantics.

### Added

- Download and launch Studio-managed MiniCPM-V 4.7 1B or 35B-A3B models in Local Models. Both use the pinned OpenBMB Q4_K_M weights and matching F16 vision projector. Keep the existing loopback endpoint available when the managed model stops (#60, #74).
- Undo and redo editor changes and adopted Agent repairs from the editor toolbar, the command palette, or keyboard shortcuts. History changes invalidate the previous PDF preview (#54, #56).

- E2E release acceptance driver `scripts/e2e_release_check.py`: preflight (venv Python, LaTeX toolchain, served model names must match the contract names exactly), E2E-1 compile scenario (real tectonic build + PDF fetch), E2E-2 repair scenario (deterministic delimiter correction, unchanged missing script, zero model calls), and evidence records under `docs/evaluation-results/e2e-release-01/`.
- Model-routing contract tests: `OCR_MODEL` environment routing and the `--model` CLI default in doc-ocr-extract, `REPAIR_MODEL` priority through the Studio provider/pipeline surface, and default-literal consistency across the repair, Studio and OCR lines.
- Native integration verification for termination: a real Cocoa window receives SIGTERM and must exit gracefully within bounds (including via the window-closer cleanup path), plus watchdog unit tests for deadline and second-signal behavior.

### Changed

- Leave missing or ambiguous subscripts and superscripts for review. Offer deterministic delimiter and brace repairs when the source supports them.
- Check the row and column shape of common matrix and cases environments.
- Preserve local OCR error messages in the import panel.
- Warm the nested-math font needed by the offline compiler and seed missing resources when upgrading an existing cache.

## 0.2.0-beta.4 — 2026-11-11

### Added

- Convert explicitly reviewed OCR lines into formula/table/text layouts with source hashes, pending-item blocking and resumable CLI checks.
- Bind operator-provided pixel regions to original PNG bytes, and retain source snapshots, annotated/zoom previews and original transcription in portable review reports.
- Route truncated, unconfirmed, refused, non-text and suspect-character OCR output into structured review items without inventing confidence scores.
- Offer an explicit `--profile minicpm-ocr` for official recognition prompts/decoding, while retaining generic transport defaults.
- Retry transient stapler exit 68 for both ticket stapling and validation, up to three attempts; permanent failures retain their exit status.
- Archive a real local dedicated-OCR and separate Studio V4.7 smoke run on an original mixed-content page, including manual formatting/syntax review, rejected/accepted table repair, source-change blocking and exports.

### Distribution and validation

- Set the macOS app build number to 4; short version remains 0.2.0.
- 587 local Python tests and four JavaScript suites pass. Full observations and limitations: [beta.4 acceptance](../evaluation-results/beta4-acceptance-01/README.md). One synthetic page and agent review do not establish OCR accuracy or independent human adjudication.

## Earlier development log

### Fixed

- Keep a failed Tectonic run in the preview and repair logs when its output is not valid text for the process locale. Non-UTF-8 bytes are replaced instead of aborting the request with `UnicodeDecodeError` or HTTP 500.
- Point the self-contained macOS app at `AppIcon.icns`. py2app left `CFBundleIconFile` on `PythonApplet`, so Finder showed the default applet icon.
- Re-sign the self-contained app after the icon plist edit. Changing `Info.plist` invalidated the py2app signature, so `codesign --verify --deep --strict` failed on a fresh build.

### Added

- Produce a notarized DMG in CI when signing secrets are configured: the bundle workflow imports a Developer ID Application certificate into a temporary keychain, signs the app with a hardened runtime and timestamp, notarizes and staples it, then builds/signs/notarizes/staples a UDZO disk image (with an /Applications symlink) and gates it through `spctl`; without secrets it falls back to the unsigned zip artifact.
- Add a CI build for the self-contained desktop app: a macOS arm64 workflow installs the pinned Tectonic release and Poppler, prepares the TeX cache, runs `desktop/build_bundle.py`, smoke-tests the bundle in an isolated environment (stripped PATH/HOME, offline compile against the bundled cache), then uploads a ditto-zipped artifact with a SHA256 checksum.
- Ship a fully self-contained macOS app: `desktop/build_bundle.py` freezes the Python runtime, server dependencies, Tectonic, the TeX resource cache and Poppler (with a hand-rolled dylib collector that rewrites load commands and re-signs ad hoc) into one `TeXada Studio.app`; the backend runs as an in-process thread so quitting the window leaves nothing behind. License audit for every bundled component ships as `desktop/licenses-audit.md`.
- Add PDF page-splitting OCR import: the import dialog gains a start-page field, the review dialog lists per-page candidates that can be excluded or split into one document per page, and a continuation button batches the remaining pages of long PDFs.
- Add one-click Poppler install (macOS): a second settings-dialog button and `tool_fetch.install_poppler` drive `brew install poppler` explicitly, mirroring the pinned Tectonic bootstrap.
- Add an optional macOS desktop shell: a locally generated `TeXada Studio.app` opens the private entry in its own WKWebView window, reuses a running session or starts (and cleanly reclaims) its own backend, with orphan detection so a force-killed window never leaves a stray server behind.
- Add one-click Tectonic bootstrap: a settings-dialog button and `scripts/install_local_tools.py` download the pinned official release (`tectonic@0.17.0`), verify its SHA256, install to `~/.texada/bin`, and make it available to a running session without restart; the launcher prepends that directory to PATH.
- Expand the local Monaco snippet pack from 25 to 82 entries, adding amsthm theorem-class environments, matrices and determinants, cross-references, accents, adaptive delimiters and common Greek letters and math symbols.
- Add five offline document templates (blank article, lecture notes, exam paper, Beamer, English article) with a picker reachable from the sidebar and the command palette; blank new documents now come from the same template module.
- Highlight TeX's modular building blocks with dedicated token classes: sectioning commands (bold blue), preamble and definition directives including `\input`/`\include` file splits (violet), and cross-references with their keys (`\label`/`\ref`/`\cite`, teal) join the existing keyword/comment/math coloring in the shipped theme.
- Fold documents by TeX structure: a local folding provider pairs `\begin`/`\end` environments and closes sections at the next heading of the same or higher level, ignoring commented-out structure and verbatim content; unterminated environments fold to the end of the document.
- Refresh the bilingual repository entry with a current synthetic-workspace screenshot, local deployment/troubleshooting guides and source distribution checksums with per-file manifests.
- Add a Studio operation Skill and current AgentSkills guide; align formula, table, OCR-input and reporting instructions with the local Web UI and its review/version boundaries.
- Fresh local verification records for 2026-10-15, with installation and model-switch troubleshooting.

- Thirteen Studio documents, including eight original mathematics samples with extraction, syntax and compilation expectations.
- Twenty-seven checker cases, a casebook and reproducible evaluation reports.
- Formula Skill instruction loading, on/off comparison runs, per-candidate events and context-bound CLI resume.
- A continuous browser demo with real model waiting, candidate review, adoption, downloads and sample navigation; all narration uses one synthetic voice reference.
- `scripts/compile_studio_cases.py` to reproduce twelve archived compilation cases in a fresh output directory.
- Chinese and English setup guides, troubleshooting, contribution guidance and release materials.

### Changed

- Keep an unclosed display from swallowing the next `\[...\]` formula, and leave `\frac` / `\binom` unchanged when closing its braces would still leave a required argument missing.
- Restructure both READMEs for end users: add a consolidated Configuration section (model service with an Ollama reuse example, optional tools and TeX cache, editor preferences and local data) and move scanner boundaries, packaging and historical-material links into the documentation index and local guide.
- Reorganize documentation around setup, reproducible examples and implementation details; require Python 3.11+ for the Harness.
- Vendor Monaco 0.52.2 locally, preserve its MIT license and verify pinned package and file hashes.
- Use scoped signed cookies for editor assets and an explicit token for API access.
- Keep uploads and run outputs in `state/`; source packages contain committed files only.
- Adopt AGPL-3.0-only for project-authored material and retain separate third-party and dataset licenses.

### Fixed

- Prefer source-preserving deterministic formula repairs inspired by Math Agent; reject mathematical drift, retain unsupported/ambiguous input, and carry bounded rejection feedback across model retries. Apply the same scope policy in Studio, the constrained planner and CLI, with policy hashes bound to resume identity.
- Clear stale PDF pages and compiler logs when the source changes, and keep Safari IME confirmation from executing command-palette actions.
- Use TeX lexical context for single-formula handoffs and reject candidates that consume or escape the existing closing delimiter.
- Isolate damaged task history and reject incomplete candidate bindings or malformed review decisions without server errors.
- Classify invalid reference totals as input errors before attempting table repair.
- Run the JavaScript behavior and LaTeX cleanup suites in CI alongside the existing Python regressions.
- Preserve the editor until the user adopts a reviewed candidate; reset failed controls and discard stale file or preview responses.
- Fix empty diff panels, stale comparisons, hidden collapse controls and preview resizing.
- Reject partial LaTeX parses and malformed checker input; handle missing dependencies without issuing repair requests.
- Validate table structure and complete numeric cells, size Decimal precision to the input, and record only actual edits.
- Preserve rejected candidates, original table rows, process exit codes and bounded response excerpts in reports.
- Remove embedded deployment credentials, private paths and an unlicensed textbook extract from distributed source and reachable history.

Historical runtime results remain in [validation records](../validation.md); previous media are listed in the [demo archive](../demo.md).

## Local 35B profile and experiment archive (2026-11-08)

- Keep the current mainline editor, guarded OCR importer and revision-bound review flow; do not restore the obsolete Cline UI.
- Default local profile to verified MiniCPM-V 4.7 35B-A3B Q4_K_M, loopback port 18147; preserve saved/manual settings. Update auto-launch weight selection and document memory requirements.
- Preserve standalone MiniCPM-OCR candidate CLI, OpenAI-compatible transport, original synthetic OCR samples and historical three-variant evidence. Old-branch results do not validate the newer mainline repair implementation.

- Support explicit local profiles for both model sizes: default 35b-q4, optional 1b-f16 / 1b-q4, with variant-specific GGUF selection and isolated projector directories; preserve explicit server settings. Launcher regression: 20 tests passed.
