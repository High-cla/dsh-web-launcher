// test-dsh-plugin-patches.mts — 合并后的插件补丁自检（2026-12-17 建）。
// 覆盖 dsh-live-compact 的 gate / spine-auto 两个子补丁，以及 dsh-ops 默认全跑、--only 定向、
// 子补丁失败不短路其它子补丁。所有写入只发生在临时副本；不碰真实 profile。
// 用法：node tools/test-dsh-plugin-patches.mts
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
function hookPath(name) {
  const inRepo = join(HERE, '..', 'hooks', name)
  return existsSync(inRepo) ? inRepo : join(HERE, name)
}
const LIVE = hookPath('patch-dsh-live-compact.mts')
const OPS = hookPath('patch-dsh-ops.mts')
const W = mkdtempSync(join(tmpdir(), 'dsh-plugin-patches-test-'))
process.on('exit', () => rmSync(W, { recursive: true, force: true }))
let pass = 0
let fail = 0
function check(name, cond, detail = '') {
  if (cond) { pass += 1; console.log('PASS  ' + name) } else { fail += 1; console.log('FAIL  ' + name + ' :: ' + (detail ?? '')) }
}
function run(hook, args, extraEnv = {}) {
  const env = { ...process.env, ...(extraEnv ?? {}) }
  for (const key of Object.keys(env)) if (env[key] === undefined) delete env[key]
  try {
    return { code: 0, out: execFileSync(process.execPath, [hook, ...args], { env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }) }
  } catch (error) {
    return { code: error.status ?? 1, out: String(error.stdout ?? '') + String(error.stderr ?? '') }
  }
}
function write(name, text) {
  const p = join(W, name)
  mkdirSync(dirname(p), { recursive: true })
  writeFileSync(p, text, 'utf8')
  return p
}
function backups(prefix) {
  const dir = join(W, 'live-backups')
  return existsSync(dir) ? readdirSync(dir).filter((n) => n.startsWith(prefix)).length : 0
}

// ---------------------------------------------------------------------------
// A. dsh-live-compact
// ---------------------------------------------------------------------------
const WANT_PRESETS = ['mcp-opt', 'preset-mcp-opt', 'ops-ptc', 'preset-ops-ptc']
const GATE_STUB = [
  "const STOCK = '@deepseek-ai/dsh-compaction-basic';",
  "const PRESET_IDS = new Set(['standard', 'mcp-opt']);",
  'export function rewritePresetConfig(preset) {',
  '  if (!PRESET_IDS.has(preset.id)) return preset;',
  '  const plugins = preset.plugins.map((group) => {',
  '    if (!Array.isArray(group.config)) return group;',
  "    return { ...group, config: group.config.map((node) => node.id === 'compaction-basic' && node.name === STOCK ? { ...node, name: 'dsh-live-compact', config: { auto: false, thresholdRatio: 0.85, headroomTokens: 65536, retainTokens: 8192, compactionRetries: 0 } } : node) };",
  '  });',
  '  return { ...preset, plugins };',
  '}',
  '',
].join('\n')
const CORDIS_BASE = [
  '- id: other-plugin',
  '  name: other-plugin',
  '  config:',
  '    untouched: true',
  '- id: dsh-ops',
  '  name: dsh-ops',
  '  config:',
  '    ops-ptc:',
  '      batchingGuidance: true',
  '      alwaysLoaded: ["glob"]',
  '',
].join('\n')
const liveEnv = (gate, cordis, extra = {}) => ({ DSH_LIVE_COMPACT_GATE: gate, DSH_CORDIS_PATCH: cordis, DSH_BACKUP_DIR: join(W, 'live-backups'), ...(extra ?? {}) })

// L1 gate --check NEED 且不改文件，只运行 gate
const gate1 = write('live-1/gate.mjs', GATE_STUB)
const env1 = liveEnv(gate1, join(W, 'live-1/no-cordis.yml'))
const l1 = run(LIVE, ['--only', 'gate', '--check'], env1)
check('L1 gate pristine --check NEED 1 + untouched + only gate', l1.code === 1 && l1.out.includes('NEED  [gate]') && l1.out.includes('preset-ops-ptc') && !l1.out.includes('[spine-auto]') && readFileSync(gate1, 'utf8') === GATE_STUB, l1.out.trim())

// L2 gate 应用：PRESET_IDS 四项补齐、自检通过（钩子内会动态 import 验证）、留备份
const l2 = run(LIVE, ['--only', 'gate'], env1)
const gateAfter = readFileSync(gate1, 'utf8')
check('L2 gate apply PATCH + all presets + self-check OK', l2.code === 0 && l2.out.includes('PATCH [gate]') && l2.out.includes('self-check OK') && WANT_PRESETS.every((id) => gateAfter.includes(id)) && l2.out.includes('gate=OK') && !l2.out.includes('[spine-auto]'), l2.out.trim())
check('L2b gate backup created once', backups('gate.js.pre-') === 1, String(backups('gate.js.pre-')))

// L3 gate 再跑 --check 幂等，字节不变、不新增备份
const l3 = run(LIVE, ['--only', 'gate', '--check'], env1)
check('L3 gate patched --check SKIP 0 + bytes unchanged + no new backup', l3.code === 0 && l3.out.includes('SKIP  [gate]') && readFileSync(gate1, 'utf8') === gateAfter && backups('gate.js.pre-') === 1, l3.out.trim())

// L4 spine-auto 缺项时追加整块，既有其它插件内容逐字保留在前
const gate2 = write('live-2/gate.mjs', GATE_STUB)
const cordis2 = write('live-2/cordis.patch.yml', CORDIS_BASE)
const env2 = liveEnv(gate2, cordis2)
const l4 = run(LIVE, ['--only', 'spine-auto'], env2)
const cordis2After = readFileSync(cordis2, 'utf8')
check('L4 spine-auto append block auto:false + takeoverPresets:true', l4.code === 0 && l4.out.includes('PATCH [spine-auto]') && l4.out.includes('append compaction-spine block') && cordis2After.startsWith(CORDIS_BASE) && cordis2After.includes('- id: compaction-spine\n  name: dsh-live-compact\n  config:\n    takeoverPresets: true\n    auto: false') && !l4.out.includes('[gate]'), l4.out.trim())
const l5 = run(LIVE, ['--only', 'spine-auto', '--check'], env2)
check('L5 spine-auto rerun --check SKIP 0 + idempotent bytes + backup', l5.code === 0 && l5.out.includes('SKIP  [spine-auto]') && readFileSync(cordis2, 'utf8') === cordis2After && backups('cordis.patch.yml.web.pre-spine-auto-') === 1, l5.out.trim())

// L6 已有块但 auto:true、takeoverPresets:false（整份 config 被 id patch 替换后的典型坏形态）→ 修回两值
const BAD_SPINE = '- id: compaction-spine\n  name: dsh-live-compact\n  config:\n    takeoverPresets: false\n    auto: true\n'
const cordis3 = write('live-3/cordis.patch.yml', BAD_SPINE)
const env3 = liveEnv(gate2, cordis3)
const l6 = run(LIVE, ['--only', 'spine-auto'], env3)
const cordis3After = readFileSync(cordis3, 'utf8')
check('L6 spine-auto repairs takeoverPresets:false + auto:true', l6.code === 0 && l6.out.includes('PATCH [spine-auto]') && l6.out.includes('takeoverPresets: true') && l6.out.includes('auto true -> false') && cordis3After.includes('takeoverPresets: true\n    auto: false') && !cordis3After.includes('takeoverPresets: false') && !cordis3After.includes('auto: true'), l6.out.trim())

// L7 DSH_SPINE_AUTO=on 保留上游行为，不改文件
const cordis4 = write('live-4/cordis.patch.yml', CORDIS_BASE)
const env4 = liveEnv(gate2, cordis4, { DSH_SPINE_AUTO: 'on' })
const l7 = run(LIVE, ['--only', 'spine-auto'], env4)
check('L7 spine-auto opt-out SKIP 0 + untouched', l7.code === 0 && l7.out.includes('DSH_SPINE_AUTO=on') && readFileSync(cordis4, 'utf8') === CORDIS_BASE, l7.out.trim())

// L8 默认不带 --only：两个子补丁都跑；一项失败不短路另一项（gate 缺目标，spine-auto 仍修复）
const cordis5 = write('live-5/cordis.patch.yml', CORDIS_BASE)
const env5 = liveEnv(join(W, 'live-5/missing-gate.mjs'), cordis5)
const l8 = run(LIVE, [], env5)
check('L8 default runs both; gate FAIL does not skip spine-auto', l8.code === 1 && l8.out.includes('FAIL  [dsh-live-compact/gate]') && l8.out.includes('PATCH [spine-auto]') && l8.out.includes('gate=FAIL spine-auto=OK') && readFileSync(cordis5, 'utf8').includes('- id: compaction-spine'), l8.out.trim())

// L9 默认全跑 pristine：两个子补丁均成功，退出 0
const gate6 = write('live-6/gate.mjs', GATE_STUB)
const cordis6 = write('live-6/cordis.patch.yml', CORDIS_BASE)
const l9 = run(LIVE, [], liveEnv(gate6, cordis6))
check('L9 default both patched exit 0', l9.code === 0 && l9.out.includes('PATCH [gate]') && l9.out.includes('PATCH [spine-auto]') && l9.out.includes('gate=OK spine-auto=OK'), l9.out.trim())

// L10 非法 --only 明确报错且不动任何文件
const gate7 = write('live-7/gate.mjs', GATE_STUB)
const l10 = run(LIVE, ['--only', 'nope'], liveEnv(gate7, join(W, 'live-7/no.yml')))
check('L10 unknown --only rejected before any write', l10.code === 1 && l10.out.includes('unknown --only nope') && readFileSync(gate7, 'utf8') === GATE_STUB, l10.out.trim())

// ---------------------------------------------------------------------------
// B. dsh-ops 插件入口
// ---------------------------------------------------------------------------
const ORIG_DOC = { version: 2, tools: [{ id: 'keep-me', name: 'Keep Me', kind: 'host', target: 'keep_me' }] }
const idx1 = write('ops-1/ops-tools.user.json', JSON.stringify(ORIG_DOC, null, 2) + '\n')
const missing = join(W, 'ops-1/missing')
const envOps = {
  DSH_HOME: join(W, 'ops-1/home'),
  DSH_PROFILE_DIR: missing,
  DSH_BACKUP_DIR: join(W, 'ops-1/backups'),
  DSH_CORDIS_PATCH: join(missing, 'cordis.patch.yml'),
  DSH_PTC_PRESET: join(missing, 'ops-ptc.patch.yml'),
  DSH_OPS_SURFACE_LOCK: join(missing, 'surface-lock.js'),
  DSH_OPS_PUBLICATION: join(missing, 'publication-ptc.js'),
  DSH_OPS_USER_INDEX: idx1,
  DSH_OPS_LIB: join(missing, 'lib'),
}
const o1 = run(OPS, [], envOps)
const docAfter = JSON.parse(readFileSync(idx1, 'utf8'))
check('O1 default visits all seven subpatches despite first FAIL (no short-circuit)', o1.code === 1 && /always-loaded=FAIL/.test(o1.out) && /ptc-preset=OK/.test(o1.out) && /resident=OK/.test(o1.out) && /catalog-always-loaded=OK/.test(o1.out) && /user-index-cbm=OK/.test(o1.out) && /compaction-command=OK/.test(o1.out) && /ops-ptc-tool-web=OK/.test(o1.out), o1.out.trim())
check('O1b later subpatch still applied: keep-me kept + 16 cbm appended, version 2', docAfter.version === 2 && docAfter.tools.length === 17 && docAfter.tools[0].id === 'keep-me' && docAfter.tools.filter((t) => t.id.startsWith('cbm-')).length === 16 && o1.out.includes('PATCH [ops-user-index-cbm]'), JSON.stringify({ tools: docAfter.tools.length, out: o1.out.trim().slice(-300) }))

// O2 默认入口幂等：第 2 次只有首项 FAIL，user-index 已齐全 SKIP，不再改文件/新增备份
const idxBytes = readFileSync(idx1, 'utf8')
const bkDir = envOps.DSH_BACKUP_DIR
const bkCount = () => existsSync(bkDir) ? readdirSync(bkDir).filter((n) => n.startsWith('ops-tools.user.json.pre-ops-user-index-cbm-')).length : 0
const beforeBk = bkCount()
const o2 = run(OPS, [], envOps)
check('O2 idempotent later subpatch SKIP, bytes and backup count unchanged', o2.code === 1 && o2.out.includes('version 2 and all 16') && /user-index-cbm=OK/.test(o2.out) && /ops-ptc-tool-web=OK/.test(o2.out) && readFileSync(idx1, 'utf8') === idxBytes && bkCount() === beforeBk && beforeBk === 1, o2.out.trim() + ' bk=' + beforeBk)

// O3 --only 定向：只跑最后一项且已是目标 → 0；输出不含其它子补丁摘要
const o3 = run(OPS, ['--only=user-index-cbm', '--check'], envOps)
check('O3 --only=user-index-cbm check only that subpatch', o3.code === 0 && o3.out.includes('dsh-ops: user-index-cbm=OK (check)') && !o3.out.includes('ops-al') && !o3.out.includes('ops-resident'), o3.out.trim())

// O4 非法 --only 在运行任何子补丁前拒绝，不创建备份/不改文件
const idx2 = write('ops-4/ops-tools.user.json', JSON.stringify(ORIG_DOC, null, 2) + '\n')
const o4 = run(OPS, ['--only', 'nope'], { ...envOps, DSH_OPS_USER_INDEX: idx2, DSH_BACKUP_DIR: join(W, 'ops-4/backups') })
check('O4 unknown --only rejected without side effects', o4.code === 1 && o4.out.includes('unknown --only nope') && readFileSync(idx2, 'utf8') === JSON.stringify(ORIG_DOC, null, 2) + '\n' && !existsSync(join(W, 'ops-4/backups')), o4.out.trim())

console.log('---- ' + pass + ' pass / ' + fail + ' fail')
process.exit(fail === 0 ? 0 : 1)
