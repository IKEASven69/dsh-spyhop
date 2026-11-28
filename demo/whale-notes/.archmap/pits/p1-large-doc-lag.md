---
id: p1
title: 大文档输入卡顿
state: 已修
mounts: [feature:F1, file:src/editor.ts]
src: 会话「坑=」标记
verify: 2
life: 已确认
why: 每次击键都全量序列化整库写 localStorage，千行文档输入明显掉帧
how: 改成防抖 800ms 合并落盘；store.update 只序列化一次全量，编辑中不再逐键触发
vcmd: null
---

## 经过

2026-11-12 首次记录：粘贴 3000 行文本后输入延迟肉眼可见。定位到 editor 的 input
处理逐键调用 store.update（每次全量 JSON 序列化 + localStorage 写）。

2026-11-13 修复后记第一次验证：千行文档连续输入 60fps 不掉帧。
第二次验证：防抖窗口内快速切换文档，末次输入不丢（flush 兜底）。
