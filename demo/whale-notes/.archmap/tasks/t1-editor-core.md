---
id: t1
title: 编辑器核心打磨
type: 实现
stage: 已归档
tri: 不修
planned: [F1]
actual: [F1]
files: [src/editor.ts, src/store.ts]
agent: 阿鲸
docs: [docs/guide/getting-started.md]
covers: [F1:A1, F1:A2]
---

## 做了什么

- store.ts 收敛为唯一 localStorage 写入口，其余模块全部改经它取数。
- 编辑器自动保存防抖 800ms；切换文档与关页前 flush，实测不再丢末次输入。
- updatedAt 统一由 store 盖章，调用方不许自带时间。

## 验收

F1:A1（场景：输入后约一秒落盘、重开页面还在）与 F1:A2（单元：防抖窗口内只落一次盘）
均已过，证据见提交记录与自测输出。
