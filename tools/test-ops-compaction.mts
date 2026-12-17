// test-ops-compaction.mts — patch-dsh-ops.mts --only=compaction-command 的自检矩阵。
// 夹具是当前 dsh-ops@0.5.8 的真实原始文档块与导出常量；不依赖也不修改真实 profile。
// 用法：node tools/test-ops-compaction.mts
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, linkSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const HOOK_IN_REPO = join(HERE, '..', 'hooks', 'patch-dsh-ops.mts')
const HOOK = existsSync(HOOK_IN_REPO) ? HOOK_IN_REPO : join(HERE, 'patch-dsh-ops.mts')
const W = mkdtempSync(join(tmpdir(), 'ops-compaction-test-'))
process.on('exit', () => rmSync(W, { recursive: true, force: true }))
const BACKUPS = join(W, 'backups')
const ORIGINAL_BLOCK = "/**\n * Keep the host capabilities the JSON directory cannot replace: agent identity,\n * instructions, time context, the PTC tool row, and the delegation group. That\n * host group provides subagent, subagent_fork, and subagent-control. Its workflow\n * plugins are already disabled upstream.\n *\n * The PTC row is named by the shipped fragment's dialect (`tool-registry-ptc`);\n * `adaptPresetForHost` renames it to `tool-executor-ptc` before this projection on\n * a 0.2.2 / 0.2.3-alpha.2 host, so `PTC_TOOL_ROWS` accepts either id.\n *\n * Continue dropping the rows the JSON directory replaces: tool-bash, tool-fs,\n * tool-fs-search, tool-jobs, tool-schedule, skill-filesystem, tool-skill,\n * command-goal, tool-goal, planning, compaction, tool-ask-user, tool-todo,\n * tool-web, present, tool-document, tool-plugin-manager, and\n * tool-plugin-market.\n * Review this allowlist when the host adds or renames a tool group, since the\n * filter silently drops unlisted groups (#1139).\n */\nexport const COMPACT_PLUGIN_KEEP = ['persona', 'agent-instructions', 'time-context', 'delegation', 'tool-registry-ptc'];"
const BEFORE = '/* fixture-before */\nexport const BEFORE_COMPACTION_PATCH = 1;\n'
const AFTER = 'export const AFTER_COMPACTION_PATCH = 2;\n'
const PRISTINE = BEFORE + ORIGINAL_BLOCK + '\n' + AFTER
const OLD_KEEP = ['persona', 'agent-instructions', 'time-context', 'delegation', 'tool-registry-ptc']
const WANTED_KEEP = ['persona', 'agent-instructions', 'time-context', 'compaction', 'delegation', 'tool-registry-ptc']
const MARK = '// [ops-compaction]'
const PATCHED_CODE = "export const COMPACT_PLUGIN_KEEP = ['persona', 'agent-instructions', 'time-context', 'compaction', 'delegation', 'tool-registry-ptc'];"
const BACKUP_PREFIX = 'dsh-ops-0.5.8-register.js.bak-'
const BACKUP_SUFFIX = '-pre-ops-compaction'

let pass = 0
let fail = 0
function check(name, cond, detail) {
  if (cond) { pass += 1; console.log('PASS  ' + name) } else { fail += 1; console.log('FAIL  ' + name + ' :: ' + (detail ?? '')) }
}
function run(file, args, extra = {}) {
  const env = { ...process.env, DSH_OPS_REGISTER: file, DSH_BACKUP_DIR: BACKUPS, ...extra }
  try {
    const out = execFileSync(process.execPath, [HOOK, '--only=compaction-command', ...(args ?? [])], { env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
    return { code: 0, out }
  } catch (error) {
    return { code: error.status ?? 1, out: String(error.stdout ?? '') + String(error.stderr ?? '') }
  }
}
function write(name, text) { const p = join(W, name); writeFileSync(p, text, 'utf8'); return p }
function sha(text) { return createHash('sha256').update(text).digest('hex') }
function backupsForTarget() { return existsSync(BACKUPS) ? readdirSync(BACKUPS).filter(n => n.startsWith(BACKUP_PREFIX) && n.endsWith(BACKUP_SUFFIX)) : [] }
function syntaxOk(file) { try { execFileSync(process.execPath, ['--check', file], { stdio: ['ignore', 'pipe', 'pipe'] }); return true } catch { return false } }
function leftovers(dir) { return readdirSync(dir).filter(n => n.includes('.tmp-ops-compaction-')) }

// K0 基线夹具可加载且确实只导出原始五项，后续动态导入是真实的 ESM 求值
const f0 = write('baseline.mjs', PRISTINE)
const mod0 = await import(pathToFileURL(f0).href)
check('K0 fixture loads; baseline exports original five in order', syntaxOk(f0) && JSON.stringify(mod0.COMPACT_PLUGIN_KEEP) === JSON.stringify(OLD_KEEP) && mod0.BEFORE_COMPACTION_PATCH === 1 && mod0.AFTER_COMPACTION_PATCH === 2, JSON.stringify(mod0.COMPACT_PLUGIN_KEEP))

// K1 --check 只读：NEED 1、精确原文不变、尚未创建备份目录
const f1 = write('check.mjs', PRISTINE)
const k1 = run(f1, ['--check'])
check('K1 pristine --check NEED 1 names compaction and changes nothing', k1.code === 1 && k1.out.includes('NEED') && k1.out.includes('ops-compaction') && k1.out.includes('compaction-command=NEED (check)') && readFileSync(f1, 'utf8') === PRISTINE && !existsSync(BACKUPS), k1.out.trim())

// K2 原子替换 + 硬链接隔离：目标与模拟 pnpm store 初始共享一个 inode，备份必须是独立原件
const f2 = write('target.mjs', PRISTINE)
const storePeer = join(W, 'pnpm-store-peer')
linkSync(f2, storePeer)
check('K2a fixture starts with shared inode nlink=2', statSync(f2).nlink === 2 && statSync(storePeer).nlink === 2 && readFileSync(storePeer, 'utf8') === PRISTINE, 'nlink=' + statSync(f2).nlink)
const k2 = run(f2, [])
const after = readFileSync(f2, 'utf8')
check('K2b pristine apply PATCH exit 0 + summary OK', k2.code === 0 && k2.out.includes('PATCH [ops-compaction]') && k2.out.includes('compaction-command=OK') && k2.out.includes('backup: ' + join(BACKUPS, '')), k2.out.trim())
const bk = backupsForTarget()
const backupPath = bk.length === 1 ? join(BACKUPS, bk[0]) : ''
check('K2c exactly one new named backup, exact original bytes, independent nlink=1', bk.length === 1 && backupPath.length > 0 && readFileSync(backupPath, 'utf8') === PRISTINE && sha(readFileSync(backupPath)) === sha(Buffer.from(PRISTINE)) && statSync(backupPath).nlink === 1, JSON.stringify(bk))
check('K2d pnpm-store peer untouched; target replaced independently', readFileSync(storePeer, 'utf8') === PRISTINE && statSync(storePeer).nlink === 1 && statSync(f2).nlink === 1 && after !== PRISTINE, JSON.stringify({peer: sha(readFileSync(storePeer)), before: sha(Buffer.from(PRISTINE)), targetNlink: statSync(f2).nlink}))
check('K2e no temp leftovers', leftovers(W).length === 0, JSON.stringify(leftovers(W)))

// K3 真实 ESM 求值 + 注释同步 + 只定域改动；原哨兵/邻接代码保持不变
const mod = await import(pathToFileURL(f2).href + '?after=' + Date.now())
check('K3a node --check valid; dynamic import sees six top-level names in declared order', syntaxOk(f2) && JSON.stringify(mod.COMPACT_PLUGIN_KEEP) === JSON.stringify(WANTED_KEEP) && mod.BEFORE_COMPACTION_PATCH === 1 && mod.AFTER_COMPACTION_PATCH === 2, JSON.stringify(mod.COMPACT_PLUGIN_KEEP))
check('K3b canonical marker + code line + comments agree compaction is kept', after.includes(MARK) && after.includes(PATCHED_CODE) && after.includes('planning, tool-ask-user, tool-todo') && !after.includes('planning, compaction, tool-ask-user') && !after.includes(ORIGINAL_BLOCK) && after.startsWith(BEFORE + '/**') && after.endsWith(PATCHED_CODE + '\n' + AFTER), after.slice(0, 950))
const markerCount = after.split(MARK).length - 1
const codeCount = after.split(PATCHED_CODE).length - 1
check('K3c exactly one marker and one canonical exported list', markerCount === 1 && codeCount === 1, JSON.stringify({markerCount, codeCount}))

// K4/K5 幂等：再次 apply 与 --check 都 SKIP、字节与备份数不变
const k4 = run(f2, [])
check('K4 re-run SKIP 0; bytes and backup count unchanged', k4.code === 0 && k4.out.includes('SKIP  [ops-compaction]') && k4.out.includes('compaction-command=OK') && readFileSync(f2, 'utf8') === after && backupsForTarget().length === 1, k4.out.trim())
const k5 = run(f2, ['--check'])
check('K5 re-run --check SKIP 0; no further backup', k5.code === 0 && k5.out.includes('SKIP  [ops-compaction]') && k5.out.includes('(check)') && readFileSync(f2, 'utf8') === after && backupsForTarget().length === 1, k5.out.trim())

// K6 目标不存在：守卫 SKIP 0，不建备份、不抛错
const k6 = run(join(W, 'missing-register.mjs'), [])
check('K6 missing target SKIP 0, no backup', k6.code === 0 && k6.out.includes('SKIP  [ops-compaction]') && backupsForTarget().length === 1, k6.out.trim())

// K7-K10 半补丁、手工只改代码、上游注释漂移、重复 canonical：全部 FAIL 1 不动目标、不新增备份
const partial1 = '// [ops-compaction]\n' + PRISTINE
const f7 = write('partial-marker.mjs', partial1)
const k7 = run(f7, [])
check('K7 marker + pristine block is partial -> FAIL 1, no write/no backup', k7.code === 1 && k7.out.includes('FAIL') && k7.out.includes('[ops-compaction]') && readFileSync(f7, 'utf8') === partial1 && backupsForTarget().length === 1 && leftovers(W).length === 0, k7.out.trim())
const oldKeep = "export const COMPACT_PLUGIN_KEEP = ['persona', 'agent-instructions', 'time-context', 'delegation', 'tool-registry-ptc'];";
const partial2 = PRISTINE.replace(oldKeep, PATCHED_CODE)
const f8 = write('manual-code-only.mjs', partial2)
const k8 = run(f8, [])
check('K8 manual code-only edit with stale comments -> FAIL 1, unchanged', k8.code === 1 && k8.out.includes('FAIL') && readFileSync(f8, 'utf8') === partial2 && backupsForTarget().length === 1, k8.out.trim())
const drifted = PRISTINE.replace('Keep the host capabilities', 'Retain the host capabilities')
const f9 = write('upstream-drift.mjs', drifted)
const k9 = run(f9, [])
check('K9 upstream comment drift -> FAIL 1, no rewrite/no backup', k9.code === 1 && k9.out.includes('FAIL') && readFileSync(f9, 'utf8') === drifted && backupsForTarget().length === 1 && leftovers(W).length === 0, k9.out.trim())
const startBlock = after.indexOf('/**')
const endBlock = after.indexOf('\n' + AFTER)
const patchedBlock = after.slice(startBlock, endBlock)
const twice = BEFORE + patchedBlock + '\n' + patchedBlock + '\n' + AFTER
const f10 = write('duplicate-canonical.mjs', twice)
const k10 = run(f10, [])
check('K10 duplicate canonical blocks -> FAIL 1, unchanged', k10.code === 1 && k10.out.includes('FAIL') && readFileSync(f10, 'utf8') === twice && backupsForTarget().length === 1, k10.out.trim())

console.log('---- ' + pass + ' pass / ' + fail + ' fail')
process.exit(fail === 0 ? 0 : 1)
