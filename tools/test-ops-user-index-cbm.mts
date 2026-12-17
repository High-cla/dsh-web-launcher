// test-ops-user-index-cbm.mts — patch-dsh-ops.mts --only=user-index-cbm 的自检矩阵（2026-12-17 合并）。
// 在临时 ops-tools.user.json 夹具上跑真实钩子进程，断言退出码 + JSON 结构 + 同 id 不覆盖 + 备份；不碰真实 ~/.dsh。
// 用法：node tools/test-ops-user-index-cbm.mts
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const HOOK_IN_REPO = join(HERE, '..', 'hooks', 'patch-dsh-ops.mts')
const HOOK = existsSync(HOOK_IN_REPO) ? HOOK_IN_REPO : join(HERE, 'patch-dsh-ops.mts')
const W = mkdtempSync(join(tmpdir(), 'ops-user-index-cbm-test-'))
process.on('exit', () => rmSync(W, { recursive: true, force: true }))
const BACKUPS = join(W, 'backups')

const ENTRIES = [
  ['cbm-index-repository', 'index_repository'], ['cbm-search-graph', 'search_graph'], ['cbm-query-graph', 'query_graph'], ['cbm-trace-path', 'trace_path'],
  ['cbm-get-code-snippet', 'get_code_snippet'], ['cbm-get-file-outline', 'get_file_outline'], ['cbm-get-graph-schema', 'get_graph_schema'], ['cbm-compare-graphs', 'compare_graphs'],
  ['cbm-get-architecture', 'get_architecture'], ['cbm-search-code', 'search_code'], ['cbm-list-projects', 'list_projects'], ['cbm-index-status', 'index_status'],
  ['cbm-check-index-coverage', 'check_index_coverage'], ['cbm-detect-changes', 'detect_changes'], ['cbm-manage-adr', 'manage_adr'], ['cbm-ingest-traces', 'ingest_traces'],
]

let pass = 0
let fail = 0
function check(name, cond, detail) {
  if (cond) { pass += 1; console.log('PASS  ' + name) } else { fail += 1; console.log('FAIL  ' + name + ' :: ' + (detail ?? '')) }
}
function run(file, args) {
  const env = { ...process.env, DSH_OPS_USER_INDEX: file, DSH_BACKUP_DIR: BACKUPS }
  try {
    const out = execFileSync(process.execPath, [HOOK, '--only=user-index-cbm', ...(args ?? [])], { env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
    return { code: 0, out }
  } catch (error) {
    return { code: error.status ?? 1, out: String(error.stdout ?? '') + String(error.stderr ?? '') }
  }
}
function write(name, text) { const p = join(W, name); writeFileSync(p, text, 'utf8'); return p }
function json(name, obj) { return write(name, JSON.stringify(obj, null, 2) + '\n') }
function read(file) { return JSON.parse(readFileSync(file, 'utf8')) }
function backupCount() { return existsSync(BACKUPS) ? readdirSync(BACKUPS).filter(n => n.startsWith('ops-tools.user.json.pre-ops-user-index-cbm-')).length : 0 }
function deep(a, b) { return JSON.stringify(a) === JSON.stringify(b) }
const ORIG = [
  { id: 'absorb', name: 'Absorb', description: 'original entry', kind: 'host', target: 'absorb' },
  { id: 'keep-me', name: 'Keep', description: 'must stay', kind: 'host', target: 'keep_me' },
]

// U1 目标缺失 -> SKIP 0
const u1 = run(join(W, 'definitely-missing.json'), [])
check('U1 missing target SKIP 0', u1.code === 0 && u1.out.includes('SKIP'), u1.out.trim())

// U2/3 非法 JSON -> FAIL 1 且原文件字节不动
const badText = '{ not json'
const f2 = write('bad.json', badText)
const u2 = run(f2, [])
check('U2 invalid JSON FAIL 1 + untouched', u2.code === 1 && u2.out.includes('FAIL') && readFileSync(f2, 'utf8') === badText, u2.out.trim())
const badShape = JSON.stringify({ version: 2, tools: { nope: true } }) + '\n'
const f3 = write('bad-shape.json', badShape)
const u3 = run(f3, [])
check('U3 invalid shape FAIL 1 + untouched', u3.code === 1 && u3.out.includes('FAIL') && readFileSync(f3, 'utf8') === badShape, u3.out.trim())
const noVersion = JSON.stringify({ tools: [] })
const f3b = write('no-version.json', noVersion)
const u3b = run(f3b, [])
check('U3b missing version FAIL 1 + untouched', u3b.code === 1 && u3b.out.includes('FAIL') && readFileSync(f3b, 'utf8') === noVersion, u3b.out.trim())

// U4 缺项 --check -> NEED 1，文件不动
const doc = { version: 2, tools: structuredClone(ORIG) }
const baseText = JSON.stringify(doc, null, 2) + '\n'
const f4 = write('base.json', baseText)
const u4 = run(f4, ['--check'])
check('U4 missing entries --check NEED 1 + untouched', u4.code === 1 && u4.out.includes('NEED') && readFileSync(f4, 'utf8') === baseText, u4.out.trim())

// U5 apply -> 原条目与顺序保留，末尾按序追加 16 条，version=2，每条 kind=host、target 为 mcp__codebase_memory__*
const b0 = backupCount()
const u5 = run(f4, [])
const out5 = read(f4)
const added = out5.tools.slice(ORIG.length)
check('U5 apply PATCH + original entries retained in order', u5.code === 0 && u5.out.includes('PATCH') && out5.version === 2 && out5.tools.length === ORIG.length + 16 && deep(out5.tools.slice(0, ORIG.length), ORIG), u5.out.trim())
check('U5b appended 16 entries match ids/kind/target', added.length === 16 && added.every((e, i) => e.id === ENTRIES[i][0] && e.target === 'mcp__codebase_memory__' + ENTRIES[i][1] && e.kind === 'host' && typeof e.name === 'string' && e.name.length > 0 && typeof e.description === 'string' && e.description.length > 0), JSON.stringify(added.slice(0, 2)))
check('U5c backup created + temp file cleaned + trailing newline', backupCount() === b0 + 1 && readdirSync(W).every(n => !n.includes('.tmp-ops-user-index-cbm-')) && readFileSync(f4, 'utf8').endsWith('}\n'), 'backups=' + backupCount() + ' files=' + readdirSync(W).join(','))

// U6 幂等：再 apply -> SKIP 0，字节不变；--check -> SKIP 0
const after5 = readFileSync(f4, 'utf8')
const u6 = run(f4, [])
check('U6 re-run SKIP + bytes unchanged', u6.code === 0 && u6.out.includes('SKIP') && readFileSync(f4, 'utf8') === after5, u6.out.trim())
const u6c = run(f4, ['--check'])
check('U6b re-run --check SKIP 0', u6c.code === 0 && u6c.out.includes('SKIP'), u6c.out.trim())

// U7 同 id 已由用户定制 -> 不覆盖、不重复追加，只补其余 15 条
const customCbm = { id: 'cbm-search-graph', name: 'My Search', description: 'mine', kind: 'host', target: 'custom_target' }
const customDoc = { version: 2, tools: [...structuredClone(ORIG), structuredClone(customCbm)] }
const f7 = json('custom.json', customDoc)
const u7 = run(f7, [])
const out7 = read(f7)
const kept = out7.tools.find(e => e.id === 'cbm-search-graph')
const ids7 = out7.tools.map(e => e.id)
check('U7 same-id custom entry preserved verbatim + only 15 added', u7.code === 0 && out7.tools.length === customDoc.tools.length + 15 && deep(kept, customCbm) && ids7.filter(id => id === 'cbm-search-graph').length === 1 && ENTRIES.every(([id]) => ids7.includes(id)), u7.out.trim())

// U8 v1 文档也接受，写回 version=2
const v1text = JSON.stringify({ version: 1, tools: structuredClone(ORIG) }, null, 2) + '\n'
const f8 = write('v1.json', v1text)
const u8 = run(f8, [])
const out8 = read(f8)
check('U8 v1 upgraded to v2 + 16 entries appended', u8.code === 0 && out8.version === 2 && out8.tools.length === ORIG.length + 16 && deep(out8.tools.slice(0, ORIG.length), ORIG), u8.out.trim())
// U9 工具表已完整但版本仍旧：版本检查必须独立于 schema 完整性；只升级版本、保留顺序
const fullV1 = { version: 1, tools: [...structuredClone(ORIG), ...out8.tools.slice(ORIG.length)] }
const f9 = write('full-v1.json', JSON.stringify(fullV1, null, 2) + '\n')
const u9c = run(f9, ['--check'])
check('U9a full tools + version 1: --check NEED, untouched', u9c.code === 1 && read(f9).version === 1 && /version/i.test(u9c.out), u9c.out.trim())
const u9 = run(f9, [])
const out9 = read(f9)
check('U9b full tools + version 1: PATCH upgrades schema only, preserves tools', u9.code === 0 && out9.version === 2 && deep(out9.tools, fullV1.tools), u9.out.trim())

console.log('---- ' + pass + ' pass / ' + fail + ' fail')
process.exit(fail === 0 ? 0 : 1)
