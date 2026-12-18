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
// dsh-lsp-actions 默认（enableWriteTools:false）只注册只读五工具；三个写工具绝不能被此补丁常驻
const LSP_READONLY = ['lsp_diagnostics', 'lsp_symbols', 'lsp_signature', 'lsp_inlay_hints', 'lsp_completion']
const LSP_WRITE = ['lsp_format', 'lsp_rename', 'lsp_code_action']
// DSH 核心 dsh-tool-web 注册的两个原生工具；dsh-free-search 接管其搜索/抓取 provider
const NATIVE_WEB = ['web_search', 'web_fetch']
const DESIRED = [...FASTCTX, ...BILI, ...LSP_READONLY, ...NATIVE_WEB]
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

// R1 pristine --check -> NEED，且必须点名当前缺失的 bili、只读 LSP 与原生 web 工具
const f1 = write('pristine-check.js', pristine)
const r1 = run(f1, ['--check'])
check('R1 pristine --check NEED names missing active tools', r1.code === 1 && r1.out.includes('NEED') && r1.out.includes('acp_cache') && r1.out.includes('acp_read_original_image') && LSP_READONLY.every(n => r1.out.includes(n)) && NATIVE_WEB.every(n => r1.out.includes(n)) && readFileSync(f1, 'utf8') === pristine, r1.out.trim())

// R2 pristine apply -> 22 个名字按序追加，不含停用工具与 LSP 写工具
const r2 = run(f1, [])
const r2names = namesOf(readFileSync(f1, 'utf8'))
check('R2 pristine apply adds exactly fastctx5 + bili7 + read-only LSP5 + native web2', r2.code === 0 && r2.out.includes('PATCH') && same(r2names, [...BASE, ...DESIRED]) && LSP_WRITE.every(n => !r2names.includes(n)), r2.out.trim() + ' names=' + JSON.stringify(r2names))
check('R2b backup created', backupCount() >= 1, 'backups=' + backupCount())

// R3 幂等：再跑 -> SKIP 0 且字节不变
const r3before = readFileSync(f1, 'utf8')
const r3 = run(f1, [])
check('R3 re-run SKIP + bytes unchanged', r3.code === 0 && r3.out.includes('SKIP') && readFileSync(f1, 'utf8') === r3before, r3.out.trim())
const r3c = run(f1, ['--check'])
check('R3b re-run --check SKIP 0', r3c.code === 0 && r3c.out.includes('SKIP'), r3c.out.trim())

// R4 旧版钩子留下的形态：含三个已停用 blockOps 名，缺 acp_cache/acp_read_original_image、只读 LSP 五工具和原生 web 两工具 -> --check NEED
const staleText = render([...BASE, ...FASTCTX, ...OLD_BILI])
const f4 = write('stale.js', staleText)
const r4 = run(f4, ['--check'])
check('R4 stale --check NEED mentions add and remove', r4.code === 1 && r4.out.includes('NEED') && r4.out.includes('acp_cache') && r4.out.includes('acp_read_original_image') && LSP_READONLY.every(n => r4.out.includes(n)) && NATIVE_WEB.every(n => r4.out.includes(n)) && r4.out.includes('acp_retire') && readFileSync(f4, 'utf8') === staleText, r4.out.trim())

// R5 apply 旧形态 -> 恰好收敛为目标名单：补 2 个 bili + 只读 LSP 五个 + 原生 web 两个、删 3 个，顺序稳定
const r5 = run(f4, [])
const r5names = namesOf(readFileSync(f4, 'utf8'))
// 保留存量名字原位置（absorb 留在 acp_status 之后），只追加缺失项；不重排既有名单放宽为集合相等：
const R5_EXPECTED = [...BASE, ...FASTCTX, ...OLD_BILI.filter(n => !RETIRED.includes(n)), ...BILI.filter(n => !OLD_BILI.includes(n)), ...LSP_READONLY, ...NATIVE_WEB];
check('R5 stale apply converges to base+fastctx+active bili+read-only LSP+native web (existing order kept)', r5.code === 0 && r5.out.includes('PATCH') && same(r5names, R5_EXPECTED) && LSP_WRITE.every(n => !r5names.includes(n)), r5.out.trim() + ' names=' + JSON.stringify(r5names))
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

// R11 旧形态（只有 fastctx + bili、没有 LSP/web）：--check 点名只读 LSP 五工具和原生 web 两工具；apply 只补这七个；写工具绝不加入；再跑 SKIP
const legacyList = [...BASE, ...FASTCTX, ...BILI]
const legacyText = render(legacyList)
const f11 = write('legacy-no-lsp.js', legacyText)
const r11c = run(f11, ['--check'])
check('R11 legacy --check NEED names all read-only LSP tools and native web tools', r11c.code === 1 && r11c.out.includes('NEED') && LSP_READONLY.every(n => r11c.out.includes(n)) && NATIVE_WEB.every(n => r11c.out.includes(n)) && LSP_WRITE.every(n => !r11c.out.includes(n)) && readFileSync(f11, 'utf8') === legacyText, r11c.out.trim())
const r11 = run(f11, [])
const r11names = namesOf(readFileSync(f11, 'utf8'))
check('R11b legacy apply appends read-only LSP5 then native web2, never write tools', r11.code === 0 && r11.out.includes('PATCH') && same(r11names, [...legacyList, ...LSP_READONLY, ...NATIVE_WEB]) && LSP_WRITE.every(n => !r11names.includes(n)), r11.out.trim() + ' names=' + JSON.stringify(r11names))
const r11after = readFileSync(f11, 'utf8')
const r11again = run(f11, [])
check('R11c legacy re-run SKIP + bytes unchanged', r11again.code === 0 && r11again.out.includes('SKIP') && readFileSync(f11, 'utf8') === r11after, r11again.out.trim())

// R12 已有一部分只读 LSP 且没有 web：只补缺的三个 LSP + 原生 web 两个，保留已有顺序，不重复追加、不夹带写工具
const partialList = [...BASE, ...FASTCTX, ...BILI, 'lsp_completion', 'lsp_diagnostics']
const f12 = write('partial-lsp.js', render(partialList))
const r12 = run(f12, [])
const r12names = namesOf(readFileSync(f12, 'utf8'))
check('R12 partial LSP -> fills only the 3 missing LSP names, keeps existing order, then appends native web2', r12.code === 0 && r12.out.includes('PATCH') && same(r12names, [...partialList, 'lsp_symbols', 'lsp_signature', 'lsp_inlay_hints', ...NATIVE_WEB]) && LSP_WRITE.every(n => !r12names.includes(n)), r12.out.trim() + ' names=' + JSON.stringify(r12names))

// R13 升级前的 20 项形态（base + fastctx + bili + LSP，尚无原生 web）：NEED 点名两个 web；apply 仅在尾部补这两个；再次运行 SKIP 且字节不变
const previousResident = [...BASE, ...FASTCTX, ...BILI, ...LSP_READONLY]
const previousText = render(previousResident)
const f13 = write('previous-no-web.js', previousText)
const r13c = run(f13, ['--check'])
check('R13 pre-web list --check NEED names both native web tools only', r13c.code === 1 && r13c.out.includes('NEED') && NATIVE_WEB.every(n => r13c.out.includes(n)) && LSP_WRITE.every(n => !r13c.out.includes(n)) && readFileSync(f13, 'utf8') === previousText, r13c.out.trim())
const r13 = run(f13, [])
const r13names = namesOf(readFileSync(f13, 'utf8'))
check('R13b pre-web list apply appends only web_search then web_fetch', r13.code === 0 && r13.out.includes('PATCH') && same(r13names, [...previousResident, ...NATIVE_WEB]) && LSP_WRITE.every(n => !r13names.includes(n)), r13.out.trim() + ' names=' + JSON.stringify(r13names))
const r13after = readFileSync(f13, 'utf8')
const r13again = run(f13, [])
const r13check = run(f13, ['--check'])
check('R13c upgraded list re-run SKIP + --check SKIP + bytes unchanged', r13again.code === 0 && r13check.code === 0 && r13again.out.includes('SKIP') && r13check.out.includes('SKIP') && readFileSync(f13, 'utf8') === r13after, r13again.out.trim() + ' | ' + r13check.out.trim())

// R14 部分原生 web：已有 web_fetch，仅缺 web_search；只补缺的一个，保留既有顺序且不重复
const partialWeb = [...BASE, ...FASTCTX, ...BILI, ...LSP_READONLY, 'web_fetch']
const f14 = write('partial-web.js', render(partialWeb))
const r14 = run(f14, [])
const r14names = namesOf(readFileSync(f14, 'utf8'))
check('R14 partial native web -> fills only missing web_search, keeps web_fetch once', r14.code === 0 && r14.out.includes('PATCH') && same(r14names, [...partialWeb, 'web_search']) && r14names.filter(n => n === 'web_fetch').length === 1, r14.out.trim() + ' names=' + JSON.stringify(r14names))

console.log('---- ' + pass + ' pass / ' + fail + ' fail')
process.exit(fail === 0 ? 0 : 1)
