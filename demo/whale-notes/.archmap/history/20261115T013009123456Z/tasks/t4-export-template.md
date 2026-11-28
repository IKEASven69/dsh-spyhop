---
id: t4
title: 导出模板
type: 实现
stage: 实现中
tri: 可派发
planned: [F3]
files: [src/export.ts]
agent: 阿鲸
docs: [docs/runbook/release-checklist.md]
covers: [F3:A1]
---

## 在做什么

- 导出统一走 escape 转义（& < > "），Markdown 与 HTML 两条路径共用。
- Markdown front-matter 固定字段序：id / title / updated / tags。
- 回收站里的笔记拒绝导出。

## 进展

转义与 front-matter 字段序已落地；待补失败用例与功能级复跑后提交完工证据。
