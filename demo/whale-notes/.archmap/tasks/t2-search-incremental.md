---
id: t2
title: 搜索索引增量更新
type: 重构
stage: 验证中
tri: 需人工
planned: [F2]
files: [src/search.ts]
agent: 待派发
docs: [docs/specs/search.md, .archmap/specs/s1-search.md]
covers: [F2:A1]
---

## 现状

索引随每次落盘整表重建（百篇内 < 5ms）。需求 s1 的验收已按现状跑过一遍（场景通过），
但真实用户到了千篇量级后每次击键重建会卡——增量更新方案（按文档 id 局部摘除/插入）
已有草案，尚未动工。

## 为什么需人工

增量会引入「索引与存储短暂不一致」的窗口，需要拍板一致性口径（容忍半秒内搜索结果
略旧，还是加锁）。演示规模两可，需要人来定方向。
