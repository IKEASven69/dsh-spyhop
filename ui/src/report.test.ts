import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  clockText, healthLine, mergeReports, problemTotal, REPORT_CARD_NOTE, REPORT_REFRESH_LABEL,
  REPORT_SECTIONS, sectionCountText,
} from './report.ts';
import type { ReportResult } from './model/types.ts';

function item(id: string, project: string, days: number | null = null) {
  return {
    id, project, title: `标题${id}`, suggest: '建议', evidence: ['证据行'],
    days, ...(id.startsWith('stale:') ? { kind: 'stale' as const, path: id.slice(6), features: ['F1'] } : {}),
  };
}

function rep(project: string, over: Partial<ReportResult> = {}): ReportResult {
  return {
    project,
    health: {
      pass: 1, fail: 0, stale: 0, waived: 0, no_check: 0,
      failed: [], last_pass_at: '2026-11-01T00:00:00Z', last_fail_at: null,
    },
    docs: { count: 0, recent7: 0, items: [] },
    pits: { count: 0, recent7: 0, items: [] },
    tasks: { count: 0, recent7: 0, items: [] },
    ...over,
  };
}

test('定稿表 #8 逐字：巡视卡说明句与「重新盘点」按钮，四件栏目名与句内点名一致', () => {
  assert.equal(REPORT_CARD_NOTE, '一键盘点：体检结果、过期文档、该复核的坑、停滞任务');
  assert.equal(REPORT_REFRESH_LABEL, '重新盘点');
  assert.deepEqual(
    REPORT_SECTIONS.map((s) => s.key),
    ['health', 'docs', 'pits', 'tasks'],
  );
  assert.deepEqual(
    REPORT_SECTIONS.map((s) => s.label),
    ['体检结果', '过期文档', '该复核的坑', '停滞任务'],
  );
  // 栏目名逐个落在 #8 句内（新词对照：句子先出、栏目词随句）。
  for (const { label } of REPORT_SECTIONS) {
    assert.ok(REPORT_CARD_NOTE.includes(label), label);
  }
});

test('mergeReports：多项目计数求和、条目按输入序拼接、projects 计数', () => {
  const a = rep('p-a', {
    health: {
      pass: 2, fail: 1, stale: 0, waived: 0, no_check: 1,
      failed: [{ id: 'F2', name: '打包' }],
      last_pass_at: '2026-11-01T00:00:00Z', last_fail_at: '2026-11-02T00:00:00Z',
    },
    docs: { count: 2, recent7: 1, items: [item('stale:docs/a.md', 'p-a', 31)] },
    pits: { count: 1, recent7: 1, items: [item('pitverify:p1', 'p-a', 15)] },
  });
  const b = rep('p-b', {
    health: {
      pass: 0, fail: 1, stale: 2, waived: 1, no_check: 0,
      failed: [{ id: 'F9', name: '别的' }],
      last_pass_at: '2026-11-05T00:00:00Z', last_fail_at: null,
    },
    docs: { count: 1, recent7: 0, items: [item('docref:t2', 'p-b')] },
    tasks: { count: 3, recent7: 2, items: [item('taskstall:t1', 'p-b', 8)] },
  });
  const agg = mergeReports([a, b]);
  assert.equal(agg.projects, 2);
  assert.deepEqual(
    [agg.health.pass, agg.health.fail, agg.health.stale, agg.health.waived, agg.health.no_check],
    [2, 2, 2, 1, 1],
  );
  assert.deepEqual(agg.health.failed, [
    { id: 'F2', name: '打包' }, { id: 'F9', name: '别的' },
  ]);
  // 「最近」跨项目取更晚的时刻；一侧 null 不吞掉另一侧。
  assert.equal(agg.health.last_pass_at, '2026-11-05T00:00:00Z');
  assert.equal(agg.health.last_fail_at, '2026-11-02T00:00:00Z');
  assert.equal(agg.docs.count, 3);
  assert.equal(agg.docs.recent7, 1);
  assert.deepEqual(agg.docs.items.map((i) => i.id), ['stale:docs/a.md', 'docref:t2']);
  assert.equal(agg.pits.count, 1);
  assert.equal(agg.tasks.count, 3);
  assert.equal(agg.tasks.recent7, 2);
  // 确定性：同输入两次聚合逐字段一致。
  assert.deepEqual(mergeReports([a, b]), agg);
  // 空输入 = 四件全零。
  const empty = mergeReports([]);
  assert.equal(empty.projects, 0);
  assert.deepEqual(
    [empty.health.pass, empty.docs.count, empty.pits.count, empty.tasks.count],
    [0, 0, 0, 0],
  );
});

test('healthLine：四态 + 未配置体检的定稿句式（已豁免单列）', () => {
  assert.equal(
    healthLine({
      pass: 1, fail: 2, stale: 3, waived: 4, no_check: 5,
      failed: [], last_pass_at: null, last_fail_at: null,
    }),
    '通过 1 · 失败 2 · 待复检 3 · 已豁免 4 · 未配置体检 5',
  );
});

test('sectionCountText：现存全部为主，有现存时带「最近 7 天新增」两层（D28）', () => {
  assert.equal(sectionCountText({ count: 0, recent7: 0, items: [] }), '0 件');
  // 零新增也如实显示两层（现存问题不按周截断——层是补充不是过滤）。
  assert.equal(sectionCountText({ count: 3, recent7: 0, items: [] }), '3 件 · 最近 7 天新增 0');
  assert.equal(sectionCountText({ count: 3, recent7: 2, items: [] }), '3 件 · 最近 7 天新增 2');
});

test('problemTotal：只合计三件问题（体检是态计数不入问题数）', () => {
  const agg = mergeReports([rep('p', {
    health: {
      pass: 9, fail: 3, stale: 1, waived: 0, no_check: 0,
      failed: [], last_pass_at: null, last_fail_at: null,
    },
    docs: { count: 2, recent7: 0, items: [] },
    pits: { count: 1, recent7: 0, items: [] },
    tasks: { count: 4, recent7: 0, items: [] },
  })]);
  assert.equal(problemTotal(agg), 7);
});

test('clockText：本地时刻 HH:MM:SS（盘点时刻由界面本地时钟显示）', () => {
  assert.equal(clockText(new Date(2026, 0, 2, 3, 4, 5)), '03:04:05');
  assert.equal(clockText(new Date(2026, 11, 31, 23, 59, 0)), '23:59:00');
});
