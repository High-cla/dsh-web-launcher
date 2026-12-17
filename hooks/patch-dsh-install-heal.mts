#!/usr/bin/env node
/**
 * patch-dsh-install-heal.mts — 保证全局 dsh 安装树完整（不缺包、不留空壳目录）
 *
 * 背景：`npm install -g @deepseek-ai/dsh@<ver>`（启动器切渠道/升级时跑的）**可能报成功却留下空壳**：
 *   实测 13 个 @deepseek-ai/* 包目录变成空目录（无 package.json），而 npm 退出码仍是 0、marker 照写。
 *   之后 dsh 启动即崩：
 *     Error: Cannot find package '...\@deepseek-ai\cordis\index.js'
 *            imported from ...\dsh-app-boot\lib\index.js
 *         code: 'ERR_MODULE_NOT_FOUND'
 *   启动器把这个崩溃转成一个 `start "DSH-Web" node dsh-web-boot.mts` 窗口，dsh 一退出窗口就关
 *   → 用户看到的是「双击就闪退」，且看不到任何错误。
 *
 * 做法：启动前核对全局 dsh 的每个 dependencies/optionalDependencies 都能解析到
 *   <dsh>/node_modules/<name>/package.json；缺失/为空壳则重装同一版本。
 *
 * 2026-11-29 离线优先（B）：
 *   · npm 11 的全局安装**不写** node_modules/.package-lock.json —— arborist
 *     `reify.js:237` 是 `if (!this.options.global) { await this.actualTree.meta.save() }`，
 *     本机全局前缀实测也没有该文件（成功安装后依然没有，scratch 前缀同样没有）。
 *     所以「用隐藏锁文件当安装完成标记」只适用于本地/project 安装（profile 树里有），
 *     对全局树不成立。
 *   · `npm ci` 在全局前缀直接失败（没有 package.json/package-lock.json），实测 0.7s 报错，不可用。
 *   · 可用的是 `npm install -g <pkg>@<ver> --offline`：缓存热时 672 包 27s 装完；
 *     缓存缺件时 dry-run 0.8s 快失败（ETARGET/ENOTCACHED），不会卡在网络超时上。
 *   · 因此顺序为：离线预检（--offline --dry-run，不写盘）→ 离线真装 → 校验 → 在线兜底。
 *     预检先行的理由：--offline 若在 reify 阶段才失败，可能留下半装的树；预检把
 *     「缓存是否够用」提前判定，避免半装。
 *   · 缓存预热不需要额外动作：在线安装本身就会填充 npm cache（本机 694MB / 2287 条，
 *     含 rc.5 全套 tarball），`npm cache add` 只会重复下载一遍。
 *
 * 顺序要求：本钩子必须在启动器其余 patch-* 钩子**之前**跑 ——
 *   因为重装会整体替换全局目录、冲掉里面已打的补丁；先重装、后面的钩子再逐条重打。
 *
 * 幂等/开销：树完好时只做 ~N 次 existsSync，毫秒级，直接跳过。
 *
 * 用法：node C:\Users\11\.dsh\patch-dsh-install-heal.mts [--check]
 *   --check                只报告不修改（exit 1 = 需要修）
 *   DSH_HEAL=off           完全跳过（逃生开关）
 *   DSH_HEAL_OFFLINE=off   跳过离线预检/离线恢复，直接在线安装
 *   DSH_HEAL_PRINT_CMD=1   只打印将要执行的 npm 命令、不执行（自检用）
 *   DSH_HEAL_DIR           覆盖全局 dsh 目录（dsh 换安装位置时用）
 */
import { existsSync, readFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { join } from 'node:path'

import { isMainModule } from './lib-atomic.mts'

export async function run(__argv = process.argv.slice(2)) {
const CHECK = __argv.includes('--check')
const truthy = (v) => ['1', 'true', 'on', 'yes'].includes((v ?? '').toLowerCase())
const PRINT_CMD = truthy(process.env.DSH_HEAL_PRINT_CMD)
const DISABLED = (process.env.DSH_HEAL ?? '').toLowerCase() === 'off'
const OFFLINE_ENABLED = (process.env.DSH_HEAL_OFFLINE ?? 'on').toLowerCase() !== 'off'
const PKG = '@deepseek-ai/dsh'
const VERSION_RE = /^[0-9A-Za-z][0-9A-Za-z.+-]*$/

const DSH_DIR =
  process.env.DSH_HEAL_DIR ?? join(process.env.APPDATA ?? '', 'npm', 'node_modules', '@deepseek-ai', 'dsh')
const DSH_PKG = join(DSH_DIR, 'package.json')
const MARKER = join(process.env.USERPROFILE ?? '', '.dsh-web-version')

/** 读 JSON；不可读返回 null（= 文件缺失/损坏） */
function readJson(path) {
  try {
    return JSON.parse(readFileSync(path, 'utf8'))
  } catch {
    return null
  }
}

/** 已安装版本：优先 dsh/package.json，缺失时退回启动器 marker（格式 "<channel> <version>"） */
function installedVersion() {
  const pj = readJson(DSH_PKG)
  if (pj?.version) return pj.version
  try {
    const parts = readFileSync(MARKER, 'utf8').trim().split(/\s+/)
    return parts.length >= 2 ? parts[1] : null
  } catch {
    return null
  }
}

/** 返回缺失/空壳的依赖名列表；dsh/package.json 本身不可读时返回占位项 */
function findBroken() {
  const pj = readJson(DSH_PKG)
  if (!pj) return ['<dsh/package.json 不可读>']
  const names = [...Object.keys(pj.dependencies ?? {}), ...Object.keys(pj.optionalDependencies ?? {})]
  return names.filter((name) => !existsSync(join(DSH_DIR, 'node_modules', name, 'package.json')))
}

function describe(names) {
  return `${names.length} 个包缺失/为空壳: ${names.slice(0, 10).join(', ')}${names.length > 10 ? ' ...' : ''}`
}

/**
 * 拼 npm 命令行（经 cmd.exe 执行：Node 禁止不带 shell 直接 spawn .cmd/.bat）。
 * 一律带 --no-audit --no-fund：audit 会额外打一次 registry 请求，离线兜底时是纯浪费。
 */
function npmLine(version, extra) {
  return ['npm', 'install', '-g', `${PKG}@${version}`, ...extra, '--no-audit', '--no-fund'].join(' ')
}

function runNpm(command, label, timeoutMs) {
  if (PRINT_CMD) {
    console.log(`[dsh-heal] would run (${label}): ${command}`)
    return { printed: true, ok: true, status: 0 }
  }
  const result = spawnSync('cmd.exe', ['/c', command], {
    stdio: 'inherit',
    cwd: process.env.USERPROFILE || process.cwd(),
    timeout: timeoutMs,
    windowsHide: true,
  })
  if (result.error) {
    console.error(`[dsh-heal] [失败] npm 无法启动 (${label}): ${result.error.message}`)
    return { printed: false, ok: false, status: null }
  }
  return { printed: false, ok: result.status === 0, status: result.status }
}

if (DISABLED) {
  console.log('[dsh-heal] 已用 DSH_HEAL=off 跳过')
  return (0)
}

let broken = findBroken()
if (broken.length === 0) {
  console.log('[dsh-heal] 全局树完好')
  return (0)
}

if (CHECK) {
  console.error(`[dsh-heal] [需修] ${describe(broken)}`)
  return (1)
}

const version = installedVersion()
console.error(`[dsh-heal] 检测到 ${describe(broken)}`)
if (!version) {
  console.error('[dsh-heal] [无法自愈] 无法确定 dsh 版本（package.json 与 marker 均不可读）')
  console.error('[dsh-heal] 请手动运行: npm install -g @deepseek-ai/dsh')
  return (1)
}
if (!VERSION_RE.test(version)) {
  console.error(`[dsh-heal] [无法自愈] 版本号可疑，拒绝拼进命令行: ${JSON.stringify(version)}`)
  return (1)
}

// 1) 离线预检：--offline --dry-run 完全从缓存解析，不写盘。成功 => 缓存足以恢复。
let offlineReady = false
if (OFFLINE_ENABLED) {
  console.error(`[dsh-heal] 离线预检（只读，不写盘）: ${PKG}@${version}`)
  const pre = runNpm(npmLine(version, ['--offline', '--dry-run']), 'preflight', 180000)
  offlineReady = pre.ok
  if (pre.printed) offlineReady = true
  if (offlineReady) console.error('[dsh-heal] 离线预检通过：缓存可用，开始离线恢复')
  else console.error('[dsh-heal] 离线预检未通过：缓存不完整，直接走在线安装')
} else {
  console.error('[dsh-heal] 已用 DSH_HEAL_OFFLINE=off 跳过离线预检')
}

// 2) 离线真装（缓存热时 672 包 ~27s，且完全不发网络请求）
if (offlineReady) {
  const off = runNpm(npmLine(version, ['--offline', '--force']), 'offline install', 900000)
  broken = findBroken()
  if (broken.length === 0) {
    console.log(`[dsh-heal] 已修复（离线缓存，未联网）: ${PKG}@${version}`)
    return (0)
  }
  if (!off.printed) console.error(`[dsh-heal] 离线恢复未修好（${describe(broken)}），回退在线安装`)
}

// 3) 在线兜底：保持原来的行为（--force 覆盖式重装）
console.error(`[dsh-heal] 正在在线重装 ${PKG}@${version} …（可能需要几分钟）`)
runNpm(npmLine(version, ['--force']), 'online install', 900000)

broken = findBroken()
if (broken.length === 0) {
  console.log(`[dsh-heal] 已修复（在线安装）: ${PKG}@${version}`)
  return (0)
}
console.error(`[dsh-heal] [失败] 重装后仍有 ${describe(broken)}`)
return (PRINT_CMD ? 0 : 1)


}

if (isMainModule(import.meta.url)) process.exit(await run())
