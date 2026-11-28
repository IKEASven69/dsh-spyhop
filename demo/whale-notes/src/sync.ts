/**
 * sync.ts —— 同步：把本地文档推到远端仓库，并把远端改动拉回来。
 * 收敛规则（本地优先）：同篇文档两端都改过时，updatedAt 新的一边赢；
 * 完全相同的更新时刻视为已同步，不动。演示实现用内存远端，接口形状与真实 HTTP 版一致。
 */

import { loadAll, saveAll, type NoteDoc } from './store.ts';

export interface RemoteDoc {
  id: string;
  title: string;
  content: string;
  updatedAt: number;
  deleted: boolean;
}

export interface SyncReport {
  pushed: string[];
  pulled: string[];
  /** 两端同刻或内容一致、无需动作的文档数。 */
  unchanged: number;
}

/** 内存远端（演示替身）：键 = 文档 id。 */
export class RemoteStore {
  private docs = new Map<string, RemoteDoc>();

  put(doc: RemoteDoc): void {
    this.docs.set(doc.id, doc);
  }

  all(): RemoteDoc[] {
    return [...this.docs.values()];
  }
}

/** 收敛一篇：返回赢家（本地/远端二选一）与方向。 */
export function converge(local: NoteDoc, remote: RemoteDoc): 'local' | 'remote' | 'same' {
  if (local.updatedAt > remote.updatedAt) return 'local';
  if (local.updatedAt < remote.updatedAt) return 'remote';
  return 'same';
}

/** 跑一轮双向同步，返回报告（供状态栏展示「推送 N · 拉取 M」）。 */
export function syncOnce(remote: RemoteStore, now = Date.now()): SyncReport {
  const report: SyncReport = { pushed: [], pulled: [], unchanged: 0 };
  const localDocs = loadAll();
  const remoteById = new Map(remote.all().map((d) => [d.id, d]));

  for (const doc of localDocs) {
    const r = remoteById.get(doc.id);
    if (!r) {
      remote.put(toRemote(doc));
      report.pushed.push(doc.id);
      continue;
    }
    const winner = converge(doc, r);
    if (winner === 'local') {
      remote.put(toRemote(doc));
      report.pushed.push(doc.id);
    } else if (winner === 'remote') {
      applyRemote(doc, r);
      report.pulled.push(doc.id);
    } else {
      report.unchanged += 1;
    }
  }
  // 远端有、本地没有的文档：拉下来（含远端已删的墓碑——落地为本地软删，保证删除也同步）。
  for (const r of remote.all()) {
    if (localDocs.some((d) => d.id === r.id)) continue;
    localDocs.push(fromRemote(r, now));
    report.pulled.push(r.id);
  }
  saveAll(localDocs);
  return report;
}

function toRemote(doc: NoteDoc): RemoteDoc {
  return { id: doc.id, title: doc.title, content: doc.content, updatedAt: doc.updatedAt, deleted: doc.deleted };
}

function fromRemote(r: RemoteDoc, now: number): NoteDoc {
  return {
    id: r.id,
    title: r.title,
    content: r.content,
    createdAt: now,
    updatedAt: r.updatedAt,
    deleted: r.deleted,
  };
}

/** 把远端版本套进本地文档对象（调用方持有全量数组，最后统一 saveAll）。 */
function applyRemote(local: NoteDoc, remote: RemoteDoc): void {
  local.title = remote.title;
  local.content = remote.content;
  local.deleted = remote.deleted;
  local.updatedAt = remote.updatedAt;
}
