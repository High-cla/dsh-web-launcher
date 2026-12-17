// run-hooks.mts — 启动器唯一的钩子入口：并行执行幂等补丁（2026-11-29 提速）。
// 为什么: 顺序跑要 spawn 8 次 node（每次冷启 ~90ms），实测 647ms；并行只要 ~120ms。
// 顺序语义: install-heal 必须单独先跑 —— 它可能重装整棵全局 dsh 树，而重装会覆盖其它钩子刚打的补丁。
// 失败语义与旧启动器一致: 任一钩子非零只告警、不阻塞启动；本脚本的退出码汇总给启动器。
import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { join } from 'node:path'

const DSH_HOME = process.env.DSH_HOME || join(process.env.USERPROFILE || process.env.HOME || '', '.dsh')

// 调度单位是一个插件一个补丁（2026-12-17 合并）。同一插件的多个修复在各自补丁内分项执行。
// 第一梯队: 安装树自愈会重装全局 dsh，必须先跑，避免擦掉其它钩子刚打的补丁。
const FIRST = ['patch-dsh-install-heal']
// 第二梯队: 目标互不相交，可完全并行。dsh-live-compact 的 gate 改包文件、spine-auto 改 profile。
const REST = [
  'dsh-agua-patch',
  'patch-prompt-library-source-kind',
  'patch-pi-ai-output-clamp',
  'patch-subprocess-terminal-pid',
  'patch-dsh-live-compact',
  'patch-iot-seams-memo',
]
// 第三梯队: dsh-ops 的 always-loaded 也会改 profile/cordis.patch.yml；与 dsh-live-compact 的
// spine-auto 共用该文件，必须等它结束再写，否则两个重写者会互相覆盖对方的修改。
const AFTER = ['patch-dsh-ops']

function runOne(name) {
  const file = join(DSH_HOME, name + '.mts')
  if (!existsSync(file)) return Promise.resolve({ name, code: 0, missing: true, ms: 0, out: '' })
  return new Promise((resolve) => {
    const started = Date.now()
    const chunks = []
    const child = spawn(process.execPath, [file], { cwd: DSH_HOME, windowsHide: true, env: process.env })
    child.stdout.on('data', (c) => chunks.push(String(c)))
    child.stderr.on('data', (c) => chunks.push(String(c)))
    child.on('error', (error) => resolve({ name, code: 1, ms: 0, out: '[spawn error] ' + error.message }))
    child.on('exit', (code) => resolve({ name, code: code === null ? 1 : code, ms: Date.now() - started, out: chunks.join('').trim() }))
  })
}

function report(results) {
  for (const r of results) {
    if (r.missing) { console.log('  [skip] ' + r.name + ' (not deployed)'); continue }
    const all = r.out.split(/\r?\n/).filter(Boolean)
    const head = (all[0] || '(no output)').slice(0, 118)
    const tail = all.slice(1).join(' | ').slice(0, 160)
    console.log('  [' + (r.code === 0 ? 'ok  ' : 'FAIL') + '] ' + r.name.padEnd(34) + String(r.ms).padStart(4) + 'ms  ' + head)
    if (r.code !== 0 && tail) console.log('         ' + tail)
  }
}

const t0 = Date.now()
const first = []
for (const name of FIRST) first.push(await runOne(name))
const rest = await Promise.all(REST.map((name) => runOne(name)))
const after = []
for (const name of AFTER) after.push(await runOne(name))
const results = [...first, ...rest, ...after]
report(results)
const failed = results.filter((r) => !r.missing && r.code !== 0)
const okCount = results.filter((r) => !r.missing && r.code === 0).length
console.log('  hooks: ' + okCount + '/' + results.length + ' ok in ' + (Date.now() - t0) + 'ms' + (failed.length ? ' - failed: ' + failed.map((r) => r.name).join(', ') : ''))
process.exit(failed.length === 0 ? 0 : 1)