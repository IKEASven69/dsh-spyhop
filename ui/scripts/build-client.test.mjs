import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import vm from 'node:vm';
import { PLUGIN_PKG, buildClient } from './build-client.mjs';

test('client.js：__ModuleLoader__ 外壳 id === 插件包名；factory 不 require 外部模块；中文不转义', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'archmap-client-'));
  try {
    const out = join(dir, 'client.js');
    const built = await buildClient(out);
    const pkgName = JSON.parse(readFileSync(PLUGIN_PKG, 'utf8')).name;
    assert.equal(pkgName, 'dsh-spyhop');
    assert.equal(built.id, pkgName);

    const code = readFileSync(out, 'utf8');
    assert.ok(code.startsWith('window.__ModuleLoader__.load({'));
    assert.ok(code.includes('鲸瞰工作台'), 'charset=utf8：中文应原样输出');
    assert.ok(!/\\u9CB8/i.test(code), '「鲸」不应被转成 \\u9CB8');

    const loads = [];
    vm.runInNewContext(code, { window: { __ModuleLoader__: { load: (m) => loads.push(m) } }, URLSearchParams });
    assert.equal(loads.length, 1);
    assert.equal(loads[0].id, pkgName, '外壳 id 必须等于插件包名');

    const required = [];
    const exp = loads[0].factory((name) => {
      required.push(name);
      throw new Error(`不应 require 外部模块：${name}`);
    });
    assert.deepEqual(required, []);
    assert.equal(exp.embedUrl('dark'), '/dsh-spyhop/app/?embed=1&theme=dark');
    assert.equal(exp.APP_TITLE, '鲸瞰工作台');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
