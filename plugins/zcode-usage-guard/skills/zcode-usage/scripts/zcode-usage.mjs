#!/usr/bin/env node
/**
 * GLM / 智谱 Coding Plan 用量查询(零依赖,需 Node >= 18)
 *
 * 数据来源与官方 glm-plan-usage 插件相同:
 *   GET {domain}/api/monitor/usage/quota/limit   —— 5 小时池 / 每周额度 / MCP 每月额度
 *   GET {domain}/api/monitor/usage/model-usage   —— 模型 token 用量(当日)
 *   GET {domain}/api/monitor/usage/tool-usage    —— MCP 工具调用(当日)
 * domain 取自 baseURL:open.bigmodel.cn(智谱)或 api.z.ai(国际)。
 *
 * API Key 自动读取顺序(靠前的优先):
 *   1. --key/--base 运行参数
 *   2. 环境变量 ANTHROPIC_AUTH_TOKEN + ANTHROPIC_BASE_URL
 *   3. 手动配置文件 ~/.zcode/zcode-usage-manual.json
 *      (macOS HUD / Windows 悬浮窗的「🔑 配置 API Key」界面写入,CLI 查询同样生效)
 *   4. ZCode 配置 ~/.zcode/v2/config.json(兼容 ~/.zcode/config.json):
 *      扫描全部已启用 provider(不再只认固定 4 个名字,自定义 provider 也能识别),
 *      但只接受 open.bigmodel.cn / api.z.ai 两个域名——zcode.z.ai(启动版套餐)没有
 *      /api/monitor 监控接口,拿它的凭据查询必然 404,宁可报「未找到 Key」
 *      引导用户走悬浮窗的 🔑 手动配置
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
const nodeRequire = createRequire(import.meta.url);
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const argv = process.argv.slice(2);
const asJson = argv.includes('--json');
const asHook = argv.includes('--hook');
const flagValue = (name) => {
  const i = argv.indexOf(name);
  return i >= 0 ? argv[i + 1] : undefined;
};
// 额度采样历史:--samples 改存储路径,
// --quota-history [N] / --export-quota-csv <path> 为纯本地视图(无需凭据)
const samplesArg = flagValue('--samples');
const exportQuotaCsvArg = flagValue('--export-quota-csv');
const quotaHistoryCount = (() => {
  const n = parseInt(flagValue('--quota-history'), 10);
  return Number.isFinite(n) && n > 0 ? Math.min(n, 60) : 8;
})();

// ---------- 自安装:node zcode-usage.mjs --install ----------
const COMMAND_MD = `---
description: 查询智谱 GLM Coding Plan 的 5 小时/每周/每月额度与用量
---

运行以下命令查询 Coding Plan 用量:

\`\`\`bash
node ~/.zcode/scripts/zcode-usage.mjs
\`\`\`

(若 ~ 无法展开,改用: node "$HOME/.zcode/scripts/zcode-usage.mjs")

然后将输出用简洁的中文表格汇报给用户,必须包含:

1. **5 小时 Prompt 池**:已用百分比、重置时间(倒计时)
2. **每周额度**:已用百分比、重置时间
3. **MCP 工具调用(每月)**:已用/总量、剩余次数、重置时间、各工具明细
4. **当日模型用量**:调用次数、token 消耗、高峰期(工作日 14–18 时)/非高峰期拆分、按模型汇总(如有)
5. **近7天窗口平均水位**:如输出含该行则一并汇报(口径:各五小时周期末次已用%
   按窗口加权平均;末次观测是下界,周期最终使用率未知);用户想看逐周期水位历史时,
   运行 node ~/.zcode/scripts/zcode-usage.mjs --quota-history(纯本地读取,无需凭据);
   用户想看曲线图时,运行 node ~/.zcode/scripts/quota-curve.mjs(独立窗口,立即返回)

如果命令执行失败,原样展示错误信息,并提示用户:API Key 存放在 ~/.zcode/v2/config.json,
可在 ZCode 的模型设置中重新配置,或去智谱开放平台「个人编程套餐 > 用量统计」网页版查看。

不要改写或猜测数字,一切以脚本输出为准;如需原始 JSON,可运行带 --json 参数的同一命令。
`;

if (argv.includes('--install')) {
  const home = os.homedir();
  const scriptDest = path.join(home, '.zcode', 'scripts', 'zcode-usage.mjs');
  const commandDest = path.join(home, '.zcode', 'commands', 'usage.md');
  fs.mkdirSync(path.dirname(scriptDest), { recursive: true });
  fs.mkdirSync(path.dirname(commandDest), { recursive: true });
  const selfPath = fileURLToPath(import.meta.url);
  if (path.resolve(selfPath) !== path.resolve(scriptDest)) {
    fs.copyFileSync(selfPath, scriptDest);
  }
  fs.writeFileSync(commandDest, COMMAND_MD, 'utf8');
  console.log('安装完成:');
  console.log(`  脚本   -> ${scriptDest}`);
  console.log(`  命令   -> ${commandDest}(ZCode 新开对话输入 /usage)`);

  // 悬浮窗(仅 Windows,且安装目录里带有 widget 脚本)
  const selfDir = path.dirname(selfPath);
  const widgetSrc = path.join(selfDir, 'zcode-usage-widget.ps1');
  if (process.platform === 'win32' && fs.existsSync(widgetSrc)) {
    const widgetDest = path.join(home, '.zcode', 'scripts', 'zcode-usage-widget.ps1');
    fs.copyFileSync(widgetSrc, widgetDest);
    const winPath = widgetDest.replace(/\//g, '\\');
    const vbs = `CreateObject("WScript.Shell").Run "powershell -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File ""${winPath}""", 0, False\r\n`;
    const launchVbs = path.join(home, '.zcode', 'scripts', 'zcode-usage-widget-launch.vbs');
    fs.writeFileSync(launchVbs, vbs, 'ascii');
    // 开机自启
    const startupDir = path.join(home, 'AppData', 'Roaming', 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'Startup');
    fs.mkdirSync(startupDir, { recursive: true });
    fs.writeFileSync(path.join(startupDir, 'zcode-usage-widget.vbs'), vbs, 'ascii');
    // 立即弹出悬浮窗(已有实例在运行时,会自动唤起到前台)
    spawn('wscript.exe', [launchVbs], { detached: true, stdio: 'ignore', windowsHide: true }).unref();
    console.log('  悬浮窗 -> 已安装并启动(置顶显示,每 10 分钟刷新)');
    console.log('           隐藏/唤回:Ctrl+G 全局快捷键;启动 ZCode 时也会自动唤起');
    console.log('           开机自启已开启(悬浮窗右键菜单可关闭)');
  } else if (process.platform === 'win32') {
    console.log('  悬浮窗 -> 未安装(当前目录没有 zcode-usage-widget.ps1;从完整 zip 安装可获得)');
  }
  // 用量曲线(全家桶):quota-curve.mjs + curve.html + echarts.min.js 三件套
  const curveFiles = ['quota-curve.mjs', 'curve.html', 'echarts.min.js'];
  if (fs.existsSync(path.join(selfDir, 'curve.html'))) {
    for (const f of curveFiles) {
      const src = path.join(selfDir, f);
      if (fs.existsSync(src)) fs.copyFileSync(src, path.join(home, '.zcode', 'scripts', f));
    }
    console.log('  用量曲线 -> 已安装(node ~/.zcode/scripts/quota-curve.mjs 打开;悬浮窗右键菜单「📈 用量曲线」)');
  }
  process.exit(0);
}

// ---------- 反安装:清除 --install 安装的全部内容 ----------
if (argv.includes('--uninstall')) {
  const home = os.homedir();
  const { exec } = await import('node:child_process');
  const removed = [];
  // 1. 结束悬浮窗进程
  if (process.platform === 'win32') {
    exec('powershell -NoProfile -Command "Get-CimInstance Win32_Process -Filter \'Name=\'\'powershell.exe\'\'\' | Where-Object { $_.CommandLine -match \'zcode-usage-widget\' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force }"',
      () => { });
  }
  // 2. 删除文件
  const targets = [
    path.join(home, 'AppData', 'Roaming', 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'Startup', 'zcode-usage-widget.vbs'),
    path.join(home, '.zcode', 'scripts', 'zcode-usage.mjs'),
    path.join(home, '.zcode', 'scripts', 'zcode-usage-widget.ps1'),
    path.join(home, '.zcode', 'scripts', 'zcode-usage-widget-launch.vbs'),
    path.join(home, '.zcode', 'scripts', 'zcode-usage-widget.pos.json'),
    path.join(home, '.zcode', 'scripts', 'quota-curve.mjs'),
    path.join(home, '.zcode', 'scripts', 'curve.html'),
    path.join(home, '.zcode', 'scripts', 'echarts.min.js'),
    path.join(home, '.zcode', 'scripts', 'quota-curve.port'),
    path.join(home, '.zcode', 'commands', 'usage.md'),
  ];
  // 采样历史(quota-samples.jsonl)与周期台账/设置一样属于用户数据,卸载不删
  for (const t of targets) {
    if (fs.existsSync(t)) { fs.rmSync(t); removed.push(t); }
  }
  // 3. 移除 cli 配置里的 SessionStart hook
  const cliConfig = path.join(home, '.zcode', 'cli', 'config.json');
  try {
    const cfg = JSON.parse(fs.readFileSync(cliConfig, 'utf8'));
    if (cfg.hooks && cfg.hooks.events) {
      // 只移除引用了 zcode-usage 的 hook 条目,保留用户自己的其他 hooks
      const hookText = (h) => JSON.stringify(h);
      let touched = false;
      for (const ev of Object.keys(cfg.hooks.events)) {
        const groups = cfg.hooks.events[ev] || [];
        const kept = groups
          .map((g) => (g.hooks
            ? { ...g, hooks: g.hooks.filter((h) => !hookText(h).includes('zcode-usage')) }
            : g))
          .filter((g) => !g.hooks || g.hooks.length > 0);
        if (kept.length !== groups.length
          || kept.some((g, i) => hookText(g) !== hookText(groups[i]))) touched = true;
        if (kept.length) cfg.hooks.events[ev] = kept;
        else delete cfg.hooks.events[ev];
      }
      if (Object.keys(cfg.hooks.events).length === 0) delete cfg.hooks;
      if (touched) {
        fs.writeFileSync(cliConfig, JSON.stringify(cfg, null, 2) + '\n');
        removed.push(cliConfig + ' (zcode-usage hooks)');
      }
    }
  } catch { /* 配置读取失败则跳过 */ }
  console.log('卸载完成。已清除:');
  for (const r of removed) console.log('  - ' + r);
  if (!removed.length) console.log('  (没有发现已安装的内容)');
  console.log('插件本体请在 ZCode 设置 → 插件管理中卸载(其悬浮窗会随之自动退出)。');
  process.exit(0);
}


// ---------- 凭据与域名 ----------
function fromArgs() {
  const key = flagValue('--key'), base = flagValue('--base');
  return key && base ? { token: key, base, from: 'args' } : null;
}
function fromEnv() {
  const token = process.env.ANTHROPIC_AUTH_TOKEN || process.env.ZAI_API_KEY || '';
  // ZAI_API_KEY 单独出现时默认国际站;ANTHROPIC_AUTH_TOKEN 可能指向任意代理,没 base 不瞎猜
  const base = process.env.ANTHROPIC_BASE_URL
    || (!process.env.ANTHROPIC_AUTH_TOKEN && process.env.ZAI_API_KEY
      ? 'https://api.z.ai/api/anthropic' : '');
  return token && base ? { token, base, from: 'env' } : null;
}
/// 读 JSON 文件;容忍 Windows 编辑器常加的 UTF-8 BOM,读不了返回 null
function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
  } catch { return null; }
}
/// 手动配置文件:悬浮窗「🔑 配置 API Key」界面写入,CLI 查询同样生效
function fromManualFile() {
  const obj = readJson(path.join(os.homedir(), '.zcode', 'zcode-usage-manual.json'));
  const key = typeof obj?.apiKey === 'string' ? obj.apiKey.trim() : '';
  const base = typeof obj?.apiBase === 'string' ? obj.apiBase.trim() : '';
  return key && base ? { token: key, base, from: 'manual' } : null;
}
function fromZcodeConfig() {
  const files = [
    path.join(os.homedir(), '.zcode', 'v2', 'config.json'), // 当前 ZCode
    path.join(os.homedir(), '.zcode', 'config.json'),       // 兼容其他版本的布局
  ];
  // 监控接口只存在于两个官方域名;zcode.z.ai(启动版套餐)没有 /api/monitor,
  // 拿它的凭据去查必然 404,直接跳过,让报错引导用户走「🔑 手动配置」
  const monitorHosts = ['open.bigmodel.cn', 'api.z.ai'];
  // 同域名内按 编程套餐 > 通用 优先;列表外的自定义 provider 排最后兜底
  const prefer = [
    'builtin:bigmodel-coding-plan', 'builtin:zai-coding-plan',
    'builtin:bigmodel', 'builtin:zai',
  ];
  for (const file of files) {
    if (!fs.existsSync(file)) continue;
    const cfg = readJson(file);
    const providers = cfg?.provider || cfg?.providers;
    if (!providers || typeof providers !== 'object') continue;
    // 扫描全部 provider;凭据字段兼容 options.apiKey/baseURL 与顶层 apiKey/base 两种写法
    const found = [];
    for (const [name, pv] of Object.entries(providers)) {
      const key = pv?.options?.apiKey ?? pv?.options?.api_key ?? pv?.apiKey;
      const base = pv?.options?.baseURL ?? pv?.options?.base_url ?? pv?.baseURL ?? pv?.base;
      if (pv?.enabled === false || !key || !base) continue;
      let host;
      try { host = new URL(base).host; } catch { continue; }
      if (!monitorHosts.includes(host)) continue;
      const rank = prefer.indexOf(name);
      found.push({ name, token: key, base, rank: rank < 0 ? 9 : rank });
    }
    found.sort((a, b) => a.rank - b.rank); // sort 稳定,同分保持配置文件里的先后
    if (found.length) {
      return { token: found[0].token, base: found[0].base, from: `zcode:${found[0].name}` };
    }
  }
  return null;
}

// 凭据惰性解析(main 入口才执行):被 zcode-usage.test.mjs import 时不触发查找与退出
let cred = null;
let origin = null;
export function ensureCred() {
  if (cred) return;
  const found = findCred();
  if (!found) {
    console.error('未找到 Coding Plan API Key。请任选其一:');
    console.error('  1. 在 ZCode 中配置 Coding Plan API Key(~/.zcode/v2/config.json)');
    console.error('  2. 悬浮窗里点「🔑 配置 API Key」填写(推荐,保存到 ~/.zcode/zcode-usage-manual.json,CLI 查询同样生效)');
    console.error('  3. 设置环境变量 ANTHROPIC_AUTH_TOKEN 和 ANTHROPIC_BASE_URL');
    console.error('  4. 运行时传参: --key <apiKey> --base https://open.bigmodel.cn/api/anthropic');
    process.exit(1);
  }
  setCred(found);
}

/** 非退出式凭据探测(服务类调用方用:quota-curve 找不到 Key 时优雅降级而非退出) */
export function findCred() {
  return fromArgs() || fromEnv() || fromManualFile() || fromZcodeConfig();
}

/** 注入已找到的凭据,使 get() 走对应 origin */
export function setCred(found) {
  cred = found;
  origin = new URL(found.base).origin;
}

// ---------- 请求 ----------
// 常规查询 10s、hook 模式 5s,防止网络悬挂时阻塞悬浮窗 UI 或会话启动
const FETCH_TIMEOUT = asHook ? 5000 : 10000;
let bearerTried = false;
export async function get(p) {
  let res;
  try {
    res = await fetch(origin + p, {
      headers: {
        Authorization: cred.token,
        'Accept-Language': 'zh-CN,zh',
        'Content-Type': 'application/json',
      },
      signal: AbortSignal.timeout(FETCH_TIMEOUT),
    });
  } catch (e) {
    throw new Error(e.name === 'TimeoutError' || e.name === 'AbortError'
      ? `请求超时(${FETCH_TIMEOUT / 1000}s):${origin} 无响应,请检查网络`
      : `网络错误,无法连接 ${origin}:${e.message}`);
  }
  if (res.status === 401 && !bearerTried && !cred.token.startsWith('Bearer ')) {
    bearerTried = true;
    cred.token = `Bearer ${cred.token}`;
    return get(p);
  }
  if (!res.ok) throw new Error(`${p} -> HTTP ${res.status}`);
  const body = await res.json();
  if (body.code !== undefined && body.code !== 200 && body.code !== 0) {
    throw new Error(`${p} -> ${body.msg || body.code}`);
  }
  return body.data ?? body;
}

// ---------- 北京时间纯函数(export 供 zcode-usage.test.mjs 单测) ----------
// 智谱服务端按北京时间(UTC+8)记账并定义峰时;全部用 +08:00 显式折算,与本机时区无关
// (借鉴 zcode-watch 的做法——本机恰好 UTC+8 时结果与旧实现一致,海外/出差机器不会错位)。
const BJ_OFFSET_MS = 8 * 3600_000;
const z2 = (n) => String(n).padStart(2, '0');

/** epoch(ms) → 北京时间字符串 'YYYY-MM-DD HH:mm:ss'(纯 UTC 运算,不吃本机时区) */
export function bjFmt(ms) {
  const d = new Date(ms + BJ_OFFSET_MS);
  return `${d.getUTCFullYear()}-${z2(d.getUTCMonth() + 1)}-${z2(d.getUTCDate())}`
    + ` ${z2(d.getUTCHours())}:${z2(d.getUTCMinutes())}:${z2(d.getUTCSeconds())}`;
}

/** epoch(ms) → 所在北京日的 00:00:00(epoch);当日查询窗口的起点 */
export function bjDayStartMs(ms) {
  const d = new Date(ms + BJ_OFFSET_MS);
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()) - BJ_OFFSET_MS;
}

/** 'YYYY-MM-DD' → 星期(0=周日),走 Date.UTC 不吃本机时区;畸形返回 -1 */
export function weekdayOfDateStr(dateStr) {
  const [y, m, d] = String(dateStr).split('-').map(Number);
  if (!y || !m || !d) return -1;
  return new Date(Date.UTC(y, m - 1, d)).getUTCDay();
}

/** 小时桶标签(服务端北京时间 'YYYY-MM-DD HH:00')是否落在高峰:工作日 14–17 点。
 *  星期取自标签自身的日期,而非当前时刻——跨零点/周末边界自洽;畸形标签返回 false */
export function isPeakHourLabel(label) {
  const s = String(label || '');
  const dow = weekdayOfDateStr(s.slice(0, 10));
  if (dow < 1 || dow > 5) return false;
  const hour = Number(s.slice(11, 13));
  return hour >= 14 && hour <= 17;
}

/** 账号口径对齐:官方小时格对"进行中的小时"延迟计数,而本机 sqlite 实时落库——
 *  直接相除会在对话进行中虚超 100%(实测 121%)。按小时与本机取大:
 *  完整小时官方含该 key 全部设备故 ≥ 本机;滞后小时用本机补齐(其他设备当前小时无法知晓,如实不计)。
 *  返回 reported(官方原值)与 aligned(对齐后,≥ 本机同通道合计),supplementedT 为本机补了多少。 */
export function alignAccountHourly(offT, offC, locT, locC) {
  let reportedT = 0, reportedC = 0, alignedT = 0, alignedC = 0, supplementedT = 0;
  for (let h = 0; h < 24; h++) {
    const ot = Number(offT?.[h]) || 0, oc = Number(offC?.[h]) || 0;
    const lt = Number(locT?.[h]) || 0, lc = Number(locC?.[h]) || 0;
    reportedT += ot; reportedC += oc;
    alignedT += Math.max(ot, lt);
    alignedC += Math.max(oc, lc);
    supplementedT += Math.max(0, lt - ot);
  }
  return { reportedT, reportedC, alignedT, alignedC, supplementedT };
}

/** model-usage 当日响应 → 高峰用量 { calls, tokens }(逐小时桶按标签归类) */
export function peakOf(modelUsage) {
  let calls = 0;
  let tokens = 0;
  const xTime = modelUsage?.x_time || [];
  for (let i = 0; i < xTime.length; i++) {
    if (!isPeakHourLabel(xTime[i])) continue;
    calls += Number(modelUsage.modelCallCount?.[i]) || 0;
    tokens += Number(modelUsage.tokensUsage?.[i]) || 0;
  }
  return { calls, tokens };
}

// ---------- 周期历史导出:--export-csv <out.csv>(读本地 JSONL,无需凭据、不发请求) ----------
const historyArg = flagValue('--history');
const csvArg = flagValue('--export-csv');
if (csvArg) {
  const histFile = historyArg || path.join(os.homedir(), '.zcode', 'scripts', 'usage-history.jsonl');
  const rows = fs.existsSync(histFile)
    ? fs.readFileSync(histFile, 'utf8').split('\n').filter(Boolean)
      .map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean)
    : [];
  const head = 'cycle_start_beijing,cycle_end_beijing,calls,tokens,peak_calls,peak_tokens';
  const body = rows.map((r) => [
    bjFmt(Number(r.cycleStart)), bjFmt(Number(r.cycleEnd)),
    Number(r.calls) || 0, Number(r.tokens) || 0,
    Number(r.peakCalls) || 0, Number(r.peakTokens) || 0,
  ].join(','));
  fs.writeFileSync(csvArg, [head, ...body].join('\n') + (body.length ? '\n' : ''));
  console.log(`已导出 ${body.length} 条周期记录 -> ${csvArg}`);
  process.exit(0);
}
// ---------- 颜色与排版 ----------
// 仅在真终端且明确支持 ANSI 时着色(Git Bash 有 TERM,Windows Terminal 有 WT_SESSION);
// 管道/重定向/老式 cmd 下自动输出纯文本,避免乱码。NO_COLOR 可强制关闭。
const supportsAnsi = process.platform !== 'win32'
  || !!process.env.TERM
  || !!process.env.WT_SESSION
  || process.env.ConEmuANSI === 'ON';
const useColor = !process.env.NO_COLOR && process.stdout.isTTY && supportsAnsi;
const c = (code, s) => (useColor ? `\x1b[${code}m${s}\x1b[0m` : s);
const bold = (s) => c('1', s);
const dim = (s) => c('2', s);
// 用量越高越醒目:<50% 绿,50-80% 黄,>=80% 红加粗
const rateStyle = (p) => (p >= 80 ? '1;31' : p >= 50 ? '33' : '32');

// 显示宽度:中日韩全角/emoji 按 2 列计,用于对齐
function dw(s) {
  let w = 0;
  for (const ch of s) {
    const cp = ch.codePointAt(0);
    const wide = (cp >= 0x1100 && cp <= 0x115f) || (cp >= 0x2e80 && cp <= 0xa4cf)
      || (cp >= 0xac00 && cp <= 0xd7a3) || (cp >= 0xf900 && cp <= 0xfaff)
      || (cp >= 0xfe30 && cp <= 0xfe6f) || (cp >= 0xff00 && cp <= 0xff60)
      || (cp >= 0xffe0 && cp <= 0xffe6) || (cp >= 0x1f300 && cp <= 0x1faff)
      || (cp >= 0x20000 && cp <= 0x3fffd);
    w += wide ? 2 : 1;
  }
  return w;
}
const padEndW = (s, width) => s + ' '.repeat(Math.max(0, width - dw(s)));

// ---------- 展示辅助 ----------
const UNIT_NAME = { 3: '小时', 5: '个月', 6: '周' }; // 接口实测:unit 3/5/6 对应时/月/周
const periodText = (u, n) => (UNIT_NAME[u] ? `${n}${UNIT_NAME[u]}` : `${n}×unit${u}`);
const fmtTime = (ts) => ts > 0
  ? new Date(ts).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' })
  : '—';
const fmtTs = (ts) => ts > 0
  ? new Date(ts).toLocaleString('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' })
  : '—';
function countdown(ms) {
  if (!ms || ms <= 0) return '';
  const min = Math.round(ms / 60000);
  const d = Math.floor(min / 1440), h = Math.floor((min % 1440) / 60), m = min % 60;
  const parts = [];
  if (d) parts.push(`${d} 天`);
  if (h) parts.push(`${h} 小时`);
  if (m || (!d && !h)) parts.push(`${m} 分钟`);
  return parts.join(' ') + '后';
}
const fmtNum = (n) => Number(n || 0).toLocaleString('zh-CN');
const fmtTokens = (n) => {
  const v = Number(n || 0);
  return v >= 1e8 ? (v / 1e8).toFixed(2) + ' 亿'
    : v >= 1e4 ? (v / 1e4).toFixed(1) + ' 万'
    : fmtNum(v);
};
function bar(pct, width = 18) {
  const p = Math.max(0, Math.min(100, Number(pct) || 0));
  const filled = Math.round((p / 100) * width);
  const style = rateStyle(p);
  return c(style, '▰'.repeat(filled) + '▱'.repeat(width - filled)) + '  ' + c(style, `已用 ${p.toFixed(1)}%`);
}

function labelFor(limit) {
  const period = periodText(limit.unit, limit.number);
  if (limit.type === 'TIME_LIMIT') return `MCP 工具调用(${period})`;
  if (period.includes('小时')) return '5 小时 Prompt 池';
  if (period.includes('周')) return '每周额度';
  return `Prompt 额度(${period})`;
}
const iconFor = (limit) => {
  if (limit.type === 'TIME_LIMIT') return '🔧';
  return periodText(limit.unit, limit.number).includes('小时') ? '🕐' : '📅';
};

const LABEL_W = 22; // 标签列显示宽度,保证进度条对齐
const rule = (ch) => c('2;36', ch.repeat(50));

// ---------- 额度采样历史(观测口径,零依赖 JSONL) ----------
// 与 usage-history.jsonl(周期消费台账)互补:台账记"每周期用了多少量",采样记"额度水位怎么走的"。
// 语义守则(与 widget 一致):只记观测事实,不回填不插值;过期窗口(resetAt<=at)拒绝;
// 同刻去重;最终使用率未知(末次水位是下界,顶格 100% 的周期真实消耗可能更高);
// 程序没在跑的时段就是没有采样(悬浮窗/插件不在 = 空窗)。
const DEFAULT_SAMPLES_FILE = () => path.join(os.homedir(), '.zcode', 'scripts', 'quota-samples.jsonl');

/** 读取采样 JSONL;坏行跳过(与 recordHistory 同风格) */
export function readSamples(file) {
  if (!fs.existsSync(file)) return [];
  return fs.readFileSync(file, 'utf8').split('\n')
    .filter(Boolean)
    .map((l) => { try { return JSON.parse(l); } catch { return null; } })
    .filter(Boolean);
}

/** 一次成功查询 → 追加一条采样;返回是否落盘及原因(调用方兜住异常,不影响主流程)。
 *  去重键 (at, resetAt, host) 对全文件查重(等价 widget 的 UNIQUE 约束):
 *  任意位置的重复都会被拦,跨服务商的同刻采样各留一条。 */
export function recordSample(quota, file, nowMs, host) {
  const l = (quota?.limits || []).find((x) => x.type !== 'TIME_LIMIT' && x.unit === 3);
  const pct = Number(l?.percentage);
  const resetAt = Number(l?.nextResetTime);
  if (!l || l.percentage === null || l.percentage === undefined
    || !Number.isFinite(pct) || pct < 0 || pct > 100 || !(resetAt > 0)) {
    return { recorded: false, reason: 'no-five-hour-pool' }; // 含 null/缺失水位:绝不伪造 0%
  }
  if (resetAt <= nowMs) return { recorded: false, reason: 'expired-window' };
  const hostKey = String(host || 'unknown');
  const seen = new Set(readSamples(file)
    .map((s) => `${Number(s.at)}|${Number(s.resetAt)}|${s.host || ''}`));
  if (seen.has(`${nowMs}|${resetAt}|${hostKey}`)) {
    return { recorded: false, reason: 'duplicate' };
  }
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.appendFileSync(file, JSON.stringify({
    at: nowMs, resetAt, usedPct: pct,
    level: String(quota.level || 'unknown').toUpperCase(),
    host: hostKey,
  }) + '\n');
  return { recorded: true };
}

/** 燃尽预测:对进行中的五小时窗口,取最近 windowMs(默认45分钟)采样做最小二乘,
 *  斜率显著为负(≥0.05%/分钟)才外推。pairs:[[atMs, 剩余%]](乱序可);返回 null =
 *  最近无消耗或数据不足——预测只说有依据的话,不硬凑。
 *  zeroAtMs 预计打满时刻;projectedRemainingAt(tMs) 窗口内任意时刻的预计剩余(截0)。 */
export function forecastWindow(pairs, nowMs = Date.now(), windowMs = 45 * 60e3) {
  const rows = pairs
    .filter(([t, v]) => Number.isFinite(t) && Number.isFinite(v) && t <= nowMs && v >= 0 && v <= 100)
    .sort((a, b) => a[0] - b[0]);
  const recent = rows.filter(([t]) => t >= nowMs - windowMs);
  if (recent.length < 2) return null;
  const t0 = recent[0][0], t1 = recent[recent.length - 1][0];
  if (t1 - t0 < 5 * 60e3) return null;
  const x = recent.map(([t]) => (t - t0) / 60000);
  const y = recent.map(([, v]) => v);
  const n = x.length;
  let sx = 0, sy = 0, sxx = 0, sxy = 0;
  for (let i = 0; i < n; i++) { sx += x[i]; sy += y[i]; sxx += x[i] * x[i]; sxy += x[i] * y[i]; }
  const denom = n * sxx - sx * sx;
  if (Math.abs(denom) < 1e-9) return null;
  const slope = (n * sxy - sx * sy) / denom;            // 剩余%/分钟(消耗时为负)
  if (slope > -0.05) return null;                        // 消耗太慢视作停滞,不预测
  const lastT = t1, lastV = y[n - 1];
  const perMin = -slope;                                 // 正数 = 消耗速度
  const projectedRemainingAt = (tMs) =>
    Math.max(0, Math.min(100, lastV - perMin * (tMs - lastT) / 60000));
  return {
    perMinPct: Math.round(perMin * 1000) / 1000,
    basedOnCount: n,
    spanMinutes: Math.round((t1 - t0) / 60000),
    lastAt: lastT,
    lastRemaining: Math.round(lastV * 10) / 10,
    zeroAtMs: lastV / perMin * 60000 + lastT,
    projectedRemainingAt,
  };
}

/** 组装给三端消费的预测摘要(基于采样文件里进行中的五小时窗口);无预测返回 null */
export function forecastSummaryFromSamples(samples, nowMs = Date.now()) {
  const active = samples.filter((s) => Number(s.resetAt) > nowMs);
  if (!active.length) return null;
  const resetAt = Number(active[active.length - 1].resetAt);
  const pairs = active
    .filter((s) => Number(s.resetAt) === resetAt)
    .map((s) => [Number(s.at), 100 - Number(s.usedPct)]);
  const fc = forecastWindow(pairs, nowMs);
  if (!fc) return null;
  return {
    perMinPct: fc.perMinPct, basedOnCount: fc.basedOnCount, spanMinutes: fc.spanMinutes,
    lastRemaining: fc.lastRemaining, resetAt,
    zeroAtMs: fc.zeroAtMs,
    projectedRemainingAtReset: Math.round(fc.projectedRemainingAt(resetAt) * 10) / 10,
  };
}

/** 采样 → 周期分组(按 host+resetAt,不同服务商的流不合并):首见/末次/峰值水位、
 *  采样数、是否进行中;resetAt 降序。水位非法(非有限数/越界)的行忽略。 */
export function periodsOf(samples, nowMs) {
  const byReset = new Map();
  for (const s of samples) {
    const resetAt = Number(s.resetAt);
    const pct = Number(s.usedPct);
    const at = Number(s.at);
    if (!(resetAt > 0) || !(at > 0) || !Number.isFinite(pct) || pct < 0 || pct > 100) continue;
    const key = `${s.host || ''}|${resetAt}`;
    const p = byReset.get(key) || { host: s.host || '', resetAt, count: 0, firstAt: at, lastAt: 0, firstPct: pct, lastPct: pct, peakPct: pct };
    p.count += 1;
    if (at < p.firstAt) { p.firstAt = at; p.firstPct = pct; }
    if (at >= p.lastAt) { p.lastAt = at; p.lastPct = pct; }
    if (pct > p.peakPct) p.peakPct = pct;
    byReset.set(key, p);
  }
  return [...byReset.values()]
    .map((p) => ({ ...p, active: p.resetAt > nowMs }))
    .sort((a, b) => b.resetAt - a.resetAt);
}

/** 已完成周期 → 按周期中点归属北京日的"窗口末次水位"日均值(各周期末次水位取平均)。
 *  周期起点 = 同服务商上一周期重置时刻(最早一个周期无上界信息,用首见采样时刻,
 *  中点归属最多左移 ~2.5h——观测数据的固有限制,widget 同款近似)。
 *  水位是观测下界:顶格 100% 的周期真实消耗可能更高,最终使用率未知。 */
export function dayConsumption(samples, days, nowMs) {
  const byHost = new Map();
  for (const p of periodsOf(samples, nowMs)) {
    if (p.active) continue;
    if (!byHost.has(p.host)) byHost.set(p.host, []);
    byHost.get(p.host).push(p);
  }
  const byDay = new Map();
  for (const periods of byHost.values()) {
    periods.sort((a, b) => a.resetAt - b.resetAt);
    for (let i = 0; i < periods.length; i++) {
      const p = periods[i];
      // 起点取上一周期重置点;但两周期间隔远超一个周期长(约 5h,长期停用后恢复)时,
      // 中点会落到无观测的日期,改用本周期首次采样时间(与最早周期的近似一致)
      const prevReset = i > 0 ? periods[i - 1].resetAt : 0;
      const start = i > 0 && prevReset && p.firstAt - prevReset <= 6 * 3600e3 ? prevReset : p.firstAt;
      const mid = Math.round((start + p.resetAt) / 2);
      const dayMs = bjDayStartMs(mid);
      const d = byDay.get(dayMs) || { dayMs, n: 0, sum: 0 };
      d.n += 1;
      d.sum += p.lastPct;
      byDay.set(dayMs, d);
    }
  }
  const out = [];
  for (let i = days - 1; i >= 0; i--) {
    const dayMs = bjDayStartMs(nowMs) - i * 86400_000;
    const d = byDay.get(dayMs);
    out.push({ dayMs, dayLabel: bjFmt(dayMs).slice(5, 10), n: d ? d.n : 0, meanPct: d ? d.sum / d.n : null });
  }
  return out;
}

// ---------- 曲线服务所需:官方用量响应解析 + API 估价(供 quota-curve.mjs 复用) ----------
/** model-usage 原始 data → 页面/卡片消费的形状(移植自 widget 的 parse_model_usage) */
export function parseModelUsage(data) {
  const labels = (data?.x_time || []).map(String);
  const width = labels.length;
  const models = [];
  for (const entry of data?.modelDataList || []) {
    if (!entry || !entry.modelName) continue;
    const tokens = (entry.tokensUsage || []).map((v) => Number(v) || 0).slice(0, width);
    while (tokens.length < width) tokens.push(0);
    models.push({ modelName: String(entry.modelName), totalTokens: Number(entry.totalTokens) || 0, hourTokens: tokens });
  }
  models.sort((a, b) => b.totalTokens - a.totalTokens);
  const total = data?.totalUsage || {};
  return {
    generatedAtUtc: new Date().toISOString(),
    granularity: String(data?.granularity || 'hourly'),
    hourLabels: labels,
    hourTokens: (data?.tokensUsage || []).map((v) => Number(v) || 0).slice(0, width),
    totalCalls: Number(total.totalModelCallCount) || 0,
    totalTokens: Number(total.totalTokensUsage) || 0,
    models,
  };
}

/** tool-usage 原始 data → {tools:[{toolName, totalUsageCount}]}(按次数降序) */
export function parseToolUsage(data) {
  const tools = (data?.toolSummaryList || [])
    .filter((t) => t && t.toolName)
    .map((t) => ({ toolName: String(t.toolName), totalUsageCount: Number(t.totalUsageCount) || 0 }));
  tools.sort((a, b) => b.totalUsageCount - a.totalUsageCount);
  return { generatedAtUtc: new Date().toISOString(), tools };
}

// 按量刊牌价(每百万 tokens,输入/输出;国内刊牌为主,国际价折算)。估价口径:输入:输出=8:2,
// 接口不提供输入/输出拆分;未收录模型按中档回退。金额为估算,非实付。
export const API_PRICES_CNY = {
  'glm-5.3-flashx': [2.11, 7.36],
  'glm-5.3-flash': [1.07, 3.58],
  'glm-5.3': [8.0, 28.0],
  'glm-4.7': [4.28, 15.73],
};
export const API_INPUT_SHARE = 0.8;
const API_PRICE_FALLBACK = [2.0, 7.0];

/** 最长匹配取价(glm-5.3 不会吞掉 glm-5.3-flash) */
export function apiPriceFor(modelName) {
  const name = String(modelName || '').toLowerCase();
  for (const key of Object.keys(API_PRICES_CNY).sort((a, b) => b.length - a.length)) {
    if (name.includes(key)) return API_PRICES_CNY[key];
  }
  return API_PRICE_FALLBACK;
}

/** 逐模型估价明细(按金额降序);cny 保持全精度,perMillion 四舍五入仅供展示 */
export function costBreakdownCny(models) {
  const parts = [];
  for (const m of models || []) {
    const tokens = (m?.hourTokens || []).reduce((s, v) => s + (Number(v) || 0), 0);
    if (tokens <= 0) continue;
    const [pin, pout] = apiPriceFor(m?.modelName);
    const perMillion = API_INPUT_SHARE * pin + (1 - API_INPUT_SHARE) * pout;
    parts.push({ name: String(m?.modelName || '?'), tokens, perMillion: Math.round(perMillion * 100) / 100, cny: tokens / 1e6 * perMillion });
  }
  parts.sort((a, b) => b.cny - a.cny);
  return parts;
}

export function estimateCostCny(models) {
  return costBreakdownCny(models).reduce((s, p) => s + p.cny, 0);
}

/** 北京时间 14:00-18:00 高峰桶的 token 占比(0-100;标签无小时粒度时 null) */
export function peakHourShareCny(labels, tokens) {
  let peak = 0, total = 0;
  for (const [i, label] of (labels || []).entries()) {
    const hour = Number(String(label).split(' ')[1]?.slice(0, 2));
    if (!Number.isFinite(hour)) return null;
    const t = Number(tokens?.[i]) || 0;
    total += t;
    if (hour >= 14 && hour < 18) peak += t;
  }
  return total > 0 ? (peak / total) * 100 : null;
}

/** 采样记录开关(⚙ 设置面板「额度采样记录」;默认关——普通用户零写盘,显式 true 才开) */
export function samplesEnabled() {
  try {
    const s = JSON.parse(fs.readFileSync(
      path.join(os.homedir(), '.zcode', 'scripts', 'quota-guard-settings.json'), 'utf8').replace(/^﻿/, ''));
    return s.quotaSamples === true;
  } catch { return false; }
}

/** --export-quota-csv:逐次采样导出(本地读,无需凭据、不发请求;水位非法的行过滤) */
function runQuotaCsvExport(outPath, samplesFile) {
  const samples = readSamples(samplesFile || DEFAULT_SAMPLES_FILE())
    .filter((s) => Number(s.at) > 0 && Number(s.resetAt) > 0
      && Number.isFinite(Number(s.usedPct)) && Number(s.usedPct) >= 0 && Number(s.usedPct) <= 100);
  const head = 'observed_at_beijing,reset_at_beijing,used_pct,remaining_pct';
  const body = samples.map((s) => [
    bjFmt(Number(s.at)), bjFmt(Number(s.resetAt)),
    Number(s.usedPct), (100 - Number(s.usedPct)).toFixed(1),
  ].join(','));
  fs.writeFileSync(outPath, [head, ...body].join('\n') + (body.length ? '\n' : ''));
  console.log(`已导出 ${body.length} 条采样 -> ${outPath}`);
}

/** --quota-history [N]:最近周期水位 + 近 7 天窗口平均消耗(本地读) */
function runQuotaHistoryView(samplesFile, count) {
  const file = samplesFile || DEFAULT_SAMPLES_FILE();
  const samples = readSamples(file);
  if (!samples.length) {
    console.log(`暂无采样记录(${file})。悬浮窗/插件每次成功查询会自动累积;`);
    console.log('数据语义:只记观测事实,程序未运行的时段无采样,周期最终使用率未知。');
    return;
  }
  const nowMs = Date.now();
  const periods = periodsOf(samples, nowMs);
  console.log(bold(`额度采样历史 · 最近 ${Math.min(count, periods.length)} 个周期`)
    + dim(`(共 ${periods.length} 周期 / ${samples.length} 条采样)`));
  for (const p of periods.slice(0, count)) {
    console.log(` ${padEndW(fmtTs(p.resetAt) + ' 重置', 18)}`
      + `${String(p.count).padStart(3)} 采样  `
      + `首见 ${p.firstPct.toFixed(0)}% → 末次 ${p.lastPct.toFixed(0)}% · 峰值 ${p.peakPct.toFixed(0)}%`
      + (p.active ? c('32', ' · 进行中') : ''));
  }
  const days = dayConsumption(samples, 7, nowMs).filter((d) => d.n > 0);
  if (days.length) {
    const totalN = days.reduce((s, d) => s + d.n, 0);
    const totalSum = days.reduce((s, d) => s + d.meanPct * d.n, 0);
    console.log('');
    console.log(bold('近 7 天窗口末次水位') + dim('(各周期末次已用%按日平均;观测下界,顶格 100% 的周期真实消耗可能更高,最终使用率未知)'));
    for (const d of days) {
      const filled = Math.round(d.meanPct / 5);
      console.log(` ${d.dayLabel}  ${c(rateStyle(d.meanPct), '▰'.repeat(filled) + '▱'.repeat(Math.max(0, 20 - filled)))}  ${c(rateStyle(d.meanPct), d.meanPct.toFixed(0) + '%')}  ${dim(`(${d.n} 窗口)`)}`);
    }
    console.log(` 7 天合计(按窗口加权): ${c(rateStyle(totalSum / totalN), (totalSum / totalN).toFixed(0) + '%')}  ${dim(`(共 ${totalN} 窗口)`)}`);
  }
  const fc = forecastSummaryFromSamples(samples, nowMs);
  if (fc) {
    console.log('');
    if (fc.zeroAtMs < fc.resetAt) {
      console.log(bold('⚡ 燃尽预测') + dim(`(近 ${fc.spanMinutes} 分钟消耗 ${fc.perMinPct.toFixed(1)}%/分钟)`) + ' '
        + c('31', `预计 ${fmtTime(fc.zeroAtMs)} 打满`) + dim(`(重置 ${fmtTime(fc.resetAt)} 之前)`));
    } else {
      console.log(bold('⚡ 燃尽预测') + dim(`(近 ${fc.spanMinutes} 分钟消耗 ${fc.perMinPct.toFixed(1)}%/分钟)`) + ' '
        + c('32', `窗口结束预计还剩 ${fc.projectedRemainingAtReset.toFixed(0)}%`));
    }
  }
  console.log('');
  console.log(dim(`    采样文件 ${file} · 导出 CSV 加 --export-quota-csv <路径>`));
}

if (exportQuotaCsvArg) { runQuotaCsvExport(exportQuotaCsvArg, samplesArg); process.exit(0); }
if (argv.includes('--quota-history')) { runQuotaHistoryView(samplesArg, quotaHistoryCount); process.exit(0); }

// ---------- 状态快照(quota-guard 数据面)----------
// 消费方(quota-guard hook、自动化任务)一律只读文件、不发网络请求,hook 才能毫秒级返回。
// 写入时机:--hook 模式(每次会话启动)+ 常规模式带 --state <path>;Windows 悬浮窗每次刷新也带 --state。
// 池的 key 语义:prompt5h=5 小时池(unit 3)、weekly=每周额度(unit 6)、mcp=MCP 工具调用(TIME_LIMIT)
const POOL_META = [
  { key: 'prompt5h', label: '5小时池', match: (l) => l.type !== 'TIME_LIMIT' && l.unit === 3 },
  { key: 'weekly', label: '每周额度', match: (l) => l.type !== 'TIME_LIMIT' && l.unit === 6 },
  { key: 'mcp', label: 'MCP月度', match: (l) => l.type === 'TIME_LIMIT' },
];
function writeStateFile(quota, file) {
  const pools = (quota.limits || []).map((l) => {
    const meta = POOL_META.find((m) => m.match(l));
    return {
      key: meta ? meta.key : `unit${l.unit}`,
      label: meta ? meta.label : labelFor(l),
      usedPct: Number(l.percentage) || 0,
      resetAt: Number(l.nextResetTime) || 0,
    };
  });
  const snap = {
    updatedAt: Date.now(),
    level: String(quota.level || 'unknown').toUpperCase(),
    host: new URL(origin).host,
    pools,
  };
  // 原子替换:先写临时文件再 rename,hook 永远读不到半个文件
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(snap, null, 2));
  fs.renameSync(tmp, file);
}

// ---------- 周期历史:把每个已完成 5 小时周期的用量记进 JSONL ----------
const qsRange = (startMs, endMs) => `?startTime=${encodeURIComponent(bjFmt(startMs))}&endTime=${encodeURIComponent(bjFmt(endMs))}`;
// 口径(2026-12-21 用一台机器的真实记录核对出来。样本口径:清理前的 843 行按末端 60 秒归组是 442 个周期,
// 其中 420 个能与账本里次日导出的官方逐时数据对账,251 个在周期结束 5 分钟内有读数):
//  1. 官方逐时数字当天不稳定:那 251 个刚结束时的读数里,13 个(5%)比窗口内逐小时之和低一成到四成,
//     当天晚些时候再查还会变。所以**次日记账**:窗口要用的最后一个小时桶所在的北京日过完、再过
//     HISTORY_DAY_LAG_MS 才去记。那只是最早重试时点,不是官方已定稿的保证(旁证只有一个:账本
//     00:14 导出的某天 23 时桶,次日晚上重查数值一致)。
//  2. 区间查询按整小时桶返回:startTime / endTime 所在的桶整个计入(末端正好在整点时也含那一桶),
//     零用量的小时以 0 桶原样出现、不省略。拿 totalUsage 当周期用量,会把末端那一个小时(下一个周期的
//     开头)整个带上。所以不用 totalUsage,自己挑桶:桶的中点落在窗口 [起点, 末端) 内才计入——正好
//     重叠半小时的桶只归后一个窗口;边界上半小时内的出入是逐时数据的固有粒度。
//  3. 5 小时窗口从重置后的首次请求开始计时,不是固定网格:首次请求晚几秒,窗口末端就漂几秒(27% 的
//     周期如此);闲置后恢复则漂几分钟到几小时。窗口存续期间官方给的 nextResetTime 才是准确边界——
//     每次刷新把它记进 <file>.windows.json,同一周期以最后看到的为准;按 nextReset − k×周期 反推的
//     窗口只是近似,闲置后恢复时会和上一个真实窗口大面积重叠,0.5.6 起不再反推(与采样历史一样:
//     没观测到的就是没有记录)。
const HISTORY_DAY_LAG_MS = 30 * 60_000; // 最早重试时点:要用的最后一个小时桶所在日结束后至少再等这么久
const HISTORY_TOLERANCE_MS = 60_000; // 末端相差不到 1 分钟的两次观测视为同一周期(只用于判重)
const HISTORY_MAX_WINDOWS = 40; // 旁路文件最多留这么多条待记的窗口(7 天最多约 34 个,单账户够用);触顶让位的写进 <file>.dropped.jsonl
const HISTORY_GIVE_UP_MS = 7 * 24 * 3600_000; // 结束超过这么久还没记成的窗口放弃,同样写进 dropped
const HISTORY_RETRY_MIN_MS = 15 * 60_000; // 没记成的窗口退避重试:15 分钟起、每次翻倍、封顶 6 小时
const HISTORY_RETRY_MAX_MS = 6 * 3600_000;

/** 官方逐时标签('YYYY-MM-DD HH:00',北京时间)→ 该小时桶起点的 epoch ms;畸形返回 NaN */
function hourBucketMs(label) {
  const s = String(label || '');
  const [y, mo, d] = s.slice(0, 10).split('-').map(Number);
  const h = Number(s.slice(11, 13));
  return y && mo && d && h >= 0 && h <= 23 ? Date.UTC(y, mo - 1, d, h) - BJ_OFFSET_MS : NaN;
}
const hourFloorBj = (ms) => Math.floor((ms + BJ_OFFSET_MS) / 3600_000) * 3600_000 - BJ_OFFSET_MS;
/** 窗口 [起点, 末端) 里最后一个会计入的小时桶(按 windowUsage 的中点规则);由它决定要等哪一天的数据 */
const lastCountedHour = (endMs) => hourFloorBj(endMs - 1800_000 - 1);

/** 一次区间响应能不能当定稿用:能返回 null,不能返回原因。区间接口按整小时桶返回——两端的桶整个
 *  计入、零用量的小时以 0 桶原样出现(2026-12-21 实测),所以响应必须恰好是 [起点所在小时 … 末端所在
 *  小时] 这些桶:三个数组等长,标签齐全、不重复、不多出来,次数与 token 各自的逐时之和都等于
 *  totalUsage。只核对长度和总量还不够——少一个桶时数组和总量会一起少算,照样对得上。
 *  每个格子和两个总量都必须原样是非负整数:null、空串、布尔、数字字符串、负数、小数一律不当数
 *  (实测官方对零用量的小时返回的就是数字 0,没有「null 表示零」这回事——未知就是未知,不猜)。
 *  'shape' = 缺字段 / 长度不一 / 没有总量 / 格子或总量不是非负整数,'labels' = 缺桶、重复、多出来或
 *  畸形标签,'totals' = 对不上。未知不是 0,缺的桶也不是 0。 */
const isCount = (v) => Number.isSafeInteger(v) && v >= 0;
export function hourlyProblem(mu, startMs, endMs) {
  const labels = mu?.x_time, tok = mu?.tokensUsage, call = mu?.modelCallCount;
  if (!Array.isArray(labels) || !Array.isArray(tok) || !Array.isArray(call)) return 'shape';
  const totalTok = mu.totalUsage?.totalTokensUsage, totalCall = mu.totalUsage?.totalModelCallCount;
  if (!isCount(totalTok) || !isCount(totalCall)) return 'shape';
  const first = hourFloorBj(startMs), last = hourFloorBj(endMs);
  const n = (last - first) / 3600_000 + 1;
  if (labels.length !== n || tok.length !== n || call.length !== n) return 'labels';
  const seen = new Set();
  for (let i = 0; i < n; i++) {
    const b = hourBucketMs(labels[i]);
    if (!(b >= first && b <= last) || seen.has(b) || labels[i] !== bjFmt(b).slice(0, 13) + ':00') return 'labels';
    seen.add(b);
    if (!isCount(tok[i]) || !isCount(call[i])) return 'shape';
  }
  const sum = (a) => a.reduce((s, v) => s + v, 0);
  return sum(call) === totalCall && sum(tok) === totalTok ? null : 'totals';
}

/** 区间响应里中点落在窗口 [startMs, endMs) 内的小时桶之和 → { calls, tokens, peakCalls, peakTokens }。
 *  响应不完整或自相矛盾时返回 null,由调用方留到下次再查。正好压在末端上的桶(重叠整半小时)
 *  归下一个窗口。高峰(工作日 14–17 点桶)只在选中的桶里算。 */
export function windowUsage(mu, startMs, endMs) {
  if (hourlyProblem(mu, startMs, endMs)) return null;
  const out = { calls: 0, tokens: 0, peakCalls: 0, peakTokens: 0 };
  for (let i = 0; i < mu.x_time.length; i++) {
    const mid = hourBucketMs(mu.x_time[i]) + 1800_000;
    if (mid < startMs || mid >= endMs) continue; // 桶的中点不在窗口里
    const t = Number(mu.tokensUsage[i]) || 0;
    const c = Number(mu.modelCallCount[i]) || 0;
    out.tokens += t;
    out.calls += c;
    if (isPeakHourLabel(mu.x_time[i])) { out.peakTokens += t; out.peakCalls += c; }
  }
  return out;
}

/** 记账已完成周期的模型用量到 JSONL。
 *  窗口来源只有一处:窗口进行期间每次刷新观测到的 nextResetTime(记在 <file>.windows.json;同一周期
 *  以最后看到的为准——重置后官方先报一个名义窗口,首次请求一到就换锚)。窗口结束、且它要用的最后一个
 *  小时桶所在的北京日再过 HISTORY_DAY_LAG_MS 之后才记,每个周期只落一次盘:判重按周期末端对全文件
 *  进行、带 1 分钟容差(末端会漂几秒;文件可能是旧→新、新→旧甚至带重复)。只追加,不改写既有内容。
 *  只认完整、自洽的逐时数据(hourlyProblem):缺字段、缺桶、对不上都留到下次刷新再试,不拿 totalUsage
 *  顶替,也不把未知当 0;一个窗口没记成不挡别的。完整但全为 0 的响应隔天复核一次再记(观测到的窗口
 *  至少有起步的那一次请求,刚过结账时点的 0 更可能是还没出数)。被更晚观测到的窗口盖住的那个不记。
 *  没记成的窗口按退避重试;被盖住的从旁路文件移走,结束超过 7 天放弃,待记的超过 40 条时最旧的让位
 *  ——三种都各写一行到 <file>.dropped.jsonl,不静默淘汰。opts.nowMs / opts.fetcher 供离线测试注入;
 *  返回 { appended, waiting }。 */
export async function recordHistory(quota, file, opts = {}) {
  const l = (quota.limits || []).find((x) => x.type !== 'TIME_LIMIT' && x.unit === 3);
  if (!l || !(Number(l.nextResetTime) > 0)) return { appended: 0, waiting: 0 };
  const cycleMs = (Number(l.number) || 5) * 3600_000;
  const nextReset = Number(l.nextResetTime);
  const nowMs = opts.nowMs ?? Date.now();
  const near = (a, b) => Math.abs(a - b) <= HISTORY_TOLERANCE_MS;
  // 已落盘的周期末端(逐行收,不假设顺序)
  const raw = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
  const recorded = [];
  for (const line of raw.split('\n')) {
    let r;
    try { r = JSON.parse(line); } catch { continue; }
    const e = Number(r?.cycleEnd);
    if (Number.isFinite(e) && e > 0) recorded.push(e);
  }
  // 待记的窗口:上次留下的 + 当前进行中的(末端 = 官方给的下次重置时刻)
  const windowsFile = `${file}.windows.json`;
  const dropped = [];
  const windows = [];
  const prev = readJson(windowsFile);
  for (const w of Array.isArray(prev) ? prev : []) {
    if (!(Number(w?.cycleStart) > 0 && Number(w?.cycleEnd) > 0)) continue;
    if (Number(w.cycleEnd) > nowMs - HISTORY_GIVE_UP_MS) windows.push(w);
    else dropped.push({ ...w, reason: 'expired' });
  }
  if (nextReset > nowMs) {
    const cur = windows.find((w) => near(Number(w.cycleEnd), nextReset));
    if (cur) { cur.cycleStart = nextReset - cycleMs; cur.cycleEnd = nextReset; } // 同一周期:以最后看到的为准
    else windows.push({ cycleStart: nextReset - cycleMs, cycleEnd: nextReset });
  }
  windows.sort((a, b) => a.cycleEnd - b.cycleEnd);
  // 次日记账:要用的最后一个小时桶所在的北京日过完,再等一段最早重试时点
  const settleAt = (end) => bjDayStartMs(lastCountedHour(end)) + 24 * 3600_000 + HISTORY_DAY_LAG_MS;
  const waiting = [];
  const todo = [];
  for (let i = 0; i < windows.length; i++) {
    const w = windows[i];
    const end = Number(w.cycleEnd);
    if (end > nowMs || nowMs < settleAt(end)) { waiting.push(w); continue; } // 还没结束,或要用的数据所在的北京日还没过
    const next = windows[i + 1];
    if (next && end > Number(next.cycleStart) + HISTORY_TOLERANCE_MS) { dropped.push({ ...w, reason: 'superseded' }); continue; } // 已换锚:那个更晚观测到的窗口会记,这条移走
    if (recorded.some((e) => near(e, end))) continue; // 已记过(末端漂了几秒的也算)
    if (Number(w.retryAt) > nowMs) { waiting.push(w); continue; } // 上次没记成,退避中
    todo.push(w);
  }
  const defer = (w, why, retryAt) => {
    w.tries = (Number(w.tries) || 0) + 1;
    w.why = why;
    w.retryAt = retryAt ?? nowMs + Math.min(HISTORY_RETRY_MIN_MS * 2 ** (w.tries - 1), HISTORY_RETRY_MAX_MS);
    waiting.push(w);
  };
  const out = [];
  for (const w of todo) {
    const start = Number(w.cycleStart), end = Number(w.cycleEnd);
    const mu = await (opts.fetcher || get)('/api/monitor/usage/model-usage' + qsRange(start, end)).catch(() => null);
    const problem = mu ? hourlyProblem(mu, start, end) : 'error';
    if (problem) { defer(w, problem); continue; } // 查不到、缺字段、缺桶、对不上:留到下次再查,不硬造
    const wu = windowUsage(mu, start, end);
    const zeroChecked = w.zeroAt && bjDayStartMs(nowMs) > bjDayStartMs(Number(w.zeroAt));
    if (wu.calls || wu.tokens || zeroChecked) {
      out.push(JSON.stringify({
        cycleStart: start, cycleEnd: end,
        calls: wu.calls, tokens: wu.tokens, peakCalls: wu.peakCalls, peakTokens: wu.peakTokens,
        recordedAt: nowMs,
      }));
      continue;
    }
    if (!w.zeroAt) w.zeroAt = nowMs;
    defer(w, 'zero', bjDayStartMs(nowMs) + 24 * 3600_000 + HISTORY_DAY_LAG_MS); // 次日结账时点后复核一次
  }
  if (out.length) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    // 旧文件末尾缺换行(上次写入被截断)时先补一个:新记录另起一行,残缺的旧行原样留着
    fs.appendFileSync(file, (raw && !raw.endsWith('\n') ? '\n' : '') + out.join('\n') + '\n');
  }
  // 只留下还没记成的(最多留最新的几条),先写临时文件再改名,旁路文件不会被读到一半
  waiting.sort((a, b) => a.cycleEnd - b.cycleEnd);
  if (waiting.length > HISTORY_MAX_WINDOWS) {
    dropped.push(...waiting.slice(0, waiting.length - HISTORY_MAX_WINDOWS).map((w) => ({ ...w, reason: 'overflow' })));
  }
  const kept = waiting.slice(-HISTORY_MAX_WINDOWS);
  if (dropped.length) {
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      // 放弃的窗口留一行:哪个窗口、为什么(why = 最后一次没记成的原因)、试了几次
      fs.appendFileSync(`${file}.dropped.jsonl`, dropped.map((w) => JSON.stringify({
        cycleStart: Number(w.cycleStart), cycleEnd: Number(w.cycleEnd), reason: w.reason,
        why: w.why || null, tries: Number(w.tries) || 0, droppedAt: nowMs,
      })).join('\n') + '\n');
    } catch { /* 丢弃记录写不进去也不影响主流程 */ }
  }
  try {
    fs.mkdirSync(path.dirname(windowsFile), { recursive: true });
    fs.writeFileSync(`${windowsFile}.tmp`, JSON.stringify(kept));
    fs.renameSync(`${windowsFile}.tmp`, windowsFile);
  } catch { /* 旁路文件写不进去:退回按网格反推也没有更准,下次刷新重新观测即可 */ }
  return { appended: out.length, waiting: kept.length };
}

// ---------- 本机消耗:解析本地 rollout 的模型 I/O 日志(账号级之外的机器视角) ----------
// 数据源:~/.zcode/cli/rollout/model-io-sess_*.jsonl,每行一次模型请求,含
// completedAt / model.modelId / response.usage.{inputTokens,outputTokens,totalTokens}。
// 逐行正则提取(不 JSON.parse 整行——单行可达数百 KB),只统计北京时间当日。
export /** 本机当日用量(sqlite 口径,优先):ZCode 自己的用量库逐请求记账,含 workflow 子代理——
 *  rollout JSONL 只覆盖主会话(实测漏 96%:workflow_child 占六成时 JSONL 仅剩 4%),
 *  且 model_usage 带 provider_id,本机视角天然能分号;node:sqlite 不可用(<22.5)时返回 null 走 JSONL 兜底 */
function localUsageTodaySqlite(nowMs, dbPath) {
  try {
    const { DatabaseSync } = nodeRequire('node:sqlite');
    const file = dbPath || path.join(os.homedir(), '.zcode', 'cli', 'db', 'db.sqlite');
    if (dbPath !== undefined && !fs.existsSync(file)) return null; // 测试重定向:指向不存在的库时回退 JSONL
    const db = new DatabaseSync(file, { readOnly: true });
    try {
      const dayStart = bjDayStartMs(nowMs);
      const rows = db.prepare(
        `SELECT model_id, provider_id, COUNT(*) n,
                SUM(COALESCE(input_tokens,0)) inp, SUM(COALESCE(output_tokens,0)) outp,
                SUM(COALESCE(input_tokens,0)+COALESCE(output_tokens,0)) tot
         FROM model_usage WHERE started_at >= ?
         GROUP BY model_id, provider_id`
      ).all(dayStart);
      if (!rows.length) return null;
      const out = { calls: 0, inputTokens: 0, outputTokens: 0, totalTokens: 0, byModel: {}, byProvider: {}, source: 'sqlite' };
      const byProvider = {};
      for (const r of rows) {
        const n = Number(r.n), inp = Number(r.inp), outp = Number(r.outp), tot = Number(r.tot);
        out.calls += n; out.inputTokens += inp; out.outputTokens += outp; out.totalTokens += tot;
        const bm = out.byModel[r.model_id] || (out.byModel[r.model_id] = { calls: 0, tokens: 0 });
        bm.calls += n; bm.tokens += tot;
        const pv = String(r.provider_id || 'unknown');
        const bp = byProvider[pv] || (byProvider[pv] = { calls: 0, tokens: 0 });
        bp.calls += n; bp.tokens += tot;
      }
      out.byProvider = byProvider;
      // 逐小时分列(provider → 24 格):账号口径对齐(官方小时格滞后)用,见 alignAccountHourly
      const hrows = db.prepare(
        `SELECT provider_id, started_at, COALESCE(input_tokens,0)+COALESCE(output_tokens,0) tot
         FROM model_usage WHERE started_at >= ?`).all(dayStart);
      const hourly = {};
      for (const r of hrows) {
        const hh = Math.floor((Number(r.started_at) - dayStart) / 3600000);
        if (!(hh >= 0 && hh <= 23)) continue;
        const pv = String(r.provider_id || 'unknown');
        const b = hourly[pv] || (hourly[pv] = { tokens: new Array(24).fill(0), calls: new Array(24).fill(0) });
        b.tokens[hh] += Number(r.tot) || 0;
        b.calls[hh] += 1;
      }
      if (Object.keys(hourly).length) out.hourly = hourly;
      return out;
    } finally { db.close(); }
  } catch { return null; }
}

/** 本机当日用量:sqlite(全量含子代理,可分 provider)优先,rollout JSONL 兜底 */
export function localUsageToday(nowMs, rolloutDir, dbPath) {
  const viaSqlite = localUsageTodaySqlite(nowMs, dbPath);
  if (viaSqlite) return viaSqlite;
  const out = localUsageTodayFromRollout(nowMs, rolloutDir);
  out.source = 'rollout';
  return out;
}

function localUsageTodayFromRollout(nowMs, rolloutDir) {
  const rdir = rolloutDir || path.join(os.homedir(), '.zcode', 'cli', 'rollout');
  const dayStart = bjDayStartMs(nowMs);
  const out = { calls: 0, inputTokens: 0, outputTokens: 0, totalTokens: 0, byModel: {}, byProvider: {} };
  let files = [];
  try { files = fs.readdirSync(rdir).filter((f) => /^model-io-sess_.*\.jsonl$/.test(f)); } catch { return out; }
  for (const f of files) {
    let lines;
    try { lines = fs.readFileSync(path.join(rdir, f), 'utf8').split('\n'); } catch { continue; }
    for (const line of lines) {
      if (!line.includes('"totalTokens":')) continue; // 快速预筛,跳过绝大多数行
      const ts = line.match(/"completedAt":"([^"]+)"/);
      if (!ts || !(Date.parse(ts[1]) >= dayStart)) continue;
      const tot = line.match(/"totalTokens":(\d+)/);
      if (!tot) continue; // 无用量(中断/失败)的请求
      const inp = line.match(/"inputTokens":(\d+)/);
      const outp = line.match(/"outputTokens":(\d+)/);
      const mid = (line.match(/"modelId":"([^"]+)"/) || [])[1] || '未知';
      out.calls++;
      out.inputTokens += Number(inp?.[1]) || 0;
      out.outputTokens += Number(outp?.[1]) || 0;
      out.totalTokens += Number(tot[1]) || 0;
      const bm = out.byModel[mid] || (out.byModel[mid] = { calls: 0, tokens: 0 });
      bm.calls++;
      bm.tokens += Number(tot[1]) || 0;
    }
  }
  return out;
}

// ---------- 本机生成速度:同源 rollout 日志,不依赖任何外部服务 ----------
// 只读最近改动的有限几个会话文件(控制读盘量),在它们覆盖的范围内按**请求完成时间**统一取最近 N 次
// 已完成调用,算 输出tokens/durationMs 的中位速度与缓存命中率——速度与缓存用同一批样本。
// 这是"本机近期速度"的近似:文件数有上限,不代表整机全部历史;多个会话混在一起,不能拿它比较
// 不同线路/模型的快慢。JSONL 没有首字延迟,所以是含预填充口径,比纯解码偏低属正常。
const SPEED_RECENT_FILES = 8;
export function localSpeedRecent(nowMs, rolloutDir, window = 10) {
  const rdir = rolloutDir || path.join(os.homedir(), '.zcode', 'cli', 'rollout');
  let files = [];
  try {
    files = fs.readdirSync(rdir).filter((f) => /^model-io-sess_.*\.jsonl$/.test(f))
      .map((f) => ({ f, m: fs.statSync(path.join(rdir, f)).mtimeMs }))
      .sort((a, b) => b.m - a.m).slice(0, SPEED_RECENT_FILES).map((x) => x.f); // 最近改动的会话文件优先
  } catch { return null; }
  const recs = []; // 每条已完成调用一项:完成时刻 / 速度 / 输入 / 缓存命中
  for (const f of files) {
    let lines;
    try { lines = fs.readFileSync(path.join(rdir, f), 'utf8').split('\n'); } catch { continue; }
    for (const line of lines) {
      if (!line.includes('"durationMs":')) continue;
      const dur = Number((line.match(/"durationMs":(\d+)/) || [])[1]);
      const outp = Number((line.match(/"outputTokens":(\d+)/) || [])[1]);
      const at = Date.parse((line.match(/"completedAt":"([^"]+)"/) || [])[1]);
      if (!dur || !outp || !Number.isFinite(at)) continue; // 无完成时间/无用量/无耗时(中断/失败)的请求
      recs.push({
        at,
        rate: outp / (dur / 1000),
        input: Number((line.match(/"inputTokens":(\d+)/) || [])[1]) || 0,
        cacheRead: Number((line.match(/"cacheReadTokens":(\d+)/) || [])[1]) || 0,
      });
    }
  }
  // 全局按完成时间新→旧(sort 稳定:同一时刻保持"会话文件新→旧、文件内后→先"的既有顺序),再取前 window 条
  recs.sort((a, b) => b.at - a.at);
  const recent = recs.slice(0, window);
  if (!recent.length) return null;
  const rates = recent.map((r) => r.rate).sort((a, b) => a - b);
  const mid = Math.floor(rates.length / 2);
  const median = rates.length % 2 ? rates[mid] : (rates[mid - 1] + rates[mid]) / 2;
  const input = recent.reduce((s, r) => s + r.input, 0);
  const cacheRead = recent.reduce((s, r) => s + r.cacheRead, 0);
  return { samples: recent.length, medianRate: Math.round(median), cacheHitRate: input > 0 ? cacheRead / input : null };
}

// 会话注入开关:⚙ 设置的「会话启动注入用量摘要」,存 quota-guard-settings.json(与 guard/悬浮窗共用)。
// 权限层级:上面的「额度告警」总开关(alertsEnabled)关闭时,注入锁定且不生效。
// 默认关闭——用户不一定想要对话被注入上下文;关闭时不输出注入内容,但用量快照仍随 --hook 续期(守卫依赖新鲜快照)。
function sessionInjectEnabled() {
  try {
    const s = JSON.parse(fs.readFileSync(
      path.join(os.homedir(), '.zcode', 'scripts', 'quota-guard-settings.json'), 'utf8').replace(/^\uFEFF/, ''));
    return s.sessionInject === true && s.alertsEnabled !== false;
  } catch { return false; }
}

// 最近 N 次调用的纯解码速度/缓存命中/首字延迟:来自 ZCode 的 sqlite 用量库 model_usage 表,
// 与输入框状态条(api-quota)同源同口径,数字会一致。纯解码 = 输出tokens / (总时长 - 首字延迟),
// 剔除等首字的时间,反映模型真实吐字吞吐(含预填充口径会被首字延迟摊薄,显示偏低)。
// node:sqlite 需 Node ≥22.5;低版本或库打开失败时返回 null(悬浮窗回退 JSONL 的含预填充口径)。
// 样本是跨会话的最近 N 条,三项指标的样本条件各自独立:缓存按全部样本;首字只要测到了就算
// (总时长 = 首字 = 整包一次到达,是有效延迟);解码必须留有吐字时间(否则除零)。没测到首字
// (time_to_first_token_ms 为空:纯工具调用/出错的响应)的样本既不算首字也不算解码。
// dbPath 供离线测试指向临时库;不传则读 ZCode 自己的用量库。
export async function localSqliteStats(limit = 10, dbPath) {
  try {
    const { DatabaseSync } = await import('node:sqlite');
    const file = dbPath || path.join(os.homedir(), '.zcode', 'cli', 'db', 'db.sqlite');
    if (dbPath !== undefined && !fs.existsSync(file)) return null; // 测试重定向:指向不存在的库时回退 JSONL
    const db = new DatabaseSync(file, { readOnly: true });
    let rows;
    try {
      rows = db.prepare(
        `SELECT output_tokens AS out, duration_ms AS dur, time_to_first_token_ms AS ttft,
                input_tokens AS inp, cache_read_input_tokens AS cr
         FROM model_usage
         WHERE output_tokens > 0 AND duration_ms > 0
           AND COALESCE(query_source, '') <> 'session_title'
         ORDER BY started_at DESC LIMIT ?`)
        .all(limit);
    } finally {
      db.close(); // 查询抛异常(表结构漂移/库被锁)也要释放句柄
    }
    const decodes = [], ttfts = [];
    let cacheRead = 0, input = 0;
    for (const r of rows) {
      const out = Number(r.out), dur = Number(r.dur), ttft = Number(r.ttft);
      if (ttft > 0 && ttft <= dur) ttfts.push(ttft);
      if (ttft > 0 && dur > ttft) decodes.push(out / ((dur - ttft) / 1000));
      cacheRead += Number(r.cr) || 0;
      input += Number(r.inp) || 0;
    }
    if (!rows.length) return null;
    const median = (arr) => {
      if (!arr.length) return null;
      arr.sort((a, b) => a - b);
      const m = Math.floor(arr.length / 2);
      return arr.length % 2 ? arr[m] : (arr[m - 1] + arr[m]) / 2;
    };
    const md = median(decodes);
    const mt = median(ttfts);
    // 键集与 JSONL 回退口径(localSpeedRecent)保持一致,悬浮窗/调用方无需区分数据来源;
    // decodeSamples/ttftSamples 说明这两个中位数各基于几条样本(没测到首字的样本不参与)
    return {
      samples: rows.length,
      medianRate: null, // sqlite 口径不产含预填充速度,该键留空
      medianDecodeRate: md === null ? null : Math.round(md),
      decodeSamples: decodes.length,
      medianTtftMs: mt === null ? null : Math.round(mt),
      ttftSamples: ttfts.length,
      cacheHitRate: input > 0 ? cacheRead / input : null,
    };
  } catch { return null; }
}

// ---------- 主流程 ----------
async function main() {
  ensureCred();
  const quota = await get('/api/monitor/usage/quota/limit');

  // MCP 次数池(TIME_LIMIT)有精确计数:已用比例自算覆盖服务端 percentage——它是滞后缓存
  // (实测次数已到 140 而 percentage 仍停在 9)。快照 usedPct、SessionStart 注入行、CLI 卡片
  // 进度条全部吃这里的归一化值;5 小时池/每周没有次数字段,只能信 percentage(与数字自洽)
  for (const l of quota?.limits || []) {
    if (l.type === 'TIME_LIMIT' && Number(l.usage) > 0
      && l.currentValue !== null && l.currentValue !== undefined) {
      const p = (Number(l.currentValue) / Number(l.usage)) * 100;
      if (Number.isFinite(p) && p >= 0 && p <= 100) l.percentage = Math.round(p * 10) / 10;
    }
  }

  // 状态快照:--hook 模式固定写默认路径;常规模式带 --state <path> 时写指定路径(自动化/调试用)
  // 注意:快照续期不受「会话启动注入」开关影响——quota-guard 依赖新鲜快照,该开关只门控下方输出
  const stateArg = flagValue('--state');
  if (asHook || stateArg) {
    const statePath = stateArg || path.join(os.homedir(), '.zcode', 'scripts', 'usage-state.json');
    try {
      fs.mkdirSync(path.dirname(statePath), { recursive: true });
      writeStateFile(quota, statePath);
    } catch { /* 落盘失败不影响查询主流程 */ }
  }

  // 额度采样记录(移植自 widget):每次成功查询追加一条观测水位;⚙ 设置「额度采样记录」
  // 关闭时不记录;记录失败绝不影响主流程
  try {
    if (samplesEnabled()) {
      recordSample(quota, samplesArg || DEFAULT_SAMPLES_FILE(), Date.now(), new URL(origin).host);
    }
  } catch { /* 采样落盘失败不影响查询 */ }

  // 注入门控:关闭时快照已在上面续期,这里只跳过 additionalContext 输出,对对话零打扰
  if (asHook && !sessionInjectEnabled()) return;

  // 周期历史:--history <jsonl> 时每次刷新记下官方给的当前窗口(只写旁路文件,不发请求),
  // 窗口结束、要用的数据所在的北京日过完后的结账时点才记账(那时才发请求,没记成的退避重试);口径见 recordHistory
  if (historyArg) {
    try {
      fs.mkdirSync(path.dirname(historyArg), { recursive: true });
      await recordHistory(quota, historyArg);
    } catch { /* 历史补录失败不影响查询主流程 */ }
  }

  // SessionStart hook 模式:只查额度,输出 additionalContext JSON,注入会话上下文
  if (asHook) {
    const parts = [];
    for (const l of quota.limits || []) {
      const p = Number(l.percentage) || 0;
      const name = l.type === 'TIME_LIMIT' ? 'MCP'
        : periodText(l.unit, l.number).includes('小时') ? '5小时池' : '每周';
      const reset = l.nextResetTime > 0 ? `,${countdown(l.nextResetTime - Date.now())}重置` : '';
      parts.push(`${name} ${p.toFixed(0)}%${reset}`);
    }
    const line = `【GLM Coding Plan 用量】${parts.join(' · ')}(如需详情运行 node ~/.zcode/scripts/zcode-usage.mjs)`;
    console.log(JSON.stringify({
      hookSpecificOutput: { hookEventName: 'SessionStart', additionalContext: line },
    }));
    return;
  }

  // 当日用量(失败不影响额度展示);高峰期 = 工作日(周一至周五)北京时间 14:00–18:00
  const now = new Date();
  const nowMs = now.getTime();
  const qs = (startMs, endMs) => `?startTime=${encodeURIComponent(bjFmt(startMs))}&endTime=${encodeURIComponent(bjFmt(endMs))}`;
  const dayStartMs = bjDayStartMs(nowMs);
  const [modelUsage, toolUsage] = await Promise.all([
    get('/api/monitor/usage/model-usage' + qs(dayStartMs, nowMs)).catch(() => null),
    get('/api/monitor/usage/tool-usage' + qs(dayStartMs, nowMs)).catch(() => null),
  ]);
  // 高峰/非高峰拆分:非高峰 = 当日总量 - 高峰;高峰 = peakOf 对当日响应的小时序列求和。
  // 不再单独发峰窗区间请求:官方接口对当天的区间查询会把 endTime 截到当前时刻
  // (晚间查询会把全天算进高峰),且区间 endTime 桶为包含语义(会把 18–19 点多算)。
  // 窗口与峰时全部锚定北京时间(见纯函数段);序列缺失时不拆分(只显示当日总量)。
  let usageSplit = null;
  const total = modelUsage?.totalUsage;
  if (total && Array.isArray(modelUsage.x_time)) {
    const { calls: pc, tokens: pt } = peakOf(modelUsage);
    usageSplit = {
      peak: { calls: pc, tokens: pt },
      offPeak: {
        calls: Math.max(0, (Number(total.totalModelCallCount) || 0) - pc),
        tokens: Math.max(0, (Number(total.totalTokensUsage) || 0) - pt),
      },
    };
  }

  if (asJson) {
    // 速度/缓存/首字:sqlite 纯解码口径优先(与输入框状态条一致);node:sqlite 不可用时回退 JSONL 含预填充。
    // 两条路径键集一致:samples/medianRate/medianDecodeRate/cacheHitRate/medianTtftMs
    const ls = (await localSqliteStats()) || localSpeedRecent(nowMs) || null;
    const localSpeed = ls
      ? {
          samples: ls.samples,
          medianRate: ls.medianRate ?? null,
          medianDecodeRate: ls.medianDecodeRate ?? null,
          decodeSamples: ls.decodeSamples ?? null,
          cacheHitRate: ls.cacheHitRate ?? null,
          medianTtftMs: ls.medianTtftMs ?? null,
          ttftSamples: ls.ttftSamples ?? null,
        }
      : null;
    // 燃尽预测:基于采样文件里进行中的五小时窗口(采样关闭/数据不足时为 null,悬浮窗不显示)
    let quotaForecast = null;
    if (samplesEnabled()) {
      try { quotaForecast = forecastSummaryFromSamples(readSamples(samplesArg || DEFAULT_SAMPLES_FILE()), nowMs); }
      catch { /* 预测失败不影响查询 */ }
    }
    const localUsage = localUsageToday(nowMs); // 本机视角:sqlite 全量(北京时间当日)
    // 账号口径对齐:官方小时格对进行中的小时延迟计数,与本机 bigmodel-api 通道按小时取大——
    // 💹 弹窗同口径对比,对话进行中本机/账号不再虚超 100%
    let accountAligned = null;
    if (total && Array.isArray(modelUsage.x_time) && localUsage?.hourly?.['bigmodel-api']) {
      const todayKey = bjFmt(nowMs).slice(0, 10);
      const offT = new Array(24).fill(0); const offC = new Array(24).fill(0);
      for (let i = 0; i < modelUsage.x_time.length; i++) {
        const lab = String(modelUsage.x_time[i] || '');
        if (lab.slice(0, 10) !== todayKey) continue;
        const h = Number(lab.slice(11, 13));
        if (!(h >= 0 && h <= 23)) continue;
        offT[h] = Number(modelUsage.tokensUsage?.[i]) || 0;
        offC[h] = Number(modelUsage.modelCallCount?.[i]) || 0;
      }
      const lh = localUsage.hourly['bigmodel-api'];
      accountAligned = alignAccountHourly(offT, offC, lh.tokens, lh.calls);
    }
    console.log(JSON.stringify({
      quota, modelUsage, toolUsage, usageSplit,
      localUsage,
      accountAligned, // 官方滞后小时用本机补齐后的账号口径(reported=官方原值);💹 弹窗用
      localSpeed, // 本机生成速度/缓存/首字:自行计算,悬浮窗的 ⚡ 行数据源
      quotaForecast,
    }, null, 2));
    return;
  }

  const host = new URL(origin).host;
  const level = (quota.level || 'unknown').toUpperCase();
  // 卡片用的燃尽预测(与 --json 同源;采样关/数据不足为 null 不显示)
  let cardForecast = null;
  if (samplesEnabled()) {
    try { cardForecast = forecastSummaryFromSamples(readSamples(samplesArg || DEFAULT_SAMPLES_FILE()), nowMs); }
    catch { /* 预测失败不影响卡片 */ }
  }
  console.log(rule('━'));
  console.log(bold(' ⚡ GLM Coding Plan 用量'));
  console.log(dim(`    ${level} 套餐 · ${host} · ${now.toLocaleString('zh-CN')}`));
  console.log(rule('━'));

  for (const l of quota.limits || []) {
    const p = Number(l.percentage) || 0;
    console.log('');
    console.log(` ${iconFor(l)}  ${bold(padEndW(labelFor(l), LABEL_W))}${bar(p)}`);
    if (l.type === 'TIME_LIMIT') {
      console.log(dim(`      剩余 ${fmtNum(l.remaining)} / ${fmtNum(l.usage)} 次 · 已用 ${fmtNum(l.currentValue)}`));
    } else {
      console.log(dim(`      剩余 ${(100 - p).toFixed(1)}%`));
    }
    if (l.nextResetTime > 0) {
      console.log(dim(`      ↻ ${fmtTs(l.nextResetTime)} 重置(${countdown(l.nextResetTime - now.getTime())})`));
    }
    if (l.type !== 'TIME_LIMIT' && periodText(l.unit, l.number).includes('小时') && cardForecast) {
      if (cardForecast.zeroAtMs < cardForecast.resetAt) {
        console.log(c('31', `      ⚡ 按近期速度预计 ${fmtTime(cardForecast.zeroAtMs)} 打满`) + dim(`(重置前,近 ${cardForecast.spanMinutes} 分钟 ${cardForecast.perMinPct.toFixed(1)}%/分)`));
      } else {
        console.log(c('32', `      ⚡ 按近期速度,窗口结束预计还剩 ${cardForecast.projectedRemainingAtReset.toFixed(0)}%`) + dim(`(近 ${cardForecast.spanMinutes} 分钟 ${cardForecast.perMinPct.toFixed(1)}%/分)`));
      }
    }
    const details = l.usageDetails || [];
    if (details.length) {
      console.log(dim(`      ${details.map((d) => `${d.modelCode} ${fmtNum(d.usage)}`).join(' · ')}`));
    }
  }

  if (modelUsage?.totalUsage) {
    const t = modelUsage.totalUsage;
    console.log('');
    console.log(` 📊  ${bold(padEndW('当日模型用量', LABEL_W))}`
      + `${fmtNum(t.totalModelCallCount)} 次 · ${fmtTokens(t.totalTokensUsage)} tokens`);
    if (usageSplit) {
      const splitLine = (label, v) => dim(`      ${padEndW(label, 26)}${fmtNum(v.calls)} 次 · ${fmtTokens(v.tokens)} tokens`);
      console.log(splitLine('高峰期(工作日 14–18 时)', usageSplit.peak));
      console.log(splitLine('非高峰期', usageSplit.offPeak));
    }
    const models = t.modelSummaryList || [];
    if (models.length) {
      console.log(dim(`      ${models.map((m) => `${m.modelName} ${fmtTokens(m.totalTokens)}`).join(' · ')}`));
    }
  }

  if (toolUsage?.totalUsage) {
    const t = toolUsage.totalUsage;
    const parts = [];
    if (t.totalSearchMcpCount) parts.push(`联网搜索 ${fmtNum(t.totalSearchMcpCount)}`);
    if (t.totalWebReadMcpCount) parts.push(`网页读取 ${fmtNum(t.totalWebReadMcpCount)}`);
    if (t.totalZreadMcpCount) parts.push(`Zread ${fmtNum(t.totalZreadMcpCount)}`);
    if (parts.length) {
      console.log('');
      console.log(` 🔌  ${bold(padEndW('当日 MCP 调用', LABEL_W))}${parts.join(' · ')}`);
    }
  }

  // 近 7 天窗口末次水位(采样历史有数据才显示;本地读,不发请求;按窗口加权)
  try {
    const samples = readSamples(samplesArg || DEFAULT_SAMPLES_FILE());
    const days = dayConsumption(samples, 7, nowMs).filter((d) => d.n > 0);
    if (days.length) {
      const totalN = days.reduce((s, d) => s + d.n, 0);
      const mean = days.reduce((s, d) => s + d.meanPct * d.n, 0) / totalN;
      console.log('');
      console.log(` 📈  ${bold(padEndW('近7天窗口平均水位', LABEL_W))}${c(rateStyle(mean), mean.toFixed(0) + '%')}  ${dim(`(末次观测下界 · ${totalN} 窗口 · --quota-history 看明细)`)}`);
    }
  } catch { /* 无采样历史时静默 */ }

  console.log('');
  console.log(rule('━'));
  console.log(dim(`    凭据来源 ${cred.from} · 加 --json 看原始数据`));
}

// 仅作为可执行入口时运行(main 之外无副作用),供 zcode-usage.test.mjs 安全 import
// 入口判定:Node 22.18 / 24.2 起有官方的 import.meta.main;旧版 Node 上它是 undefined,回退为把模块
// 自身路径与入口路径都取真实路径后比较。不能只比拼写——数据目录被 symlink / Junction 迁移后
// import.meta.url 是物理路径而 argv[1] 是逻辑路径,拼写永远不等,main 会静默不跑
const realPath = (p) => { try { return fs.realpathSync.native(p); } catch { return ''; } };
const isMain = import.meta.main === true
  || (!!process.argv[1]
    && realPath(fileURLToPath(import.meta.url)) === realPath(path.resolve(process.argv[1])));
if (isMain) {
  main().catch((e) => {
    console.error('查询失败:', e.message);
    if (String(e.message).includes('HTTP 401')) {
      console.error('该 API Key 可能:1) 已失效或被更换;2) 不是 Coding Plan 专用 Key(普通按量付费 Key 无法查询套餐额度)。');
      console.error('请在 ZCode 的模型设置中检查 Key,或在悬浮窗「🔑 配置 API Key」里更新,或到智谱开放平台「个人编程套餐」重新获取。');
    }
    process.exit(1);
  });
}
