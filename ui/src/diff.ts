/**
 * 改动影响入口的纯函数（M2 第 9 轮，PLAN D14 / 契约 §diff；方向反转 D34）+ 0.2.0 P7
 * 「改动窗口与写前快照对照」（Diff 区域图数据源）。
 *
 * 职责边界：受影响闭包 BFS 在内核（POST /api/diff/affected，与画布亮灯波及同一份图同一套
 * 算法语义——入边方向「谁引用我谁受影响」，禁止另写第二套遍历）；这里只做「端点响应 →
 * 亮灯渲染输入」的映射与入口表单的形态校验。点亮集合的来源从「用户选中」换成「改动集」，
 * 渲染层不发明新东西：改动集本体进 wave 图取 0 层（= 改动源头，涟漪零延迟），
 * 受影响文件按端点给的层数（1 = 直接引用方）。
 * P7 段（文件尾部）：「这次改动」= 写前快照批次窗口——改动前态从 history/ 写前快照回卷
 * （零新端点，GET /api/history + /api/history/item），改动后 = 当前态，交给
 * minigraph.collectDiffGraph 对照出绿/红联系。
 */

import { cardId } from './canvas/scene.ts';
import type { ArchEvent, DiffAffectedResult, HistoryBatch } from './model/types.ts';
import { emptyStructObjects, type StructObjects } from './minigraph.ts';

/** 提交引用的形态闸门（与内核 diff::valid_ref 同口径）：非空、不以 `-` 开头（防被 git
 *  当作命令行选项）、不含空白/控制字符。只在提交范围表单做即时校验；端点侧还有同一道闸。 */
export function diffRefValid(s: string): boolean {
  return s.length > 0 && s.length <= 256 && !s.startsWith('-')
    && ![...s].some((c) => /\s/.test(c) || (c.codePointAt(0) ?? 0) < 32);
}

/** 提交范围表单整体是否可分析：from/to 都过形态闸门且不相等（自比恒空集，不必发请求）。 */
export function diffRangeReady(from: string, to: string): boolean {
  return diffRefValid(from.trim()) && diffRefValid(to.trim()) && from.trim() !== to.trim();
}

/** 端点响应是否「无改动」：改动集为空（契约口径：空集 200 而非错误，界面给白话提示）。 */
export function diffEmpty(res: DiffAffectedResult): boolean {
  return res.changed.length === 0;
}

/**
 * 端点响应 → 亮灯 wave 图（复用既有亮灯渲染的唯一接口 `canvas.applyWave`）：
 * 改动集本体 → 0 层（改动源头，`--am-hop:0` 涟漪零延迟、d1 档）；下游 → 端点层数。
 * key 为卡片 id（`<项目>|file:<路径>`）；不在画布上的卡由 applyWave 按现有逻辑过滤
 * （含 changed_offgraph 的图外文件——它们没有卡，自然不亮）。
 */
export function diffWaveMap(project: string, res: DiffAffectedResult): Map<string, number> {
  const wave = new Map<string, number>();
  for (const path of res.changed) {
    const id = cardId(project, `file:${path}`);
    if (!wave.has(id)) wave.set(id, 0);
  }
  for (const a of res.affected) {
    const id = cardId(project, `file:${a.path}`);
    if (!wave.has(id)) wave.set(id, a.hop);
  }
  return wave;
}

// ---------------------------------------------------------------- P7 Diff 区域图数据源
// 「这次改动」= 写前快照批次窗口（0.2.0 P7）：改动前 = 窗口内最早一批写前快照逐路径回卷，
// 改动后 = 当前态；对照结果交给 minigraph.collectDiffGraph（第三种数据形态）。
// 选型如实：diff/affected 现算不进本图——它给的是文件/功能级波及闭包，没有边级前后对照，
// 画不出「断掉的联系」；波及叙事已由影响链卡与画布亮灯（D34）承担，再标一遍是重复信息。

/** 窗口起点的时钟容差（ms）：写前快照在写端点落盘前生成，比同一次写触发的事件早几十毫秒。 */
export const DIFF_WINDOW_SLACK_MS = 3000;

/** 窗口批次筛选（输入 = GET /api/history 的批次，新→旧；返回同序子集）。
 *  `start` 缺省/空 = 没有起点（找不到这次改动的起点记录）→ 空窗口。
 *  时钟容差只放宽领取动作**自己的**写前快照批次（op=task/claim，它比领取事件早几十毫秒）；
 *  事件之前的其他写（比如领取前的分诊准备）不算进「这次改动」。 */
export function pickWindowBatches(batches: HistoryBatch[], start: string | null, end?: string | null): HistoryBatch[] {
  if (!start) return [];
  const sMs = Date.parse(start);
  const eMs = end ? Date.parse(end) : Number.POSITIVE_INFINITY;
  return batches.filter((b) => {
    const t = Date.parse(b.at);
    if (!Number.isFinite(t) || t > eMs) return false;
    if (t >= sMs) return true;
    return b.op === 'task/claim' && t >= sMs - DIFF_WINDOW_SLACK_MS;
  });
}

/** 窗口内每个路径的**最早**一批（它的写前快照 = 改动前该文件的内容）。输出按路径字典序。 */
export function earliestWindowRefs(batches: HistoryBatch[]): { id: string; at: string; path: string }[] {
  const byPath = new Map<string, { id: string; at: string; path: string }>();
  for (const b of batches) {
    for (const f of b.files) {
      const cur = byPath.get(f.path);
      if (!cur || b.at < cur.at || (b.at === cur.at && b.id < cur.id)) {
        byPath.set(f.path, { id: b.id, at: b.at, path: f.path });
      }
    }
  }
  return [...byPath.values()].sort((x, y) => (x.path < y.path ? -1 : 1));
}

/** 极简 frontmatter 解析（`key: value` / `key: [a, b]` 单行形态；其余行跳过不猜）。
 *  够解 tasks/specs/pits/memory 快照的结构字段（id/title/planned/actual/files/mounts）。
 *  没有闭合 `---` 的坏形态整篇不认（不猜内容）。 */
export function parseMdFields(text: string): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  const lines = text.replace(/\r\n/g, '\n').split('\n');
  if ((lines[0] ?? '').trim() !== '---') return out;
  let closed = false;
  for (let i = 1; i < lines.length; i++) {
    const line = (lines[i] ?? '').trimEnd();
    if (line.trim() === '---') {
      closed = true;
      break;
    }
    const m = /^([A-Za-z_][\w-]*):\s*(.*)$/.exec(line.trim());
    if (!m) continue;
    const raw = (m[2] ?? '').trim();
    const unquote = (s: string) => s.replace(/^(['"])(.*)\1$/, '$2');
    if (raw.startsWith('[') && raw.endsWith(']')) {
      const inner = raw.slice(1, -1).trim();
      out[m[1]!] = inner ? inner.split(',').map((s) => unquote(s.trim())).filter(Boolean) : [];
    } else {
      out[m[1]!] = [unquote(raw)];
    }
  }
  return closed ? out : {};
}

/** 窗口内新建对象（创建/记录事件落在窗口内；创建类写不落写前快照——内核 D17「新建无内容
 *  可保」——所以新增判定靠事件补）。个人记忆不进项目结构（scope=personal 跳过）。 */
export interface CreatedIds {
  task: string[];
  spec: string[];
  pit: string[];
  memory: string[];
  feature: string[];
}

export function createdInWindow(events: ArchEvent[], start: string | null, end?: string | null): CreatedIds {
  const out: CreatedIds = { task: [], spec: [], pit: [], memory: [], feature: [] };
  // 事件对事件没有时钟容差问题（窗口起点本身是事件时刻）；严格取 [start, end]。
  const sMs = start ? Date.parse(start) : Number.NEGATIVE_INFINITY;
  const eMs = end ? Date.parse(end) : Number.POSITIVE_INFINITY;
  for (const ev of events) {
    if (!(ev.sum.startsWith('创建') || ev.sum.startsWith('记录'))) continue;
    const kind = ev.kind as keyof CreatedIds;
    if (!(kind in out)) continue;
    if (ev.refs?.['scope'] === 'personal') continue;
    const t = Date.parse(ev.at);
    if (Number.isFinite(t) && (t < sMs || t > eMs)) continue;
    const id = ev.refs?.[kind];
    if (typeof id === 'string' && id && !out[kind].includes(id)) out[kind].push(id);
  }
  return out;
}

function upsert<T extends { id: string }>(list: T[], obj: T): void {
  const i = list.findIndex((x) => x.id === obj.id);
  if (i >= 0) list[i] = obj;
  else list.push(obj);
}

/**
 * 改动前对象集（纯函数）：当前态为底，逐路径用窗口内最早写前快照回卷；窗口内新建的对象
 * 从改动前移除（其联系全部计新增）；窗口内删除的对象由快照天然带出（改动前有、改动后无）。
 * 快照解析不出来的路径如实跳过（不猜内容），该路径不产生对照差异。
 */
export function beforeStructObjects(
  current: StructObjects,
  snapshots: { path: string; content: string }[],
  created: CreatedIds,
): StructObjects {
  const before = emptyStructObjects();
  before.tasks = current.tasks.map((x) => ({ ...x }));
  before.specs = current.specs.map((x) => ({ ...x }));
  before.features = current.features.map((x) => ({ ...x }));
  before.pits = current.pits.map((x) => ({ ...x }));
  before.memories = current.memories.map((x) => ({ ...x }));
  before.flowEdges = current.flowEdges.map((x) => ({ ...x }));
  for (const s of snapshots) {
    if (s.path === '.archmap/features.json') {
      try {
        const parsed = JSON.parse(s.content) as { features?: unknown; flowEdges?: unknown };
        before.features = Array.isArray(parsed.features)
          ? (parsed.features as StructObjects['features']).map((x) => ({ ...x }))
          : [];
        before.flowEdges = Array.isArray(parsed.flowEdges)
          ? (parsed.flowEdges as { from: string; to: string }[]).filter((x) => x && typeof x.from === 'string' && typeof x.to === 'string')
          : [];
      } catch {
        // 快照不是合法 JSON：如实跳过（本路径不进对照），不猜内容。
      }
      continue;
    }
    const m = /^\.archmap\/(tasks|specs|pits|memory)\/([^/]+)\.md$/.exec(s.path);
    if (!m) continue;
    const dir = m[1]!;
    const stem = m[2]!;
    const fields = parseMdFields(s.content);
    const id = fields.id?.[0] || stem;
    const title = fields.title?.[0];
    const list = (k: string) => fields[k] ?? [];
    if (dir === 'tasks') {
      upsert(before.tasks, { id, title, planned: list('planned'), actual: list('actual'), files: list('files') });
    } else if (dir === 'specs') {
      upsert(before.specs, { id, title, mounts: list('mounts') });
    } else if (dir === 'pits') {
      upsert(before.pits, { id, title, mounts: list('mounts') });
    } else {
      upsert(before.memories, { id, title, mounts: list('mounts') });
    }
  }
  // 窗口内新建的对象不进改动前（创建类写不落写前快照，靠创建事件判定）。
  before.tasks = before.tasks.filter((x) => !created.task.includes(x.id));
  before.specs = before.specs.filter((x) => !created.spec.includes(x.id));
  before.pits = before.pits.filter((x) => !created.pit.includes(x.id));
  before.memories = before.memories.filter((x) => !created.memory.includes(x.id));
  before.features = before.features.filter((x) => !created.feature.includes(x.id));
  return before;
}
