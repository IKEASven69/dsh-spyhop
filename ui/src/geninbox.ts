/**
 * generate 类候选（AI 功能图候选，0.1.0 主菜A / P4 收件箱切片）的纯函数：
 * payload 解析（宽松提取，引擎在 inbox/submit 已做过轻量准入，前端只做展示与采纳前的
 * 形态收口）、卡面预览行、「采纳后会发生什么」汇总行、就地纠正（EditHere 范式：就地上改
 * +操作即意见+原稿与纠正分离）与纠正后采纳形态的纯换算。
 * 落库链路本体（feature/create → features/flow → task/create → dismiss，失败即停逐条报）
 * 在 app.ts——本模块零副作用。
 */

/** generate 候选 payload 的功能条目（内核轻量准入只查 name 必填；description/files 可省）。 */
export interface GenFeature {
  name: string;
  description: string;
  files: string[];
}

/** generate 候选 payload 的流程边条目（from/to = 候选内功能名或现有功能 id/名，label 可省；
 *  id 可省——采纳落库时前端按候选指纹补编）。 */
export interface GenEdge {
  id: string;
  from: string;
  to: string;
  label: string;
}

/** generate 候选 payload 的任务条目（内核轻量准入只查 title 必填；采纳=task/create 原样组合）。 */
export interface GenTask {
  title: string;
  type: string;
  planned: string[];
  files: string[];
  docs: string[];
  body: string;
}

export interface ParsedGeneratePayload {
  features: GenFeature[];
  flowEdges: GenEdge[];
  tasks: GenTask[];
  rationale: string;
  /** AI 返回解析不出 JSON 时宿主附的原文与原因（候选不静默丢弃——原文附卡呈现）。 */
  parseError: string;
  raw: string;
}

const isRec = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

const strArr = (v: unknown): string[] =>
  Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];

function featureOf(v: unknown): GenFeature {
  if (!isRec(v)) return { name: '', description: '', files: [] };
  return {
    name: typeof v['name'] === 'string' ? v['name'] : '',
    description: typeof v['description'] === 'string' ? v['description'] : '',
    files: strArr(v['files']),
  };
}

function edgeOf(v: unknown, i: number): GenEdge {
  if (!isRec(v)) return { id: `e${i}`, from: '', to: '', label: '' };
  return {
    id: typeof v['id'] === 'string' && v['id'].trim() ? v['id'] : `e${i}`,
    from: typeof v['from'] === 'string' ? v['from'] : '',
    to: typeof v['to'] === 'string' ? v['to'] : '',
    label: typeof v['label'] === 'string' ? v['label'] : '',
  };
}

function taskOf(v: unknown): GenTask {
  if (!isRec(v)) return { title: '', type: '', planned: [], files: [], docs: [], body: '' };
  return {
    title: typeof v['title'] === 'string' ? v['title'] : '',
    type: typeof v['type'] === 'string' ? v['type'] : '',
    planned: strArr(v['planned']),
    files: strArr(v['files']),
    docs: strArr(v['docs']),
    body: typeof v['body'] === 'string' ? v['body'] : '',
  };
}

/** generate 候选 payload 解析（宽进：每个键缺省/形态不符兜底为空，绝不抛——引擎已做过
 *  轻量准入，这里的兜底只服务呈现面如实画出已提取部分）。 */
export function parseGeneratePayload(payload: unknown): ParsedGeneratePayload {
  const out: ParsedGeneratePayload = {
    features: [], flowEdges: [], tasks: [], rationale: '', parseError: '', raw: '',
  };
  if (!isRec(payload)) return out;
  const feats = payload['features'];
  if (Array.isArray(feats)) for (const f of feats) out.features.push(featureOf(f));
  const edges = payload['flowEdges'];
  if (Array.isArray(edges)) edges.forEach((e, i) => out.flowEdges.push(edgeOf(e, i)));
  const tasks = payload['tasks'];
  if (Array.isArray(tasks)) for (const t of tasks) out.tasks.push(taskOf(t));
  if (typeof payload['rationale'] === 'string') out.rationale = payload['rationale'];
  if (typeof payload['parseError'] === 'string') out.parseError = payload['parseError'];
  if (typeof payload['raw'] === 'string') out.raw = payload['raw'];
  return out;
}

// ---------------------------------------------------------------- 就地纠正（EditHere）

/** 单个候选功能的就地纠正（原稿不动，改动作就是意见）：
 *  `name`/`description` = 点字即改后的新值（缺省 = 没改）；`removedFiles` = 文件清单里被
 *  取消勾选的（原稿有、纠正后去掉）；`addedFiles` = 从未归属文件池圈入的（原稿没有、纠正后加上）。 */
export interface FeatureEdit {
  name?: string;
  description?: string;
  removedFiles: string[];
  addedFiles: string[];
}

/** 一条候选的就地纠正集合（EditHere「批注不遮原图」的结构化清单）：原稿 payload 恒不变，
 *  纠正以叠加标记呈现（删除线/新增），采纳时才按 applyGenerateEdits 换算成落库形态。
 *  spec 类候选（需求包）用 `title`（需求稿标题点字即改）与 `removedAcc`（验收条目勾选剔除，
 *  下标指原稿数组——采纳链路重映射 covers）；generate 类用 `features`/`droppedEdges`。 */
export interface CandidateEdits {
  /** spec：需求稿标题纠正（点字即改后的新值）。 */
  title?: string;
  /** spec：被剔除的验收条目（原稿 acceptance 数组下标）。 */
  removedAcc: number[];
  /** generate：功能纠正，键 = 候选功能下标（String(i)）。 */
  features: Record<string, FeatureEdit>;
  /** generate：划掉的流程边（候选边下标）。 */
  droppedEdges: number[];
}

export function emptyEdits(): CandidateEdits {
  return { removedAcc: [], features: {}, droppedEdges: [] };
}

function featureEditOf(e: CandidateEdits, i: number): FeatureEdit {
  return e.features[String(i)] ?? { removedFiles: [], addedFiles: [] };
}

/** 确保某候选的纠正集合存在并返回（就地记录纠正的第一步）。 */
export function ensureEdits(store: Map<string, CandidateEdits>, candidateId: string): CandidateEdits {
  let e = store.get(candidateId);
  if (!e) { e = emptyEdits(); store.set(candidateId, e); }
  return e;
}

/** 纠正处数（预览浮条「纠正 N 处」的 N：标题/描述改动、条目剔除、文件增删按文件计、划边按边计）。 */
export function editsCount(e: CandidateEdits): number {
  let n = e.droppedEdges.length + e.removedAcc.length;
  if (e.title !== undefined && e.title.trim()) n += 1;
  for (const key of Object.keys(e.features)) {
    const fe = e.features[key]!;
    if (fe.name !== undefined) n += 1;
    if (fe.description !== undefined) n += 1;
    n += fe.removedFiles.length + fe.addedFiles.length;
  }
  return n;
}

/** 纠正是否为空（无任何纠正时「提交纠正」按原稿采纳）。 */
export function editsEmpty(e: CandidateEdits): boolean {
  return editsCount(e) === 0;
}

/** 纠正清单的白话逐条行（「原稿 → 纠正」diff 呈现；EditHere：原稿与纠正分离留 diff）。 */
export function editsLines(e: CandidateEdits, parsed: ParsedGeneratePayload): string[] {
  const out: string[] = [];
  for (const key of Object.keys(e.features).sort((a, b) => Number(a) - Number(b))) {
    const i = Number(key);
    const fe = e.features[key]!;
    const orig = parsed.features[i];
    if (!orig) continue;
    if (fe.name !== undefined && fe.name !== orig.name) out.push(`功能「${orig.name}」的名字 → 「${fe.name}」`);
    if (fe.description !== undefined && fe.description !== orig.description) {
      out.push(`功能「${orig.name}」的描述 → 「${fe.description}」`);
    }
    for (const f of fe.removedFiles) out.push(`功能「${orig.name}」移除文件 ${f}`);
    for (const f of fe.addedFiles) out.push(`功能「${orig.name}」圈入文件 ${f}`);
  }
  for (const i of e.droppedEdges) {
    const e0 = parsed.flowEdges[i];
    if (e0) out.push(`划掉流程边「${e0.label || `${e0.from} → ${e0.to}`}」`);
  }
  return out;
}

/** 纠正后的采纳形态：原稿 payload 应用纠正集合（不改动入参原稿）。
 *  移除的文件从清单剔除；圈入的文件并进清单（去重保序）；划掉的边剔除。 */
export function applyGenerateEdits(
  parsed: ParsedGeneratePayload,
  e: CandidateEdits,
): { features: GenFeature[]; flowEdges: GenEdge[]; tasks: GenTask[] } {
  const features = parsed.features.map((f, i) => {
    const fe = featureEditOf(e, i);
    const files = f.files.filter((x) => !fe.removedFiles.includes(x));
    for (const add of fe.addedFiles) if (!files.includes(add)) files.push(add);
    return {
      name: fe.name !== undefined && fe.name.trim() ? fe.name.trim() : f.name,
      description: fe.description !== undefined ? fe.description : f.description,
      files,
    };
  });
  const flowEdges = parsed.flowEdges.filter((_, i) => !e.droppedEdges.includes(i));
  return { features, flowEdges, tasks: parsed.tasks.map((t) => ({ ...t })) };
}

// ---------------------------------------------------------------- 汇总行（「采纳后会发生什么」）

/** 功能候选卡的「采纳后会发生什么」汇总行（纠正后数值如实——数的是采纳形态不是原稿）：
 *  「采纳后会发生什么：新建 N 个功能 · M 条流程边 · 覆盖 F 个文件 · K 个任务」。
 *  零边/零任务分段省略；解析失败包按零功能如实报。 */
export function whatHappensGenerateLine(
  features: GenFeature[],
  flowEdges: GenEdge[],
  tasks: GenTask[],
): string {
  const fileSet = new Set<string>();
  for (const f of features) for (const file of f.files) fileSet.add(file);
  const parts = [`新建 ${features.length} 个功能`];
  if (flowEdges.length) parts.push(`${flowEdges.length} 条流程边`);
  parts.push(`覆盖 ${fileSet.size} 个文件`);
  if (tasks.length) parts.push(`${tasks.length} 个任务`);
  return `采纳后会发生什么：${parts.join(' · ')}`;
}

/** 卡面预览行（sub-preview 汇总；逐功能/逐边明细在卡体分区呈现）。 */
export function generatePreviewLines(p: ParsedGeneratePayload): string[] {
  const files = new Set<string>();
  for (const f of p.features) for (const file of f.files) files.add(file);
  return [
    `功能候选：${p.features.length} 个 · 覆盖 ${files.size} 个文件`,
    `流程边：${p.flowEdges.length} 条`,
    ...(p.tasks.length ? [`任务草稿：${p.tasks.length} 条`] : []),
    ...(p.parseError ? ['AI 原文解析失败——原文附在卡里，逐条核对后再采纳'] : []),
  ];
}

/** 采纳前人工核对的问题清单（空 = 可采纳）：
 *  ① 每个功能要有名字与至少一个文件（没名字建不了、没文件挂不了卡）；
 *  ② 流程边两端非空（换算不到功能 id 的边在落库时会被如实判停，这里先拦一道）。 */
export function generateAdoptProblems(p: ParsedGeneratePayload): string[] {
  const out: string[] = [];
  p.features.forEach((f, i) => {
    if (!f.name.trim()) out.push(`功能候选第 ${i + 1} 个没有名字（feature[${i}].name 必填）`);
    if (!f.files.length) out.push(`功能候选「${f.name || `第 ${i + 1} 个`}」没有覆盖任何文件`);
  });
  p.flowEdges.forEach((e, i) => {
    if (!e.from.trim() || !e.to.trim()) out.push(`流程边第 ${i + 1} 条缺起点或终点`);
  });
  p.tasks.forEach((t, i) => {
    if (!t.title.trim()) out.push(`任务草稿第 ${i + 1} 条缺标题（tasks[${i}].title 必填）`);
  });
  return out;
}
