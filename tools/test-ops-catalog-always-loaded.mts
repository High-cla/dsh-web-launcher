// test-ops-catalog-always-loaded.mts — patch-dsh-ops.mts --only=catalog-always-loaded 的自检矩阵。
// 在临时 publication/ptc.js 夹具上跑真实钩子进程，断言退出码 + 三处改写 + 备份 + 语法有效；不碰真实 profile。
// 用法：node tools/test-ops-catalog-always-loaded.mts
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const HOOK_IN_REPO = join(HERE, '..', 'hooks', 'patch-dsh-ops.mts')
const HOOK = existsSync(HOOK_IN_REPO) ? HOOK_IN_REPO : join(HERE, 'patch-dsh-ops.mts')
const W = mkdtempSync(join(tmpdir(), 'ops-catalog-al-test-'))
process.on('exit', () => rmSync(W, { recursive: true, force: true }))
const BACKUPS = join(W, 'backups')
const MARK = '// [ops-catalog-always-loaded]'

// 纯净 dsh-ops 0.5.8 的三处原始形态（缩进必须与钩子锚点逐字一致）
const PRISTINE = [
  'export function build(plan, catalog, gate, config, PTC_RESIDENT_TOOLS, mode, publicToolName, reachable, agent) {',
  '        const resident = new Set(catalog ? [] : plan.firstRound);',
  "        const pool = new Set(catalog ? [...PTC_RESIDENT_TOOLS, ...config.allowedTools, 'result'] : plan.pool);",
  '        if (!catalog) return resident;',
  '        return {',
  '            surfaceFor() {',
  '                const full = plan.full;',
  '                return {',
  '                resident: catalog',
  '                    ? gate.dynamic !== false ? [publicToolName(\'discover_tool\'), publicToolName(\'tool_info\')] : []',
  '                    : [...resident].filter(api => reachable(mode, api)).map(api => publicToolName(api)),',
  '                };',
  '            },',
  '        };',
  '}',
  '',
].join('\n')

let pass = 0
let fail = 0
function check(name, cond, detail) {
  if (cond) { pass += 1; console.log('PASS  ' + name) } else { fail += 1; console.log('FAIL  ' + name + ' :: ' + (detail ?? '')) }
}
function run(file, args) {
  const env = { ...process.env, DSH_OPS_PUBLICATION: file, DSH_BACKUP_DIR: BACKUPS }
  try {
    const out = execFileSync(process.execPath, [HOOK, '--only=catalog-always-loaded', ...(args ?? [])], { env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
    return { code: 0, out }
  } catch (error) {
    return { code: error.status ?? 1, out: String(error.stdout ?? '') + String(error.stderr ?? '') }
  }
}
function write(name, text) { const p = join(W, name); writeFileSync(p, text, 'utf8'); return p }
function backupCount() { return existsSync(BACKUPS) ? readdirSync(BACKUPS).filter(n => n.startsWith('publication-ptc.js.pre-ops-catalog-al-')).length : 0 }
function syntaxOk(file) {
  try { execFileSync(process.execPath, ['--check', file], { stdio: ['ignore', 'pipe', 'pipe'] }); return true } catch { return false }
}
const PATCHED_SIGNATURE = [
  MARK,
  'const resident = new Set(catalog ? config.alwaysLoaded : plan.firstRound);',
  "const pool = new Set(catalog ? [...PTC_RESIDENT_TOOLS, ...config.allowedTools, ...config.alwaysLoaded, 'result'] : plan.pool);",
  '? [...(gate.dynamic !== false ? [publicToolName(\'discover_tool\'), publicToolName(\'tool_info\')] : []),',
  '    ...[...resident].filter(api => reachable(mode, api)).map(api => publicToolName(api))]',
]
const OLD_SIGNATURE = [
  'const resident = new Set(catalog ? [] : plan.firstRound);',
  "const pool = new Set(catalog ? [...PTC_RESIDENT_TOOLS, ...config.allowedTools, 'result'] : plan.pool);",
  '? gate.dynamic !== false ? [publicToolName(\'discover_tool\'), publicToolName(\'tool_info\')] : []',
]

// C1 pristine --check -> NEED 1，且不改文件
const f1 = write('pristine.js', PRISTINE)
const c1 = run(f1, ['--check'])
check('C1 pristine --check NEED 1 + untouched', c1.code === 1 && c1.out.includes('NEED') && readFileSync(f1, 'utf8') === PRISTINE, c1.out.trim())

// C2 apply -> 三处都改、marker 写入、旧形态消失、语法有效、备份生成
const c2 = run(f1, [])
const c2text = readFileSync(f1, 'utf8')
check('C2 pristine apply PATCH + all three rewrites', c2.code === 0 && c2.out.includes('PATCH') && PATCHED_SIGNATURE.every(s => c2text.includes(s)), c2.out.trim() + ' text=' + c2text.slice(0, 400))
check('C2b old forms gone', OLD_SIGNATURE.every(s => !c2text.includes(s)) && !c2text.includes('const resident = new Set(catalog ? [] : plan.firstRound);'), c2text.slice(0, 500))
check('C2c patched file passes node --check + backup created', syntaxOk(f1) && backupCount() >= 1, 'syntax=' + syntaxOk(f1) + ' backups=' + backupCount())

// C3 幂等：再 apply -> SKIP 0 字节不变；--check -> SKIP 0
const c3 = run(f1, [])
check('C3 re-run SKIP + bytes unchanged', c3.code === 0 && c3.out.includes('SKIP') && readFileSync(f1, 'utf8') === c2text, c3.out.trim())
const c3c = run(f1, ['--check'])
check('C3b re-run --check SKIP 0', c3c.code === 0 && c3c.out.includes('SKIP'), c3c.out.trim())

// C4 只有 marker、三处语义仍未修：marker 不是成功证据，--check 与 apply 都必须失败且不写盘
const markerOnly = PRISTINE.replace('export function build', MARK + '\nexport function build')
const f4 = write('marker-only.js', markerOnly)
const before4 = backupCount()
const c4c = run(f4, ['--check'])
check('C4a marker-only --check reports NEED/FAIL nonzero, untouched', c4c.code === 1 && readFileSync(f4, 'utf8') === markerOnly && backupCount() === before4, c4c.out.trim())
const c4 = run(f4, [])
check('C4b marker-only apply FAIL 1, untouched, no backup', c4.code === 1 && /marker|inconsistent/i.test(c4.out) && readFileSync(f4, 'utf8') === markerOnly && backupCount() === before4, c4.out.trim())

// C5 锚点缺失（上游改结构）-> FAIL 1，不写盘、不新增备份
const partial = PRISTINE.split('\n').filter(l => !l.includes('...config.allowedTools, \'result\'')).join('\n')
const f5 = write('missing-anchor.js', partial)
const before5 = backupCount()
const c5 = run(f5, [])
check('C5 missing anchor FAIL 1 + untouched + no new backup', c5.code === 1 && c5.out.includes('FAIL') && readFileSync(f5, 'utf8') === partial && backupCount() === before5, c5.out.trim())

// C6 目标缺失 -> SKIP 0（守卫）
const c6 = run(join(W, 'definitely-missing.js'), [])
check('C6 missing target SKIP 0', c6.code === 0 && c6.out.includes('SKIP'), c6.out.trim())

console.log('---- ' + pass + ' pass / ' + fail + ' fail')
process.exit(fail === 0 ? 0 : 1)
