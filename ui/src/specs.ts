/**
 * 需求库与 spec 类候选的纯函数（M3 R2，PLAN §13.3 / D22）：
 * ① spec 类候选 payload 的解析/校验/预览/证据行（收件箱「需求起草」卡呈现与采纳前判定）；
 * ② 需求条目 → 文档库「需求」类型行合并（文档库一等类型 + 来源标识）。
 * 采纳链路本体（按序组合既有写端点、失败即停逐条报）在 app.ts——本模块只做零副作用的
 * 形态与计划；引擎对 payload 不解释内部键（契约 §inbox/submit），本模块是 skill（SKILL.md
 * payload 结构指引）与前端采纳流的共同口径。
 */
import type { AcceptanceEntry, DocEntry, SpecEntry } from './model/types.ts';

/** 文档库「需求」类型名（§13.2 新词定稿表 #1：specs 列表/筛选器/阅读页统一用它；协议目录名不示人）。 */
export const SPEC_DOC_TYPE = '需求';

/** spec 类候选 payload 的起草四件形态（skill SKILL.md 同款结构；引擎透传不解释）。
 *  `acceptance[].level`（P4 切片，P7 验收两级制）：'scenario'（场景级——用户视角操作链路，
 *  验收主依据）| 'unit'（单元级——代码测试命令，辅助）；缺省 = unit 语义，呈现与落库同内核
 *  口径（写侧空白/缺省不落键）。 */
export interface SpecCandidatePayload {
  /** 需求文档正式稿 → spec/create。 */
  spec: { title: string; type?: string; status?: string; mounts?: string[]; body?: string };
  /** 澄清问题清单（呈现用；不落库——采纳对话里如实说明）。 */
  questions?: string[];
  /** 验收标准草稿 → feature/update（按 feature 分组；covers 换算要靠本数组下标）。 */
  acceptance: { feature: string; text: string; source: string; check?: string; level?: string }[];
  /** 任务拆解草稿 → task/create；covers 成员 = acceptance 数组下标（采纳时换算成 `<功能id>:<条目id>`）。 */
  tasks: {
    title: string; type?: string; planned?: string[]; files?: string[];
    docs?: string[]; body?: string; covers?: number[];
  }[];
}

/** 解析结果：宽松提取（预览总能画出）+ 严格校验结论（error 非空 = 不可采纳，采纳前判停）。
 *  四件数组恒为数组（缺键兜底空），呈现与校验不需要判空。 */
export interface ParsedSpecPayload {
  spec: SpecCandidatePayload['spec'];
  questions: string[];
  acceptance: SpecCandidatePayload['acceptance'];
  tasks: SpecCandidatePayload['tasks'];
  /** 严格校验失败原因（第一处问题；null = 结构完整可采纳）。 */
  error: string | null;
}

const isRec = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

const strArr = (v: unknown): string[] =>
  Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];

/** source 格式（D32 写端点同款规则）：非空、恰含一个 `#`、分隔符前后两段各自非空。 */
export function sourceFormatOk(source: unknown): source is string {
  if (typeof source !== 'string') return false;
  const i = source.indexOf('#');
  return i > 0 && i === source.lastIndexOf('#') && i < source.length - 1;
}

/** spec 类候选 payload 解析（宽进：每个键缺省/形态不符都兜底为空，绝不抛；严出：
 *  `error` 落第一处不可采纳的问题）。 */
export function parseSpecPayload(payload: unknown): ParsedSpecPayload {
  const out: ParsedSpecPayload = {
    spec: { title: '' }, questions: [], acceptance: [], tasks: [], error: null,
  };
  if (!isRec(payload)) {
    out.error = 'payload 不是对象（应为起草四件：spec/questions/acceptance/tasks）';
    return out;
  }
  const spec = payload['spec'];
  if (isRec(spec) && typeof spec['title'] === 'string') {
    out.spec = {
      title: spec['title'],
      ...(typeof spec['type'] === 'string' ? { type: spec['type'] } : {}),
      ...(typeof spec['status'] === 'string' ? { status: spec['status'] } : {}),
      ...(Array.isArray(spec['mounts']) ? { mounts: strArr(spec['mounts']) } : {}),
      ...(typeof spec['body'] === 'string' ? { body: spec['body'] } : {}),
    };
  }
  out.questions = strArr(payload['questions']).filter((q) => q.trim());
  const acc = payload['acceptance'];
  if (Array.isArray(acc)) {
    for (const a of acc) {
      if (!isRec(a)) continue;
      out.acceptance.push({
        ...(typeof a['feature'] === 'string' ? { feature: a['feature'] } : { feature: '' }),
        ...(typeof a['text'] === 'string' ? { text: a['text'] } : { text: '' }),
        ...(typeof a['source'] === 'string' ? { source: a['source'] } : { source: '' }),
        ...(typeof a['check'] === 'string' && a['check'].trim() ? { check: a['check'] } : {}),
        // level（P7 验收两级制，P4 切片呈现）：只认 scenario/unit 白名单（内核写侧同口径，
        // 非法/缺省 = 无键 → 呈现按 unit 兜底）；采纳落库时原样带 feature/update。
        ...(a['level'] === 'scenario' || a['level'] === 'unit' ? { level: a['level'] as string } : {}),
      });
    }
  }
  const tasks = payload['tasks'];
  if (Array.isArray(tasks)) {
    for (const t of tasks) {
      if (!isRec(t)) continue;
      out.tasks.push({
        ...(typeof t['title'] === 'string' ? { title: t['title'] } : { title: '' }),
        ...(typeof t['type'] === 'string' ? { type: t['type'] } : {}),
        ...(Array.isArray(t['planned']) ? { planned: strArr(t['planned']) } : {}),
        ...(Array.isArray(t['files']) ? { files: strArr(t['files']) } : {}),
        ...(Array.isArray(t['docs']) ? { docs: strArr(t['docs']) } : {}),
        ...(typeof t['body'] === 'string' ? { body: t['body'] } : {}),
        ...(Array.isArray(t['covers'])
          ? { covers: t['covers'].filter((x): x is number => typeof x === 'number' && Number.isInteger(x)) }
          : {}),
      });
    }
  }
  // ---- 严格校验（采纳前置；第一处问题即停）----
  if (!out.spec.title.trim()) {
    out.error = '需求稿缺标题（payload.spec.title 必填）';
    return out;
  }
  for (let i = 0; i < out.acceptance.length; i++) {
    const a = out.acceptance[i];
    if (!a.feature.trim()) {
      out.error = `验收草稿第 ${i + 1} 条缺归属功能（acceptance[${i}].feature）`;
      return out;
    }
    if (!a.text.trim()) {
      out.error = `验收草稿第 ${i + 1} 条缺断言正文（acceptance[${i}].text）`;
      return out;
    }
    if (!sourceFormatOk(a.source)) {
      out.error = `验收草稿第 ${i + 1} 条 source 格式非法（应为 <路径>#<锚点>，恰一个 # 且两段各自非空）`;
      return out;
    }
  }
  for (let i = 0; i < out.tasks.length; i++) {
    const t = out.tasks[i];
    if (!t.title.trim()) {
      out.error = `任务草稿第 ${i + 1} 条缺标题（tasks[${i}].title）`;
      return out;
    }
    for (const c of t.covers ?? []) {
      if (c < 0 || c >= out.acceptance.length) {
        out.error = `任务草稿「${t.title}」的覆盖声明 ${c} 超出验收草稿范围（0–${out.acceptance.length - 1}）`;
        return out;
      }
    }
  }
  return out;
}

/** 起草内容预览行（卡内四件分块摘要；宽松——损坏 payload 也按已提取部分预览）。 */
export function specPreviewLines(p: ParsedSpecPayload): string[] {
  const lines: string[] = [];
  const pieces: string[] = [];
  if (p.spec.type?.trim()) pieces.push(`种类 ${p.spec.type.trim()}`);
  if (p.spec.status?.trim()) pieces.push(`状态 ${p.spec.status.trim()}`);
  if (p.spec.mounts?.length) pieces.push(`归属 ${p.spec.mounts.length} 项`);
  lines.push(`需求稿：${p.spec.title.trim() || '（无标题）'}${pieces.length ? `（${pieces.join(' · ')}）` : ''}`);
  lines.push(`澄清问题：${p.questions.length} 条`);
  lines.push(`验收标准草稿：${p.acceptance.length} 条`);
  lines.push(`任务拆解草稿：${p.tasks.length} 条`);
  return lines;
}

/** 证据行（采纳前人工核对用：验收草稿逐条 + 任务草稿覆盖声明 + 提交方/时刻由卡头呈现）。 */
export function specEvidenceLines(p: ParsedSpecPayload): string[] {
  const out: string[] = [];
  p.acceptance.forEach((a, i) => {
    const check = a.check?.trim() ? ` · 可体检：${a.check.trim()}` : ' · 人工验收';
    const feat = a.feature.trim();
    out.push(`验收 ${i + 1} → ${feat}：${a.text.trim()}（依据 ${a.source}）${check}`);
  });
  p.tasks.forEach((t) => {
    const covers = (t.covers ?? []).map((c) => p.acceptance[c]?.text ?? `#${c}`).join('、');
    const planned = t.planned?.length ? ` · 影响 ${t.planned.join('、')}` : '';
    out.push(`任务「${t.title.trim()}」${planned}${covers ? ` · 覆盖：${covers}` : ' · 无覆盖声明'}`);
  });
  if (p.questions.length) out.push(`待澄清 ${p.questions.length} 条（采纳前请先确认）`);
  return out;
}

/** 采纳步骤的执行报告行（失败即停逐条报的呈现形态）。 */
export interface AdoptStep {
  step: string;
  ok: boolean;
  detail: string;
}

/** 采纳结果的白话汇总行（成功 → 落库清单；失败 → 已成功步骤如实列出 + 未执行步骤点明）。
 *  标记用「成功 / 失败」文字（图标一律 SVG sprite，emoji/杂锦符号进不了界面——S4 守门口径）。 */
export function adoptReport(steps: AdoptStep[], stoppedAt: string | null): string[] {
  const lines: string[] = [];
  for (const s of steps) lines.push(`[${s.ok ? '成功' : '失败'}] ${s.step}${s.detail ? `——${s.detail}` : ''}`);
  if (stoppedAt) {
    lines.push(`为保护已写入的数据，后续步骤没有执行：${stoppedAt}`);
    lines.push('已写部分如实留痕（写前有自动快照，可在时间线回收站恢复）；这条候选保留在收件箱，处理后再定。');
  }
  return lines;
}

/** source 的路径段是否指向原型文件（M3 R6c，D30-2 回填通道）：扩展名 `.html`/`.htm`
 *  （大小写不敏感，与内核原型登记口径同款）。原型锚点的路径段指绑定目录里的原型文件，
 *  采纳时原样保留——不改写为需求文档路径（断言依据在原型交互上，不是需求稿正文）。 */
export function isProtoSourcePath(source: string): boolean {
  const path = source.slice(0, source.indexOf('#') >= 0 ? source.indexOf('#') : source.length);
  const p = path.toLowerCase();
  return p.endsWith('.html') || p.endsWith('.htm');
}

/** 采纳时把验收草稿 source 的路径段统一改写为实际建成的需求文档路径（锚点原样保留；
 *  SKILL.md 起草指引同款约定——草稿期的占位路径在采纳时落成真路径）。**例外（M3 R6c，
 *  D30-2）**：路径段指向原型 html 的锚点原样保留（`<原型文件路径>#<交互锚点>` 是回填
 *  通道的最终形态，没有「占位路径待落成」一说）。source 格式三规则（D32）不因原型放宽。 */
export function adoptSource(source: string, specId: string): string {
  const i = source.indexOf('#');
  if (i <= 0) return source;
  if (isProtoSourcePath(source)) return source;
  return `.archmap/specs/${specId}.md${source.slice(i)}`;
}

/** 需求条目 → 文档库行（「需求」一等类型；挂载 `feature:<id>` 归一为裸 id 与文档索引同口径，
 *  dir:/file: 原样）。`fromSpec` = 来源标识（「工作台档案里的需求」vs「仅收录索引」）。
 *  `path` 用展示形态 `specs/<id>.md`（`.archmap/` 协议前缀不示人——文案纪律；阅读页与
 *  采纳链路按 `specId` 寻址，不依赖该路径）。 */
export interface SpecDocRow extends DocEntry {
  fromSpec: boolean;
  specId: string;
}

export function specDocRows(specs: SpecEntry[]): SpecDocRow[] {
  return specs.map((s) => ({
    path: `specs/${s.id}.md`,
    dir: '',
    title: s.title || s.id,
    type: SPEC_DOC_TYPE,
    status: s.status || '草稿',
    mounts: s.mounts.map((m) => (m.startsWith('feature:') ? m.slice('feature:'.length) : m)),
    mtime: s.mtime,
    inferred: false,
    fromSpec: true,
    specId: s.id,
  }));
}

/** 验收条目骨架行（spec 阅读页；结论矩阵本体在 R4——本切片只列条目不判结论）。 */
export function acceptanceLines(entries: AcceptanceEntry[]): { id: string; text: string; source: string; check?: string }[] {
  return entries.map((a) => ({ id: a.id, text: a.text, source: a.source, check: a.check }));
}
