#!/usr/bin/env node
// patch-ptc-preset-win-bash.mts — ops-ptc 预设在本机 Windows 上恢复 bash（幂等钩子）
//
// 目标文件: <profile>/node_modules/dsh-ops/presets/ops-ptc.patch.yml
// 它是 @deepseek-ai/dsh-web-app/presets/ptc.patch.yml 的生成副本（只改身份），由 dsh-ops 在运行时用宿主
// loadOverlayPatches 解析后 registry.register，所以改它=改工具面，不需要碰上游宿主预设。上游在该片段里把
// tool-bash 在 win32 上 disabled（!!js 平台表达式），本机因此没有官方 bash 工具；本钩子把它换成一个带
// isolate.shell 的组，组内 shell 执行器改用 dsh-gitbash-shell/shell（Git for Windows），并让 tool-pwsh
// 静态 disabled。
//
// 为什么必须用组 + isolate.shell：tool-bash 解析的是 cordis 的 shell 服务；宿主平面的执行器是
// @deepseek-ai/dsh-bash-sandbox，只有把 provider 放进带 isolate.shell 的组内，组内 tool-bash 才解析到它。
//
// 失败语义: 钩子幂等；任一断言不过就回滚备份并以非零退出（启动器只告警，不阻塞启动）。
// 逃生舱: DSH_PTC_BASH=off（不动文件）；DSH_PTC_PRESET=<path>（换目标）；DSH_PROFILE=<name>；--check（只检查）
import { copyFileSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { pathToFileURL } from 'node:url'

const HOME = process.env.USERPROFILE || process.env.HOME || ''
const PROFILE = process.env.DSH_PROFILE || 'web'
const PROFILE_DIR = process.env.DSH_PROFILE_DIR || join(HOME, '.dsh', 'profiles', PROFILE)
const TARGET = process.env.DSH_PTC_PRESET || join(PROFILE_DIR, 'node_modules', 'dsh-ops', 'presets', 'ops-ptc.patch.yml')
const BACKUP_DIR = join(HOME, '.dsh', 'launcher-backups')
const CHECK = process.argv.includes('--check')

// 官方行（上游逐字节），10 个空格缩进；三行一组。
const BASH_ROW_RE = /^( {10})- id: tool-bash\n {12}name: '@deepseek-ai\/dsh-tool-bash'\n {12}disabled: !!js process\.platform === 'win32'\n/m
// pwsh 行同理；只替换 disabled 这一行。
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
].join("\n") + "\n"

function fail(message) {
  console.log('FAIL   ' + message)
  process.exit(1)
}

function countMatches(text, re) {
  const flags = re.flags.includes('g') ? re.flags : re.flags + 'g'
  return (text.match(new RegExp(re.source, flags)) || []).length
}

// 用宿主自己的解析器读片段（与 dsh-ops/lib/presets/ops-ptc/register.js 同一路径），!!js 保留为 {__jsExpr}。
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

// 结构断言：返回问题列表（空 = 通过）。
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
  return issues
}

// 廉价结构检查（正则，不加载宿主）：正常启动走这条，省掉 loadOverlayPatches 的 ~150ms。
// 只在它报警时才用 problemsOf() 做完整解析复核。
function cheapIssues(text) {
  const issues = []
  if (!/^ {10}- id: bash-shell\n/m.test(text)) issues.push('缺 bash-shell 行')
  if (!/^ {12}name: 'dsh-gitbash-shell\/shell'\n/m.test(text)) issues.push('缺 dsh-gitbash-shell/shell 行')
  if (!/^ {12}isolate:\n {14}shell: true\n/m.test(text)) issues.push('缺 isolate.shell')
  if (BASH_ROW_RE.test(text)) issues.push('顶层仍是官方 tool-bash 行')
  const pwsh = /^ {10}- id: tool-pwsh\n {12}name: '@deepseek-ai\/dsh-tool-pwsh'\n {12}disabled: true\n/m
  if (!pwsh.test(text)) issues.push('tool-pwsh 不是静态 disabled: true')
  return issues
}

function stamp() {
  const d = new Date()
  const p = (n) => String(n).padStart(2, '0')
  return d.getFullYear() + p(d.getMonth() + 1) + p(d.getDate()) + p(d.getHours()) + p(d.getMinutes()) + p(d.getSeconds())
}

if (process.env.DSH_PTC_BASH === 'off') {
  console.log('SKIP   DSH_PTC_BASH=off, ops-ptc 不动')
  process.exit(0)
}
if (!existsSync(TARGET)) {
  console.log('SKIP   未安装 dsh-ops 预设: ' + TARGET)
  process.exit(0)
}
// 前置条件：组内 provider 必须真的能解析，否则整预设挂载失败。
const GITBASH_PKG = join(PROFILE_DIR, 'node_modules', 'dsh-gitbash-shell', 'package.json')
if (!existsSync(GITBASH_PKG)) fail('dsh-gitbash-shell 不在 ' + PROFILE_DIR + '，拒绝改片段（组内 provider 会挂）')
try {
  const pkg = JSON.parse(readFileSync(GITBASH_PKG, 'utf8'))
  if (!pkg.exports || !pkg.exports['./shell']) fail('dsh-gitbash-shell@' + pkg.version + ' 没有 ./shell 导出')
} catch (error) {
  fail('读不了 dsh-gitbash-shell 的 package.json: ' + error.message)
}

const original = readFileSync(TARGET, 'utf8')
const alreadyPatched = original.includes("'dsh-gitbash-shell/shell'") && original.includes('- id: bash-shell')

if (CHECK) {
  const issues = await problemsOf(TARGET)
  if (issues.length === 0) {
    console.log('OK     ops-ptc 已是「Windows 有 bash」形态')
    process.exit(0)
  }
  console.log('[需修] ' + issues.join('; '))
  process.exit(1)
}

if (alreadyPatched) {
  // 快路径：文本标记齐全就直接跳过；只有在廉价检查报警时才付完整解析的代价。
  if (cheapIssues(original).length === 0) {
    console.log('SKIP   ops-ptc 已打过（bash-shell 组在位）')
    process.exit(0)
  }
  const issues = await problemsOf(TARGET)
  if (issues.length === 0) {
    console.log('SKIP   ops-ptc 已打过（bash-shell 组在位）')
    process.exit(0)
  }
  fail('已是补丁形态但结构不对: ' + issues.join('; '))
}

if (countMatches(original, BASH_ROW_RE) !== 1) fail('官方 tool-bash 行不唯一（上游片段变了？先人工看一眼 ' + TARGET + '）')
if (countMatches(original, PWSH_DISABLED_RE) !== 1) fail('官方 tool-pwsh disabled 行不唯一，无法安全替换')

const patched = original
  .replace(BASH_ROW_RE, () => BASH_GROUP)
  .replace(PWSH_DISABLED_RE, (_m, head) => head + '            disabled: true\n')

// 先写临时文件解析一遍：解析不过就绝不碰真文件。
const dir = dirname(TARGET)
const tmp = TARGET + '.tmp-' + process.pid
writeFileSync(tmp, patched)
const issues = await problemsOf(tmp)
rmSync(tmp, { force: true })
if (issues.length > 0) fail('补丁后结构不对，未改动真文件: ' + issues.join('; '))

mkdirSync(BACKUP_DIR, { recursive: true })
const backup = join(BACKUP_DIR, 'ops-ptc.patch.yml.pre-win-bash-' + stamp())
copyFileSync(TARGET, backup)
const staged = TARGET + '.staged-' + process.pid
writeFileSync(staged, patched)
try {
  renameSync(staged, TARGET)
} catch (error) {
  rmSync(staged, { force: true })
  fail('写入失败（已保留备份 ' + backup + '）: ' + error.message)
}
// 回读自检：失败就回滚。
const after = await problemsOf(TARGET)
if (after.length > 0) {
  copyFileSync(backup, TARGET)
  fail('回读自检失败，已回滚: ' + after.join('; '))
}
console.log('PATCH  ops-ptc: bash-shell 组 + dsh-gitbash-shell/shell（pwsh 静态 off）')
console.log('       backup: ' + backup)
