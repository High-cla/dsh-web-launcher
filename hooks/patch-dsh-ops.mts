#!/usr/bin/env node
// 原先由五个独立启动期钩子修改同一个插件的五处面；现在只有一个入口，按七项独立子补丁
// 判定、备份、写入与回读。一个子补丁失败不会阻止其余子补丁尝试；存在 NEED/FAIL 时退出 1。
// 合并的是启动生命周期与插件归属，不是把这些修复揉成一次不可分割的写入。
//
//   1) always-loaded       profile/cordis.patch.yml: dsh-ops.ops-ptc.alwaysLoaded 七个常用 PTC API
//   2) ptc-preset          dsh-ops/presets/ops-ptc.patch.yml: bash 组、压缩交棒、Ralph/workflow-ptc
//   3) resident            dsh-ops/lib/ptc/surface-lock.js: fastctx 5 + bili 活跃 7 + LSP 只读 5 + 原生 web 2，剪掉 3 个停用名
//   4) catalog-always-loaded dsh-ops/lib/publication/ptc.js: catalog 模式也兑现 alwaysLoaded
//   5) user-index-cbm      ops-tools.user.json: 保住 16 个 codebase-memory 目录项
//   6) compaction-command  dsh-ops/lib/presets/ops-ptc/register.js: 恢复宿主 compaction 组注册与官方手动 /compact
//   7) ops-ptc-tool-web   dsh-ops/lib/presets/ops-ptc/register.js: 把原生 tool-web 行留在 ops-ptc，恢复 web_search/web_fetch 路由
//
// 用法：node patch-dsh-ops.mts [--check] [--profile <name>] [--only <subpatch>]
//   --check      只报告：任一子补丁需要修改则退出 1（子补丁的 FAIL 也退出 1）
//   --only <id>  只运行一个子补丁；id 见上方七个名字（测试/排障用）
//   环境：DSH_PROFILE / DSH_PROFILE_DIR / DSH_HOME / DSH_BACKUP_DIR 及原先各子补丁的
//         目标覆盖与逃生开关（见各段注释）；DSH_PROFILE 默认 web。
import { copyFileSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { PatchError, argValue as readArg, backupStamp, errorText, findTopLevelBlock as findBlock, indentOf, splitText as split, withFileLock } from './lib-atomic.mts'

import { isMainModule } from './lib-atomic.mts'

export async function run(__argv = process.argv.slice(2)) {
const ARGV = __argv
const CHECK = ARGV.includes('--check')
function argValue(flag) { return readArg(ARGV, flag) }
const ONLY = argValue('--only')
const HOME = process.env.USERPROFILE || process.env.HOME || ''
const DSH_HOME = process.env.DSH_HOME || join(HOME, '.dsh')
const PROFILE = argValue('--profile') || process.env.DSH_PROFILE || 'web'
const PROFILE_DIR = process.env.DSH_PROFILE_DIR || join(DSH_HOME, 'profiles', PROFILE)
const BACKUP_DIR = process.env.DSH_BACKUP_DIR || join(DSH_HOME, 'launcher-backups')

function fail(label, message) { throw new PatchError(label, message) }
function makeBackupDir() { mkdirSync(BACKUP_DIR, { recursive: true }) }

// ============================================================================
// 1) always-loaded — profile/cordis.patch.yml 的 dsh-ops.ops-ptc.alwaysLoaded
// 背景：PTC API 按需加载，首轮使用前要 ops_load_sdk，白烧一次模型往返。
// 做法：只维护 alwaysLoaded 一处为规范单行内联；不写 allowedTools，沿用上游可加载池。
// 格式容忍：引号键、不同缩进、重复键、块状/跨行 [ ... ]/孤儿块都收敛为规范形态。
// 上游漂移：从已装 dsh-ops 的 registry/alias 迁移并剔除不可加载名。
// 逃生：DSH_OPS_ALWAYS_LOADED=off；DSH_OPS_ALWAYS_LOADED=a,b 覆盖；DSH_OPS_KEEP=1 保留未知；
//       DSH_CORDIS_PATCH / DSH_OPS_LIB 覆盖测试目标。
// ============================================================================
const AL_LABEL = 'ops-al'
const AL_MODE = 'ops-ptc'
const AL_ENTRY = 'dsh-ops'
const AL_DEFAULT = ['glob', 'grep', 'read_files', 'stat', 'edit_file', 'write_file', 'diff']

function sameNames(a, b) {
  if (a === null || a.length !== b.length) return false
  return a.every((name, i) => name === b[i])
}
function collectAlwaysNames(src, anchorIdx, childIndent, end) {
  const inline = /^[^:]+:\s*(.*)$/.exec(src[anchorIdx])[1].trim()
  if (inline !== '') {
    const body = inline.replace(/^\[/, '').replace(/\]$/, '')
    return body === '' ? [] : body.split(',').map((s) => s.trim().replace(/^["']|["']$/g, '')).filter(Boolean)
  }
  const names = []
  let i = anchorIdx + 1
  while (i < end) {
    const line = src[i]
    if (line.trim() === '') { i += 1; continue }
    if (indentOf(line).length <= childIndent.length) break
    const m = /^\s*-\s*(.*)$/.exec(line)
    if (m === null) break
    names.push(m[1].trim().replace(/^["']|["']$/g, ''))
    i += 1
  }
  return names
}
function inspectAlways(lines) {
  const block = findBlock(lines, AL_ENTRY)
  if (block === null) return { entry: false }
  let modeIdx = -1
  const modeRe = new RegExp('^\\s*' + AL_MODE + '\\s*:')
  for (let i = block.start; i < block.end; i += 1) {
    if (modeRe.test(lines[i])) { modeIdx = i; break }
  }
  if (modeIdx < 0) return { entry: true, mode: false }
  const modeIndent = indentOf(lines[modeIdx])
  const modeTail = lines[modeIdx].slice(lines[modeIdx].indexOf(':') + 1).trim()
  let modeEnd = block.end
  for (let i = modeIdx + 1; i < block.end; i += 1) {
    if (lines[i].trim() === '') continue
    if (indentOf(lines[i]).length <= modeIndent.length) { modeEnd = i; break }
  }
  let childIndent = modeIndent + '  '
  for (let i = modeIdx + 1; i < modeEnd; i += 1) {
    if (lines[i].trim() === '') continue
    childIndent = indentOf(lines[i])
    break
  }
  const anchorRe = /^(\s*)['"]?alwaysLoaded['"]?\s*:/
  const anchors = []
  for (let i = modeIdx + 1; i < modeEnd; i += 1) {
    const m = anchorRe.exec(lines[i])
    if (m !== null && m[1].length > modeIndent.length) anchors.push(i)
  }
  const anchorIdx = anchors.length === 0 ? -1 : anchors[0]
  if (anchorIdx >= 0) childIndent = indentOf(lines[anchorIdx])
  const names = anchorIdx < 0 ? null : collectAlwaysNames(lines, anchorIdx, childIndent, modeEnd)
  let bodyLines = 0
  if (anchorIdx >= 0) {
    for (let i = anchorIdx + 1; i < modeEnd; i += 1) {
      const line = lines[i]
      if (line.trim() === '') continue
      if (indentOf(line).length <= childIndent.length) break
      bodyLines += 1
    }
  }
  return { entry: true, mode: true, modeIdx, modeTail, modeEnd, childIndent, anchorIdx, anchors, names, bodyLines }
}

async function patchAlwaysLoaded() {
  const file = process.env.DSH_CORDIS_PATCH || join(PROFILE_DIR, 'cordis.patch.yml')
  if (!existsSync(file)) return patchAlwaysLoadedUnlocked()
  return withFileLock(file, () => patchAlwaysLoadedUnlocked())
}

async function patchAlwaysLoadedUnlocked() {
  const overrideRaw = (process.env.DSH_OPS_ALWAYS_LOADED ?? '').trim()
  if (['off', '0', 'false', 'no'].includes(overrideRaw.toLowerCase())) {
    console.log('SKIP  [ops-al] DSH_OPS_ALWAYS_LOADED=off (清单由用户自己维护)')
    return 0
  }
  const keepUnknown = ['1', 'on', 'true', 'yes'].includes((process.env.DSH_OPS_KEEP ?? '').trim().toLowerCase())
  const wanted = overrideRaw === ''
    ? AL_DEFAULT.slice()
    : overrideRaw.split(',').map((s) => s.trim().replace(/^["']|["']$/g, '')).filter(Boolean)
  if (wanted.length === 0) fail(AL_LABEL, 'DSH_OPS_ALWAYS_LOADED 解析为空清单，拒绝写入')
  const file = process.env.DSH_CORDIS_PATCH || join(PROFILE_DIR, 'cordis.patch.yml')
  if (!existsSync(file)) fail(AL_LABEL, 'profile patch not found: ' + file)

  const libDir = process.env.DSH_OPS_LIB || join(dirname(file), 'node_modules', 'dsh-ops', 'lib')
  const registryPath = join(libDir, 'capabilities', 'registry.js')
  let target = wanted.slice()
  if (!existsSync(registryPath)) {
    console.log('      [ops-al] dsh-ops 注册表不在（' + registryPath + '），跳过漂移自愈')
  } else {
    const registry = await import(pathToFileURL(registryPath).href)
    const loadable = [...registry.FILE_TOOLS, ...registry.PTC_TOOLS].filter((t) => !registry.PTC_RESIDENT_TOOLS.includes(t))
    let migrated = wanted
    const aliasPath = join(libDir, 'compat', 'alias.js')
    if (existsSync(aliasPath)) {
      try {
        const alias = await import(pathToFileURL(aliasPath).href)
        if (typeof alias.migrateRawNames === 'function') migrated = alias.migrateRawNames(wanted)
      } catch (error) {
        console.log('      [ops-al] migrateRawNames 不可用，按原名继续: ' + errorText(error))
      }
    }
    const kept = []
    for (const name of migrated) {
      if (loadable.includes(name)) kept.push(name)
      else {
        const suffix = keepUnknown
          ? ' 已不在 PTC_LOADABLE_TOOLS，但 DSH_OPS_KEEP=1 保留'
          : ' 已不在 PTC_LOADABLE_TOOLS（上游改名或转为 resident）'
        console.log('DROP  [ops-al] ' + name + suffix)
        if (keepUnknown) kept.push(name)
      }
    }
    target = kept
  }
  if (target.length === 0) fail(AL_LABEL, '对齐后清单为空，拒绝写入（上游可能改名了，先人工确认）')
  if (target.length !== wanted.length) console.log('      [ops-al] 目标清单 ' + wanted.length + ' 项 -> 对齐后 ' + target.length + ' 项: ' + target.join(', '))

  // 懒加载：SKIP/--check 路径不做 CommonJS yaml 的冷导入，只有准备写盘或写后回读才需要解析器。
  let yamlLib = null
  let yamlReady = false
  const yamlError = (text) => {
    if (!yamlReady) {
      yamlReady = true
      try { yamlLib = createRequire(join(PROFILE_DIR, 'package.json'))('yaml') } catch { yamlLib = null }
      if (yamlLib === null) console.error('      WARN [ops-al] 找不到 dsh 自带的 yaml，跳过语法校验')
    }
    if (yamlLib === null) return null
    try { yamlLib.parse(text); return null } catch (error) { return String(error.message).split('\n')[0] }
  }

  const raw = readFileSync(file, 'utf8')
  const { eol, trailing, lines } = split(raw)
  const state = inspectAlways(lines)
  if (!state.entry) {
    console.log('SKIP  [ops-al] ' + AL_ENTRY + ' 条目不存在（此 profile 没装 dsh-ops）-> ' + file)
    return 0
  }
  if (!state.mode) {
    console.log('SKIP  [ops-al] ' + AL_ENTRY + ' 没有 ' + AL_MODE + ' 段（该 preset 未启用）-> ' + file)
    return 0
  }
  if (state.modeTail !== '') fail(AL_LABEL, AL_MODE + ' 段不是映射块，拒绝改写: ' + file)
  const dupCount = state.anchors.length
  const bodyLines = state.bodyLines
  if (sameNames(state.names, target) && dupCount <= 1 && bodyLines === 0) {
    console.log('SKIP  [ops-al] alwaysLoaded 已是目标值（' + target.length + ' 项）-> ' + file)
    return 0
  }
  if (CHECK) {
    console.error('NEED  [ops-al] alwaysLoaded 需收敛到 ' + target.length + ' 项 -> ' + file)
    console.error('      current: ' + (state.names === null ? '<absent>' : JSON.stringify(state.names)))
    console.error('      target : ' + JSON.stringify(target))
    if (dupCount > 1) console.error('      duplicate: ' + dupCount + ' 个 alwaysLoaded 键（line ' + state.anchors.map((i) => i + 1).join(', ') + '）')
    if (bodyLines > 0) console.error('      body: 键后有 ' + bodyLines + ' 行块体/续行，将合并为单行内联')
    return 1
  }

  const next = lines.slice()
  const newLine = state.childIndent + 'alwaysLoaded: [' + target.map((n) => '"' + n + '"').join(', ') + ']'
  const changes = []
  for (let k = dupCount - 1; k >= 1; k -= 1) {
    const idx = state.anchors[k]
    const ownIndent = indentOf(next[idx])
    let stop = idx + 1
    while (stop < state.modeEnd) {
      const line = next[stop]
      if (line.trim() === '') break
      if (indentOf(line).length <= ownIndent.length) break
      stop += 1
    }
    next.splice(idx, stop - idx)
    changes.push('删除重复 alwaysLoaded（原 line ' + (idx + 1) + '）')
  }
  if (state.anchorIdx >= 0) {
    let end = state.anchorIdx + 1
    while (end < state.modeEnd) {
      const line = next[end]
      if (line.trim() === '') break
      if (indentOf(line).length <= state.childIndent.length) break
      end += 1
    }
    next.splice(state.anchorIdx, end - state.anchorIdx, newLine)
    changes.push('alwaysLoaded ' + JSON.stringify(state.names ?? []) + ' -> ' + target.length + ' 项')
  } else {
    let insertAt = state.modeEnd
    for (let i = state.modeIdx + 1; i < state.modeEnd; i += 1) {
      if (new RegExp('^' + state.childIndent + 'batchingGuidance\\s*:').test(next[i])) { insertAt = i + 1; break }
    }
    next.splice(insertAt, 0, newLine)
    changes.push('add alwaysLoaded (' + target.length + ' 项) 到 ' + AL_MODE + ' 段')
  }
  const after = inspectAlways(next)
  if (!(after.entry && after.mode && after.anchors.length === 1 && sameNames(after.names, target))) {
    fail(AL_LABEL, '改写后的内存结果未通过自检，拒绝写盘（anchor=' + state.anchorIdx + ' childIndent=' + JSON.stringify(state.childIndent) + '）')
  }
  const nextText = next.join(eol) + (trailing ? eol : '')
  const preParse = yamlError(nextText)
  if (preParse !== null) fail(AL_LABEL, '改写结果是非法 YAML，拒绝写盘（原文件未动）: ' + preParse)
  makeBackupDir()
  const backup = join(BACKUP_DIR, 'cordis.patch.yml.' + PROFILE + '.pre-ops-al-' + backupStamp())
  copyFileSync(file, backup)
  const tmp = file + '.ops-al-tmp-' + process.pid
  try {
    writeFileSync(tmp, nextText, 'utf8')
    renameSync(tmp, file)
  } catch (error) {
    try { if (existsSync(tmp)) rmSync(tmp, { force: true }) } catch {}
    fail(AL_LABEL, '写盘失败（原文件保留，备份 ' + backup + '）: ' + errorText(error))
  }
  const verify = inspectAlways(split(readFileSync(file, 'utf8')).lines)
  if (!(verify.entry && verify.mode && verify.anchors.length === 1 && sameNames(verify.names, target))) {
    copyFileSync(backup, file)
    fail(AL_LABEL, 'post-write self-check failed, restored from ' + backup)
  }
  const postParse = yamlError(readFileSync(file, 'utf8'))
  if (postParse !== null) {
    copyFileSync(backup, file)
    fail(AL_LABEL, '写后 YAML 解析失败，已从备份恢复 ' + backup + ': ' + postParse)
  }
  console.log('PATCH [ops-al] ' + file)
  for (const c of changes) console.log('      + ' + c)
  console.log('      backup ' + backup)
  console.log('      self-check OK: ' + AL_MODE + '.alwaysLoaded = ' + JSON.stringify(target))
  return 0
}

// ============================================================================
// 2) ptc-preset — profile/node_modules/dsh-ops/presets/ops-ptc.patch.yml 本机化
// bash 走 isolate.shell 的 gitbash 执行器；压缩交棒 auto:false + ratio .85；启用 Ralph 所需 workflow-ptc。
// 逃生：DSH_PTC_BASH=off 子补丁不动；DSH_PTC_ALIGN=off 只补 bash；DSH_PTC_PRESET 覆盖目标。
// ============================================================================
const PTC_LABEL = 'ptc-preset'
const BASH_ROW_RE = /^( {10})- id: tool-bash\n {12}name: '@deepseek-ai\/dsh-tool-bash'\n {12}disabled: !!js process\.platform === 'win32'\n/m
const PWSH_DISABLED_RE = /^( {10}- id: tool-pwsh\n {12}name: '@deepseek-ai\/dsh-tool-pwsh'\n) {12}disabled: !!js process\.platform !== 'win32'\n/m
const BASH_GROUP = [
  "          - id: bash-shell",
  "            name: cordis:group",
  "            group: true",
  "            isolate:",
  "              shell: true",
  "            config:",
  "              - id: bash-sandbox",
  "                name: 'dsh-gitbash-shell/shell'",
  "                config:",
  "                  timeoutMs: 60000",
  "                  bashPath: ''",
  "              - id: tool-bash",
  "                name: '@deepseek-ai/dsh-tool-bash'",
].join('\n') + '\n'
const COMPACTION_ROW_RE = /^( {14}- id: compaction-basic\n {16}name: '@deepseek-ai\/dsh-compaction-basic'\n)/m
const COMPACTION_CFG = ["                config:", "                  auto: false", "                  thresholdRatio: 0.85"].join('\n') + '\n'
const WORKFLOW_ROW_RE = /^( {14}- id: tool-workflow\n {16}name: '@deepseek-ai\/dsh-tool-workflow'\n {16}disabled: true\n)/m
const RALPH_ROW = [
  "              - id: tool-ralph",
  "                name: '@deepseek-ai/dsh-tool-ralph'",
  "                config:",
  "                  subagentProvider: spawn",
  "                  maxRounds: 64",
].join('\n') + '\n'
const ENGINE_ROW_RE = /^( {14}- id: workflow-ptc\n {16}name: '@deepseek-ai\/dsh-workflow-ptc'\n) {16}disabled: true\n/m
function countMatches(text, re) {
  const flags = re.flags.includes('g') ? re.flags : re.flags + 'g'
  return (text.match(new RegExp(re.source, flags)) || []).length
}

async function patchPtcPreset() {
  if (process.env.DSH_PTC_BASH === 'off') {
    console.log('SKIP   DSH_PTC_BASH=off, ops-ptc 不动')
    return 0
  }
  const ALIGN = process.env.DSH_PTC_ALIGN !== 'off'
  const target = process.env.DSH_PTC_PRESET || join(PROFILE_DIR, 'node_modules', 'dsh-ops', 'presets', 'ops-ptc.patch.yml')
  if (!existsSync(target)) {
    console.log('SKIP   未安装 dsh-ops 预设: ' + target)
    return 0
  }
  const gitbashPkg = join(PROFILE_DIR, 'node_modules', 'dsh-gitbash-shell', 'package.json')
  if (!existsSync(gitbashPkg)) fail(PTC_LABEL, 'dsh-gitbash-shell 不在 ' + PROFILE_DIR + '，拒绝改片段（组内 provider 会挂）')
  try {
    const pkg = JSON.parse(readFileSync(gitbashPkg, 'utf8'))
    if (!pkg.exports || !pkg.exports['./shell']) fail(PTC_LABEL, 'dsh-gitbash-shell@' + pkg.version + ' 没有 ./shell 导出')
  } catch (error) {
    if (error instanceof PatchError) throw error
    fail(PTC_LABEL, '读不了 dsh-gitbash-shell 的 package.json: ' + errorText(error))
  }

  async function loader() {
    const require_ = createRequire(join(PROFILE_DIR, 'package.json'))
    const candidates = []
    try { candidates.push(require_.resolve('@deepseek-ai/dsh-app-boot')) } catch {}
    const appdata = process.env.APPDATA
    if (appdata) candidates.push(join(appdata, 'npm', 'node_modules', '@deepseek-ai', 'dsh', 'node_modules', '@deepseek-ai', 'dsh-app-boot', 'lib', 'index.js'))
    for (const file of candidates) {
      if (!existsSync(file)) continue
      try {
        const mod = await import(pathToFileURL(file).href)
        if (typeof mod.loadOverlayPatches === 'function') return mod.loadOverlayPatches
      } catch {}
    }
    return undefined
  }
  async function problemsOf(file) {
    const load = await loader()
    if (!load) return ['无法加载宿主的 loadOverlayPatches，跳过结构校验']
    const patches = load('dsh-ops', file)
    const rows = patches?.[0]?.insert
    const plugins = rows?.[0]?.config?.plugins
    if (!Array.isArray(plugins)) return ['片段结构不是 insert[0].config.plugins']
    const issues = []
    const group = plugins.find((row) => row.id === 'bash-shell')
    if (!group) issues.push('缺少 bash-shell 组')
    else {
      if (group.name !== 'cordis:group' || group.group !== true) issues.push('bash-shell 不是 cordis:group')
      if (group.isolate?.shell !== true) issues.push('bash-shell 缺 isolate.shell')
      const children = Array.isArray(group.config) ? group.config : []
      const provider = children.find((row) => row.id === 'bash-sandbox')
      const tool = children.find((row) => row.id === 'tool-bash')
      if (children.length !== 2) issues.push('bash-shell 组内应为 2 行，实际 ' + children.length)
      if (!provider) issues.push('组内缺 bash-sandbox')
      else {
        if (provider.name !== 'dsh-gitbash-shell/shell') issues.push('bash-sandbox 未指向 dsh-gitbash-shell/shell')
        if (provider.config?.timeoutMs !== 60000) issues.push('bash-sandbox.timeoutMs 应为 60000')
        if (provider.config?.bashPath !== '') issues.push("bash-sandbox.bashPath 应为 ''（AUTO）")
      }
      if (!tool) issues.push('组内缺 tool-bash')
      else if (tool.name !== '@deepseek-ai/dsh-tool-bash') issues.push('组内 tool-bash 名字不对')
    }
    if (plugins.some((row) => row.id === 'tool-bash' && row.name === '@deepseek-ai/dsh-tool-bash')) issues.push('顶层仍留着官方 tool-bash 行')
    const pwsh = plugins.find((row) => row.id === 'tool-pwsh')
    if (!pwsh) issues.push('缺 tool-pwsh 行')
    else if (pwsh.disabled !== true) issues.push('tool-pwsh 不是静态 disabled: true')
    if (ALIGN) {
      const compaction = plugins.find((row) => row.id === 'compaction')
      const basic = Array.isArray(compaction?.config) ? compaction.config.find((row) => row.id === 'compaction-basic') : undefined
      if (!basic) issues.push('压缩组里缺 compaction-basic')
      else {
        if (basic.config?.auto !== false) issues.push('compaction-basic.auto 应为 false')
        if (basic.config?.thresholdRatio !== 0.85) issues.push('compaction-basic.thresholdRatio 应为 0.85')
      }
      const delegation = plugins.find((row) => row.id === 'delegation')
      const ralph = Array.isArray(delegation?.config) ? delegation.config.find((row) => row.id === 'tool-ralph') : undefined
      if (!ralph) issues.push('delegation 组里缺 tool-ralph')
      else {
        if (ralph.name !== '@deepseek-ai/dsh-tool-ralph') issues.push('tool-ralph 名字不对')
        if (ralph.config?.subagentProvider !== 'spawn') issues.push('tool-ralph.subagentProvider 应为 spawn')
        if (ralph.config?.maxRounds !== 64) issues.push('tool-ralph.maxRounds 应为 64')
      }
      const engine = Array.isArray(delegation?.config) ? delegation.config.find((row) => row.id === 'workflow-ptc') : undefined
      if (!engine) issues.push('delegation 组里缺 workflow-ptc')
      else if (engine.disabled === true) issues.push('workflow-ptc 仍 disabled（Ralph 等不到 workflowEngine）')
      const workflowTool = Array.isArray(delegation?.config) ? delegation.config.find((row) => row.id === 'tool-workflow') : undefined
      if (workflowTool && workflowTool.disabled !== true) issues.push('tool-workflow 应为 disabled（只放引擎不放工具）')
    }
    return issues
  }
  function cheapIssues(text) {
    const issues = []
    if (!/^ {10}- id: bash-shell\n/m.test(text)) issues.push('缺 bash-shell 行')
    if (!/^ {16}name: 'dsh-gitbash-shell\/shell'\n/m.test(text)) issues.push('缺 dsh-gitbash-shell/shell 行')
    if (!/^ {12}isolate:\n {14}shell: true\n/m.test(text)) issues.push('缺 isolate.shell')
    if (BASH_ROW_RE.test(text)) issues.push('顶层仍是官方 tool-bash 行')
    const pwsh = /^ {10}- id: tool-pwsh\n {12}name: '@deepseek-ai\/dsh-tool-pwsh'\n {12}disabled: true\n/m
    if (!pwsh.test(text)) issues.push('tool-pwsh 不是静态 disabled: true')
    if (ALIGN) {
      if (!/^ {18}auto: false\n/m.test(text)) issues.push('缺 auto: false')
      if (!/^ {14}- id: tool-ralph\n/m.test(text)) issues.push('缺 tool-ralph 行')
      if (ENGINE_ROW_RE.test(text)) issues.push('workflow-ptc 仍被 disabled（Ralph 等不到 workflowEngine）')
    }
    return issues
  }

  const original = readFileSync(target, 'utf8')
  const bashDone = original.includes('- id: bash-shell') && original.includes("'dsh-gitbash-shell/shell'")
  const compactionDone = /^ {18}auto: false$/m.test(original)
  const ralphDone = original.includes('- id: tool-ralph')
  const engineDone = !ENGINE_ROW_RE.test(original)
  const needBash = !bashDone
  const needCompaction = ALIGN && !compactionDone
  const needRalph = ALIGN && !ralphDone
  const needEngine = ALIGN && !engineDone
  const needAlign = needCompaction || needRalph || needEngine
  if (CHECK) {
    const issues = await problemsOf(target)
    if (issues.length === 0) {
      console.log('OK     ops-ptc 已是本机形态（bash 组' + (ALIGN ? ' + 压缩交棒 + Ralph' : '') + '）')
      return 0
    }
    console.log('[需修] ' + issues.join('; '))
    return 1
  }
  if (!needBash && !needAlign) {
    if (cheapIssues(original).length === 0) {
      console.log('SKIP   ops-ptc 已打过（' + (ALIGN ? 'bash 组 + 压缩交棒 + Ralph' : 'bash 组') + ' 在位）')
      return 0
    }
    const issues = await problemsOf(target)
    if (issues.length === 0) {
      console.log('SKIP   ops-ptc 已打过（形态正确）')
      return 0
    }
    fail(PTC_LABEL, '已是补丁形态但结构不对: ' + issues.join('; '))
  }

  let patched = original
  if (needBash) {
    if (countMatches(patched, BASH_ROW_RE) !== 1) fail(PTC_LABEL, '官方 tool-bash 行不唯一（上游片段变了？先人工看一眼 ' + target + '）')
    if (countMatches(patched, PWSH_DISABLED_RE) !== 1) fail(PTC_LABEL, '官方 tool-pwsh disabled 行不唯一，无法安全替换')
    patched = patched.replace(BASH_ROW_RE, () => BASH_GROUP)
    patched = patched.replace(PWSH_DISABLED_RE, (_m, head) => head + '            disabled: true\n')
  }
  if (needCompaction) {
    if (countMatches(patched, COMPACTION_ROW_RE) !== 1) fail(PTC_LABEL, 'compaction-basic 行不唯一，跳过压缩配置（上游变了？）')
    patched = patched.replace(COMPACTION_ROW_RE, (_m, head) => head + COMPACTION_CFG)
  }
  if (needRalph) {
    if (countMatches(patched, WORKFLOW_ROW_RE) !== 1) fail(PTC_LABEL, 'tool-workflow 行不唯一，跳过 Ralph（上游变了？）')
    patched = patched.replace(WORKFLOW_ROW_RE, (_m, head) => head + RALPH_ROW)
  }
  if (needEngine) {
    if (countMatches(patched, ENGINE_ROW_RE) !== 1) fail(PTC_LABEL, 'workflow-ptc disabled 行不唯一，无法安全启用（上游变了？）')
    patched = patched.replace(ENGINE_ROW_RE, (_m, head) => head)
  }

  const tmp = target + '.tmp-' + process.pid
  let issues
  try {
    writeFileSync(tmp, patched)
    issues = await problemsOf(tmp)
  } finally {
    rmSync(tmp, { force: true })
  }
  if (issues.length > 0) fail(PTC_LABEL, '补丁后结构不对，未改动真文件: ' + issues.join('; '))

  makeBackupDir()
  const backup = join(BACKUP_DIR, 'ops-ptc.patch.yml.pre-local-' + backupStamp() + '-' + process.pid)
  copyFileSync(target, backup)
  const staged = target + '.staged-' + process.pid
  writeFileSync(staged, patched)
  try {
    renameSync(staged, target)
  } catch (error) {
    rmSync(staged, { force: true })
    fail(PTC_LABEL, '写入失败（已保留备份 ' + backup + '）: ' + errorText(error))
  }
  const after = await problemsOf(target)
  if (after.length > 0) {
    copyFileSync(backup, target)
    fail(PTC_LABEL, '回读自检失败，已回滚: ' + after.join('; '))
  }
  const done = [
    needBash ? 'bash 组（gitbash 执行器）' : null,
    needCompaction ? 'compaction auto:false' : null,
    needRalph ? 'tool-ralph' : null,
    needEngine ? 'workflow-ptc 引擎（Ralph 依赖）' : null,
  ].filter(Boolean)
  console.log('PATCH  ops-ptc: ' + done.join(' + '))
  console.log('       backup: ' + backup)
  return 0
}

// ============================================================================
// 3) resident — dsh-ops/lib/ptc/surface-lock.js 的 LOCK_ALWAYS_VISIBLE
// fastctx 5（run/run_background/job_output/job_kill/job_list）+ bili 活跃 7
// （compress/decompress/search_context/acp_status/acp_cache/absorb/acp_read_original_image）
// + dsh-lsp-actions 只读 5（诊断/符号/签名提示/内联提示/补全）+ dsh-tool-web 原生 2
// （web_search/web_fetch）。catalog 模式的 surface lock 会隐藏 profile 里其它插件注册的
// host 工具；LSP 五个是 dsh-lsp-actions 默认挂载（enableWriteTools:false）注册的全部工具，
// 列入 LOCK_ALWAYS_VISIBLE 才能在 ops-ptc 新会话开箱可见；写面的 lsp_format/lsp_rename/
// lsp_code_action 不在名单内，不随之暴露。web 两个由 DSH 核心 dsh-tool-web 注册，
// dsh-free-search 接管搜索/抓取 provider；列入后 run_code SDK 可直接调用 tools.web_search
// 与 tools.web_fetch，无需 ops_discover_tool。
// blockOps 未开启时的 acp_retire/acp_restore/acp_rewrite 必须剪掉；保留其他自定义/外来名。
// DSH_OPS_SURFACE_LOCK 覆盖目标。
// ============================================================================
const RES_LABEL = 'ops-resident'
const FASTCTX_NAMES = ['mcp__fastctx__run', 'mcp__fastctx__run_background', 'mcp__fastctx__job_output', 'mcp__fastctx__job_kill', 'mcp__fastctx__job_list']
const BILI_NAMES = ['compress', 'decompress', 'search_context', 'acp_status', 'acp_cache', 'absorb', 'acp_read_original_image']
const LSP_READONLY_NAMES = ['lsp_diagnostics', 'lsp_symbols', 'lsp_signature', 'lsp_inlay_hints', 'lsp_completion']
const NATIVE_WEB_NAMES = ['web_search', 'web_fetch']
const RESIDENT_NAMES = [...FASTCTX_NAMES, ...BILI_NAMES, ...LSP_READONLY_NAMES, ...NATIVE_WEB_NAMES]
const RETIRED_NAMES = ['acp_retire', 'acp_restore', 'acp_rewrite']
const LOCK_RE = /(export const LOCK_ALWAYS_VISIBLE = \[)([^\]]*)(\])/

function patchResident() {
  const target = process.env.DSH_OPS_SURFACE_LOCK || join(PROFILE_DIR, 'node_modules', 'dsh-ops', 'lib', 'ptc', 'surface-lock.js')
  if (!existsSync(target)) {
    console.log('SKIP  [ops-resident] target missing: ' + target)
    return 0
  }
  const text = readFileSync(target, 'utf8')
  const m = LOCK_RE.exec(text)
  if (m === null) fail(RES_LABEL, 'LOCK_ALWAYS_VISIBLE not found in ' + target)
  const found = [...m[2].matchAll(/'([^']+)'|"([^"]+)"/g)].map((x) => x[1] ?? x[2])
  const present = new Set(found)
  const missing = RESIDENT_NAMES.filter((name) => !present.has(name))
  const stale = [...new Set(found.filter((name) => RETIRED_NAMES.includes(name)))]
  if (missing.length === 0 && stale.length === 0) {
    console.log('SKIP  [ops-resident] LOCK_ALWAYS_VISIBLE already matches fastctx + active billion-context + read-only LSP + native web names')
    return 0
  }
  const changes = [missing.length ? 'add ' + missing.join(', ') : '', stale.length ? 'remove ' + stale.join(', ') : ''].filter(Boolean).join('; ')
  if (CHECK) {
    console.log('NEED  [ops-resident] ' + changes + ' in LOCK_ALWAYS_VISIBLE in ' + target)
    return 1
  }
  const finalNames = [...new Set(found.filter((name) => !RETIRED_NAMES.includes(name))), ...missing]
  const updated = text.slice(0, m.index) + m[1] + finalNames.map((name) => "'" + name + "'").join(', ') + m[3] + text.slice(m.index + m[0].length)
  makeBackupDir()
  const backup = join(BACKUP_DIR, 'surface-lock.js.pre-ops-resident-' + backupStamp())
  copyFileSync(target, backup)
  const tmp = target + '.tmp-ops-resident-' + process.pid
  try {
    writeFileSync(tmp, updated, 'utf8')
    renameSync(tmp, target)
  } catch (error) {
    try { if (existsSync(tmp)) rmSync(tmp, { force: true }) } catch {}
    fail(RES_LABEL, 'rename failed: ' + errorText(error))
  }
  const back = readFileSync(target, 'utf8')
  if (back !== updated) {
    copyFileSync(backup, target)
    fail(RES_LABEL, 'read-back mismatch; restored ' + backup)
  }
  console.log('PATCH [ops-resident] ' + changes + ' in LOCK_ALWAYS_VISIBLE; backup: ' + backup)
  return 0
}

// ============================================================================
// 4) catalog-always-loaded — dsh-ops/lib/publication/ptc.js 三处，让 catalog 模式兑现 alwaysLoaded
// DSH_OPS_PUBLICATION 覆盖目标。只有完整的新形态 + 标记才 SKIP；仅有标记或只有部分新形态均 FAIL，不写盘。
// ============================================================================
const CAT_LABEL = 'ops-catalog-al'
const CAT_MARK = '// [ops-catalog-always-loaded]'
const CAT_OLD_RESIDENT = "        const resident = new Set(catalog ? [] : plan.firstRound);"
const CAT_NEW_RESIDENT = "        // [ops-catalog-always-loaded] catalog 模式也兑现本行 alwaysLoaded（原先固定为空集）\n        const resident = new Set(catalog ? config.alwaysLoaded : plan.firstRound);"
const CAT_OLD_POOL = "        const pool = new Set(catalog ? [...PTC_RESIDENT_TOOLS, ...config.allowedTools, 'result'] : plan.pool);"
const CAT_NEW_POOL = "        const pool = new Set(catalog ? [...PTC_RESIDENT_TOOLS, ...config.allowedTools, ...config.alwaysLoaded, 'result'] : plan.pool);"
const CAT_OLD_SURFACE = "                resident: catalog\n                    ? gate.dynamic !== false ? [publicToolName('discover_tool'), publicToolName('tool_info')] : []\n                    : [...resident].filter(api => reachable(mode, api)).map(api => publicToolName(api)),"
const CAT_NEW_SURFACE = "                resident: catalog\n                    ? [...(gate.dynamic !== false ? [publicToolName('discover_tool'), publicToolName('tool_info')] : []),\n                        ...[...resident].filter(api => reachable(mode, api)).map(api => publicToolName(api))]\n                    : [...resident].filter(api => reachable(mode, api)).map(api => publicToolName(api)),"

function patchCatalogAlwaysLoaded() {
  const target = process.env.DSH_OPS_PUBLICATION || join(PROFILE_DIR, 'node_modules', 'dsh-ops', 'lib', 'publication', 'ptc.js')
  if (!existsSync(target)) {
    console.log('SKIP  [ops-catalog-al] target missing: ' + target)
    return 0
  }
  const text = readFileSync(target, 'utf8')
  const hasMarker = text.includes(CAT_MARK)
  const newForms = [CAT_NEW_RESIDENT, CAT_NEW_POOL, CAT_NEW_SURFACE]
  const oldForms = [CAT_OLD_RESIDENT, CAT_OLD_POOL, CAT_OLD_SURFACE]
  const fullyPatched = hasMarker && newForms.every((s) => text.includes(s)) && oldForms.every((s) => !text.includes(s))
  if (fullyPatched) {
    console.log('SKIP  [ops-catalog-al] complete patched form + marker verified')
    return 0
  }
  if (hasMarker || newForms.some((s) => text.includes(s)) || oldForms.some((s) => !text.includes(s))) {
    fail(CAT_LABEL, 'inconsistent partial patch (marker=' + hasMarker + ', new=' + newForms.filter((s) => text.includes(s)).length + '/3, old=' + oldForms.filter((s) => text.includes(s)).length + '/3); restore upstream and rerun: ' + target)
  }
  if (!oldForms.every((s) => text.includes(s))) {
    fail(CAT_LABEL, 'anchor not found in ' + target + ' (dsh-ops version changed?)')
  }
  if (CHECK) {
    console.log('NEED  [ops-catalog-al] patch publication/ptc.js in ' + target)
    return 1
  }
  const updated = text.split(CAT_OLD_RESIDENT).join(CAT_NEW_RESIDENT).split(CAT_OLD_POOL).join(CAT_NEW_POOL).split(CAT_OLD_SURFACE).join(CAT_NEW_SURFACE)
  if (updated === text) fail(CAT_LABEL, 'nothing changed')
  makeBackupDir()
  const backup = join(BACKUP_DIR, 'publication-ptc.js.pre-ops-catalog-al-' + backupStamp())
  copyFileSync(target, backup)
  const tmp = target + '.tmp-ops-catalog-al-' + process.pid
  try {
    writeFileSync(tmp, updated, 'utf8')
    renameSync(tmp, target)
  } catch (error) {
    try { if (existsSync(tmp)) rmSync(tmp, { force: true }) } catch {}
    fail(CAT_LABEL, 'rename failed: ' + errorText(error))
  }
  if (readFileSync(target, 'utf8') !== updated) {
    copyFileSync(backup, target)
    fail(CAT_LABEL, 'read-back mismatch; restored ' + backup)
  }
  console.log('PATCH [ops-catalog-al] catalog mode honors alwaysLoaded; backup: ' + backup)
  return 0
}

// ============================================================================
// 5) user-index-cbm — ops-tools.user.json 保住 16 个 codebase-memory 目录项
// 缺项按 id 追加；已有同 id 项（可能用户已定制）不覆盖。DSH_OPS_USER_INDEX 覆盖目标。
// ============================================================================
const IDX_LABEL = 'ops-user-index-cbm'
const CBM_ENTRIES = [
  { id: 'cbm-index-repository', name: 'Index Repository', description: 'Index a repository and report coverage gaps; async or wait for completion.', kind: 'host', target: 'mcp__codebase_memory__index_repository' },
  { id: 'cbm-search-graph', name: 'Search Graph', description: 'Find symbols by BM25, regex, or semantic query with graph relation rows.', kind: 'host', target: 'mcp__codebase_memory__search_graph' },
  { id: 'cbm-query-graph', name: 'Query Graph', description: 'Run read-only Cypher for multi-hop, aggregation, and cross-service analysis.', kind: 'host', target: 'mcp__codebase_memory__query_graph' },
  { id: 'cbm-trace-path', name: 'Trace Path', description: 'Trace callers, callees, data flow, or cross-service paths with continuations.', kind: 'host', target: 'mcp__codebase_memory__trace_path' },
  { id: 'cbm-get-code-snippet', name: 'Get Code Snippet', description: "Read a search_graph symbol's source or outline; auto-bound or up to 500 lines.", kind: 'host', target: 'mcp__codebase_memory__get_code_snippet' },
  { id: 'cbm-get-file-outline', name: 'Get File Outline', description: "List a file's declarations with label filter and exact paging.", kind: 'host', target: 'mcp__codebase_memory__get_file_outline' },
  { id: 'cbm-get-graph-schema', name: 'Get Graph Schema', description: 'Show node-label and edge-type counts; diagnostics=full lists properties.', kind: 'host', target: 'mcp__codebase_memory__get_graph_schema' },
  { id: 'cbm-compare-graphs', name: 'Compare Graphs', description: 'Compare two indexed snapshots for stable node and edge additions/removals.', kind: 'host', target: 'mcp__codebase_memory__compare_graphs' },
  { id: 'cbm-get-architecture', name: 'Get Architecture', description: 'Get bounded static architecture; optionally add behavior evidence.', kind: 'host', target: 'mcp__codebase_memory__get_architecture' },
  { id: 'cbm-search-code', name: 'Search Code', description: 'Graph-ranked text search returning symbols, source, or file paths.', kind: 'host', target: 'mcp__codebase_memory__search_code' },
  { id: 'cbm-list-projects', name: 'List Projects', description: 'List indexed projects with stable paging; stats includes graph sizes.', kind: 'host', target: 'mcp__codebase_memory__list_projects' },
  { id: 'cbm-index-status', name: 'Index Status', description: 'Report project readiness, counts, root, watch state, and coverage gaps.', kind: 'host', target: 'mcp__codebase_memory__index_status' },
  { id: 'cbm-check-index-coverage', name: 'Check Index Coverage', description: 'Check exact-path coverage and freshness; needs paths or scopes.', kind: 'host', target: 'mcp__codebase_memory__check_index_coverage' },
  { id: 'cbm-detect-changes', name: 'Detect Changes', description: 'Map a Git diff to changed files and impact; page with snapshots.', kind: 'host', target: 'mcp__codebase_memory__detect_changes' },
  { id: 'cbm-manage-adr', name: 'Manage ADR', description: "Outline, read, or replace a project's architecture decision records.", kind: 'host', target: 'mcp__codebase_memory__manage_adr' },
  { id: 'cbm-ingest-traces', name: 'Ingest Traces', description: 'Record observed runtime call paths so the graph shows real routes.', kind: 'host', target: 'mcp__codebase_memory__ingest_traces' },
]

function patchUserIndexCbm() {
  const target = process.env.DSH_OPS_USER_INDEX || join(DSH_HOME, 'ops-tools.user.json')
  if (!existsSync(target)) {
    console.log('SKIP  [ops-user-index-cbm] target missing: ' + target)
    return 0
  }
  let doc
  try { doc = JSON.parse(readFileSync(target, 'utf8')) } catch (error) {
    fail(IDX_LABEL, 'invalid JSON in ' + target + ': ' + errorText(error))
  }
  if (doc === null || typeof doc !== 'object' || Array.isArray(doc) || !Array.isArray(doc.tools) || (doc.version !== 1 && doc.version !== 2)) {
    fail(IDX_LABEL, 'expected an object with version 1|2 and a tools array: ' + target)
  }
  const ids = new Set(doc.tools.filter((item) => item !== null && typeof item === 'object' && typeof item.id === 'string').map((item) => item.id))
  const missing = CBM_ENTRIES.filter((entry) => !ids.has(entry.id))
  const needsVersion = doc.version !== 2
  if (missing.length === 0 && !needsVersion) {
    console.log('SKIP  [ops-user-index-cbm] version 2 and all 16 codebase-memory catalog entries already present')
    return 0
  }
  if (CHECK) {
    const add = missing.length ? ' add ' + missing.map((entry) => entry.id).join(', ') : ''
    console.log('NEED  [ops-user-index-cbm]' + (needsVersion ? ' version ' + doc.version + ' -> 2;' : '') + add + ' in ' + target)
    return 1
  }
  const updated = { ...doc, version: 2, tools: [...doc.tools, ...missing] }
  const text = JSON.stringify(updated, null, 2) + '\n'
  makeBackupDir()
  const backup = join(BACKUP_DIR, 'ops-tools.user.json.pre-ops-user-index-cbm-' + backupStamp())
  copyFileSync(target, backup)
  const tmp = target + '.tmp-ops-user-index-cbm-' + process.pid
  try {
    writeFileSync(tmp, text, 'utf8')
    renameSync(tmp, target)
  } catch (error) {
    try { if (existsSync(tmp)) rmSync(tmp, { force: true }) } catch {}
    fail(IDX_LABEL, 'rename failed: ' + errorText(error))
  }
  try {
    const back = JSON.parse(readFileSync(target, 'utf8'))
    const backIds = new Set(back.tools.filter((item) => item !== null && typeof item === 'object' && typeof item.id === 'string').map((item) => item.id))
    if (back.version !== 2 || CBM_ENTRIES.some((entry) => !backIds.has(entry.id))) throw new Error('read-back missing entries')
  } catch (error) {
    copyFileSync(backup, target)
    fail(IDX_LABEL, 'read-back validation failed; restored ' + backup + ': ' + errorText(error))
  }
  console.log('PATCH [ops-user-index-cbm] ' + (needsVersion ? 'version ' + doc.version + ' -> 2; ' : '') + 'added ' + missing.length + ' entries to ' + target + '; backup: ' + backup)
  return 0
}

// ============================================================================
// 6) compaction-command — dsh-ops/lib/presets/ops-ptc/register.js: 恢复官方手动 /compact
// 背景：dsh-ops@0.5.8 的 activate() 用 COMPACT_PLUGIN_KEEP 过滤顶层插件，compaction 组被丢弃，
//       command-compact/compaction-basic/tool-result-pruner 都没有注册（不是 YAML 缺失）。
// 做法：只把完整 compaction 组加回原始顶层顺序；沿用已装 ops-ptc.patch.yml 的原组，
//       compaction-basic 仍 auto:false / thresholdRatio:0.85，裁剪器原配置不动，不开启自动压缩。
//       邻近注释同步：不再声称丢弃 compaction，并写明本机保留及已知的 pruner 副作用。
// 幂等/漂移：只接受唯一原始块 -> 唯一本地规范块；规范块已验证则 SKIP。手工只改代码、
//           仅有 marker、重复块或上游注释漂移都 FAIL，不猜测、不重复插入、不写盘。
// 写纪律：备份是独立副本；先写同目录临时文件再原子 rename，目标若与 pnpm store 硬链接，
//         替换的是安装目录项，store 对端内容与链接不被原地改写；回读不一致才从备份恢复。
// 逃生：DSH_OPS_REGISTER 覆盖测试目标；DSH_BACKUP_DIR 隔离备份。回滚为恢复独立备份并重启，
//      不要重装或升级 dsh-ops（会覆盖全部本机补丁）；上游正式适配后再退役本项。
// ============================================================================
const CMP_LABEL = 'ops-compaction'
const CMP_MARK = '// [ops-compaction]'
const CMP_BACKUP_PREFIX = 'dsh-ops-0.5.8-register.js.bak-'
const CMP_BACKUP_SUFFIX = '-pre-ops-compaction'
const CMP_OLD_BLOCK = [
  "/**",
  " * Keep the host capabilities the JSON directory cannot replace: agent identity,",
  " * instructions, time context, the PTC tool row, and the delegation group. That",
  " * host group provides subagent, subagent_fork, and subagent-control. Its workflow",
  " * plugins are already disabled upstream.",
  " *",
  " * The PTC row is named by the shipped fragment's dialect (`tool-registry-ptc`);",
  " * `adaptPresetForHost` renames it to `tool-executor-ptc` before this projection on",
  " * a 0.2.2 / 0.2.3-alpha.2 host, so `PTC_TOOL_ROWS` accepts either id.",
  " *",
  " * Continue dropping the rows the JSON directory replaces: tool-bash, tool-fs,",
  " * tool-fs-search, tool-jobs, tool-schedule, skill-filesystem, tool-skill,",
  " * command-goal, tool-goal, planning, compaction, tool-ask-user, tool-todo,",
  " * tool-web, present, tool-document, tool-plugin-manager, and",
  " * tool-plugin-market.",
  " * Review this allowlist when the host adds or renames a tool group, since the",
  " * filter silently drops unlisted groups (#1139).",
  " */",
  "export const COMPACT_PLUGIN_KEEP = ['persona', 'agent-instructions', 'time-context', 'delegation', 'tool-registry-ptc'];",
].join('\n')
const CMP_NEW_BLOCK = [
  "/**",
  " * Keep the host capabilities the JSON directory cannot replace: agent identity,",
  " * instructions, time context, the PTC tool row, the delegation group, and the",
  " * whole compaction group. The delegation group provides subagent, subagent_fork,",
  " * and subagent-control; its workflow plugins are already disabled upstream.",
  " *",
  " * The PTC row is named by the shipped fragment's dialect (`tool-registry-ptc`);",
  " * `adaptPresetForHost` renames it to `tool-executor-ptc` before this projection on",
  " * a 0.2.2 / 0.2.3-alpha.2 host, so `PTC_TOOL_ROWS` accepts either id.",
  " *",
  " * Continue dropping the rows the JSON directory replaces: tool-bash, tool-fs,",
  " * tool-fs-search, tool-jobs, tool-schedule, skill-filesystem, tool-skill,",
  " * command-goal, tool-goal, planning, tool-ask-user, tool-todo,",
  " * tool-web, present, tool-document, tool-plugin-manager, and",
  " * tool-plugin-market.",
  " * Review this allowlist when the host adds or renames a tool group, since the",
  " * filter silently drops unlisted groups (#1139).",
  " */",
  "// [ops-compaction] Local launcher adaptation: keep the whole shipped host",
  "// compaction group on ops-ptc for the official /compact command, backend, and",
  "// tool-result-pruner. Its untouched fragment keeps auto:false and the original",
  "// thresholdRatio/head/tail settings; this list alone never enables auto.",
  "export const COMPACT_PLUGIN_KEEP = ['persona', 'agent-instructions', 'time-context', 'compaction', 'delegation', 'tool-registry-ptc'];",
].join('\n')

function patchCompactionCommand() {
  const target = process.env.DSH_OPS_REGISTER || join(PROFILE_DIR, 'node_modules', 'dsh-ops', 'lib', 'presets', 'ops-ptc', 'register.js')
  if (!existsSync(target)) {
    console.log('SKIP  [ops-compaction] target missing: ' + target)
    return 0
  }
  const text = readFileSync(target, 'utf8')
  const oldCount = text.split(CMP_OLD_BLOCK).length - 1
  const newCount = text.split(CMP_NEW_BLOCK).length - 1
  const markerCount = text.split(CMP_MARK).length - 1
  if (newCount === 1 && oldCount === 0 && markerCount === 1) {
    console.log('SKIP  [ops-compaction] canonical patched form verified: compaction group kept; auto:false remains untouched')
    return 0
  }
  if (oldCount !== 1 || newCount !== 0 || markerCount !== 0) {
    fail(CMP_LABEL, 'unexpected register.js shape (old=' + oldCount + ', canonical=' + newCount + ', markers=' + markerCount + '); refusing partial or unrecognized patch, file untouched: ' + target)
  }
  if (CHECK) {
    console.log('NEED  [ops-compaction] retain the whole compaction group in COMPACT_PLUGIN_KEEP (official /compact + backend + pruner; auto:false preserved) in ' + target)
    return 1
  }
  const at = text.indexOf(CMP_OLD_BLOCK)
  const updated = text.slice(0, at) + CMP_NEW_BLOCK + text.slice(at + CMP_OLD_BLOCK.length)
  if (updated === text) fail(CMP_LABEL, 'nothing changed')
  makeBackupDir()
  const backup = join(BACKUP_DIR, CMP_BACKUP_PREFIX + backupStamp() + CMP_BACKUP_SUFFIX)
  if (existsSync(backup)) fail(CMP_LABEL, 'backup already exists; refusing to overwrite: ' + backup)
  copyFileSync(target, backup)
  try {
    if (readFileSync(backup, 'utf8') !== text) throw new Error('bytes differ')
  } catch (error) {
    fail(CMP_LABEL, 'backup verification failed, target untouched: ' + backup + ': ' + errorText(error))
  }
  const tmp = target + '.tmp-ops-compaction-' + process.pid
  try {
    writeFileSync(tmp, updated, { encoding: 'utf8', flag: 'wx' })
    renameSync(tmp, target)
  } catch (error) {
    try { if (existsSync(tmp)) rmSync(tmp, { force: true }) } catch {}
    fail(CMP_LABEL, 'atomic replace failed: ' + errorText(error))
  }
  let back
  try { back = readFileSync(target, 'utf8') } catch (error) {
    try { copyFileSync(backup, target) } catch (restoreError) { fail(CMP_LABEL, 'read-back failed and restore failed: ' + errorText(error) + '; ' + errorText(restoreError)) }
    fail(CMP_LABEL, 'read-back failed; restored ' + backup + ': ' + errorText(error))
  }
  if (back !== updated) {
    try { copyFileSync(backup, target) } catch (error) { fail(CMP_LABEL, 'read-back mismatch and restore failed: ' + errorText(error) + '; backup: ' + backup) }
    fail(CMP_LABEL, 'read-back mismatch; restored ' + backup)
  }
  console.log('PATCH [ops-compaction] added compaction to COMPACT_PLUGIN_KEEP in declared order for official /compact; backup: ' + backup)
  return 0
}

// ============================================================================
// 7) ops-ptc-tool-web — dsh-ops/lib/presets/ops-ptc/register.js: 保留原生 tool-web（web_search/web_fetch）
// 根因：dsh-ops@0.5.8 activate() 只保留 COMPACT_PLUGIN_KEEP 内的预设行；片段虽含 tool-web，
// 名单却没有它，插件在注册预设前被丢弃，所以仅把两名字加入 surface-lock 白名单不会出现工具。
// 做法：在导出的名单声明后追加带 includes 防重的 push，只补 tool-web，不改 YAML、版本或其它行。
// 幂等：标记与完整块各唯一 -> SKIP 0；--check 缺失 -> NEED 1 不写盘；形状异常 -> FAIL 不动文件。
// 写纪律同第 6 项：独立备份、同目录 wx 临时文件、原子 rename、回读校验，失败恢复。
// 逃生：DSH_OPS_REGISTER 覆盖测试目标；DSH_BACKUP_DIR 隔离备份；回滚恢复独立备份并重启 DSH。
// ============================================================================
const TW_LABEL = 'ops-tool-web'
const TW_MARK = '// [ops-ptc-tool-web]'
const TW_BACKUP_PREFIX = 'dsh-ops-0.5.8-register.js.bak-'
const TW_BACKUP_SUFFIX = '-pre-ops-tool-web'
const TW_BLOCK = [
  '// [ops-ptc-tool-web] Local launcher adaptation: keep the native dsh-tool-web row',
  '// in ops-ptc so web_search/web_fetch reach the model; its providers stay host-owned.',
  "if (!COMPACT_PLUGIN_KEEP.includes('tool-web')) COMPACT_PLUGIN_KEEP.push('tool-web');",
].join('\n')
const TW_ANCHOR_RE = /^export const COMPACT_PLUGIN_KEEP = \[[^\r\n]*\];$/gm

function patchOpsPtcToolWeb() {
  const target = process.env.DSH_OPS_REGISTER || join(PROFILE_DIR, 'node_modules', 'dsh-ops', 'lib', 'presets', 'ops-ptc', 'register.js')
  if (!existsSync(target)) {
    console.log('SKIP  [ops-tool-web] target missing: ' + target)
    return 0
  }
  const text = readFileSync(target, 'utf8')
  const markers = text.split(TW_MARK).length - 1
  const blocks = text.split(TW_BLOCK).length - 1
  if (markers === 1 && blocks === 1) {
    console.log('SKIP  [ops-tool-web] canonical native tool-web retention verified: web_search/web_fetch row stays in ops-ptc')
    return 0
  }
  if (markers !== 0 || blocks !== 0) {
    fail(TW_LABEL, 'unexpected register.js shape (markers=' + markers + ', canonical=' + blocks + '); refusing partial or unrecognized patch, file untouched: ' + target)
  }
  const anchors = [...text.matchAll(TW_ANCHOR_RE)]
  if (anchors.length !== 1) {
    fail(TW_LABEL, 'expected exactly one COMPACT_PLUGIN_KEEP declaration, found ' + anchors.length + '; file untouched: ' + target)
  }
  const listed = [...anchors[0][0].matchAll(/['"]([^'"]+)['"]/g)].map((m) => m[1])
  if (listed.includes('tool-web')) {
    console.log('SKIP  [ops-tool-web] upstream COMPACT_PLUGIN_KEEP already includes tool-web; no local patch needed')
    return 0
  }
  if (CHECK) {
    console.log('NEED  [ops-tool-web] retain the native tool-web plugin row in ops-ptc for web_search/web_fetch in ' + target)
    return 1
  }
  const at = anchors[0].index + anchors[0][0].length
  const updated = text.slice(0, at) + '\n' + TW_BLOCK + text.slice(at)
  if (updated === text || updated.split(TW_BLOCK).length - 1 !== 1) fail(TW_LABEL, 'unexpected update result; file untouched')
  makeBackupDir()
  const backup = join(BACKUP_DIR, TW_BACKUP_PREFIX + backupStamp() + TW_BACKUP_SUFFIX)
  if (existsSync(backup)) fail(TW_LABEL, 'backup already exists; refusing to overwrite: ' + backup)
  copyFileSync(target, backup)
  try {
    if (readFileSync(backup, 'utf8') !== text) throw new Error('bytes differ')
  } catch (error) {
    fail(TW_LABEL, 'backup verification failed, target untouched: ' + backup + ': ' + errorText(error))
  }
  const tmp = target + '.tmp-ops-tool-web-' + process.pid
  try {
    writeFileSync(tmp, updated, { encoding: 'utf8', flag: 'wx' })
    renameSync(tmp, target)
  } catch (error) {
    try { if (existsSync(tmp)) rmSync(tmp, { force: true }) } catch {}
    fail(TW_LABEL, 'atomic replace failed: ' + errorText(error))
  }
  let back
  try { back = readFileSync(target, 'utf8') } catch (error) {
    try { copyFileSync(backup, target) } catch (restoreError) { fail(TW_LABEL, 'read-back failed and restore failed: ' + errorText(error) + '; ' + errorText(restoreError)) }
    fail(TW_LABEL, 'read-back failed; restored ' + backup + ': ' + errorText(error))
  }
  if (back !== updated) {
    try { copyFileSync(backup, target) } catch (error) { fail(TW_LABEL, 'read-back mismatch and restore failed: ' + errorText(error) + '; backup: ' + backup) }
    fail(TW_LABEL, 'read-back mismatch; restored ' + backup)
  }
  console.log('PATCH [ops-tool-web] retained native tool-web in COMPACT_PLUGIN_KEEP for ops-ptc (web_search/web_fetch); backup: ' + backup)
  return 0
}

// ============================================================================
// 插件入口：子补丁顺序执行、互不短路；子补丁内部失败回滚，不影响后续子补丁。
// ============================================================================
const STEPS = [
  { id: 'always-loaded', run: patchAlwaysLoaded },
  { id: 'ptc-preset', run: patchPtcPreset },
  { id: 'resident', run: patchResident },
  { id: 'catalog-always-loaded', run: patchCatalogAlwaysLoaded },
  { id: 'user-index-cbm', run: patchUserIndexCbm },
  { id: 'compaction-command', run: patchCompactionCommand },
  { id: 'ops-ptc-tool-web', run: patchOpsPtcToolWeb },
]
if (ONLY !== undefined && !STEPS.some((step) => step.id === ONLY)) {
  console.error('FAIL  [dsh-ops] unknown --only ' + ONLY + ' (expected ' + STEPS.map((step) => step.id).join(', ') + ')')
  return (1)
}
const results = []
for (const step of STEPS) {
  if (ONLY !== undefined && ONLY !== step.id) continue
  try {
    const code = await step.run()
    results.push({ id: step.id, state: code === 0 ? 'OK' : 'NEED' })
  } catch (error) {
    const label = error instanceof PatchError ? error.label : step.id
    console.error('FAIL  [' + label + '] ' + errorText(error))
    results.push({ id: step.id, state: 'FAIL' })
  }
}
console.log('dsh-ops: ' + results.map((r) => r.id + '=' + r.state).join(' ') + (CHECK ? ' (check)' : ''))
return (results.every((r) => r.state === 'OK') ? 0 : 1)

}

if (isMainModule(import.meta.url)) process.exit(await run())
