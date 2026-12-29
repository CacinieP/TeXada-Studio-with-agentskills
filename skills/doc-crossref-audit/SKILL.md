---
name: doc-crossref-audit
version: 1.0.0
description: Locate duplicate LaTeX labels, unresolved literal references and possible numbering drift in a single Studio build.
---

# 交叉引用与编号审阅

在仓库根目录对 [同一份编译结果](../doc-pdf-verify/SKILL.md) 运行以下命令。

```sh
python webui/pdf_audit.py path/to/build
```

1. 查看 JSON 中的 `checks.references`、`checks.numbering` 和 `findings`。根据 `line` 跳到对应源码行，优先核对重复标签与缺失目标。检查覆盖单文件中的字面 `label`、`ref`、`eqref`、`pageref`、`autoref`、`cref` 和 `Cref`。遇到条件、跨文件输入或动态键名时缩小检查范围，另行人工复核。
2. `compared_labels` 是与本次 `main.aux` 数字作过同层级比对的标签数。仅限带明确前缀和纯数字段的标签，如 `eq:3.1`、`prop:4.20`。没有同级辅助编号时查看 `partial`，没有适用标签时查看 `na`。数字比较为零时请勿声称已核实编号。
3. 对 `number_drift` 从首次错位处回看原稿和成品。检查漏题、计数器重置及作者的特殊编号。保持原标签和计数器不变，记录原因再提交修改建议。
4. 对照 PDF 的实际点击位置和目标上下文核实引用含义。脚本不执行宏展开、不跟随跨文件输入，也不证明链接落点或语义正确。
