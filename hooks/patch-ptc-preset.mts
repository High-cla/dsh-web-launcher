#!/usr/bin/env node
// patch-ptc-preset.mts — ops-ptc 预设本机化（幂等钩子，2026-11-30）
//
// 目标文件: <profile>/node_modules/dsh-ops/presets/ops-ptc.patch.yml
// 它是 @deepseek-ai/dsh-web-app/presets/ptc.patch.yml 的生成副本（只改身份），由 dsh-ops 用宿主
// loadOverlayPatches 解析后 registry.register（register.js:35 FRAGMENT_FILE / :363 load+register），
// 所以改它=改工具面，不用碰上游宿主预设。三处本机化：
//   1) bash  —— 上游把 tool-bash 在 win32 上 disabled（!!js 平台表达式），换成 isolate.shell 组
//               + dsh-gitbash-shell/shell 执行器；tool-pwsh 改静态 disabled。
//   2) 压缩  —— compaction-basic 显式 auto:false + thresholdRatio:0.85，自动压缩交给 profile 里的
//               dsh-live-compact / billion-context（与 @local/dsh-mcp-opt-preset 同一取值）。
//   3) Ralph —— delegation 组内 tool-workflow 之后加 tool-ralph（subagentProvider: spawn, maxRounds: 64），
//      并把上游 disabled 的 workflow-ptc 打开：Ralph 的 inject 含 workflowEngine（dsh-tool-ralph/lib/index.js:11-13），
//      提供者就是同组的 workflow-ptc（PtCWorkflowEngine extends WorkflowEngine，dsh-workflow/lib/index.js:61 注册
//      "workflowEngine"）。只开引擎、不开 tool-workflow —— 模型可见的 workflow 工具不需要。
//      不这么做的实测症状：ops-ptc 加载失败，tool-ralph ... waiting for workflowEngine（2026-11-30）。
//
// 为什么 bash 必须用组 + isolate.shell: tool-bash 解析的是 cordis 的 shell 服务；宿主平面挂的是
// @deepseek-ai/dsh-bash-sandbox，只有把 provider 放进 isolate.shell 的组里，组内 tool-bash 才解析到它。
//
// 本机真实状态（别按「没有 bash」传话）: dsh-ops 自己在 win32 上发布 ops_bash（bundled Nuibash payload，
// lib/presets/defaults.js 的 ops-ptc 行 shell:true + builtin.js:46 的 platform 判断），并用 hidePwsh 顶掉
// 官方 pwsh；但 SHELL_OFFICIAL_NAMES 只有 pwsh/pwsh_persistent，不含 bash，所以补回来的官方 bash 不会被隐藏。
// 本钩子要补的是那个「官方 bash 工具」（in-process、gitbash 沙箱语义），不是「唯一 bash 能力」。
//
// 失败语义: 幂等；任一断言不过就回滚备份并非零退出（启动器只告警，不阻塞启动）。
// 逃生舱: DSH_PTC_BASH=off（整个钩子不动）；DSH_PTC_ALIGN=off（只补 bash，跳过压缩/Ralph 两项）；
//         DSH_PTC_PRESET=<path>（换目标）；DSH_PROFILE=<name>；--check（只检查）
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
const ALIGN = process.env.DSH_PTC_ALIGN !== 'off'

// P0：官方 tool-bash 行（上游逐字节，10 空格缩进，三行一组）。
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
].join("\n") + "\n"

// P1a：压缩组里的 compaction-basic 行（14 空格缩进）。
const COMPACTION_ROW_RE = /^( {14}- id: compaction-basic\n {16}name: '@deepseek-ai\/dsh-compaction-basic'\n)/m
const COMPACTION_CFG = [
  "                config:",
  "                  auto: false",
  "                  thresholdRatio: 0.85",
].join("\n") + "\n"

// P1b：delegation 组里的 tool-workflow 行（两行 disabled，14 空格缩进）——Ralph 插在它后面。
const WORKFLOW_ROW_RE = /^( {14}- id: tool-workflow\n {16}name: '@deepseek-ai\/dsh-tool-workflow'\n {16}disabled: true\n)/m
const RALPH_ROW = [
  "              - id: tool-ralph",
  "                name: '@deepseek-ai/dsh-tool-ralph'",
  "                config:",
  "                  subagentProvider: spawn",
  "                  maxRounds: 64",
].join("\n") + "\n"

// P1c：delegation 组里被上游 disabled 的 workflow-ptc 行（Ralph 的 workflowEngine 提供者）。
const ENGINE_ROW_RE = /^( {14}- id: workflow-ptc\n {16}name: '@deepseek-ai\/dsh-workflow-ptc'\n) {16}disabled: true\n/m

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

// 廉价结构检查（正则，不加载宿主）：正常启动走这条，省掉 loadOverlayPatches 的一次解析。
// 只在它报警时才用 problemsOf() 做完整解析复核。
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
    if (ENGINE_ROW_RE.test(text)) issues.push('workflow-ptc 仍被 disabled（Ralph 会等不到 workflowEngine）')
  }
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
const bashDone = original.includes("- id: bash-shell") && original.includes("'dsh-gitbash-shell/shell'")
const compactionDone = /^ {18}auto: false$/m.test(original)
const ralphDone = original.includes('- id: tool-ralph')
const engineDone = !ENGINE_ROW_RE.test(original)
// 分项判定：逐项可能已打过（例如先用 ALIGN=off 只补了 bash，或上一版只补了压缩/Ralph），只补缺的那部分。
const needBash = !bashDone
const needCompaction = ALIGN && !compactionDone
const needRalph = ALIGN && !ralphDone
const needEngine = ALIGN && !engineDone
const needAlign = needCompaction || needRalph || needEngine

if (CHECK) {
  const issues = await problemsOf(TARGET)
  if (issues.length === 0) {
    console.log('OK     ops-ptc 已是本机形态（bash 组' + (ALIGN ? ' + 压缩交棒 + Ralph' : '') + '）')
    process.exit(0)
  }
  console.log('[需修] ' + issues.join('; '))
  process.exit(1)
}

if (!needBash && !needAlign) {
  // 快路径：文本标记齐全就直接跳过；只有在廉价检查报警时才付完整解析的代价。
  if (cheapIssues(original).length === 0) {
    console.log('SKIP   ops-ptc 已打过（' + (ALIGN ? 'bash 组 + 压缩交棒 + Ralph' : 'bash 组') + ' 在位）')
    process.exit(0)
  }
  const issues = await problemsOf(TARGET)
  if (issues.length === 0) {
    console.log('SKIP   ops-ptc 已打过（形态正确）')
    process.exit(0)
  }
  fail('已是补丁形态但结构不对: ' + issues.join('; '))
}

let patched = original
if (needBash) {
  if (countMatches(patched, BASH_ROW_RE) !== 1) fail('官方 tool-bash 行不唯一（上游片段变了？先人工看一眼 ' + TARGET + '）')
  if (countMatches(patched, PWSH_DISABLED_RE) !== 1) fail('官方 tool-pwsh disabled 行不唯一，无法安全替换')
  patched = patched.replace(BASH_ROW_RE, () => BASH_GROUP)
  patched = patched.replace(PWSH_DISABLED_RE, (_m, head) => head + '            disabled: true\n')
}
if (needCompaction) {
  if (countMatches(patched, COMPACTION_ROW_RE) !== 1) fail('compaction-basic 行不唯一，跳过压缩配置（上游变了？）')
  patched = patched.replace(COMPACTION_ROW_RE, (_m, head) => head + COMPACTION_CFG)
}
if (needRalph) {
  if (countMatches(patched, WORKFLOW_ROW_RE) !== 1) fail('tool-workflow 行不唯一，跳过 Ralph（上游变了？）')
  patched = patched.replace(WORKFLOW_ROW_RE, (_m, head) => head + RALPH_ROW)
}
if (needEngine) {
  if (countMatches(patched, ENGINE_ROW_RE) !== 1) fail('workflow-ptc disabled 行不唯一，无法安全启用（上游变了？）')
  patched = patched.replace(ENGINE_ROW_RE, (_m, head) => head)
}

// 先写临时文件解析一遍：解析不过就绝不碰真文件。
const tmp = TARGET + '.tmp-' + process.pid
writeFileSync(tmp, patched)
const issues = await problemsOf(tmp)
rmSync(tmp, { force: true })
if (issues.length > 0) fail('补丁后结构不对，未改动真文件: ' + issues.join('; '))

mkdirSync(BACKUP_DIR, { recursive: true })
const backup = join(BACKUP_DIR, 'ops-ptc.patch.yml.pre-local-' + stamp() + '-' + process.pid)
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
const done = [needBash ? 'bash 组（gitbash 执行器）' : null, needCompaction ? 'compaction auto:false' : null, needRalph ? 'tool-ralph' : null, needEngine ? 'workflow-ptc 引擎（Ralph 依赖）' : null].filter(Boolean)
console.log('PATCH  ops-ptc: ' + done.join(' + '))
console.log('       backup: ' + backup)
