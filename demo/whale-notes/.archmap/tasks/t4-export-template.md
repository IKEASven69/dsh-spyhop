---
id: t4
title: 导出模板
type: 实现
stage: 待验收
tri: 可派发
planned: [F3]
actual: [F3]
files: [src/export.ts]
agent: 阿鲸
docs: [docs/runbook/release-checklist.md]
covers: [F3:A1]
evidence:
  - '{"cmd":"node --test src/export.test.ts","exit":0,"at":"2026-11-20T10:26:00+08:00","ref":"F3:A1","note":"终端留档 export-test-20261120.log"}'
  - '{"cmd":"node --test src/export.test.ts","exit":0,"at":"2026-11-20T10:26:00+08:00","ref":"F3","note":"功能级复跑同轮通过"}'
---

## 做了什么

- 导出统一走 escape 转义（& < > "），Markdown 与 HTML 两条路径共用。
- Markdown front-matter 固定字段序：id / title / updated / tags（有标签才落 tags）。
- 回收站里的笔记拒绝导出（exportNote 返回 null）。

## 待验收

完工证据已复跑全过（声明集 F3:A1 + F3），任务进待验收；等验收人按
docs/runbook/release-checklist.md 第 2/3 条勾选确认后改「验证中」。
