---
id: m1
title: 提交前跑全量自测再推
kind: 项目策略
sub: 流程
why: 导出转义曾漏过一次（见坑库 p3 的近亲），全量自测 3 秒就能拦住
how: 每次提交前跑一遍编辑/搜索/导出自测；全绿才提交，红了先修再提
life: 已确认
auth: 用户
inj: 常驻
mounts: [feature:F1, feature:F3]
src: 2026-11-09 会话复盘
verify: 3
vcmd: null
ver: 1
prev: null
was: null
---

2026-11-09 定下，至今三次提交都照做，没再出过「改 A 坏 B」的低级回归。
