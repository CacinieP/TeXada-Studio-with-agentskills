---
name: doc-book-retypeset
description: Track a single PDF across Studio OCR imports, check page gaps and joins, and record human comparisons of a marked TeX manuscript and a rendered PDF. Offline source-checkout CLI.
---

# 书稿逐页校勘

在源码仓库根目录运行。需要 Python 3.11+ 和 PATH 中的 Poppler `pdfinfo`。使用同一本 PDF 的 Studio 导入目录，保留每个 `candidate.json` 旁的 `source.pdf` 和 `pages/` 原图。无需模型。工具只读输入，进度 JSON 输出到标准输出。

1. 将各批次校订后的正文放入同一份 `.tex`。保留 Studio 自动生成的独占一行的 `% Source page 1 — OCR candidate; review against original` 等注释，页码为从 1 开始的原 PDF 物理页。检查批次接缝的跨页公式、条件、脚注及重复段落。按内容决定是否保留分页命令。
2. 给出全部批次与稿件，生成初始进度。可稍后再加 `--pdf`。检查 `pending`、各页的 `batches`（命令行批次序号）和 `tex_lines`。若两个批次覆盖同一页，先核对重叠内容，再选择不重叠的批次。
3. 对照原页和源码逐式检查遗漏与增添。只记录人已明确核实的项目。检查编译成品时，从成品反查原页，记录实际落点。不要依据 OCR、通过编译或估计页码自动确认。
4. 续审时传入全部输入和上一份记录，输出到新文件。不要把输出重定向到输入或上一份记录。仅保存在本地。

以下示例假设每批处理一页，原页 1 对应成品第 1–2 页，原页 2 对应成品第 2–3 页。第二条命令仅示范人工核实完毕后的登记方式。

```sh
python skills/doc-book-retypeset/scripts/book_review.py --tex book.tex --pdf book.pdf batch1/candidate.json batch2/candidate.json > review-1.json
python skills/doc-book-retypeset/scripts/book_review.py --tex book.tex --pdf book.pdf batch1/candidate.json batch2/candidate.json --previous review-1.json --source-ok 1 --source-ok 2 --join-ok 1 --proof 1:1-2 --proof 2:2-3 --strict > review-2.json
```

- `--source-ok N` 确认原页 N 和 TeX 内容。修改相应页段或公共导言，相关确认失效。
- `--join-ok N` 确认原页 N 到 N+1 的接续。两页在同一批次也要核对。任一页内容变化后重核。
- `--proof N:FIRST[-LAST]` 确认已核原页在成品 PDF 的连续页段。多个原页的范围可重叠。TeX 或 PDF 字节变化后，所有成品确认失效。省略 PDF 时本次输出不保留成品确认。
- `--strict` 在尚有未核项、缺页、重复页、页序异常或未覆盖的成品页时返回 1。普通进度报告可在有待审项时返回 0。输入错误、文件不匹配或缺少工具返回 2。用 `complete` 查看登记是否齐全。

工具比较导入时保存的原件和页图哈希，按注释划分页段。请使用可信的本地导入和审阅记录。哈希只用于检测变更。工具不解析 TeX 宏、不验证 PDF 与源码的构建关系，也不能认证审阅者身份、证明转写正确或自动拼接书稿。额外的成品页若无对应原页会保持待核状态。
