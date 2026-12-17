// patch-iot-seams-memo.mts — 去掉 iot-thinking seam 解析器启动期的两次 execSync("npm root -g")。
//
// 证据（2026-11-29 V8 CPU profile，dsh web 启动 8.1s 的采样）：
//   spawnSync -> execSync -> defaultNodeModulesRoots (lib/seams.mjs) 207ms + 197ms = 404ms，且堵主线程。
// 根因两条：
//   1) 全局 npm 根靠 `npm root -g` 子进程取，而它可以从 process.execPath 直接推导（node 就装在 npm 前缀下）；
//   2) defaultNodeModulesRoots() 没有 memo，candidates() -> scopeAnchors() 又各自调它，所以一次启动至少跑两遍。
//
// 改法（幂等，标记 seamsGlobalRoot）：推导优先（存在性校验）+ 进程内 memo；推导不出来才退回执行 npm。
// 目标默认 D:/git/IoT-items-of-thoughts/dsh-plugin-iot-thinking/lib/seams.mjs
//   —— profile 的 node_modules/dsh-plugin-iot-thinking 是指向它的 symlink，改一处两边生效。
// 逃生舱: IOT_SEAMS_PATCH=off 跳过；IOT_SEAMS_FILE=<path> 指定其它副本。
import { appendFileSync, copyFileSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { dirname, join } from 'node:path'
import { pathToFileURL } from 'node:url'

import { isMainModule } from './lib-atomic.mts'

export async function run(__argv = process.argv.slice(2)) {
const TARGET = process.env.IOT_SEAMS_FILE || 'D:/git/IoT-items-of-thoughts/dsh-plugin-iot-thinking/lib/seams.mjs'
const MARK = 'seamsGlobalRoot'
const HOME = process.env.DSH_HOME || join(process.env.USERPROFILE || '', '.dsh')
const LOG = join(HOME, 'launcher-backups', 'seams-memo.log')

function say(line) {
  console.log('[seams] ' + line)
  try { appendFileSync(LOG, new Date().toISOString() + ' ' + line + '\n') } catch { /* 日志尽力而为 */ }
}

if ((process.env.IOT_SEAMS_PATCH || '').trim().toLowerCase() === 'off') { say('SKIP IOT_SEAMS_PATCH=off'); return (0) }
if (!existsSync(TARGET)) { say('SKIP not installed: ' + TARGET); return (0) }

const original = readFileSync(TARGET, 'utf8')
if (original.includes(MARK)) { say('SKIP already patched -> ' + TARGET); return (0) }

const IMPORT_OLD = 'import { join, delimiter } from "node:path";'
const IMPORT_NEW = 'import { join, delimiter, dirname } from "node:path";'
const HELPER = [
  '',
  '/** [dsh-launcher-kit] npm 全局 node_modules 根：从 node 自身位置推导，省掉一个 npm 子进程。 */',
  'let seamsGlobalRootMemo = null;',
  'function seamsGlobalRoot() {',
  '  if (seamsGlobalRootMemo !== null) return seamsGlobalRootMemo;',
  '  const candidates = [];',
  '  const exe = process.execPath || "";',
  '  if (exe) {',
  '    const dir = dirname(exe);',
  '    candidates.push(join(dir, "node_modules"));',
  '    candidates.push(join(dir, "..", "lib", "node_modules"));',
  '    candidates.push(join(dir, "..", "..", "lib", "node_modules"));',
  '  }',
  '  if (process.env.APPDATA) candidates.push(join(process.env.APPDATA, "npm", "node_modules"));',
  '  for (const dir of candidates) {',
  '    try { if (existsSync(join(dir, "@deepseek-ai"))) return (seamsGlobalRootMemo = dir); } catch { /* 下一个 */ }',
  '  }',
  '  try { return (seamsGlobalRootMemo = execSync("npm root -g", { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim()); }',
  '  catch { return (seamsGlobalRootMemo = ""); }',
  '}',
].join('\n')

const SIG_OLD = 'export function defaultNodeModulesRoots({ entry = process.argv[1], home = process.env.DSH_HOME, fs } = {}) {'
const SIG_NEW = [
  'const seamsRootsMemo = new Map();',
  '/** [dsh-launcher-kit] 加一层 memo：原实现每次调用都重算，而 candidates()/scopeAnchors() 会反复调它。 */',
  'export function defaultNodeModulesRoots(options = {}) {',
  '  const { entry = process.argv[1], home = process.env.DSH_HOME, fs } = options;',
  '  const key = String(entry) + "|" + String(home) + "|" + (fs ? "fs" : "");',
  '  if (!fs && seamsRootsMemo.has(key)) return seamsRootsMemo.get(key).slice();',
  '  const roots = seamsRootsCompute({ entry, home, fs });',
  '  if (!fs) seamsRootsMemo.set(key, roots.slice());',
  '  return roots;',
  '}',
  'function seamsRootsCompute({ entry, home, fs }) {',
].join('\n')

const EXEC_OLD = [
  '  try {',
  '    const g = execSync("npm root -g", { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();',
  '    push(g);',
  '  } catch { /* 无 npm 跳过 */ }',
].join('\n')
const EXEC_NEW = ['  const g = seamsGlobalRoot();', '  if (g) push(g);'].join('\n')

const problems = []
let next = original
if (!next.includes(IMPORT_OLD)) problems.push('node:path import shape changed')
else next = next.replace(IMPORT_OLD, IMPORT_NEW + HELPER)
if (!next.includes(SIG_OLD)) problems.push('defaultNodeModulesRoots signature changed')
else next = next.replace(SIG_OLD, SIG_NEW)
if (!next.includes(EXEC_OLD)) problems.push('execSync block changed')
else next = next.replace(EXEC_OLD, EXEC_NEW)

if (problems.length) { say('SKIP upstream shape changed, not patched: ' + problems.join('; ')); return (0) }

const backup = join(HOME, 'launcher-backups', 'seams.mjs.pre-memo-' + new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14))
try { mkdirSync(dirname(backup), { recursive: true }); copyFileSync(TARGET, backup) }
catch (error) { console.log('[seams] FAIL backup: ' + error.message); return (1) }

const tmp = TARGET + '.tmp-memo'
writeFileSync(tmp, next)
try { renameSync(tmp, TARGET) } catch (error) { console.log('[seams] FAIL rename: ' + error.message); return (1) }

// 自检 1: 结构（标记在、execSync 只剩 helper 里那一处）
const text = readFileSync(TARGET, 'utf8')
const execCount = (text.match(/npm root -g/g) || []).length
if (!text.includes(MARK) || execCount !== 1 || !text.includes('export function defaultNodeModulesRoots(')) {
  copyFileSync(backup, TARGET)
  console.log('[seams] FAIL structural self-check (marker=' + text.includes(MARK) + ' execSync=' + execCount + '); restored from ' + backup)
  return (1)
}

// 自检 2: 真 import + 连调两次，确认能加载、memo 生效、结果仍含 npm 全局根
const probeCode = [
  'const m = await import(' + JSON.stringify(pathToFileURL(TARGET).href) + ');',
  'const t = performance.now();',
  'const a = m.defaultNodeModulesRoots();',
  'const mid = performance.now();',
  'm.defaultNodeModulesRoots();',
  'console.log(JSON.stringify({ firstMs: Math.round(mid - t), secondMs: Math.round(performance.now() - mid), roots: a.length, npm: a.filter((r) => r.endsWith("node_modules") && r.toLowerCase().includes("npm")) }));',
].join('')
const probe = spawnSync(process.execPath, ['--input-type=module', '-e', probeCode], { encoding: 'utf8', windowsHide: true })
if (probe.status !== 0) {
  copyFileSync(backup, TARGET)
  console.log('[seams] FAIL runtime probe: ' + String(probe.stderr || probe.stdout).split('\n').filter(Boolean).slice(0, 2).join(' '))
  console.log('[seams] restored from ' + backup)
  return (1)
}
say('PATCH ' + probe.stdout.trim())
say('OK ' + TARGET + ' (backup ' + backup + ')')
return (0)

}

if (isMainModule(import.meta.url)) process.exit(await run())
