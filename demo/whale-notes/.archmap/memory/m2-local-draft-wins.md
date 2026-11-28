---
id: m2
title: 同步以本地草稿为准
kind: 项目模型
sub: 同步
why: ADR-001 拍板「本地优先」；演示场景里用户正在编辑的一侧永远是最重要的
how: 解释或修改同步行为时，按「同刻不动、新时刻赢、本地同刻赢」三层规则回答；远端旧版本不得覆盖本地新内容
life: 已确认
auth: AI 推断
inj: 按需
mounts: [feature:F4, file:src/sync.ts]
src: ADR-001 代码走读归纳
verify: 1
vcmd: null
ver: 1
prev: null
was: null
---

与坑库 p2（同步重放丢标签）互为印证：p2 的绕过补丁本质就是「本地多出的内容不让远端抹掉」。
