#!/usr/bin/env node
// patch-ops-resident-fastctx-run.mts — 让 fastctx shell 家族与 billion-context 活跃工具在 ops-ptc 下常驻
// （幂等钩子，2026-12-15 建；2026-12-17 校正 bili 名单）
//
// 背景：ops-ptc 的 surface lock（dsh-ops/lib/ptc/surface-lock.js）默认隐藏所有不在
//   LOCK_ALWAYS_VISIBLE / LOCK_OFFICIAL_TOOLS / keep() 里的继承工具；这些工具只能靠
//   ops_discover_tool 选中才放开。常驻名单 = fastctx shell 家族 5 个 + billion-context 活跃 7 个。
//   fastctx（5）：mcp__fastctx__run、run_background、job_output、job_kill、job_list；
//     run 用于普通命令，其余 4 个管理后台任务（run 上限 4 分钟，长任务必须后台）。
//   billion-context（7，按已装 0.1.219 源码 + 本机配置核对）：
//     compress、decompress、search_context、acp_status、acp_cache（ACP_TOOL_NAMES）
//     + absorb（compress.absorb.enabled=true）+ acp_read_original_image（imageRescale 默认开）。
//     块生命周期 acp_retire/acp_restore/acp_rewrite 仅在 compress.blockOps.enabled=true 时才注册，
//     本机未启用；2026-12-15 版本误把这三个写进常驻名单，本钩子现在会把它们剪掉（RETIRED）。
// 做法：对齐 LOCK_ALWAYS_VISIBLE：补 missing、删 RETIRED，保留其他钩子/用户加的名字；使
//   surface-lock 的 visible 集始终包含活跃工具（未挂载的名字无副作用）。
// 幂等：missing 为空且无 RETIRED → SKIP exit 0；--check 需要改时 exit 1。备份到 launcher-backups/，
//   写临时文件再 rename，回读失败回滚。
// 环境变量：DSH_PROFILE（默认 web）、DSH_HOME、DSH_OPS_SURFACE_LOCK（覆盖目标路径）、DSH_BACKUP_DIR。
import { copyFileSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const CHECK = process.argv.includes('--check')
const HOME = process.env.USERPROFILE || process.env.HOME || ''
const PROFILE = process.env.DSH_PROFILE || 'web'
const DSH_HOME = process.env.DSH_HOME || join(HOME, '.dsh')
const TARGET = process.env.DSH_OPS_SURFACE_LOCK || join(DSH_HOME, 'profiles', PROFILE, 'node_modules', 'dsh-ops', 'lib', 'ptc', 'surface-lock.js')
const BACKUP_DIR = process.env.DSH_BACKUP_DIR || join(DSH_HOME, 'launcher-backups')
const FASTCTX_NAMES = ['mcp__fastctx__run', 'mcp__fastctx__run_background', 'mcp__fastctx__job_output', 'mcp__fastctx__job_kill', 'mcp__fastctx__job_list']
const BILI_NAMES = ['compress', 'decompress', 'search_context', 'acp_status', 'acp_cache', 'absorb', 'acp_read_original_image']
const NAMES = [...FASTCTX_NAMES, ...BILI_NAMES]
// 2026-12-15 版本在 blockOps 未开启时误注入的三个名字；只剪这三个，不碰其他钩子/用户加的外来名字。
const RETIRED = ['acp_retire', 'acp_restore', 'acp_rewrite']
const RE = /(export const LOCK_ALWAYS_VISIBLE = \[)([^\]]*)(\])/

if (!existsSync(TARGET)) {
  console.log('SKIP  [ops-resident] target missing: ' + TARGET)
  process.exit(0)
}
const text = readFileSync(TARGET, 'utf8')
const m = RE.exec(text)
if (m === null) {
  console.error('FAIL  [ops-resident] LOCK_ALWAYS_VISIBLE not found in ' + TARGET)
  process.exit(1)
}
const found = [...m[2].matchAll(/'([^']+)'|"([^"]+)"/g)].map(x => x[1] ?? x[2])
const present = new Set(found)
const missing = NAMES.filter(name => !present.has(name))
const stale = [...new Set(found.filter(name => RETIRED.includes(name)))]
if (missing.length === 0 && stale.length === 0) {
  console.log('SKIP  [ops-resident] LOCK_ALWAYS_VISIBLE already matches fastctx + active billion-context names')
  process.exit(0)
}
const changes = [missing.length ? 'add ' + missing.join(', ') : '', stale.length ? 'remove ' + stale.join(', ') : ''].filter(Boolean).join('; ')
if (CHECK) {
  console.log('NEED  [ops-resident] ' + changes + ' in LOCK_ALWAYS_VISIBLE in ' + TARGET)
  process.exit(1)
}
const finalNames = [...new Set(found.filter(name => !RETIRED.includes(name))), ...missing]
const updated = text.slice(0, m.index) + m[1] + finalNames.map(name => "'" + name + "'").join(', ') + m[3] + text.slice(m.index + m[0].length)
mkdirSync(BACKUP_DIR, { recursive: true })
const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z')
const backup = join(BACKUP_DIR, 'surface-lock.js.pre-ops-resident-' + stamp)
copyFileSync(TARGET, backup)
const tmp = TARGET + '.tmp-ops-resident-' + process.pid
writeFileSync(tmp, updated, 'utf8')
try {
  renameSync(tmp, TARGET)
} catch (error) {
  rmSync(tmp, { force: true })
  console.error('FAIL  [ops-resident] rename failed: ' + (error instanceof Error ? error.message : String(error)))
  process.exit(1)
}
const back = readFileSync(TARGET, 'utf8')
if (back !== updated) {
  copyFileSync(backup, TARGET)
  console.error('FAIL  [ops-resident] read-back mismatch; restored ' + backup)
  process.exit(1)
}
console.log('PATCH [ops-resident] ' + changes + ' in LOCK_ALWAYS_VISIBLE; backup: ' + backup)
