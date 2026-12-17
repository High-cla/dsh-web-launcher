#!/usr/bin/env node
// patch-ops-catalog-always-loaded.mts — 让 ops-ptc（catalog 模式）兑现 ops-ptc.alwaysLoaded（幂等钩子，2026-12-15）
//
// 背景：dsh-ops 0.5.8 把 ops-ptc 改成 JSON 目录模式（publication/ptc.js 的 catalog），
//   但第 95 行把 resident 固定成空集：const resident = new Set(catalog ? [] : plan.firstRound);
//   于是 cordis.patch.yml 里已配置的 ops-ptc.alwaysLoaded（glob/grep/read_files/stat/
//   edit_file/write_file/diff 7 项）在 catalog 模式完全失效，新会话仍要逐项 ops_discover_tool。
// 做法：1) catalog 模式 resident 改为 config.alwaysLoaded；
//   2) catalog 模式 pool 并入 config.alwaysLoaded（与 typed 模式 plan.pool 对齐）；
//   3) surfaceFor() 的 catalog resident 列表补上 resident 里的 API（供 batching 指导/判据）。
// 幂等：已含 marker → SKIP exit 0；--check 需要补丁时 exit 1；写前备份到 launcher-backups/，
//   写临时文件再 rename，回读不一致则回滚。
// 环境：DSH_PROFILE（默认 web）、DSH_HOME、DSH_OPS_PUBLICATION（目标文件覆盖）、DSH_BACKUP_DIR。
import { copyFileSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const CHECK = process.argv.includes('--check')
const HOME = process.env.USERPROFILE || process.env.HOME || ''
const PROFILE = process.env.DSH_PROFILE || 'web'
const DSH_HOME = process.env.DSH_HOME || join(HOME, '.dsh')
const TARGET = process.env.DSH_OPS_PUBLICATION || join(DSH_HOME, 'profiles', PROFILE, 'node_modules', 'dsh-ops', 'lib', 'publication', 'ptc.js')
const BACKUP_DIR = process.env.DSH_BACKUP_DIR || join(DSH_HOME, 'launcher-backups')
const MARK = '// [ops-catalog-always-loaded]'
const OLD_RESIDENT = "        const resident = new Set(catalog ? [] : plan.firstRound);"
const NEW_RESIDENT = "        // [ops-catalog-always-loaded] catalog 模式也兑现本行 alwaysLoaded（原先固定为空集）\n        const resident = new Set(catalog ? config.alwaysLoaded : plan.firstRound);"
const OLD_POOL = "        const pool = new Set(catalog ? [...PTC_RESIDENT_TOOLS, ...config.allowedTools, 'result'] : plan.pool);"
const NEW_POOL = "        const pool = new Set(catalog ? [...PTC_RESIDENT_TOOLS, ...config.allowedTools, ...config.alwaysLoaded, 'result'] : plan.pool);"
const OLD_SURFACE = "                resident: catalog\n                    ? gate.dynamic !== false ? [publicToolName('discover_tool'), publicToolName('tool_info')] : []\n                    : [...resident].filter(api => reachable(mode, api)).map(api => publicToolName(api)),"
const NEW_SURFACE = "                resident: catalog\n                    ? [...(gate.dynamic !== false ? [publicToolName('discover_tool'), publicToolName('tool_info')] : []),\n                        ...[...resident].filter(api => reachable(mode, api)).map(api => publicToolName(api))]\n                    : [...resident].filter(api => reachable(mode, api)).map(api => publicToolName(api)),"

if (!existsSync(TARGET)) { console.log('SKIP  [ops-catalog-al] target missing: ' + TARGET); process.exit(0) }
const text = readFileSync(TARGET, 'utf8')
if (text.includes(MARK)) { console.log('SKIP  [ops-catalog-al] patch marker already present'); process.exit(0) }
if (!text.includes(OLD_RESIDENT) || !text.includes(OLD_POOL) || !text.includes(OLD_SURFACE)) {
  console.error('FAIL  [ops-catalog-al] anchor not found in ' + TARGET + ' (dsh-ops version changed?)')
  process.exit(1)
}
if (CHECK) { console.log('NEED  [ops-catalog-al] patch publication/ptc.js in ' + TARGET); process.exit(1) }
const updated = text.split(OLD_RESIDENT).join(NEW_RESIDENT).split(OLD_POOL).join(NEW_POOL).split(OLD_SURFACE).join(NEW_SURFACE)
if (updated === text) { console.error('FAIL  [ops-catalog-al] nothing changed'); process.exit(1) }
mkdirSync(BACKUP_DIR, { recursive: true })
const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z')
const backup = join(BACKUP_DIR, 'publication-ptc.js.pre-ops-catalog-al-' + stamp)
copyFileSync(TARGET, backup)
const tmp = TARGET + '.tmp-ops-catalog-al-' + process.pid
writeFileSync(tmp, updated, 'utf8')
try {
  renameSync(tmp, TARGET)
} catch (error) {
  rmSync(tmp, { force: true })
  console.error('FAIL  [ops-catalog-al] rename failed: ' + (error instanceof Error ? error.message : String(error)))
  process.exit(1)
}
if (readFileSync(TARGET, 'utf8') !== updated) {
  copyFileSync(backup, TARGET)
  console.error('FAIL  [ops-catalog-al] read-back mismatch; restored ' + backup)
  process.exit(1)
}
console.log('PATCH [ops-catalog-al] catalog mode honors alwaysLoaded; backup: ' + backup)
