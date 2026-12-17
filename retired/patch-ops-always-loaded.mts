#!/usr/bin/env node
/**
 * patch-ops-always-loaded.mts — 把常用 PTC API 钉进 ops-ptc 的常驻工具面（幂等）
 *
 * 背景（2026-11-30）：ops-ptc 的 PTC 工具按需加载，每轮第一次用 glob/grep/read_files/stat/
 *   edit_file/write_file/diff 都要先 ops_load_sdk 一轮，白烧一次模型往返；而 patchReload 是
 *   live，热重载又会 remount 并把 selected 归零（dsh-ops/lib/publication/ptc.js:244/:421-432），
 *   于是这个「先加载」的税反复交。
 *
 * 做法：在 profile 的 cordis.patch.yml 里，给 dsh-ops 条目的 config.ops-ptc 段加上
 *   alwaysLoaded: ["glob", "grep", "read_files", "stat", "edit_file", "write_file", "diff"]
 *   故意不写 allowedTools：parsePtcConfig 的缺省值就是 PTC_LOADABLE_TOOLS（dsh-ops/lib/ptc/
 *   config.js:36），写死会在 dsh-ops 升级新增 API 时静默收窄池子；子集关系由校验器保证
 *   （同文件 :31-32 对 alwaysLoaded 每个名字做 PTC_LOADABLE_TOOLS 成员校验）。
 *
 * 幂等：已是目标值 → SKIP exit 0。只有 alwaysLoaded 这一行会被改动（其余键逐字保留）。
 *   格式容忍（2026-12-02）：键被引号包裹、缩进与兄弟项不同、同一段里出现两个 alwaysLoaded
 *   （内联 + 块状并存）都要识别；重复键合并回一处，否则 dsh 的 yaml 解析器报
 *   "Map keys must be unique at line N" 直接拒绝装载。
 *   改前备份到 launcher-backups/，写临时文件后 rename 原子替换，写完回读自检，失败回滚。
 *
 * 上游漂移自愈：若 profile 里装了 dsh-ops，就动态读它的 capabilities/registry.js 与
 *   compat/alias.js，按 migrateRawNames 迁移旧名、并剔除已不属于 PTC_LOADABLE_TOOLS 的名字，
 *   每个被剔除的名字打一行 DROP（这就是「上游改名或转为 resident」的处置路径）。
 *
 * 用法：node patch-ops-always-loaded.mts [--check] [--profile <name>]
 *   --check                    只报告不修改（需要修时 exit 1）
 *   DSH_OPS_ALWAYS_LOADED=off  完全跳过本钩子（想自己手写这份清单时用）
 *   DSH_OPS_ALWAYS_LOADED=a,b  覆盖目标清单（逗号分隔）
 *   DSH_OPS_KEEP=1             目标清单未知名字只告警不剔除（调试用）
 *   DSH_PROFILE                覆盖 profile 名（默认 web，与启动器一致）
 *   DSH_CORDIS_PATCH           覆盖目标文件路径
 *   DSH_OPS_LIB                覆盖 dsh-ops 的 lib 目录（测试用；默认取 profile 的 node_modules）
 */
import { copyFileSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { pathToFileURL } from 'node:url'

const CHECK = process.argv.includes('--check')
const at = process.argv.indexOf('--profile')
const PROFILE = at >= 0 ? (process.argv[at + 1] ?? 'web') : (process.env.DSH_PROFILE ?? 'web')
const HOME = process.env.USERPROFILE ?? process.env.HOME ?? ''
const FILE = process.env.DSH_CORDIS_PATCH ?? join(HOME, '.dsh', 'profiles', PROFILE, 'cordis.patch.yml')
const BACKUP_DIR = process.env.DSH_BACKUP_DIR ?? join(HOME, '.dsh', 'launcher-backups')
const ENTRY_ID = 'dsh-ops'
const MODE = 'ops-ptc'

const DEFAULT_NAMES = ['glob', 'grep', 'read_files', 'stat', 'edit_file', 'write_file', 'diff']
const OPT_OUT = ['off', '0', 'false', 'no']
const KEEP_UNKNOWN = ['1', 'on', 'true', 'yes'].includes((process.env.DSH_OPS_KEEP ?? '').trim().toLowerCase())
const overrideRaw = (process.env.DSH_OPS_ALWAYS_LOADED ?? '').trim()

function die(msg) {
  console.error('[ops-al] ' + msg)
  process.exit(1)
}

if (OPT_OUT.includes(overrideRaw.toLowerCase())) {
  console.log('SKIP  [ops-al] DSH_OPS_ALWAYS_LOADED=off (清单由用户自己维护)')
  process.exit(0)
}

const wanted = overrideRaw === ''
  ? DEFAULT_NAMES.slice()
  : overrideRaw.split(',').map((s) => s.trim().replace(/^["']|["']$/g, '')).filter(Boolean)
if (wanted.length === 0) die('DSH_OPS_ALWAYS_LOADED 解析为空清单，拒绝写入')

if (!existsSync(FILE)) die('profile patch not found: ' + FILE)

/** 切成不带幽灵空行的行数组，同时记住换行风格与是否以换行结尾 */
function split(text) {
  const eol = text.includes('\r\n') ? '\r\n' : '\n'
  const trailing = /\r?\n$/.test(text) || text === ''
  const body = text.replace(/\r?\n$/, '')
  const lines = body === '' ? [] : body.split(/\r?\n/)
  return { eol, trailing, lines }
}

function indentOf(line) {
  return /^(\s*)/.exec(line)[1]
}

/** 在顶层数组里定位这一项的行区间 [start, end) */
function findBlock(lines, id) {
  const idRe = new RegExp('^-\\s*id:\\s*["' + "'" + ']?' + id + '["' + "'" + ']?\\s*$')
  let start = -1
  for (let i = 0; i < lines.length; i += 1) {
    if (idRe.test(lines[i].trim())) {
      start = i
      break
    }
  }
  if (start < 0) return null
  let end = lines.length
  for (let i = start + 1; i < lines.length; i += 1) {
    if (/^-\s/.test(lines[i])) {
      end = i
      break
    }
  }
  return { start, end }
}

/** 解析内联数组或块状列表里的原始 API 名 */
function collectNames(src, anchorIdx, childIndent, end) {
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

/** 读 ops-ptc 段的状态：段在不在、alwaysLoaded 在不在、当前值是什么、重写区间 */
function inspect(lines) {
  const block = findBlock(lines, ENTRY_ID)
  if (block === null) return { entry: false }
  let modeIdx = -1
  const modeRe = new RegExp('^\\s*' + MODE + '\\s*:')
  for (let i = block.start; i < block.end; i += 1) {
    if (modeRe.test(lines[i])) {
      modeIdx = i
      break
    }
  }
  if (modeIdx < 0) return { entry: true, mode: false }
  const modeIndent = indentOf(lines[modeIdx])
  const modeTail = lines[modeIdx].slice(lines[modeIdx].indexOf(':') + 1).trim()
  let modeEnd = block.end
  for (let i = modeIdx + 1; i < block.end; i += 1) {
    if (lines[i].trim() === '') continue
    if (indentOf(lines[i]).length <= modeIndent.length) {
      modeEnd = i
      break
    }
  }
  let childIndent = modeIndent + '  '
  for (let i = modeIdx + 1; i < modeEnd; i += 1) {
    if (lines[i].trim() === '') continue
    childIndent = indentOf(lines[i])
    break
  }
  // 容忍 YAML 等价写法：键可被引号包裹、缩进可比兄弟项更深；收全部命中以便发现重复键
  const anchorRe = /^(\s*)['"]?alwaysLoaded['"]?\s*:/
  const anchors = []
  for (let i = modeIdx + 1; i < modeEnd; i += 1) {
    const m = anchorRe.exec(lines[i])
    if (m !== null && m[1].length > modeIndent.length) anchors.push(i)
  }
  const anchorIdx = anchors.length === 0 ? -1 : anchors[0]
  if (anchorIdx >= 0) childIndent = indentOf(lines[anchorIdx])
  const names = anchorIdx < 0 ? null : collectNames(lines, anchorIdx, childIndent, modeEnd)
  // bodyLines：键行之后比它更深缩进的非空行数（`- x` 列表、跨行 `[ … ]`、或值内联后的孤儿块）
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

function sameNames(a, b) {
  if (a === null || a.length !== b.length) return false
  return a.every((name, i) => name === b[i])
}

/** 用 dsh-ops 自己的注册表把名字对齐到当前可加载集合（上游改名 / 转 resident 的处置） */
async function alignNames(names) {
  const libDir = process.env.DSH_OPS_LIB ?? join(dirname(FILE), 'node_modules', 'dsh-ops', 'lib')
  const registryPath = join(libDir, 'capabilities', 'registry.js')
  if (!existsSync(registryPath)) {
    console.log('      [ops-al] dsh-ops 注册表不在（' + registryPath + '），跳过漂移自愈')
    return names
  }
  const registry = await import(pathToFileURL(registryPath).href)
  const loadable = [...registry.FILE_TOOLS, ...registry.PTC_TOOLS].filter((t) => !registry.PTC_RESIDENT_TOOLS.includes(t))
  let migrated = names
  const aliasPath = join(libDir, 'compat', 'alias.js')
  if (existsSync(aliasPath)) {
    try {
      const alias = await import(pathToFileURL(aliasPath).href)
      if (typeof alias.migrateRawNames === 'function') migrated = alias.migrateRawNames(names)
    } catch (error) {
      console.log('      [ops-al] migrateRawNames 不可用，按原名继续: ' + String(error && error.message))
    }
  }
  const kept = []
  for (const name of migrated) {
    if (loadable.includes(name)) kept.push(name)
    else {
      const tag = KEEP_UNKNOWN ? 'DROP  [ops-al] ' + name + ' 已不在 PTC_LOADABLE_TOOLS，但 DSH_OPS_KEEP=1 保留' : 'DROP  [ops-al] ' + name + ' 已不在 PTC_LOADABLE_TOOLS（上游改名或转为 resident）'
      console.log(tag)
      if (KEEP_UNKNOWN) kept.push(name)
    }
  }
  return kept
}

// dsh 装载用的是它自带的 yaml 包，只有它能代表「dsh 到底能不能装载」；
// yq 容忍重复键与部分非法缩进，不能当判据（2026-12-02 教训）。解析器拿不到时降级为不校验。
const yamlError = (() => {
  let lib = null
  try {
    lib = createRequire(join(HOME, '.dsh', 'profiles', PROFILE, 'package.json'))('yaml')
  } catch (error) {
    lib = null
  }
  if (lib === null) console.error('      WARN [ops-al] 找不到 dsh 自带的 yaml，跳过语法校验')
  return (text) => {
    if (lib === null) return null
    try {
      lib.parse(text)
      return null
    } catch (error) {
      return String(error.message).split('\n')[0]
    }
  }
})()

const raw = readFileSync(FILE, 'utf8')
const { eol, trailing, lines } = split(raw)
const state = inspect(lines)

if (!state.entry) {
  console.log('SKIP  [ops-al] ' + ENTRY_ID + ' 条目不存在（此 profile 没装 dsh-ops）-> ' + FILE)
  process.exit(0)
}
if (!state.mode) {
  console.log('SKIP  [ops-al] ' + ENTRY_ID + ' 没有 ' + MODE + ' 段（该 preset 未启用）-> ' + FILE)
  process.exit(0)
}
if (state.modeTail !== '') die(MODE + ' 段不是映射块，拒绝改写: ' + FILE)

const target = await alignNames(wanted)
if (target.length === 0) die('对齐后清单为空，拒绝写入（上游可能改名了，先人工确认）')
if (target.length !== wanted.length) {
  console.log('      [ops-al] 目标清单 ' + wanted.length + ' 项 -> 对齐后 ' + target.length + ' 项: ' + target.join(', '))
}

const dupCount = state.anchors === undefined ? 0 : state.anchors.length
const bodyLines = state.bodyLines === undefined ? 0 : state.bodyLines
// bodyLines > 0 = 值用了跨行/块状写法（或值已内联却残留孤儿块）→ 必须收敛成规范单行内联，
// 否则 dsh 装载期把内联值后面的块当成非法缩进（2026-12-04 事故）。
if (sameNames(state.names, target) && dupCount <= 1 && bodyLines === 0) {
  console.log('SKIP  [ops-al] alwaysLoaded 已是目标值（' + target.length + ' 项）-> ' + FILE)
  process.exit(0)
}

if (CHECK) {
  console.error('NEED  [ops-al] alwaysLoaded 需收敛到 ' + target.length + ' 项 -> ' + FILE)
  console.error('      current: ' + (state.names === null ? '<absent>' : JSON.stringify(state.names)))
  console.error('      target : ' + JSON.stringify(target))
  if (dupCount > 1) console.error('      duplicate: ' + dupCount + ' 个 alwaysLoaded 键（line ' + state.anchors.map((i) => i + 1).join(', ') + '）')
  if (bodyLines > 0) console.error('      body: 键后有 ' + bodyLines + ' 行块体/续行，将合并为单行内联')
  process.exit(1)
}

const next = lines.slice()
const newLine = state.childIndent + 'alwaysLoaded: [' + target.map((n) => '"' + n + '"').join(', ') + ']'
const changes = []
// 重复键（连同其块状子项）从后往前整段删除，只留第一处并写回规范内联形式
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
  // 键行之后一切更深缩进行都算块体：`- x` 列表、跨行 `[ … ]` 流式序列、值内联后残留的孤儿行。
  // 旧版只吃 `- ` 破折号行，遇到跨行 `[` 就留下孤儿块 → `alwaysLoaded: [...]` 紧跟 `[`
  // 的非法结构，dsh 装载期报 bad indentation of a mapping entry（2026-12-04 事故）。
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
    if (new RegExp('^' + state.childIndent + 'batchingGuidance\\s*:').test(next[i])) {
      insertAt = i + 1
      break
    }
  }
  next.splice(insertAt, 0, newLine)
  changes.push('add alwaysLoaded (' + target.length + ' 项) 到 ' + MODE + ' 段')
}

const after = inspect(next)
if (!(after.entry && after.mode && after.anchors.length === 1 && sameNames(after.names, target))) {
  die('改写后的内存结果未通过自检，拒绝写盘（anchor=' + state.anchorIdx + ' childIndent=' + JSON.stringify(state.childIndent) + '）')
}

mkdirSync(BACKUP_DIR, { recursive: true })
const stamp = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14)
const backup = join(BACKUP_DIR, 'cordis.patch.yml.' + PROFILE + '.pre-ops-al-' + stamp)
copyFileSync(FILE, backup)
const nextText = next.join(eol) + (trailing ? eol : '')
const preParse = yamlError(nextText)
if (preParse !== null) die('改写结果是非法 YAML，拒绝写盘（原文件未动）: ' + preParse)
const tmp = FILE + '.ops-al-tmp'
writeFileSync(tmp, nextText, 'utf8')
renameSync(tmp, FILE)

const verify = inspect(split(readFileSync(FILE, 'utf8')).lines)
if (!(verify.entry && verify.mode && verify.anchors.length === 1 && sameNames(verify.names, target))) {
  copyFileSync(backup, FILE)
  die('post-write self-check failed, restored from ' + backup)
}
const postParse = yamlError(readFileSync(FILE, 'utf8'))
if (postParse !== null) {
  copyFileSync(backup, FILE)
  die('写后 YAML 解析失败，已从备份恢复 ' + backup + ': ' + postParse)
}

console.log('PATCH [ops-al] ' + FILE)
for (const c of changes) console.log('      + ' + c)
console.log('      backup ' + backup)
console.log('      self-check OK: ' + MODE + '.alwaysLoaded = ' + JSON.stringify(target))
console.log('      生效: patchReload=live 会重载该行；ops_* 工具面在新一轮即可直接调用')
