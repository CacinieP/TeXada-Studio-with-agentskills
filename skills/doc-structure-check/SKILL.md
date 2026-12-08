---
name: doc-structure-check
description: Locate crossed or mismatched literal LaTeX environments and extra explicit group endings in the current Studio document. Use for read-only, offline pair diagnostics.
---

# 文档结构检查

在 Studio 打开目标 .tex 文件，选择“检查”。在问题面板点击“结束”定位到错误命令，再点击“开始”查看当时尚未结束的环境。孤立结束符只有一个位置。查看第一处错误并重新检查，可避免按级联报错修改源文。

宿主可将当前编辑缓冲区作为 JSON 字段 `content` 发送到 Studio 已认证的本地 `POST /api/studio/analyze`。读取 `problems` 中 `type=structure` 的条目，`line`、`column` 和可选的 `related` 使用从 1 开始的行号和 UTF-16 列号。普通正文环境漏闭合和公式边界由同一响应中的 `cleanup` 和 `formula` 条目报告。

检查仅分析当前文件内可见的字面命令。跳过注释、已知逐字区域、宏定义体和数学内容。遇到条件分支、跨文件输入、动态环境名、catcode 变更或定义中生成结构命令时，停止推断后续配对。自定义命令的名称不构成配对证据。遇到这些情况，应结合主文件的编译日志核对。检查结果供定位使用，保留原始源码。
