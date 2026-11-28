/** 项目视图状态：一个已打开项目在前端的全部数据。纯数据，无 DOM。 */
import type { Graph, ProjectMode } from './types.ts';

export interface ProjectView {
  /** 内核归一化后的项目路径（mock 为 `mock://名称`），即契约里的 project 参数。 */
  id: string;
  name: string;
  mode: ProjectMode;
  exclude: string[];
  graph: Graph;
  /** 项目色序号（循环使用 --am-p0..p4）。 */
  color: number;
}

export const PROJECT_COLORS = 5;

/** 路径最后一段作为显示名：`D:\coding\dsh-hippo` / `mock://dsh-hippo` → `dsh-hippo`。 */
export function projectName(path: string): string {
  const parts = path.replace(/[\\/]+$/, '').split(/[\\/]/);
  return parts[parts.length - 1] || path;
}

export interface GraphStats {
  features: number;
  files: number;
  dirs: number;
  modules: number;
  edges: number;
}

export function graphStats(g: Graph): GraphStats {
  return {
    features: g.features.length,
    files: g.nodes.filter((n) => n.kind === 'file').length,
    dirs: g.nodes.filter((n) => n.kind === 'dir').length,
    modules: g.nodes.filter((n) => n.kind === 'module').length,
    edges: g.edges.length,
  };
}

/** 切换项目选中：至少保留一个；返回新的选中列表（保持项目列表顺序）。 */
export function toggleActive(all: string[], active: string[], id: string): { active: string[]; refused: boolean } {
  if (active.includes(id)) {
    if (active.length === 1) return { active, refused: true };
    return { active: active.filter((a) => a !== id), refused: false };
  }
  const next = new Set([...active, id]);
  return { active: all.filter((a) => next.has(a)), refused: false };
}
