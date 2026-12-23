// zcode-usage 纯函数单测(node --test,零依赖)
// 运行:node --test plugins/zcode-usage-guard/skills/zcode-usage/scripts/zcode-usage.test.mjs
// 日历事实:2026-09-11 是周五,09-12 周六,09-13 周日,09-07 周一
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  bjFmt, bjDayStartMs, weekdayOfDateStr, isPeakHourLabel, peakOf, alignAccountHourly,
} from './zcode-usage.mjs';

// ---------- 账号口径对齐(官方小时格滞后 × 本机实时) ----------
test('alignAccountHourly:完整小时取官方(含其他设备),滞后小时用本机补齐', () => {
  const offT = [100, 200, 0], offC = [2, 3, 0];
  const locT = [80, 260, 150], locC = [2, 4, 3];
  const a = alignAccountHourly(offT, offC, locT, locC);
  assert.equal(a.reportedT, 300);
  assert.equal(a.reportedC, 5);
  // h0:官方 100 ≥ 本机 80,官方含该 key 全部设备取 100;h1/h2:官方滞后(200<260、0<150)用本机补
  assert.equal(a.alignedT, 100 + 260 + 150);
  assert.equal(a.alignedC, 2 + 4 + 3);
  assert.equal(a.supplementedT, 60 + 150);
  // 对齐后必 ≥ 本机同通道合计 → 弹窗占比结构上 ≤ 100%
  assert.ok(a.alignedT >= locT.reduce((s, x) => s + x, 0));
});
test('alignAccountHourly:全零官方(接口未出数)退化为纯本机,不炸', () => {
  const a = alignAccountHourly([], [], [10, 20], [1, 1]);
  assert.equal(a.alignedT, 30);
  assert.equal(a.reportedT, 0);
});

// ---------- 北京时间折算(纯 UTC 运算,结果与本机时区无关) ----------
test('bjFmt:epoch → 北京时间字符串', () => {
  assert.equal(bjFmt(Date.UTC(2026, 8, 10, 16, 30, 5)), '2026-09-11 00:30:05');
  assert.equal(bjFmt(Date.parse('2026-09-11T18:00:00+08:00')), '2026-09-11 18:00:00');
  assert.equal(bjFmt(Date.parse('2026-09-11T10:00:00Z')), '2026-09-11 18:00:00');
});

test('bjDayStartMs:任意时刻 → 所在北京日的零点', () => {
  assert.equal(bjDayStartMs(Date.parse('2026-09-11T18:33:00+08:00')), Date.parse('2026-09-11T00:00:00+08:00'));
  assert.equal(bjDayStartMs(Date.parse('2026-09-11T00:00:01+08:00')), Date.parse('2026-09-11T00:00:00+08:00'));
  // 北京 9-11 23:30 = UTC 9-11 15:30,仍属北京 9-11
  assert.equal(bjDayStartMs(Date.UTC(2026, 8, 11, 15, 30, 0)), Date.parse('2026-09-11T00:00:00+08:00'));
});

test('weekdayOfDateStr:走 Date.UTC;畸形返回 -1', () => {
  assert.equal(weekdayOfDateStr('2026-09-11'), 5);
  assert.equal(weekdayOfDateStr('2026-09-12'), 6);
  assert.equal(weekdayOfDateStr('2026-09-13'), 0);
  assert.equal(weekdayOfDateStr('oops'), -1);
  assert.equal(weekdayOfDateStr(''), -1);
});

// ---------- 高峰判定(工作日北京时间 14:00–17:59,小时桶左闭右开) ----------
test('isPeakHourLabel:工作日 14–17 点桶为高峰;18 点桶起非高峰;周末全否', () => {
  assert.equal(isPeakHourLabel('2026-09-11 14:00'), true);
  assert.equal(isPeakHourLabel('2026-09-11 17:00'), true);
  // 回归点:18 点桶属非高峰(旧实现晚间把全天算进高峰的 bug)
  assert.equal(isPeakHourLabel('2026-09-11 18:00'), false);
  assert.equal(isPeakHourLabel('2026-09-11 13:00'), false);
  assert.equal(isPeakHourLabel('2026-09-11 02:00'), false);
  assert.equal(isPeakHourLabel('2026-09-12 14:00'), false); // 周六
  assert.equal(isPeakHourLabel('2026-09-13 15:00'), false); // 周日
  assert.equal(isPeakHourLabel('2026-09-07 14:00'), true); // 周一
  assert.equal(isPeakHourLabel(''), false);
  assert.equal(isPeakHourLabel(null), false);
});

test('peakOf:按桶标签归类高峰;畸形标签跳过;空响应归零', () => {
  const mu = {
    x_time: ['2026-09-11 00:00', '2026-09-11 14:00', '2026-09-11 15:00', '2026-09-11 17:00', '2026-09-11 18:00', 'oops'],
    modelCallCount: [30, 5, 6, 7, 9, 99],
    tokensUsage: [100, 50, 60, 70, 90, 999],
  };
  assert.deepEqual(peakOf(mu), { calls: 18, tokens: 180 });
  assert.deepEqual(peakOf(null), { calls: 0, tokens: 0 });
  assert.deepEqual(peakOf({}), { calls: 0, tokens: 0 });
  // 周六桶即使落在 14–17 点也全为非高峰
  assert.deepEqual(
    peakOf({ x_time: ['2026-09-12 14:00'], modelCallCount: [5], tokensUsage: [50] }),
    { calls: 0, tokens: 0 },
  );
  // 高峰进行中(16 点桶为部分数据),只计已出现的 14/15/16 桶
  assert.deepEqual(
    peakOf({
      x_time: ['2026-09-11 14:00', '2026-09-11 15:00', '2026-09-11 16:00'],
      modelCallCount: [5, 6, 2],
      tokensUsage: [50, 60, 20],
    }),
    { calls: 13, tokens: 130 },
  );
});

// ---- 本机消耗:localUsageToday ----
import { localUsageToday } from './zcode-usage.mjs';

test('localUsageToday:按北京时间当日过滤并聚合(不含昨日/无用量行)', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'local-usage-'));
  const now = Date.now();
  const dayStart = bjDayStartMs(now); // 北京当日 00:00(epoch)
  const iso = (ms) => new Date(ms).toISOString();
  const mk = (completedAt, total, inp, outp, modelId = 'GLM-5.3-Flash') =>
    JSON.stringify({ completedAt, model: { modelId }, response: { usage: { inputTokens: inp, outputTokens: outp, totalTokens: total } } });
  // 今天北京时间内的一条 + 北京昨天的一条 + 无用量的一条
  const lines = [
    mk(iso(dayStart + 10 * 3600_000), 1000, 900, 100),
    mk(iso(dayStart - 3600_000), 9999, 9999, 9999), // 北京昨天:不入账
    mk(iso(dayStart + 11 * 3600_000)).replace('"totalTokens"', '"otherTokens"'), // 无用量
  ];
  fs.writeFileSync(path.join(dir, 'model-io-sess_test.jsonl'), lines.join('\n'));
  const u = localUsageToday(now, dir, path.join(dir, 'no-such-db.sqlite')); // 指向不存在的库:回退 JSONL 夹具
  assert.equal(u.calls, 1);
  assert.equal(u.totalTokens, 1000);
  assert.equal(u.inputTokens, 900);
  assert.equal(u.outputTokens, 100);
  assert.equal(u.byModel['GLM-5.3-Flash'].calls, 1);
});

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';


import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);

// localUsageToday(sqlite 口径):临时库建 model_usage 表,验证按日聚合与 byProvider 分号
test('localUsageToday:sqlite 库优先,含 byProvider 分号', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'local-usage-sqlite-'));
  const dbFile = path.join(dir, 'usage.sqlite');
  const { DatabaseSync } = require('node:sqlite');
  const db = new DatabaseSync(dbFile);
  db.exec('CREATE TABLE model_usage (started_at INTEGER, provider_id TEXT, model_id TEXT, input_tokens INTEGER, output_tokens INTEGER)');
  const now = Date.now();
  const dayStart = bjDayStartMs(now);
  const ins = db.prepare('INSERT INTO model_usage VALUES (?, ?, ?, ?, ?)');
  ins.run(dayStart + 1000, 'bigmodel-api', 'GLM-5.3', 900, 100);
  ins.run(dayStart + 2000, 'account:bigmodel-individual-coding-plan', 'GLM-5.3', 500, 50);
  ins.run(dayStart - 3600_000, 'bigmodel-api', 'GLM-5.3', 999, 999); // 昨天:不入账
  db.close();
  const u = localUsageToday(now, dir, dbFile);
  assert.equal(u.source, 'sqlite');
  assert.equal(u.calls, 2);
  assert.equal(u.totalTokens, 1550);
  assert.equal(u.byProvider['bigmodel-api'].tokens, 1000);
  assert.equal(u.byProvider['account:bigmodel-individual-coding-plan'].tokens, 550);
  // 逐小时分列:今天 0 点起第 1 秒 → 第 0 格,按 provider 分桶;昨天的行不入
  assert.equal(u.hourly['bigmodel-api'].tokens[0], 1000);
  assert.equal(u.hourly['bigmodel-api'].calls[0], 1);
  assert.equal(u.hourly['account:bigmodel-individual-coding-plan'].tokens[0], 550);
});

// ---- 本机生成速度:localSpeedRecent(JSONL 回退口径,Node < 22.5 或用量库打不开时才走) ----
import { localSpeedRecent, localSqliteStats } from './zcode-usage.mjs';

// rollout 一行 = 一次已完成的调用:完成时刻 / 总时长ms / 输出 / 输入 / 缓存命中
const mkIo = (doneMs, durMs, out, inp, cacheRead) => JSON.stringify({
  completedAt: new Date(doneMs).toISOString(), durationMs: durMs, model: { modelId: 'GLM-5.3' },
  response: { usage: { inputTokens: inp, outputTokens: out, totalTokens: inp + out, cacheReadTokens: cacheRead } },
});
const writeRollout = (dir, name, lines, mtimeMs) => {
  const p = path.join(dir, name);
  fs.writeFileSync(p, lines.join('\n') + '\n');
  fs.utimesSync(p, mtimeMs / 1000, mtimeMs / 1000); // 文件修改时间显式给定,不依赖写入的先后
  return p;
};

test('localSpeedRecent:速度与缓存率取同一批样本(最近 10 次调用)', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'speed-recent-'));
  const t0 = Date.parse('2026-09-11T10:00:00Z');
  const lines = [];
  for (let i = 0; i < 10; i++) lines.push(mkIo(t0 + i * 1000, 1000, 100, 1000, 1000)); // 较早 10 次:全部命中
  for (let i = 0; i < 10; i++) lines.push(mkIo(t0 + (10 + i) * 1000, 1000, 100, 1000, 0)); // 最近 10 次:全部未命中
  writeRollout(dir, 'model-io-sess_a.jsonl', lines, t0 + 100_000);
  const s = localSpeedRecent(t0 + 200_000, dir, 10);
  assert.equal(s.samples, 10);
  assert.equal(s.medianRate, 100);
  // 回归点:0.5.4 在截取最近 10 条之前就把全部 20 次的缓存累加进去了,窗口显示 50%
  assert.equal(s.cacheHitRate, 0);
});

test('localSpeedRecent:跨会话按请求完成时间统一排序,不按文件修改时间拼接', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'speed-cross-'));
  const t0 = Date.parse('2026-09-11T10:00:00Z');
  // 会话 A:两次调用完成于 +100s(10 tok/s)与 +300s(100 tok/s);文件修改时间最新
  writeRollout(dir, 'model-io-sess_a.jsonl', [
    mkIo(t0 + 100_000, 10_000, 100, 1000, 0),
    mkIo(t0 + 300_000, 10_000, 1000, 1000, 0),
  ], t0 + 400_000);
  // 会话 B:一次调用完成于 +200s(50 tok/s);文件修改时间较旧
  writeRollout(dir, 'model-io-sess_b.jsonl', [mkIo(t0 + 200_000, 10_000, 500, 1000, 1000)], t0 + 300_000);
  const s = localSpeedRecent(t0 + 500_000, dir, 2);
  assert.equal(s.samples, 2);
  // 最近两次 = +300s(100)与 +200s(50);回归点:0.5.4 先取修改时间最新的 A 的两条(100、10)→ 中位 55
  assert.equal(s.medianRate, 75);
  assert.equal(s.cacheHitRate, 0.5); // 同两条样本:0/1000 与 1000/1000
});

test('localSpeedRecent:无完成时间/无用量/无耗时的行跳过;目录不存在返回 null', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'speed-skip-'));
  const t0 = Date.parse('2026-09-11T10:00:00Z');
  writeRollout(dir, 'model-io-sess_a.jsonl', [
    mkIo(t0 + 1000, 0, 100, 1000, 1000), // 无耗时
    mkIo(t0 + 2000, 1000, 0, 1000, 1000), // 无输出
    JSON.stringify({ durationMs: 1000, response: { usage: { inputTokens: 1, outputTokens: 50, cacheReadTokens: 0 } } }), // 无完成时间
    mkIo(t0 + 4000, 2000, 200, 1000, 500),
  ], t0 + 5000);
  assert.deepEqual(localSpeedRecent(t0 + 6000, dir, 10), { samples: 1, medianRate: 100, cacheHitRate: 0.5 });
  assert.equal(localSpeedRecent(t0 + 6000, path.join(dir, 'no-such-dir')), null);
});

// 最近 N 次调用的首字/解码(sqlite 口径):首字延迟与解码速度的样本条件分开
test('localSqliteStats:总时长 = 首字 的样本算首字、不算解码;没测到首字的两项都不算', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'speed-sqlite-'));
  const dbFile = path.join(dir, 'usage.sqlite');
  const { DatabaseSync } = require('node:sqlite');
  const db = new DatabaseSync(dbFile);
  db.exec(`CREATE TABLE model_usage (started_at INTEGER, output_tokens INTEGER, duration_ms INTEGER,
    time_to_first_token_ms INTEGER, input_tokens INTEGER, cache_read_input_tokens INTEGER, query_source TEXT)`);
  const ins = db.prepare('INSERT INTO model_usage VALUES (?, ?, ?, ?, ?, ?, ?)');
  ins.run(1000, 50, 100, 100, 1000, 1000, 'main_turn'); // 整包一次到达:首字延迟 100 有效,解码时长为 0 无意义
  ins.run(2000, 100, 300, 200, 1000, 0, 'main_turn'); // 首字 200,解码 100 tok / 0.1 s
  ins.run(3000, 10, 50, null, 1000, 500, 'main_turn'); // 没测到首字:两项都不算
  ins.run(4000, 999, 10, 5, 9999, 0, 'session_title'); // 标题请求:不进样本
  db.close();
  const s = await localSqliteStats(10, dbFile);
  assert.equal(s.samples, 3);
  // 回归点:0.5.4 只在「总时长 > 首字」时才把首字纳入,100/100 那条被一并丢掉 → 中位 200
  assert.equal(s.medianTtftMs, 150);
  assert.equal(s.ttftSamples, 2);
  assert.equal(s.medianDecodeRate, 1000);
  assert.equal(s.decodeSamples, 1);
  assert.equal(s.cacheHitRate, 1500 / 3000); // 缓存按全部 3 条样本算
  assert.equal(s.medianRate, null); // sqlite 口径不产含预填充速度,该键留空
  assert.deepEqual(await localSqliteStats(10, path.join(dir, 'no-such.sqlite')), null);
});

// ---- 周期历史:windowUsage / recordHistory(悬浮窗每次刷新带 --history 调用;官方接口用假的,全程离线) ----
// 时间轴(北京时间,2026-09-11 是周五):窗口从重置后的首次请求起算,末端带几秒漂移
//   W1 [09-11 09:00:03 ~ 14:00:03]  W2 [14:00:05 ~ 19:00:05]  W3 [19:00:07 ~ 09-12 00:00:07](跨零点)  W4 [00:00:10 ~ 05:00:10]
import { recordHistory, windowUsage, hourlyProblem } from './zcode-usage.mjs';

const CYCLE_MS = 5 * 3600_000;
const BJ = (s) => Date.parse(s + '+08:00');
const E_W1 = BJ('2026-09-11T14:00:03');
const E_W2 = BJ('2026-09-11T19:00:05');
const E_W3 = BJ('2026-09-12T00:00:07');
const E_W4 = BJ('2026-09-12T05:00:10');
const mkQuota = (nextReset) => ({ limits: [{ type: 'TOKENS_LIMIT', unit: 3, number: 5, nextResetTime: nextReset }] });
const win = (end) => ({ cycleStart: end - CYCLE_MS, cycleEnd: end });
const rowOf = (end) => ({ ...win(end), calls: 1, tokens: 1, peakCalls: 1, peakTokens: 1, recordedAt: 1 });
const endsOf = (file) => fs.readFileSync(file, 'utf8').split('\n')
  .map((l) => { try { return JSON.parse(l).cycleEnd; } catch { return undefined; } }).filter((e) => e !== undefined);
const windowsOf = (file) => JSON.parse(fs.readFileSync(`${file}.windows.json`, 'utf8'));
const hourFloor = (ms) => Math.floor((ms + 8 * 3600e3) / 3600e3) * 3600e3 - 8 * 3600e3; // 北京时间的整点
const labelOf = (b) => new Date(b + 8 * 3600e3).toISOString().slice(0, 13).replace('T', ' ') + ':00';
/** 假官方接口:按整小时桶返回 [起点所在小时 … 末端所在小时](接口两端的桶整个计入);
 *  每个桶 tokens = 100×(几点+1)、次数 = 几点+1;totalUsage 是全部桶之和(含末端桶)。
 *  记下每次被问的区间;failFor(start, end) 为真的那次查失败 */
function fakeUsage(failFor = () => false) {
  const asked = [];
  const fetcher = async (p) => {
    const u = new URL('http://local' + p);
    const start = Date.parse(u.searchParams.get('startTime').replace(' ', 'T') + '+08:00');
    const end = Date.parse(u.searchParams.get('endTime').replace(' ', 'T') + '+08:00');
    asked.push([start, end]);
    if (failFor(start, end)) throw new Error('HTTP 500');
    const x = [], tok = [], call = [];
    for (let b = hourFloor(start); b <= hourFloor(end); b += 3600e3) {
      x.push(labelOf(b));
      tok.push(100 * (new Date(b + 8 * 3600e3).getUTCHours() + 1));
      call.push(new Date(b + 8 * 3600e3).getUTCHours() + 1);
    }
    const sum = (a) => a.reduce((s, v) => s + v, 0);
    return { x_time: x, tokensUsage: tok, modelCallCount: call,
      totalUsage: { totalModelCallCount: sum(call), totalTokensUsage: sum(tok) } };
  };
  return { asked, fetcher };
}
const tmpFile = (name) => path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'cycle-history-')), name);
const putWindows = (file, list) => fs.writeFileSync(`${file}.windows.json`, JSON.stringify(list));
const T0 = BJ('2026-09-12T00:40:00'); // 09-12 00:40:昨天结束的窗口都已过最早重试时点(00:30)
const rowsOf = (file) => (fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '').split('\n').filter(Boolean)
  .map((l) => { try { return JSON.parse(l); } catch { return null; } });
const droppedOf = (file) => rowsOf(`${file}.dropped.jsonl`);
const rangePath = (s, e) => `?startTime=${encodeURIComponent(bjFmt(s))}&endTime=${encodeURIComponent(bjFmt(e))}`;
const sum = (a) => a.reduce((s, v) => s + v, 0);

// W1 = 09~13 时五个桶:tokens 1000+1100+1200+1300+1400,次数 10+11+12+13+14;14 时桶的中点在窗口外不算;周五 14 时不在选中桶里 → 高峰 0
const ROW_W1 = { cycleStart: E_W1 - CYCLE_MS, cycleEnd: E_W1, calls: 60, tokens: 6000, peakCalls: 0, peakTokens: 0 };
const ROW_W3 = { cycleStart: E_W3 - CYCLE_MS, cycleEnd: E_W3, calls: 110, tokens: 11000, peakCalls: 0, peakTokens: 0 }; // 周五 19~23 时五个桶(跨零点的那个)
const ROW_W4 = { cycleStart: E_W4 - CYCLE_MS, cycleEnd: E_W4, calls: 15, tokens: 1500, peakCalls: 0, peakTokens: 0 }; // 周六 00~04 时五个桶

test('windowUsage:只算中点落在窗口内的小时桶;正好重叠半小时的桶只归后一个窗口;高峰只在选中的桶里算', async () => {
  // 回归点:0.5.6 按"重叠 ≥ 半小时"挑桶,09 时桶与前一个窗口 [04:30 ~ 09:30]、后一个窗口 [09:30 ~ 14:30]
  // 都正好重叠半小时,两边各记一次(206 + 206 = 412),而 04~14 时各桶之和只有 256
  const series = (s, e) => {
    const x = [], call = [], tok = [];
    for (let b = hourFloor(s); b <= hourFloor(e); b += 3600e3) {
      x.push(labelOf(b));
      call.push(labelOf(b) === '2026-09-11 09:00' ? 156 : 10); // 只有 09 时桶是 156 次
      tok.push(1000);
    }
    return { x_time: x, tokensUsage: tok, modelCallCount: call,
      totalUsage: { totalModelCallCount: sum(call), totalTokensUsage: sum(tok) } };
  };
  assert.deepEqual(windowUsage(series(BJ('2026-09-11T04:30:00'), BJ('2026-09-11T09:30:00')), BJ('2026-09-11T04:30:00'), BJ('2026-09-11T09:30:00')),
    { calls: 50, tokens: 5000, peakCalls: 0, peakTokens: 0 });
  assert.deepEqual(windowUsage(series(BJ('2026-09-11T09:30:00'), BJ('2026-09-11T14:30:00')), BJ('2026-09-11T09:30:00'), BJ('2026-09-11T14:30:00')),
    { calls: 196, tokens: 5000, peakCalls: 0, peakTokens: 0 });
  // 窗口 [13:30 ~ 18:30](周五):13~17 时五个桶,18 时桶的中点压在末端上不算;高峰 14~17 时桶只在选中的里算
  const r = await fakeUsage().fetcher(rangePath(BJ('2026-09-11T13:30:00'), BJ('2026-09-11T18:30:00')));
  assert.deepEqual(windowUsage(r, BJ('2026-09-11T13:30:00'), BJ('2026-09-11T18:30:00')), { calls: 80, tokens: 8000, peakCalls: 66, peakTokens: 6600 });
});

test('hourlyProblem:响应必须恰好是窗口两端的整小时桶、不缺不重不多,次数与 token 分别对得上 totalUsage', async () => {
  const S = E_W1 - CYCLE_MS, E = E_W1; // [09:00:03 ~ 14:00:03] → 接口应给 09~14 时六个桶
  const full = await fakeUsage().fetcher(rangePath(S, E));
  assert.equal(hourlyProblem(full, S, E), null);
  assert.deepEqual(windowUsage(full, S, E), { calls: 60, tokens: 6000, peakCalls: 0, peakTokens: 0 });
  const both = (m) => [hourlyProblem(m, S, E), windowUsage(m, S, E)];
  const edit = (fn) => { const m = structuredClone(full); fn(m); return m; };
  // 回归点:0.5.6 只在逐时序列缺失时返回 null,下面前三种都会被写成定稿(总量回退、把缺失当 0)
  assert.deepEqual(both({ totalUsage: full.totalUsage }), ['shape', null]); // 只有区间总量:不拿它顶替(会带上末端桶)
  assert.deepEqual(both(edit((m) => { delete m.modelCallCount; })), ['shape', null]); // 有 token、缺调用次数
  assert.deepEqual(both(edit((m) => { delete m.totalUsage; })), ['shape', null]); // 没有总量可核对
  assert.deepEqual(both(edit((m) => { m.x_time = []; m.tokensUsage = []; m.modelCallCount = []; })), ['labels', null]); // 逐时为空:不是 0
  assert.deepEqual(both(edit((m) => { m.x_time = []; m.tokensUsage = []; m.modelCallCount = []; m.totalUsage = { totalModelCallCount: 0, totalTokensUsage: 0 }; })), ['labels', null]);
  // 少一个桶:数组和总量一起少算、照样对得上——只核对长度和总量发现不了,要核标签
  const dropMid = (m) => { for (const k of ['x_time', 'tokensUsage', 'modelCallCount']) m[k].splice(2, 1); };
  assert.equal(hourlyProblem(edit(dropMid), S, E), 'labels');
  assert.equal(hourlyProblem(edit((m) => { dropMid(m); m.totalUsage = { totalModelCallCount: sum(m.modelCallCount), totalTokensUsage: sum(m.tokensUsage) }; }), S, E), 'labels');
  // 数组被截短(少最后一格,总量也跟着少)、标签重复、多出一个桶、畸形标签
  assert.equal(hourlyProblem(edit((m) => { for (const k of ['x_time', 'tokensUsage', 'modelCallCount']) m[k].pop(); m.totalUsage = { totalModelCallCount: sum(m.modelCallCount), totalTokensUsage: sum(m.tokensUsage) }; }), S, E), 'labels');
  assert.equal(hourlyProblem(edit((m) => { m.x_time[3] = m.x_time[2]; }), S, E), 'labels');
  assert.equal(hourlyProblem(edit((m) => { m.x_time.push('2026-09-11 15:00'); m.tokensUsage.push(0); m.modelCallCount.push(0); }), S, E), 'labels');
  assert.equal(hourlyProblem(edit((m) => { m.x_time[3] = 'oops'; }), S, E), 'labels');
  assert.equal(hourlyProblem(edit((m) => { m.x_time[3] = '2026-09-11 11:30'; }), S, E), 'labels');
  // 标签齐全,但次数或 token 对不上总量(两项分开核)
  assert.equal(hourlyProblem(edit((m) => { m.modelCallCount[1] += 1; }), S, E), 'totals');
  assert.equal(hourlyProblem(edit((m) => { m.tokensUsage[1] += 1; }), S, E), 'totals');
  assert.equal(hourlyProblem(edit((m) => { m.modelCallCount[1] = 'abc'; }), S, E), 'shape');
  // 回归点:0.5.7 初稿把 null / undefined 当 0、把空串和布尔转成数字放行——标签齐全、总量按 0 对得上就能入账。
  // 次数与 token 的每个格子都必须原样是非负整数:null、空串、布尔、数字字符串、负数、小数一律不当数
  const looseSum = (a) => a.reduce((s, v) => s + (Number(v) || 0), 0); // 把坏值当 0 算出的"对得上"的总量
  for (const bad of [null, undefined, '', ' ', true, false, -1, 1.5, '123', NaN]) {
    for (const key of ['tokensUsage', 'modelCallCount']) {
      const m = edit((x) => { x[key][1] = bad; x.totalUsage = { totalModelCallCount: looseSum(x.modelCallCount), totalTokensUsage: looseSum(x.tokensUsage) }; });
      assert.deepEqual([hourlyProblem(m, S, E), windowUsage(m, S, E)], ['shape', null], `${key} 里出现 ${String(bad)}`);
    }
  }
  // 总量本身不是非负整数也一样
  for (const bad of [null, undefined, '', true, '6000', -1, 1.5]) {
    assert.equal(hourlyProblem(edit((m) => { m.totalUsage.totalTokensUsage = bad; }), S, E), 'shape', `总量 ${String(bad)}`);
  }
  assert.equal(hourlyProblem(null, S, E), 'shape');
});

test('recordHistory:进行中的窗口每次刷新记进旁路文件,过结账时点才记账,每个周期只落一次盘', async () => {
  const file = tmpFile('usage-history.jsonl');
  let u = fakeUsage();
  // 09-11 10:00:W1 进行中;W0(09:00 结束)没观测到就不记(观测口径,不按网格反推)
  assert.deepEqual(await recordHistory(mkQuota(E_W1), file, { nowMs: BJ('2026-09-11T10:00:00'), fetcher: u.fetcher }), { appended: 0, waiting: 1 });
  assert.equal(fs.existsSync(file), false);
  assert.deepEqual(windowsOf(file), [win(E_W1)]);
  // 15:00 / 20:00:W2、W3 相继进行中,都还没到结账时点
  assert.deepEqual(await recordHistory(mkQuota(E_W2), file, { nowMs: BJ('2026-09-11T15:00:00'), fetcher: u.fetcher }), { appended: 0, waiting: 2 });
  assert.deepEqual(await recordHistory(mkQuota(E_W3), file, { nowMs: BJ('2026-09-11T20:00:00'), fetcher: u.fetcher }), { appended: 0, waiting: 3 });
  assert.deepEqual(u.asked, []); // 窗口进行期间零请求
  // 09-12 00:20:W1/W2/W3 要用的最后一个小时桶都在昨天,但还没到最早重试时点(00:30),先不记
  u = fakeUsage();
  assert.deepEqual(await recordHistory(mkQuota(E_W3), file, { nowMs: BJ('2026-09-12T00:20:00'), fetcher: u.fetcher }), { appended: 0, waiting: 3 });
  assert.deepEqual(u.asked, []);
  // 00:40:W1、W2、W3 记账(旧→新追加;W3 虽然结束在今天 00:00:07,但它要用的 19~23 时桶都在昨天);W4 进行中,继续等
  assert.deepEqual(await recordHistory(mkQuota(E_W4), file, { nowMs: T0, fetcher: u.fetcher }), { appended: 3, waiting: 1 });
  assert.deepEqual(u.asked, [[E_W1 - CYCLE_MS, E_W1], [E_W2 - CYCLE_MS, E_W2], [E_W3 - CYCLE_MS, E_W3]]);
  // 回归点:0.5.5 及更早拿接口的 totalUsage 当周期用量,会把末端所在的 14 时桶整个带上(W1 → 7500 而不是 6000)
  assert.deepEqual(rowsOf(file), [
    { ...ROW_W1, recordedAt: T0 },
    { cycleStart: E_W2 - CYCLE_MS, cycleEnd: E_W2, calls: 85, tokens: 8500, peakCalls: 66, peakTokens: 6600, recordedAt: T0 },
    { ...ROW_W3, recordedAt: T0 },
  ]);
  assert.deepEqual(windowsOf(file), [win(E_W4)]);
  // 再刷一次:不重复、不发请求
  const before = fs.readFileSync(file, 'utf8');
  u = fakeUsage();
  assert.deepEqual(await recordHistory(mkQuota(E_W4), file, { nowMs: BJ('2026-09-12T00:41:00'), fetcher: u.fetcher }), { appended: 0, waiting: 1 });
  assert.deepEqual(u.asked, []);
  assert.equal(fs.readFileSync(file, 'utf8'), before);
  // 次日:W4 记账(00 时桶算在它头上,所以要等今天过完)
  const t5 = BJ('2026-09-13T00:40:00');
  assert.deepEqual(await recordHistory(mkQuota(BJ('2026-09-13T05:00:00')), file, { nowMs: t5, fetcher: u.fetcher }), { appended: 1, waiting: 1 });
  assert.deepEqual(endsOf(file), [E_W1, E_W2, E_W3, E_W4]);
  assert.deepEqual(rowsOf(file)[3], { ...ROW_W4, recordedAt: t5 });
  assert.equal(fs.existsSync(`${file}.dropped.jsonl`), false); // 正常流转不留丢弃记录
});

test('recordHistory:午夜边界——结账日按最后一个会计入的小时桶算(00:00 / 00:29:59.999 / 00:30:00 当天夜里就记,00:30:00.001 起等次日)', async () => {
  // 回归点:0.5.6 按"末端在今天零点之前"判,恰好 00:00 结束的周期要平白多等一天
  const far = BJ('2026-09-20T06:00:00'); // 一直进行中的窗口,不参与
  for (const [endText, sameNight, calls] of [
    ['2026-09-12T00:00:00.000', true, 110], // 00 时桶中点 00:30 不在窗口内
    ['2026-09-12T00:29:59.999', true, 110],
    ['2026-09-12T00:30:00.000', true, 110], // 正好压在末端上:不算
    ['2026-09-12T00:30:00.001', false, 91], // 00 时桶算在它头上(1 次)→ 要等今天过完;19 时桶的中点反而差 1 毫秒落在窗口外
  ]) {
    const file = tmpFile('midnight.jsonl');
    const end = BJ(endText);
    putWindows(file, [win(end)]);
    const u = fakeUsage();
    const t1 = BJ('2026-09-12T00:20:00'), t2 = BJ('2026-09-12T00:40:00'), t3 = BJ('2026-09-13T00:40:00');
    assert.deepEqual(await recordHistory(mkQuota(far), file, { nowMs: t1, fetcher: u.fetcher }), { appended: 0, waiting: 2 }, `${endText}:00:20 还没到最早重试时点`);
    assert.deepEqual(await recordHistory(mkQuota(far), file, { nowMs: t2, fetcher: u.fetcher }), { appended: sameNight ? 1 : 0, waiting: sameNight ? 1 : 2 }, endText);
    if (!sameNight) assert.deepEqual(await recordHistory(mkQuota(far), file, { nowMs: t3, fetcher: u.fetcher }), { appended: 1, waiting: 1 }, endText);
    assert.deepEqual(rowsOf(file).map((r) => [r.cycleEnd, r.calls, r.tokens, r.recordedAt]), [[end, calls, calls * 100, sameNight ? t2 : t3]], endText);
  }
});

test('recordHistory:末端相差不到 1 分钟算同一周期——判重用容差,旁路文件里以最后看到的为准', async () => {
  const file = tmpFile('drift.jsonl');
  // 已落盘的末端 14:01:29.082;旁路文件里另一次观测是 14:01:32.043(首次请求晚 3 秒)
  const a = BJ('2026-09-11T14:01:29.082');
  fs.writeFileSync(file, JSON.stringify(rowOf(a)) + '\n');
  putWindows(file, [win(a + 2961)]);
  const u = fakeUsage();
  // 回归点:0.5.4/0.5.5 精确比末端,把漂了 3 秒的那个当成新周期再记一遍
  assert.deepEqual(await recordHistory(mkQuota(E_W4), file, { nowMs: T0, fetcher: u.fetcher }), { appended: 0, waiting: 1 });
  assert.deepEqual(u.asked, []);
  assert.deepEqual(windowsOf(file), [win(E_W4)]);
  // 进行中的窗口:名义窗口与换锚后的真实窗口只差 40 秒——容差只用来判重,认不出哪个是真的,留最后看到的
  // 回归点:0.5.6 留的是先看到的那条
  putWindows(file, [win(E_W4)]);
  await recordHistory(mkQuota(E_W4 + 40_000), file, { nowMs: BJ('2026-09-12T01:00:00'), fetcher: u.fetcher });
  assert.deepEqual(windowsOf(file), [win(E_W4 + 40_000)]);
  // 再看到同一个末端(又差 2 秒)还是一条,仍以最后看到的为准
  await recordHistory(mkQuota(E_W4 + 42_000), file, { nowMs: BJ('2026-09-12T01:01:00'), fetcher: u.fetcher });
  assert.deepEqual(windowsOf(file), [win(E_W4 + 42_000)]);
  // 结账时按最后看到的末端记账
  assert.deepEqual(await recordHistory(mkQuota(BJ('2026-09-13T06:00:00')), file, { nowMs: BJ('2026-09-13T00:40:00'), fetcher: u.fetcher }), { appended: 1, waiting: 1 });
  assert.deepEqual(rowsOf(file).map((r) => r.cycleEnd), [a, E_W4 + 42_000]);
});

test('recordHistory:重置后先报的名义窗口被换锚后的窗口盖住 → 只记后者;名义那条移走并留一行 dropped', async () => {
  const file = tmpFile('reanchor.jsonl');
  const reset = BJ('2026-09-11T08:05:16'); // 上一个窗口在此重置,之后闲置
  const nominal = reset + CYCLE_MS; // 官方先报的名义窗口 [08:05:16 ~ 13:05:16]
  const firstUse = BJ('2026-09-11T08:18:27'); // 08:18:27 才有首个请求 → 窗口换锚为 [08:18:27 ~ 13:18:27]
  const u = fakeUsage();
  await recordHistory(mkQuota(nominal), file, { nowMs: BJ('2026-09-11T08:06:00'), fetcher: u.fetcher });
  await recordHistory(mkQuota(firstUse + CYCLE_MS), file, { nowMs: BJ('2026-09-11T08:20:00'), fetcher: u.fetcher });
  assert.equal(windowsOf(file).length, 2);
  assert.deepEqual(await recordHistory(mkQuota(E_W4), file, { nowMs: T0, fetcher: u.fetcher }), { appended: 1, waiting: 1 });
  assert.deepEqual(u.asked, [[firstUse, firstUse + CYCLE_MS]]);
  // [08:18:27 ~ 13:18:27]:08 时桶中点 08:30 在窗口内算,13 时桶中点 13:30 在窗口外不算(次数 = 几点+1:9+10+11+12+13)
  assert.deepEqual(rowsOf(file).map((r) => [r.cycleStart, r.cycleEnd, r.calls, r.tokens]), [[firstUse, firstUse + CYCLE_MS, 55, 5500]]);
  assert.deepEqual(windowsOf(file), [win(E_W4)]);
  assert.deepEqual(droppedOf(file).map((d) => [d.cycleStart, d.cycleEnd, d.reason]), [[nominal - CYCLE_MS, nominal, 'superseded']]);
});

test('recordHistory:一个窗口查询失败不挡较新的窗口;失败的按退避重试,退避中不发请求', async () => {
  const file = tmpFile('fail.jsonl');
  putWindows(file, [win(E_W1 - CYCLE_MS), win(E_W1), win(E_W2)]); // 三个窗口都已结束于昨天
  let u = fakeUsage((s, e) => e === E_W1); // 只有中间那个(W1)查失败
  // 回归点:0.5.6 遇到失败就停,比它新的 W2 要等下一轮刷新
  assert.deepEqual(await recordHistory(mkQuota(E_W4), file, { nowMs: T0, fetcher: u.fetcher }), { appended: 2, waiting: 2 });
  assert.deepEqual(endsOf(file), [E_W1 - CYCLE_MS, E_W2]); // 较旧的、较新的都照常落盘
  assert.deepEqual(windowsOf(file).map((w) => [w.cycleEnd, w.why, w.tries, w.retryAt]),
    [[E_W1, 'error', 1, T0 + 15 * 60_000], [E_W4, undefined, undefined, undefined]]);
  u = fakeUsage();
  assert.deepEqual(await recordHistory(mkQuota(E_W4), file, { nowMs: T0 + 60_000, fetcher: u.fetcher }), { appended: 0, waiting: 2 });
  assert.deepEqual(u.asked, []); // 退避中:15 分钟内不再查它
  // 到点了再查,接口恢复 → 补上,顺序旧→新
  assert.deepEqual(await recordHistory(mkQuota(E_W4), file, { nowMs: T0 + 16 * 60_000, fetcher: u.fetcher }), { appended: 1, waiting: 1 });
  assert.deepEqual(endsOf(file), [E_W1 - CYCLE_MS, E_W2, E_W1]);
  assert.deepEqual(windowsOf(file), [win(E_W4)]);
});

test('recordHistory:一直查不到的窗口按 15 分钟 → 30 分钟 → 1 小时 → … → 封顶 6 小时退避,查不到就不硬造', async () => {
  const file = tmpFile('backoff.jsonl');
  putWindows(file, [win(E_W1)]);
  let asked = 0;
  const failing = async () => { asked++; throw new Error('HTTP 500'); };
  let now = T0;
  const gaps = [];
  for (let i = 0; i < 8; i++) {
    await recordHistory(mkQuota(E_W4), file, { nowMs: now, fetcher: failing });
    const w = windowsOf(file).find((x) => x.cycleEnd === E_W1);
    assert.deepEqual([w.tries, w.why], [i + 1, 'error']);
    if (i) gaps.push(w.retryAt - now);
    now = w.retryAt;
  }
  assert.deepEqual(gaps, [30, 60, 120, 240, 360, 360, 360].map((m) => m * 60_000));
  assert.equal(asked, 8);
  assert.equal(fs.existsSync(file), false);
});

test('recordHistory:明确返回 0 且数据完整的窗口隔天复核一次再记;缺桶的继续待补,不当成 0', async () => {
  const zeroUsage = () => {
    const f = fakeUsage();
    const fetcher = async (p) => {
      const r = await f.fetcher(p);
      r.tokensUsage = r.tokensUsage.map(() => 0);
      r.modelCallCount = r.modelCallCount.map(() => 0);
      r.totalUsage = { totalModelCallCount: 0, totalTokensUsage: 0 };
      return r;
    };
    return { asked: f.asked, fetcher };
  };
  const file = tmpFile('zero.jsonl');
  const far = BJ('2026-09-20T06:00:00'); // 一直进行中的窗口,不参与
  putWindows(file, [win(E_W1)]);
  let u = zeroUsage();
  // 00:40 读到完整的 0:先不记,复核排到次日结账时点
  assert.deepEqual(await recordHistory(mkQuota(far), file, { nowMs: T0, fetcher: u.fetcher }), { appended: 0, waiting: 2 });
  assert.equal(fs.existsSync(file), false);
  assert.deepEqual(windowsOf(file).map((w) => [w.cycleEnd, w.why, w.zeroAt, w.retryAt]), [[E_W1, 'zero', T0, BJ('2026-09-13T00:30:00')], [far, undefined, undefined, undefined]]);
  // 当天再刷:不查、不记
  assert.deepEqual(await recordHistory(mkQuota(far), file, { nowMs: BJ('2026-09-12T10:00:00'), fetcher: u.fetcher }), { appended: 0, waiting: 2 });
  assert.equal(u.asked.length, 1);
  // 次日复核还是 0 → 记 0
  const t2 = BJ('2026-09-13T00:40:00');
  assert.deepEqual(await recordHistory(mkQuota(far), file, { nowMs: t2, fetcher: u.fetcher }), { appended: 1, waiting: 1 });
  assert.deepEqual(rowsOf(file), [{ cycleStart: E_W1 - CYCLE_MS, cycleEnd: E_W1, calls: 0, tokens: 0, peakCalls: 0, peakTokens: 0, recordedAt: t2 }]);
  assert.equal(u.asked.length, 2);
  // 缺一个桶(数组和总量一起少算、对得上):不是 0,继续待补;补齐了按真值记
  const file2 = tmpFile('short.jsonl');
  putWindows(file2, [win(E_W1)]);
  const short = () => {
    const f = fakeUsage();
    const fetcher = async (p) => {
      const r = await f.fetcher(p);
      for (const k of ['x_time', 'tokensUsage', 'modelCallCount']) r[k].splice(2, 1);
      r.totalUsage = { totalModelCallCount: sum(r.modelCallCount), totalTokensUsage: sum(r.tokensUsage) };
      return r;
    };
    return { asked: f.asked, fetcher };
  };
  let s = short();
  assert.deepEqual(await recordHistory(mkQuota(far), file2, { nowMs: T0, fetcher: s.fetcher }), { appended: 0, waiting: 2 });
  assert.deepEqual(windowsOf(file2).map((w) => [w.why, w.zeroAt, w.tries]), [['labels', undefined, 1], [undefined, undefined, undefined]]);
  s = short(); // 15 分钟后再查还是缺 → 再退 30 分钟;始终不落盘,也不当成 0
  assert.deepEqual(await recordHistory(mkQuota(far), file2, { nowMs: T0 + 15 * 60_000, fetcher: s.fetcher }), { appended: 0, waiting: 2 });
  assert.deepEqual(windowsOf(file2).map((w) => [w.why, w.zeroAt, w.tries, w.retryAt]), [['labels', undefined, 2, T0 + 45 * 60_000], [undefined, undefined, undefined, undefined]]);
  assert.equal(fs.existsSync(file2), false);
  assert.deepEqual(await recordHistory(mkQuota(far), file2, { nowMs: T0 + 45 * 60_000, fetcher: fakeUsage().fetcher }), { appended: 1, waiting: 1 });
  assert.deepEqual(rowsOf(file2), [{ ...ROW_W1, recordedAt: T0 + 45 * 60_000 }]);
});

test('recordHistory:接口只给 totalUsage 时不拿它顶替,留到下次;下次给全了按逐时桶记', async () => {
  const file = tmpFile('totalonly.jsonl');
  const far = BJ('2026-09-20T06:00:00'); // 一直进行中的窗口,不参与
  putWindows(file, [win(E_W1)]);
  const totalOnly = async () => ({ totalUsage: { totalModelCallCount: 75, totalTokensUsage: 7500 } });
  // 回归点:0.5.6 会把 75 次 / 7500(含末端 14 时桶)直接写成定稿,下一轮判为已记
  assert.deepEqual(await recordHistory(mkQuota(far), file, { nowMs: T0, fetcher: totalOnly }), { appended: 0, waiting: 2 });
  assert.equal(fs.existsSync(file), false);
  assert.deepEqual(windowsOf(file).map((w) => [w.why, w.tries]), [['shape', 1], [undefined, undefined]]);
  assert.deepEqual(await recordHistory(mkQuota(far), file, { nowMs: T0 + 15 * 60_000, fetcher: fakeUsage().fetcher }), { appended: 1, waiting: 1 });
  assert.deepEqual(rowsOf(file), [{ ...ROW_W1, recordedAt: T0 + 15 * 60_000 }]);
});

test('recordHistory:非零窗口的响应里有一个 null 桶(标签齐全、总量对得上)→ 不入账,留待补;数据正常了再记', async () => {
  const file = tmpFile('nullcell.jsonl');
  const far = BJ('2026-09-20T06:00:00'); // 一直进行中的窗口,不参与
  putWindows(file, [win(E_W1)]);
  const nullCell = () => {
    const f = fakeUsage();
    const fetcher = async (p) => {
      const r = await f.fetcher(p);
      r.tokensUsage[2] = null;
      r.totalUsage.totalTokensUsage -= 1200; // 把那一格当 0,总量照样对得上
      return r;
    };
    return { asked: f.asked, fetcher };
  };
  // 回归点:0.5.7 初稿会立刻写成 60 次 / 4800
  const u = nullCell();
  assert.deepEqual(await recordHistory(mkQuota(far), file, { nowMs: T0, fetcher: u.fetcher }), { appended: 0, waiting: 2 });
  assert.equal(fs.existsSync(file), false);
  assert.deepEqual(windowsOf(file).map((w) => [w.why, w.tries]), [['shape', 1], [undefined, undefined]]);
  assert.deepEqual(await recordHistory(mkQuota(far), file, { nowMs: T0 + 15 * 60_000, fetcher: fakeUsage().fetcher }), { appended: 1, waiting: 1 });
  assert.deepEqual(rowsOf(file), [{ ...ROW_W1, recordedAt: T0 + 15 * 60_000 }]);
});

test('recordHistory:旧文件里有乱序/重复/残缺的旧记录时不重写;同一周期不因它们再记一遍', async () => {
  for (const text of [
    [E_W1 - CYCLE_MS, E_W1].map((e) => JSON.stringify(rowOf(e))).join('\n') + '\n',
    [E_W1, E_W1 - CYCLE_MS, E_W1].map((e) => JSON.stringify(rowOf(e))).join('\n') + '\n',
    '{"cycleEnd": oops\n' + JSON.stringify(rowOf(E_W1 - CYCLE_MS)) + '\n' + JSON.stringify(rowOf(E_W1)), // 夹坏行、末尾无换行
  ]) {
    const file = tmpFile('old.jsonl');
    fs.writeFileSync(file, text);
    putWindows(file, [win(E_W1)]);
    const u = fakeUsage();
    assert.deepEqual(await recordHistory(mkQuota(E_W4), file, { nowMs: T0, fetcher: u.fetcher }), { appended: 0, waiting: 1 });
    assert.deepEqual(u.asked, []);
    assert.equal(fs.readFileSync(file, 'utf8'), text); // 一个字节不动
  }
  // 只记过较旧的那个:新的追加在后面,另起一行,原有字节不动
  const file = tmpFile('append.jsonl');
  const head = '{"cycleEnd": oops\n' + JSON.stringify(rowOf(E_W1 - CYCLE_MS));
  fs.writeFileSync(file, head);
  putWindows(file, [win(E_W1)]);
  const t = T0;
  assert.deepEqual(await recordHistory(mkQuota(E_W4), file, { nowMs: t, fetcher: fakeUsage().fetcher }), { appended: 1, waiting: 1 });
  const after = fs.readFileSync(file, 'utf8');
  assert.ok(after.startsWith(head + '\n') && after.endsWith('\n'));
  assert.deepEqual(endsOf(file), [E_W1 - CYCLE_MS, E_W1]);
  assert.deepEqual(fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).map((l) => { try { return JSON.parse(l); } catch { return null; } })[2], { ...ROW_W1, recordedAt: t });
});

test('recordHistory:待记的超过 40 条时最旧的让位、结束超过 7 天的放弃——都写进 <file>.dropped.jsonl,不静默淘汰', async () => {
  const file = tmpFile('overflow.jsonl');
  // 41 个互不重叠、都还没结束的窗口(单账户 7 天内最多约 34 个,这是旁路文件被塞爆的极端情形)
  // 回归点:0.5.6 只留 12 条且不留痕迹——接口连着失败两三天,最旧的还不到 7 天就悄悄没了
  const base = BJ('2026-09-12T06:00:00');
  const many = Array.from({ length: 41 }, (_, i) => win(base + i * CYCLE_MS));
  putWindows(file, many);
  const u = fakeUsage();
  assert.deepEqual(await recordHistory(mkQuota(base), file, { nowMs: T0, fetcher: u.fetcher }), { appended: 0, waiting: 40 });
  assert.deepEqual(u.asked, []);
  assert.deepEqual(windowsOf(file), many.slice(1)); // 最旧的那条让位
  assert.deepEqual(droppedOf(file).map((d) => [d.cycleStart, d.cycleEnd, d.reason, d.why, d.droppedAt]),
    [[many[0].cycleStart, many[0].cycleEnd, 'overflow', null, T0]]);
  // 结束超过 7 天的窗口直接放弃、不发请求;3 天前的照常记
  const file2 = tmpFile('stale.jsonl');
  const now = BJ('2026-09-16T00:40:00');
  const stale = BJ('2026-09-08T14:00:00');
  const cur = BJ('2026-09-16T05:00:00');
  putWindows(file2, [win(stale), win(E_W4)]);
  const u2 = fakeUsage();
  assert.deepEqual(await recordHistory(mkQuota(cur), file2, { nowMs: now, fetcher: u2.fetcher }), { appended: 1, waiting: 1 });
  assert.deepEqual(u2.asked, [[E_W4 - CYCLE_MS, E_W4]]);
  assert.deepEqual(windowsOf(file2), [win(cur)]);
  assert.deepEqual(droppedOf(file2).map((d) => [d.cycleEnd, d.reason]), [[stale, 'expired']]);
  // 没有 5 小时池:什么都不写
  const file3 = tmpFile('nopool.jsonl');
  assert.deepEqual(await recordHistory({ limits: [] }, file3, { nowMs: now, fetcher: u2.fetcher }), { appended: 0, waiting: 0 });
  assert.equal(fs.existsSync(`${file3}.windows.json`), false);
  assert.equal(fs.existsSync(`${file3}.dropped.jsonl`), false);
});
