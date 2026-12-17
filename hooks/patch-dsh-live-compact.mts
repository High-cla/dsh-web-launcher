#!/usr/bin/env node
// patch-dsh-live-compact.mts — dsh-live-compact 的唯一插件补丁（2026-12-17 合并）
//
// 原补丁：patch-live-compact-gate.mts（代码）+ patch-live-compact-auto-off.mts（配置）。
// 一个插件只保留一个补丁入口，但两项修复仍各自判定、各自备份、各自回读自检；一项失败不会
// 跳过另一项。启动器只告警不阻塞，正常应用返回 0，存在 NEED/FAIL 返回 1。
//
// ① gate：让 PRESET_IDS 认识 mcp-opt / preset-mcp-opt / ops-ptc / preset-ops-ptc。
//    否则这些 preset 内嵌的原生 compaction-basic 不会被 dsh-live-compact 接管。
//    pnpm 硬链接到 store，必须写临时文件再 rename；不能原地写。
// ② spine-auto：profile 的 compaction-spine 设 auto:false + takeoverPresets:true。
//    bili 拒绝 purpose=compaction；关掉自动大压缩，保留预设接管与轮后本地小切。
//    id-targeted patch 整份替换 config，所以 takeoverPresets:true 必须显式重述。
//
// 用法：node patch-dsh-live-compact.mts [--check] [--profile <name>]
//   --check                  只报告；gate 需要补丁或 spine-auto 未关闭均返回 1
//   --only <gate|spine-auto> 只运行一个子补丁（测试/排障用；默认两个都跑）
//   DSH_SPINE_AUTO=on        跳过 spine-auto（保留上游自动大压缩）
//   DSH_PROFILE / DSH_HOME / DSH_BACKUP_DIR / DSH_CORDIS_PATCH / DSH_LIVE_COMPACT_GATE
//   默认 profile=web、DSH_HOME=%USERPROFILE%/.dsh；DSH_LIVE_COMPACT_GATE 为测试覆盖入口。
import { copyFileSync, existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

const argv = process.argv.slice(2)
const CHECK = argv.includes('--check')
function argValue(flag) {
  const at = argv.indexOf(flag)
  if (at >= 0) return argv[at + 1]
  const prefix = flag + '='
  const hit = argv.find((arg) => arg.startsWith(prefix))
  return hit === undefined ? undefined : hit.slice(prefix.length)
}
const only = argValue('--only')
if (only !== undefined && only !== 'gate' && only !== 'spine-auto') {
  console.error('FAIL  unknown --only ' + only + ' (expected gate or spine-auto)')
  process.exit(1)
}
const HOME = process.env.USERPROFILE || process.env.HOME || ''
const DSH_HOME = process.env.DSH_HOME || join(HOME, '.dsh')
const PROFILE = argValue('--profile') || process.env.DSH_PROFILE || 'web'
const PROFILE_DIR = join(DSH_HOME, 'profiles', PROFILE)
const BACKUP_DIR = process.env.DSH_BACKUP_DIR || join(DSH_HOME, 'launcher-backups')
const GATE = process.env.DSH_LIVE_COMPACT_GATE || join(PROFILE_DIR, 'node_modules', 'dsh-live-compact', 'gate.js')
const CORDIS = process.env.DSH_CORDIS_PATCH || join(PROFILE_DIR, 'cordis.patch.yml')

function fail(message) {
  throw new Error(message)
}

function backupStamp() {
  return new Date().toISOString().replace(/[-:.]/g, '').replace(/Z$/, 'Z')
}

function split(text) {
  const eol = text.includes('\r\n') ? '\r\n' : '\n'
  const trailing = /\r?\n$/.test(text) || text === ''
  const body = text.replace(/\r?\n$/, '')
  return { eol, trailing, lines: body === '' ? [] : body.split(/\r?\n/) }
}

function indentOf(line) {
  return /^(\s*)/.exec(line)[1]
}

function findTopLevelBlock(lines, id) {
  const idRe = new RegExp('^-\\s*id:\\s*[\'"]?' + id + '[\'"]?\\s*$')
  let start = -1
  for (let i = 0; i < lines.length; i += 1) {
    if (idRe.test(lines[i].trim())) { start = i; break }
  }
  if (start < 0) return null
  let end = lines.length
  for (let i = start + 1; i < lines.length; i += 1) {
    if (/^-\s/.test(lines[i])) { end = i; break }
  }
  return { start, end }
}

// ---------- ① gate 代码补丁 ----------
// 2026-11-30: ops-ptc 的 compaction-basic 已设为 auto:false，若不接管就没人压缩。
const WANT_PRESETS = ['mcp-opt', 'preset-mcp-opt', 'ops-ptc', 'preset-ops-ptc']
const STOCK_ENGINE = '@deepseek-ai/dsh-compaction-basic'
const OUR_ENGINE = 'dsh-live-compact'

async function patchGate() {
  if (!existsSync(GATE)) fail('gate target missing: ' + GATE + ' (install dsh-live-compact into profile ' + PROFILE + ' first)')
  const source = readFileSync(GATE, 'utf8')
  const m = source.match(/const PRESET_IDS = new Set\(\[([^\]]*)\]\)/)
  if (!m) fail('PRESET_IDS literal not found in ' + GATE)
  const items = m[1].split(',').map((s) => s.trim()).filter(Boolean)
  const vals = items.map((s) => s.replace(/^['"]|['"]$/g, ''))
  const want = WANT_PRESETS.filter((id) => !vals.includes(id))
  if (want.length === 0) {
    console.log('SKIP  [gate] PRESET_IDS already has ' + WANT_PRESETS.join(' / '))
    return 0
  }
  if (CHECK) {
    console.error('NEED  [gate] PRESET_IDS lacks ' + want.join(' / ') + ' -> ' + GATE)
    return 1
  }

  const next = source.slice(0, m.index)
    + 'const PRESET_IDS = new Set([' + items.concat(want.map((id) => JSON.stringify(id))).join(', ') + '])'
    + source.slice(m.index + m[0].length)
  mkdirSync(BACKUP_DIR, { recursive: true })
  const backup = join(BACKUP_DIR, 'gate.js.pre-' + backupStamp())
  copyFileSync(GATE, backup)
  const tmp = GATE + '.patch-tmp-' + process.pid
  try {
    writeFileSync(tmp, next, 'utf8')
    renameSync(tmp, GATE)
  } catch (error) {
    try { if (existsSync(tmp)) renameSync(tmp, GATE + '.failed-' + process.pid) } catch {}
    throw new Error('write failed (backup ' + backup + '): ' + (error instanceof Error ? error.message : String(error)))
  }
  const nlink = statSync(GATE).nlink

  let ok = false
  let engine
  try {
    const gate = await import(pathToFileURL(GATE).href + '?t=' + Date.now() + '-' + process.pid)
    const preset = { id: 'mcp-opt', plugins: [{ id: 'compaction', name: 'cordis:group', config: [
      { id: 'compaction-basic', name: STOCK_ENGINE, config: { auto: true, thresholdRatio: 0.85 } },
      { id: 'command-compact', name: '@deepseek-ai/dsh-command-compact' },
    ] }] }
    const rewritten = gate.rewritePresetConfig(preset)
    engine = rewritten.plugins[0].config[0]
    ok = engine.name === OUR_ENGINE
      && engine.config.thresholdRatio === 0.85
      && engine.config.headroomTokens === 65536
      && engine.config.retainTokens === 8192
      && engine.config.compactionRetries === 0
      && rewritten.plugins[0].config[1].name === '@deepseek-ai/dsh-command-compact'
      && gate.rewritePresetConfig({ id: 'not-a-preset', plugins: preset.plugins }).plugins[0].config[0].name === STOCK_ENGINE
  } catch (error) {
    copyFileSync(backup, GATE)
    throw new Error('self-check threw, restored ' + backup + ': ' + (error instanceof Error ? error.message : String(error)))
  }
  if (!ok) {
    copyFileSync(backup, GATE)
    fail('self-check failed, restored ' + backup + ': ' + JSON.stringify(engine))
  }
  if (nlink > 1) console.warn('WARN  [gate] nlink=' + nlink + ' (hardlink not broken, verify store copy)')
  console.log('PATCH [gate] ' + GATE)
  console.log('      PRESET_IDS += ' + want.join(', '))
  console.log('      backup ' + backup)
  console.log('      self-check OK: mcp-opt nested engine -> dsh-live-compact (thresholdRatio 0.85 kept)')
  return 0
}

// ---------- ② spine-auto 配置补丁 ----------
const SPINE_ID = 'compaction-spine'
const PLUGIN_NAME = 'dsh-live-compact'
const KEEP_AUTO = ['on', '1', 'true', 'yes'].includes((process.env.DSH_SPINE_AUTO ?? '').trim().toLowerCase())

function inspectSpine(lines) {
  const block = findTopLevelBlock(lines, SPINE_ID)
  if (block === null) return { found: false, autoOk: false, takeoverOk: false }
  let autoIdx = -1
  let autoVal = ''
  let takeIdx = -1
  let takeVal = ''
  let configIdx = -1
  for (let i = block.start; i < block.end; i += 1) {
    const auto = /^(\s+)auto\s*:\s*(\S*)\s*$/.exec(lines[i])
    if (auto !== null) { autoIdx = i; autoVal = auto[2].toLowerCase() }
    const take = /^(\s+)takeoverPresets\s*:\s*(\S*)\s*$/.exec(lines[i])
    if (take !== null) { takeIdx = i; takeVal = take[2].toLowerCase() }
    if (/^(\s*)config\s*:\s*$/.test(lines[i])) configIdx = i
  }
  return {
    found: true, block, autoIdx, autoVal, takeIdx, takeVal, configIdx,
    autoOk: autoIdx >= 0 && autoVal === 'false',
    takeoverOk: takeIdx >= 0 && takeVal === 'true',
  }
}

const SPINE_HEADER = [
  '# ── spine 自动大压缩已关闭（patch-dsh-live-compact.mts，每次启动幂等重打）──────',
  '# bili 无条件拒绝 DSH 原生压缩（purpose=compaction），spine 交棒大压缩只会被拒并刷 warn。',
  '# auto:false 只关「自动大压缩」；轮后本地小切不受影响，ACP 压缩仍归 bili。',
  '# 想恢复：setx DSH_SPINE_AUTO on（钩子跳过），或删掉下面这一整项。',
]

function patchSpineAuto() {
  if (!existsSync(CORDIS)) fail('[spine-auto] profile patch not found: ' + CORDIS)
  const raw = readFileSync(CORDIS, 'utf8')
  const { eol, trailing, lines } = split(raw)
  const state = inspectSpine(lines)
  if (state.found && state.autoOk && state.takeoverOk) {
    console.log('SKIP  [spine-auto] auto:false already set, takeoverPresets:true kept -> ' + CORDIS)
    return 0
  }
  if (KEEP_AUTO) {
    console.log('SKIP  [spine-auto] DSH_SPINE_AUTO=on (upstream auto kept by user) -> ' + CORDIS)
    return 0
  }
  if (CHECK) {
    console.error('NEED  [spine-auto] spine auto not disabled -> ' + CORDIS)
    console.error('      found block: ' + state.found + (state.found ? ' auto=' + (state.autoIdx >= 0 ? state.autoVal : '<absent>') + ' takeoverPresets=' + (state.takeIdx >= 0 ? state.takeVal : '<absent>') : ''))
    return 1
  }

  const changes = []
  let next
  if (!state.found) {
    next = lines.concat(['', ...SPINE_HEADER, '- id: ' + SPINE_ID, '  name: ' + PLUGIN_NAME, '  config:', '    takeoverPresets: true', '    auto: false'])
    changes.push('append compaction-spine block (takeoverPresets: true, auto: false)')
  } else {
    next = lines.slice()
    const cfgIdx = state.configIdx
    if (cfgIdx < 0) fail('[spine-auto] compaction-spine block has no config: line -> ' + CORDIS)
    const cfgIndent = /^(\s*)config\s*:/.exec(next[cfgIdx])?.[1] ?? '  '
    const childIndent = cfgIndent + '  '
    if (!state.takeoverOk) {
      if (state.takeIdx >= 0) {
        next[state.takeIdx] = childIndent + 'takeoverPresets: true'
        changes.push('restore takeoverPresets: true (id-targeted patch replaces the whole config)')
      } else {
        next.splice(cfgIdx + 1, 0, childIndent + 'takeoverPresets: true')
        changes.push('add takeoverPresets: true')
      }
    }
    const again = inspectSpine(next)
    if (again.autoIdx >= 0) {
      if (again.autoVal !== 'false') {
        const ind = /^(\s*)auto\s*:/.exec(next[again.autoIdx])?.[1] ?? childIndent
        next[again.autoIdx] = ind + 'auto: false'
        changes.push('auto ' + again.autoVal + ' -> false')
      }
    } else {
      const blk = again.block
      let tail = blk.end - 1
      while (tail > blk.start && next[tail].trim() === '') tail -= 1
      next.splice(tail + 1, 0, childIndent + 'auto: false')
      changes.push('add auto: false')
    }
  }

  const after = inspectSpine(next)
  if (!(after.found && after.autoOk && after.takeoverOk)) fail('[spine-auto] composed block still invalid, refusing to write')
  mkdirSync(BACKUP_DIR, { recursive: true })
  const backup = join(BACKUP_DIR, 'cordis.patch.yml.' + PROFILE + '.pre-spine-auto-' + backupStamp())
  copyFileSync(CORDIS, backup)
  const tmp = CORDIS + '.patch-spine-tmp-' + process.pid
  try {
    writeFileSync(tmp, next.join(eol) + (trailing ? eol : ''), 'utf8')
    renameSync(tmp, CORDIS)
  } catch (error) {
    copyFileSync(backup, CORDIS)
    throw new Error('[spine-auto] write failed, restored ' + backup + ': ' + (error instanceof Error ? error.message : String(error)))
  }
  const verify = inspectSpine(split(readFileSync(CORDIS, 'utf8')).lines)
  if (!(verify.found && verify.autoOk && verify.takeoverOk)) {
    copyFileSync(backup, CORDIS)
    fail('[spine-auto] post-write self-check failed, restored from ' + backup)
  }
  console.log('PATCH [spine-auto] ' + CORDIS)
  for (const c of changes) console.log('      + ' + c)
  console.log('      backup ' + backup)
  console.log('      self-check OK: compaction-spine has auto:false + takeoverPresets:true')
  return 0
}

// ---------- 插件入口：两个子补丁逐一执行，汇总退出码 ----------
const results = []
for (const step of [{ id: 'gate', run: patchGate }, { id: 'spine-auto', run: patchSpineAuto }]) {
  if (only !== undefined && only !== step.id) continue
  try {
    const code = await step.run()
    results.push({ id: step.id, state: code === 0 ? 'OK' : 'NEED' })
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    console.error('FAIL  [dsh-live-compact/' + step.id + '] ' + message)
    results.push({ id: step.id, state: 'FAIL' })
  }
}
console.log('dsh-live-compact: ' + results.map((r) => r.id + '=' + r.state).join(' ') + (CHECK ? ' (check)' : ''))
process.exit(results.some((r) => r.state === 'FAIL' || r.state === 'NEED') ? 1 : 0)
