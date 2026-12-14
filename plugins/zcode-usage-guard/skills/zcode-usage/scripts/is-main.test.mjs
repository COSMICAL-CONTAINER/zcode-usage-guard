// 入口判定回归(node --test,零依赖):数据目录被 symlink / NTFS Junction 迁移后,脚本经
// "逻辑路径"调用仍必须执行 main;被其他模块 import 时不得执行 main。
// 观察手段全程离线、不发网络请求:HOME/USERPROFILE 指到空目录,无凭据时 zcode-usage 的 main
// 打印「未找到 Coding Plan API Key」并以 1 退出;quota-curve 的 main 因缺 curve.html 以 2 退出;
// 二者未作为入口时均静默 0 退出。
// 运行:node --test plugins/zcode-usage-guard/skills/zcode-usage/scripts/is-main.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'zcode-usage-ismain-'));
const real = path.join(root, 'real');
const home = path.join(root, 'home');
fs.mkdirSync(real);
fs.mkdirSync(home);
for (const f of ['zcode-usage.mjs', 'quota-curve.mjs']) fs.copyFileSync(path.join(HERE, f), path.join(real, f));

// 逻辑路径:类 Unix 用目录 symlink;Windows 用 Junction——先试 fs.symlink 的 junction 型(开发人员
// 模式下免提权可用),不行再退回 cmd 的 mklink /J(免提权)。都建不出来就跳过链接相关用例
function makeDirLink(target, link) {
  if (process.platform !== 'win32') {
    fs.symlinkSync(target, link, 'dir');
    return true;
  }
  try { fs.symlinkSync(target, link, 'junction'); return true; } catch { /* 无开发人员模式 */ }
  const r = spawnSync('cmd.exe', ['/d', '/c', 'mklink', '/J', link, target], { encoding: 'utf8' });
  return r.status === 0 && fs.existsSync(link);
}
let linked = null;
let linkError = '';
try {
  linked = path.join(root, 'linked');
  if (!makeDirLink(real, linked)) { linkError = '无法创建链接'; linked = null; }
} catch (e) { linkError = `无法创建链接:${e.message}`; linked = null; }

test.after(() => {
  // 先摘掉链接再删目录,避免递归删除越过链接
  for (const remove of [() => fs.unlinkSync(linked), () => fs.rmdirSync(linked)]) {
    try { if (linked) remove(); } catch { /* 已摘除 */ }
  }
  fs.rmSync(root, { recursive: true, force: true });
});

// 空 HOME + 去掉凭据环境变量:任何机器上 main 都走"无凭据"分支,不触网
const env = { ...process.env, HOME: home, USERPROFILE: home };
for (const k of ['ANTHROPIC_AUTH_TOKEN', 'ANTHROPIC_BASE_URL', 'ZAI_API_KEY']) delete env[k];
const run = (args) => spawnSync(process.execPath, args, { encoding: 'utf8', env, timeout: 20000 });
const importOnly = (file) => run([
  '--input-type=module', '-e', `await import(${JSON.stringify(pathToFileURL(file).href)})`,
]);

test('zcode-usage:普通路径直接执行会跑 main(无凭据时报错退出 1)', () => {
  const r = run([path.join(real, 'zcode-usage.mjs')]);
  assert.equal(r.status, 1, `status=${r.status} stderr=${r.stderr}`);
  assert.match(r.stderr, /未找到 Coding Plan API Key/);
});

test('zcode-usage:经 Junction/symlink 逻辑路径直接执行同样跑 main', { skip: linked ? false : linkError }, () => {
  const r = run([path.join(linked, 'zcode-usage.mjs')]);
  assert.equal(r.status, 1, `status=${r.status} stderr=${r.stderr}`);
  assert.match(r.stderr, /未找到 Coding Plan API Key/);
});

test('zcode-usage:被其他模块 import 时不跑 main', () => {
  const r = importOnly(path.join(real, 'zcode-usage.mjs'));
  assert.equal(r.status, 0, `status=${r.status} stderr=${r.stderr}`);
  assert.equal(r.stdout + r.stderr, '');
});

test('quota-curve:经 Junction/symlink 逻辑路径直接执行会跑 main(缺 curve.html 时报错退出 2)', { skip: linked ? false : linkError }, () => {
  const r = run([path.join(linked, 'quota-curve.mjs'), '--no-open']);
  assert.equal(r.status, 2, `status=${r.status} stderr=${r.stderr}`);
  assert.match(r.stderr, /缺少 curve\.html/);
});

test('quota-curve:被其他模块 import 时不跑 main', () => {
  const r = importOnly(path.join(real, 'quota-curve.mjs'));
  assert.equal(r.status, 0, `status=${r.status} stderr=${r.stderr}`);
  assert.equal(r.stdout + r.stderr, '');
});
