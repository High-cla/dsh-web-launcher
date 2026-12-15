#!/usr/bin/env node
// patch-ops-resident-fastctx-run.mts — 让 fastctx shell 家族在 ops-ptc 下常驻（幂等钩子，2026-12-15）
//
// 背景：ops-ptc 的 surface lock（dsh-ops/lib/ptc/surface-lock.js）默认隐藏所有不在
//   LOCK_ALWAYS_VISIBLE / LOCK_OFFICIAL_TOOLS / keep() 里的继承工具；fastctx MCP 的 shell
//   家族只能靠 ops_discover_tool 选中才放开。常驻名单（5 个）：
//   mcp__fastctx__run、run_background、job_output、job_kill、job_list。
//   run 用于普通命令；其余 4 个管理后台任务（run 上限 4 分钟，长任务必须后台）。
// 做法：把这些名字加入 LOCK_ALWAYS_VISIBLE，使 surface-lock 的 visible 集始终包含它们
//   （同名工具未挂载时无副作用；只在 restrictable 里出现才会被 deny 过滤）。
// 幂等：5 个名字已全在 → SKIP exit 0；--check 缺任意一个时 exit 1。备份到 launcher-backups/，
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
const NAMES = ['mcp__fastctx__run', 'mcp__fastctx__run_background', 'mcp__fastctx__job_output', 'mcp__fastctx__job_kill', 'mcp__fastctx__job_list', 'compress', 'decompress', 'search_context', 'acp_status', 'absorb', 'acp_retire', 'acp_restore', 'acp_rewrite']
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
const found = new Set([...m[2].matchAll(/'([^']+)'|"([^"]+)"/g)].map(x => x[1] ?? x[2]))
const missing = NAMES.filter(name => !found.has(name))
if (missing.length === 0) {
  console.log('SKIP  [ops-resident] fastctx shell names already in LOCK_ALWAYS_VISIBLE')
  process.exit(0)
}
if (CHECK) {
  console.log('NEED  [ops-resident] add ' + missing.join(', ') + ' to LOCK_ALWAYS_VISIBLE in ' + TARGET)
  process.exit(1)
}
const body = m[2].trim()
const sep = body === '' ? '' : (body.endsWith(',') ? ' ' : ', ')
const addition = missing.map(name => "'" + name + "'").join(', ')
const updated = text.slice(0, m.index) + m[1] + body + sep + addition + m[3] + text.slice(m.index + m[0].length)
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
console.log('PATCH [ops-resident] added ' + missing.join(', ') + ' to LOCK_ALWAYS_VISIBLE; backup: ' + backup)
