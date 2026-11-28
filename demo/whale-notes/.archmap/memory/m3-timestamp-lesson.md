---
id: m3
title: 时间戳只信自己盖的章
kind: 经历
sub: 教训
why: 2026-11-16 排查坑 p2 时发现一台设备系统时间快了 40 秒，「按更新时间收敛」差点判错方向
how: 文档时间戳一律由 store 统一盖章；排查同步问题时先核对各端系统时间，再查代码
life: 已确认
auth: 用户
inj: 按需
mounts: [feature:F4]
src: 2026-11-16 排查记录
verify: 1
vcmd: null
ver: 1
prev: null
was: null
---

教训本体：收敛算法没有 bug，bug 在输入（那台设备的时钟）。之后 ADR-001 的
「待澄清」里专门列了时钟校准项。
