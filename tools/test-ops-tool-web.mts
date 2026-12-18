// test-ops-tool-web.mts — patch-dsh-ops.mts --only=ops-ptc-tool-web 的自检矩阵。
// 用最小 ESM 夹具模拟 dsh-ops@0.5.8 的 COMPACT_PLUGIN_KEEP 声明；不修改真实 profile。
// 用法：node tools/test-ops-tool-web.mts
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, linkSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const HOOK_IN_REPO = join(HERE, '..', 'hooks', 'patch-dsh-ops.mts')
const HOOK = existsSync(HOOK_IN_REPO) ? HOOK_IN_REPO : join(HERE, 'patch-dsh-ops.mts')
const W = mkdtempSync(join(tmpdir(), 'ops-tool-web-test-'))
process.on('exit', () => rmSync(W, { recursive: true, force: true }))
const BACKUPS = join(W, 'backups')
const BEFORE = '/* fixture-before */\nexport const BEFORE_PATCH = 1;\n'
const AFTER = 'export const AFTER_PATCH = 2;\n'
const DECL = "export const COMPACT_PLUGIN_KEEP = ['persona', 'agent-instructions', 'time-context', 'compaction', 'delegation', 'tool-registry-ptc'];"
const BASE_NAMES = ['persona', 'agent-instructions', 'time-context', 'compaction', 'delegation', 'tool-registry-ptc']
const WANTED = [...BASE_NAMES, 'tool-web']
const PRISTINE = BEFORE + DECL + '\n' + AFTER
const MARK = '// [ops-ptc-tool-web]'
const BLOCK = [
  '// [ops-ptc-tool-web] Local launcher adaptation: keep the native dsh-tool-web row',
  '// in ops-ptc so web_search/web_fetch reach the model; its providers stay host-owned.',
  "if (!COMPACT_PLUGIN_KEEP.includes('tool-web')) COMPACT_PLUGIN_KEEP.push('tool-web');",
].join('\n')
const EXPECTED = BEFORE + DECL + '\n' + BLOCK + '\n' + AFTER
const BACKUP_PREFIX = 'dsh-ops-0.5.8-register.js.bak-'
const BACKUP_SUFFIX = '-pre-ops-tool-web'

let pass = 0
let fail = 0
function check(name, cond, detail) {
  if (cond) { pass += 1; console.log('PASS  ' + name) } else { fail += 1; console.log('FAIL  ' + name + ' :: ' + (detail ?? '')) }
}
function run(file, args = []) {
  const env = { ...process.env, DSH_OPS_REGISTER: file, DSH_BACKUP_DIR: BACKUPS }
  try {
    const out = execFileSync(process.execPath, [HOOK, '--only=ops-ptc-tool-web', ...args], { env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
    return { code: 0, out }
  } catch (error) {
    return { code: error.status ?? 1, out: String(error.stdout ?? '') + String(error.stderr ?? '') }
  }
}
function write(name, text) { const p = join(W, name); writeFileSync(p, text, 'utf8'); return p }
function sha(text) { return createHash('sha256').update(text).digest('hex') }
function backups() { return existsSync(BACKUPS) ? readdirSync(BACKUPS).filter(n => n.startsWith(BACKUP_PREFIX) && n.endsWith(BACKUP_SUFFIX)) : [] }
function syntaxOk(file) { try { execFileSync(process.execPath, ['--check', file], { stdio: ['ignore', 'pipe', 'pipe'] }); return true } catch { return false } }
function leftovers(dir) { return readdirSync(dir).filter(n => n.includes('.tmp-ops-tool-web-')) }

// T0 原始夹具真实可加载：仅六项，无 tool-web
const f0 = write('baseline.mjs', PRISTINE)
const mod0 = await import(pathToFileURL(f0).href)
check('T0 baseline ESM exports original six without tool-web', syntaxOk(f0) && JSON.stringify(mod0.COMPACT_PLUGIN_KEEP) === JSON.stringify(BASE_NAMES) && mod0.BEFORE_PATCH === 1 && mod0.AFTER_PATCH === 2, JSON.stringify(mod0.COMPACT_PLUGIN_KEEP))

// T1 --check 严格只读
const f1 = write('check.mjs', PRISTINE)
const t1 = run(f1, ['--check'])
check('T1 pristine --check NEED 1 names ops-tool-web and writes nothing', t1.code === 1 && t1.out.includes('NEED  [ops-tool-web]') && t1.out.includes('ops-ptc-tool-web=NEED (check)') && readFileSync(f1, 'utf8') === PRISTINE && !existsSync(BACKUPS), t1.out.trim())

// T2 原子替换、独立备份、pnpm 模拟硬链接对端隔离
const f2 = write('target.mjs', PRISTINE)
const peer = join(W, 'pnpm-store-peer')
linkSync(f2, peer)
const t2 = run(f2)
const after = readFileSync(f2, 'utf8')
const bk = backups()
const bkPath = bk.length === 1 ? join(BACKUPS, bk[0]) : ''
check('T2a apply PATCH exit 0 + summary OK + backup path', t2.code === 0 && t2.out.includes('PATCH [ops-tool-web]') && t2.out.includes('ops-ptc-tool-web=OK') && t2.out.includes('backup: ' + join(BACKUPS, '')), t2.out.trim())
check('T2b one independent backup with exact original bytes', bk.length === 1 && bkPath !== '' && readFileSync(bkPath, 'utf8') === PRISTINE && sha(readFileSync(bkPath)) === sha(Buffer.from(PRISTINE)) && statSync(bkPath).nlink === 1, JSON.stringify(bk))
check('T2c pnpm-store peer untouched; target replaced independently; no temp leftovers', readFileSync(peer, 'utf8') === PRISTINE && statSync(peer).nlink === 1 && statSync(f2).nlink === 1 && after === EXPECTED && leftovers(W).length === 0, JSON.stringify({ peer: sha(readFileSync(peer)), targetNlink: statSync(f2).nlink, leftovers: leftovers(W) }))

// T3 真实 ESM 求值：模块加载后名单恰好追加一次 tool-web；原哨兵与相邻行不动
const mod = await import(pathToFileURL(f2).href + '?after=' + Date.now())
check('T3a dynamic import runs guarded push; seven names in declared order, exactly one tool-web', syntaxOk(f2) && JSON.stringify(mod.COMPACT_PLUGIN_KEEP) === JSON.stringify(WANTED) && mod.COMPACT_PLUGIN_KEEP.filter(n => n === 'tool-web').length === 1 && mod.BEFORE_PATCH === 1 && mod.AFTER_PATCH === 2, JSON.stringify(mod.COMPACT_PLUGIN_KEEP))
check('T3b exact insertion only after declaration; one marker/block/push; original declaration preserved', after === EXPECTED && after.includes(DECL) && after.split(MARK).length - 1 === 1 && after.split(BLOCK).length - 1 === 1 && after.split("COMPACT_PLUGIN_KEEP.push('tool-web');").length - 1 === 1 && after.startsWith(BEFORE) && after.endsWith(AFTER), after.slice(0, 760))

// T4 再跑 apply 与 --check：均 SKIP，字节与备份数不变
const t4 = run(f2)
check('T4 rerun apply SKIP 0, bytes and backup count unchanged', t4.code === 0 && t4.out.includes('SKIP  [ops-tool-web] canonical native tool-web retention verified') && t4.out.includes('ops-ptc-tool-web=OK') && readFileSync(f2, 'utf8') === after && backups().length === 1, t4.out.trim())
const t5 = run(f2, ['--check'])
check('T5 rerun --check SKIP 0, no extra backup', t5.code === 0 && t5.out.includes('SKIP  [ops-tool-web]') && t5.out.includes('(check)') && readFileSync(f2, 'utf8') === after && backups().length === 1, t5.out.trim())

// T6 缺目标：SKIP 0 不写盘/不新增备份
const t6 = run(join(W, 'missing-register.mjs'))
check('T6 missing target SKIP 0, no backup', t6.code === 0 && t6.out.includes('SKIP  [ops-tool-web] target missing') && backups().length === 1, t6.out.trim())

// T7/T8 半补丁与无锚点：FAIL 1 保留原字节，不新增备份或临时残留
const partial = '// [ops-ptc-tool-web]\n' + PRISTINE
const f7 = write('partial.mjs', partial)
const t7 = run(f7)
check('T7 marker-only partial FAIL 1 untouched, no backup/leftovers', t7.code === 1 && t7.out.includes('FAIL  [ops-tool-web]') && t7.out.includes('markers=1, canonical=0') && readFileSync(f7, 'utf8') === partial && backups().length === 1 && leftovers(W).length === 0, t7.out.trim())
const f8 = write('no-anchor.mjs', BEFORE + AFTER)
const t8 = run(f8)
check('T8 missing declaration FAIL 1 untouched', t8.code === 1 && t8.out.includes('FAIL  [ops-tool-web]') && t8.out.includes('found 0') && readFileSync(f8, 'utf8') === BEFORE + AFTER && backups().length === 1, t8.out.trim())
const f9 = write('duplicate-anchor.mjs', BEFORE + DECL + '\n' + DECL + '\n' + AFTER)
const t9 = run(f9)
check('T9 duplicate declaration FAIL 1 untouched', t9.code === 1 && t9.out.includes('FAIL  [ops-tool-web]') && t9.out.includes('found 2') && readFileSync(f9, 'utf8') === BEFORE + DECL + '\n' + DECL + '\n' + AFTER && backups().length === 1, t9.out.trim())

// T10 上游未来已原生列入 tool-web：不重复插补，check 与 apply 都不改文件
const nativeText = PRISTINE.replace("'tool-registry-ptc'];", "'tool-registry-ptc', 'tool-web'];")
const f10 = write('upstream-native.mjs', nativeText)
const t10 = run(f10, ['--check'])
const t10b = run(f10)
check('T10 upstream list already includes tool-web -> check/apply SKIP 0 and untouched; runtime has it once', t10.code === 0 && t10.out.includes('already includes tool-web') && t10b.code === 0 && t10b.out.includes('SKIP  [ops-tool-web]') && readFileSync(f10, 'utf8') === nativeText && backups().length === 1 && JSON.stringify((await import(pathToFileURL(f10).href)).COMPACT_PLUGIN_KEEP) === JSON.stringify(WANTED), t10.out.trim() + ' | ' + t10b.out.trim())

// T11 仅运行本子补丁：输出不含其它子补丁 id
check('T11 --only targets only ops-ptc-tool-web', t4.out.includes('dsh-ops: ops-ptc-tool-web=OK') && !t4.out.includes('ops-resident') && !t4.out.includes('always-loaded='), t4.out.trim())

console.log('---- ' + pass + ' pass / ' + fail + ' fail')
process.exit(fail === 0 ? 0 : 1)