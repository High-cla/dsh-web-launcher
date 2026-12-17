// test-ops-resident.mts — patch-dsh-ops.mts --only=resident 的自检矩阵。
// 每个用例在临时 surface-lock.js 副本上跑真实钩子进程，断言退出码 + 名单结果 + 备份；不碰真实 profile。
// 用法：node tools/test-ops-resident.mts
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const HOOK_IN_REPO = join(HERE, '..', 'hooks', 'patch-dsh-ops.mts')
const HOOK = existsSync(HOOK_IN_REPO) ? HOOK_IN_REPO : join(HERE, 'patch-dsh-ops.mts')
const W = mkdtempSync(join(tmpdir(), 'ops-resident-test-'))
process.on('exit', () => rmSync(W, { recursive: true, force: true }))
const BACKUPS = join(W, 'backups')

const BASE = ['subagent', 'subagent_fork', 'subagent-control']
const FASTCTX = ['mcp__fastctx__run', 'mcp__fastctx__run_background', 'mcp__fastctx__job_output', 'mcp__fastctx__job_kill', 'mcp__fastctx__job_list']
// 当前 bili 0.1.219 在本机配置下实际注册的工具：ACP 基础 5 + absorb(compress.absorb.enabled=true) + acp_read_original_image(默认 imageRescale)
const BILI = ['compress', 'decompress', 'search_context', 'acp_status', 'acp_cache', 'absorb', 'acp_read_original_image']
const DESIRED = [...FASTCTX, ...BILI]
const RETIRED = ['acp_retire', 'acp_restore', 'acp_rewrite']
const OLD_BILI = ['compress', 'decompress', 'search_context', 'acp_status', 'absorb', ...RETIRED]
const RE = /(export const LOCK_ALWAYS_VISIBLE = \[)([^\]]*)(\])/

let pass = 0
let fail = 0
function check(name, cond, detail) {
  if (cond) { pass += 1; console.log('PASS  ' + name) } else { fail += 1; console.log('FAIL  ' + name + ' :: ' + (detail ?? '')) }
}
function run(file, args) {
  const env = { ...process.env, DSH_OPS_SURFACE_LOCK: file, DSH_BACKUP_DIR: BACKUPS }
  try {
    const out = execFileSync(process.execPath, [HOOK, '--only=resident', ...(args ?? [])], { env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
    return { code: 0, out }
  } catch (error) {
    return { code: error.status ?? 1, out: String(error.stdout ?? '') + String(error.stderr ?? '') }
  }
}
function write(name, text) { const p = join(W, name); writeFileSync(p, text, 'utf8'); return p }
function namesOf(text) {
  const m = RE.exec(text)
  return m === null ? null : [...m[2].matchAll(/'([^']+)'|"([^"]+)"/g)].map(x => x[1] ?? x[2])
}
function same(a, b) { return a !== null && a.length === b.length && a.every((x, i) => x === b[i]) }
function backupCount() { return existsSync(BACKUPS) ? readdirSync(BACKUPS).filter(n => n.startsWith('surface-lock.js.pre-ops-resident-')).length : 0 }
const pristine = "export const LOCK_ALWAYS_VISIBLE = ['subagent', 'subagent_fork', 'subagent-control'];\nexport const OTHER = 1;\n"
const render = (names) => 'export const LOCK_ALWAYS_VISIBLE = [' + names.map(n => "'" + n + "'").join(', ') + '];\nexport const OTHER = 1;\n'

// R1 pristine --check -> NEED，且必须点名当前缺失的 bili 工具
const f1 = write('pristine-check.js', pristine)
const r1 = run(f1, ['--check'])
check('R1 pristine --check NEED names missing active tools', r1.code === 1 && r1.out.includes('NEED') && r1.out.includes('acp_cache') && r1.out.includes('acp_read_original_image') && readFileSync(f1, 'utf8') === pristine, r1.out.trim())

// R2 pristine apply -> 12 个名字按序追加，不含停用工具
const r2 = run(f1, [])
const r2names = namesOf(readFileSync(f1, 'utf8'))
check('R2 pristine apply adds exactly fastctx5 + bili7', r2.code === 0 && r2.out.includes('PATCH') && same(r2names, [...BASE, ...DESIRED]), r2.out.trim() + ' names=' + JSON.stringify(r2names))
check('R2b backup created', backupCount() >= 1, 'backups=' + backupCount())

// R3 幂等：再跑 -> SKIP 0 且字节不变
const r3before = readFileSync(f1, 'utf8')
const r3 = run(f1, [])
check('R3 re-run SKIP + bytes unchanged', r3.code === 0 && r3.out.includes('SKIP') && readFileSync(f1, 'utf8') === r3before, r3.out.trim())
const r3c = run(f1, ['--check'])
check('R3b re-run --check SKIP 0', r3c.code === 0 && r3c.out.includes('SKIP'), r3c.out.trim())

// R4 旧版钩子留下的形态：含三个已停用 blockOps 名，缺 acp_cache/acp_read_original_image -> --check NEED
const staleText = render([...BASE, ...FASTCTX, ...OLD_BILI])
const f4 = write('stale.js', staleText)
const r4 = run(f4, ['--check'])
check('R4 stale --check NEED mentions add and remove', r4.code === 1 && r4.out.includes('NEED') && r4.out.includes('acp_cache') && r4.out.includes('acp_read_original_image') && r4.out.includes('acp_retire') && readFileSync(f4, 'utf8') === staleText, r4.out.trim())

// R5 apply 旧形态 -> 恰好收敛为目标名单：补 2 个、删 3 个，顺序稳定
const r5 = run(f4, [])
const r5names = namesOf(readFileSync(f4, 'utf8'))
// 保留存量名字原位置（absorb 留在 acp_status 之后），只追加缺失项；不重排既有名单放宽为集合相等：
const R5_EXPECTED = [...BASE, ...FASTCTX, ...OLD_BILI.filter(n => !RETIRED.includes(n)), ...BILI.filter(n => !OLD_BILI.includes(n))];
check('R5 stale apply converges to base+fastctx+active bili (existing order kept)', r5.code === 0 && r5.out.includes('PATCH') && same(r5names, R5_EXPECTED), r5.out.trim() + ' names=' + JSON.stringify(r5names))
const r5again = run(f4, [])
check('R5b converged re-run SKIP', r5again.code === 0 && r5again.out.includes('SKIP'), r5again.out.trim())

// R6 只清理本钩子曾注入的三个停用名；其他钩子/用户加的名字必须保留
const custom = ['custom-keep', 'subagent', 'acp_restore', 'mcp__fastctx__run', 'foreign-tool', 'acp_rewrite', 'acp_retire', 'absorb']
const f6 = write('custom.js', render(custom))
const r6 = run(f6, [])
const r6names = namesOf(readFileSync(f6, 'utf8'))
const r6expected = [...custom.filter(n => !RETIRED.includes(n)), ...DESIRED.filter(n => !custom.includes(n))]
check('R6 custom/foreign names preserved, only retired pruned', r6.code === 0 && same(r6names, r6expected) && !r6names.some(n => RETIRED.includes(n)), r6.out.trim() + ' names=' + JSON.stringify(r6names))

// R7 双引号项也能识别并清理；重建后统一单引号
const f7 = write('quoted.js', 'export const LOCK_ALWAYS_VISIBLE = [\'subagent\', "acp_retire", "mcp__fastctx__run"];\nexport const AFTER = 2;\n')
const r7 = run(f7, [])
const r7names = namesOf(readFileSync(f7, 'utf8'))
const r7expected = ['subagent', 'mcp__fastctx__run', ...DESIRED.filter(n => n !== 'mcp__fastctx__run')]
check('R7 mixed quotes handled + rest of file preserved', r7.code === 0 && same(r7names, r7expected) && readFileSync(f7, 'utf8').endsWith('];\nexport const AFTER = 2;\n'), r7.out.trim() + ' names=' + JSON.stringify(r7names))

// R8 空列表也可补齐
const f8 = write('empty.js', 'export const LOCK_ALWAYS_VISIBLE = [];\n')
const r8 = run(f8, [])
check('R8 empty list -> exactly desired names', r8.code === 0 && same(namesOf(readFileSync(f8, 'utf8')), DESIRED), r8.out.trim())

// R9 锚点缺失 -> FAIL 1，文件不动
const f9 = write('no-anchor.js', 'export const SOMETHING_ELSE = [];\n')
const r9 = run(f9, [])
check('R9 missing anchor FAIL 1 + unchanged', r9.code === 1 && r9.out.includes('FAIL') && readFileSync(f9, 'utf8') === 'export const SOMETHING_ELSE = [];\n', r9.out.trim())

// R10 目标缺失 -> SKIP 0（守卫）
const r10 = run(join(W, 'definitely-missing.js'), [])
check('R10 missing target SKIP 0', r10.code === 0 && r10.out.includes('SKIP'), r10.out.trim())

console.log('---- ' + pass + ' pass / ' + fail + ' fail')
process.exit(fail === 0 ? 0 : 1)
