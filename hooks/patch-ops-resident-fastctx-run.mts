#!/usr/bin/env node
// patch-ops-resident-fastctx-run.mts — 让 mcp__fastctx__run 在 ops-ptc 下常驻（幂等钩子，2026-12-15）
//
// 背景：ops-ptc 的 surface lock（dsh-ops/lib/ptc/surface-lock.js）默认隐藏所有不在
//   LOCK_ALWAYS_VISIBLE / LOCK_OFFICIAL_TOOLS / keep() 里的继承工具；fastctx 的 shell
//   工具 mcp__fastctx__run 只能靠 ops_discover_tool 选 fastctx-run 才放开，每个新会话都要点一次。
// 做法：把 'mcp__fastctx__run' 加入 LOCK_ALWAYS_VISIBLE，使 surface-lock 的 visible 集
//   始终包含它（同名工具未挂载时无副作用；只在 restrictable 里出现才会被 deny 过滤）。
// 幂等：已含该名 → SKIP exit 0；--check 需要补丁时 exit 1。备份到 launcher-backups/，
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
const NAME = 'mcp__fastctx__run'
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
const has = m[2].includes("'" + NAME + "'") || m[2].includes('"' + NAME + '"')
if (has) {
  console.log('SKIP  [ops-resident] ' + NAME + ' already in LOCK_ALWAYS_VISIBLE')
  process.exit(0)
}
if (CHECK) {
  console.log('NEED  [ops-resident] add ' + NAME + ' to LOCK_ALWAYS_VISIBLE in ' + TARGET)
  process.exit(1)
}
const body = m[2].trim()
const sep = body === '' ? '' : (body.endsWith(',') ? ' ' : ', ')
const updated = text.slice(0, m.index) + m[1] + body + sep + "'" + NAME + "'" + m[3] + text.slice(m.index + m[0].length)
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
console.log('PATCH [ops-resident] added ' + NAME + ' to LOCK_ALWAYS_VISIBLE; backup: ' + backup)
