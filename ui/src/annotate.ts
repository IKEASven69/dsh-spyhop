/**
 * 画布批注（0.2.0 P5「画布批注：意图发给 agent」）的纯函数：
 * 手势互斥判定（批注模式 ↔ Shift 框选建功能）、意图条目组装、对象引用归一、
 * 发给 agent 的候选载荷组装与解析、「开成任务」采纳映射（复用 harvest 待办
 * task/create 同款纪律——不预设分诊阶段，字段只透传不发明）。
 * 零副作用：弹窗、发包、落库链路在 app.ts；引擎对 payload 不解释内部键（契约 §inbox/submit）。
 */
import type { TaskDraft } from './api.ts';

/** 批注可写的三类节点（需求正典口径：功能 / 文件 / 任务卡）。
 *  其余卡种（目录 / 模块 / 折叠 / 需求）不收批注——点到时界面如实提示写在哪三类上。 */
export const ANNOTATE_KINDS: readonly string[] = ['feature', 'file', 'task'];

/** 建功能框选只吃文件卡（F4 既有口径，框选原料是文件）；批注框选吃功能 / 文件 / 任务三类。
 *  两套命中集互斥——批注模式开着时 Shift 框选绝不进建功能流程，反之亦然。 */
export const FEATURE_MARQUEE_KINDS: readonly string[] = ['file'];

/** 框选手势完成后的去向。两种手势共用 Shift+拖空白的橡皮筋，路由只走这一个判定点。 */
export type MarqueeRoute = 'annotate' | 'create-feature';

/** 互斥判定：批注模式开着 → 框选交批注；关着 → 框选交建功能（既有手势零变化）。 */
export function marqueeRouteOf(annotate: boolean): MarqueeRoute {
  return annotate ? 'annotate' : 'create-feature';
}

/** 互斥判定的命中集另一半：橡皮筋该命中哪些卡（批注三类 / 建功能只文件）。 */
export function marqueeKindsFor(annotate: boolean): string[] {
  return [...(annotate ? ANNOTATE_KINDS : FEATURE_MARQUEE_KINDS)];
}

/** 一条画布批注意图（会话内条目；「发给 agent」时按项目分组打包成收件箱候选）。 */
export interface CanvasNoteEntry {
  /** 一句话意图（如「这几个文件拆成两个功能」）。 */
  text: string;
  /** 稳定对象引用（feature:<id> / file:<relpath> / task:<id>），去重排序后的确定形态。 */
  refs: string[];
  /** 所属项目（对象在哪个项目的图里就归谁；发给 agent 按它分组）。 */
  project: string;
}

/** 卡 key → 稳定对象引用：只收三类（feature/file/task），其余卡种丢弃；
 *  去重 + 字典序 = 确定性输出（同一选集恒产出同一 refs）。空 id（`feature:`）不算引用。 */
export function noteRefsOf(keys: string[]): string[] {
  const out = new Set<string>();
  for (const raw of keys) {
    const k = raw.trim();
    const hit = ANNOTATE_KINDS.find((kind) => k.startsWith(`${kind}:`) && k.length > kind.length + 1);
    if (hit) out.add(k);
  }
  return [...out].sort();
}

/** 意图条目组装：一句话意图 + 所选对象 → 条目。
 *  空白意图 / 没有可绑定对象 / 没有项目 → null（弹窗先把「记一条」按钮禁掉，此处兜底）。 */
export function assembleNote(text: string, keys: string[], project: string): CanvasNoteEntry | null {
  const t = text.trim();
  const refs = noteRefsOf(keys);
  const proj = project.trim();
  if (!t || !refs.length || !proj) return null;
  return { text: t, refs, project: proj };
}

/** 按项目分组（发给 agent：一个项目一条候选，各自进各自项目的收件箱）。 */
export function groupNotesByProject(entries: CanvasNoteEntry[]): Map<string, CanvasNoteEntry[]> {
  const out = new Map<string, CanvasNoteEntry[]>();
  for (const e of entries) {
    const list = out.get(e.project) ?? [];
    list.push(e);
    out.set(e.project, list);
  }
  return out;
}

/** 「发给 agent」候选标题：画布批注 N 条（收件箱卡头与事件记录同用）。 */
export function canvasNoteTitle(count: number): string {
  return `画布批注 ${Math.max(1, count)} 条`;
}

/** 候选载荷（契约 §inbox/submit：引擎不解释内部键，只存展示与采纳所需结构）。
 *  refs 带对象引用供 agent 起草时定位（稳定 ID：feature:/file:/task:）。 */
export function canvasNotePayload(entries: CanvasNoteEntry[]): { notes: { text: string; refs: string[] }[] } {
  return { notes: entries.map((e) => ({ text: e.text, refs: [...e.refs] })) };
}

/** 载荷解析结果（宽进严出，与 parseHarvestPayload 同款纪律：预览与校验分离）。 */
export interface ParsedCanvasNote {
  notes: { text: string; refs: string[] }[];
  /** 非空 = 不可采纳（结构坏到认不出条目）；缺 refs 的条目不算坏（意图原文仍可看可采纳）。 */
  error: string | null;
}

/** canvas-note 候选载荷解析：notes 数组逐条取 text/refs；坏形态兜底空串不抛。
 *  非对象载荷 / 无 notes 数组 / 一条都认不出 → error 如实报。 */
export function parseCanvasNotePayload(payload: unknown): ParsedCanvasNote {
  const out: ParsedCanvasNote = { notes: [], error: null };
  const isRec = (v: unknown): v is Record<string, unknown> =>
    typeof v === 'object' && v !== null && !Array.isArray(v);
  if (!isRec(payload) || !Array.isArray(payload['notes'])) {
    out.error = '载荷缺 notes 数组（应为逐条意图清单：text/refs）';
    return out;
  }
  for (const raw of payload['notes']) {
    if (!isRec(raw)) continue;
    const text = typeof raw['text'] === 'string' ? raw['text'] : '';
    const refs = Array.isArray(raw['refs'])
      ? raw['refs'].filter((x): x is string => typeof x === 'string').map((x) => x.trim()).filter(Boolean)
      : [];
    out.notes.push({ text, refs });
  }
  if (!out.notes.length) {
    out.error = '批注包里没有条目（notes 数组为空或没有可识别的条目）';
    return out;
  }
  for (let i = 0; i < out.notes.length; i++) {
    if (!out.notes[i]!.text.trim()) {
      out.error = `第 ${i + 1} 条意图缺原文（notes[${i}].text）`;
      return out;
    }
  }
  return out;
}

/** 「开成任务」采纳映射：一条意图 → POST /api/task/create。
 *  与 harvest 待办采纳同款纪律：不预设分诊与阶段（那是人在任务库里的动作）；
 *  planned = 功能引用、files = 文件引用原样透传，docs 恒数组；正文记来源（不塞原始引用串——
 *  对象明细在收件箱原稿里可溯，任务库呈现走 planned/files 的既有形态）。 */
export function noteTaskDraft(entry: { text: string; refs: string[] }): TaskDraft {
  const planned = [...new Set(entry.refs.filter((r) => r.startsWith('feature:')).map((r) => r.slice('feature:'.length)))];
  const files = [...new Set(entry.refs.filter((r) => r.startsWith('file:')).map((r) => r.slice('file:'.length)))];
  return {
    title: entry.text.trim(),
    planned,
    files,
    docs: [],
    body: '来自画布批注',
  };
}
