#!/usr/bin/env node
/**
 * tools/test-install-heal.mts — patch-dsh-install-heal.mts 的自检矩阵（不联网、不动真树）
 *
 * 手法：把 stub npm.cmd 放到 PATH 最前，用 DSH_HEAL_DIR 指向伪造的 package.json（依赖一个假包），
 * 观察钩子发出的命令序列与最终结论。stub 只记 argv、按规则返回退出码，必要时「补上」缺失的包目录。
 *
 * 为什么不是 --prefix 真装：全局树 1.3G / 27s，且服务在跑时打断 PTC worker。这里只验证分支与命令拼装，
 * 真装可行性已在 PATCHES.md 用 scratch 前缀实测记录（672 包 / 27s / exit 0）。
 *
 * 用法：node tools/test-install-heal.mts [--keep]
 *   exit 0 = 全部通过；exit 1 = 有失败项
 *
 * 坑：PATH 必须经 Node 的 env 注入（Windows 分号形式）。在 bash 里 PATH="C:/…;$PATH" 会被 MSYS 二次
 *   转换导致 stub 失效 → 真的 npm 被执行。
 */
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const KEEP = process.argv.includes('--keep')
const ROOT = join(tmpdir(), `dsh-heal-selftest-${process.pid}`)
const FIX = join(ROOT, 'fixture')
const STUB = join(ROOT, 'stub')
const CALLS = join(STUB, 'calls.log')
// 仓库里跑 => hooks/ 兄弟目录；部署后跑（~/.dsh/）=> 同目录的 patch-dsh-install-heal.mts
const HERE = dirname(fileURLToPath(import.meta.url))
const REPO_HOOK = join(HERE, '..', 'hooks', 'patch-dsh-install-heal.mts')
const HOOK = existsSync(REPO_HOOK) ? REPO_HOOK : join(HERE, 'patch-dsh-install-heal.mts')

const STUB_CMD = [
  '@echo off',
  'echo %*>>"%~dp0calls.log"',
  'echo %* | findstr /C:"--dry-run" >nul',
  'if not errorlevel 1 exit /b %STUB_DRYRUN_EXIT%',
  'echo %* | findstr /C:"--offline" >nul',
  'if not errorlevel 1 (',
  '  if defined DSH_HEAL_DIR (',
  '    if not exist "%DSH_HEAL_DIR%\\node_modules\\fixture-dep" mkdir "%DSH_HEAL_DIR%\\node_modules\\fixture-dep"',
  '    echo {}> "%DSH_HEAL_DIR%\\node_modules\\fixture-dep\\package.json"',
  '  )',
  '  exit /b 0',
  ')',
  'exit /b 1',
].join('\r\n') + '\r\n'

if (process.platform !== 'win32') {
  console.log('SKIP  仅 Windows 有意义')
  process.exit(0)
}

mkdirSync(FIX, { recursive: true })
mkdirSync(STUB, { recursive: true })
writeFileSync(join(STUB, 'npm.cmd'), STUB_CMD)

function resetFixture() {
  rmSync(FIX, { recursive: true, force: true })
  mkdirSync(join(FIX, 'node_modules'), { recursive: true })
  writeFileSync(
    join(FIX, 'package.json'),
    JSON.stringify({ name: 'fixture', version: '9.9.9-fixture', dependencies: { 'fixture-dep': '1.0.0' } }),
  )
}

function runHeal(env, args = []) {
  rmSync(CALLS, { force: true })
  const r = spawnSync(process.execPath, [HOOK, ...args], {
    env: { ...process.env, ...env },
    encoding: 'utf8',
    timeout: 120000,
  })
  const out = `${r.stdout ?? ''}${r.stderr ?? ''}`
  const calls = existsSync(CALLS) ? readFileSync(CALLS, 'utf8').trim().split(/\r?\n/).filter(Boolean) : []
  const repaired = existsSync(join(FIX, 'node_modules', 'fixture-dep', 'package.json'))
  return { exit: r.status, out, calls, repaired }
}

let failed = 0
function check(name, ok, detail) {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${ok ? '' : ` -- ${detail}`}`)
  if (!ok) failed++
}

// A 真树 --check：不碰任何东西
{
  const r = runHeal({}, ['--check'])
  check('真树 --check 通过且不调用 npm', r.exit === 0 && r.calls.length === 0 && /全局树完好/.test(r.out), `exit=${r.exit} calls=${r.calls.length}`)
}

// B 破树 --check：只报告
{
  resetFixture()
  const r = runHeal({ DSH_HEAL_DIR: FIX }, ['--check'])
  check('破树 --check 报缺口且不改动', r.exit === 1 && /\[需修\]/.test(r.out) && !r.repaired && r.calls.length === 0, `exit=${r.exit}`)
}

// C 只打印不执行
{
  resetFixture()
  const r = runHeal({ DSH_HEAL_DIR: FIX, DSH_HEAL_PRINT_CMD: '1' })
  const printed = (r.out.match(/would run \(/g) ?? []).length
  check('PRINT_CMD 打印三条命令且不执行', r.exit === 0 && r.calls.length === 0 && printed === 3, `printed=${printed} calls=${r.calls.length}`)
}

// D 预检通过 → 离线恢复
{
  resetFixture()
  const r = runHeal({ DSH_HEAL_DIR: FIX, PATH: `${STUB};${process.env.PATH ?? ''}` })
  const [pre, off, on] = r.calls
  check(
    '预检通过后走离线恢复（不联网）',
    r.exit === 0 && r.repaired && r.calls.length === 2 && /--dry-run/.test(pre) && /--offline/.test(off) && !on,
    `exit=${r.exit} calls=${r.calls.length}`,
  )
  check('离线成功时报告「离线缓存，未联网」', /离线缓存，未联网/.test(r.out), r.out.trim().split(/\r?\n/).pop())
}

// E 预检失败 → 在线兜底
{
  resetFixture()
  const r = runHeal({ DSH_HEAL_DIR: FIX, PATH: `${STUB};${process.env.PATH ?? ''}`, STUB_DRYRUN_EXIT: '1' })
  const [pre, online] = r.calls
  check(
    '预检失败时回退在线安装',
    /--dry-run/.test(pre) && /--force/.test(online) && !/--offline/.test(online) && r.calls.length === 2,
    `calls=${JSON.stringify(r.calls)}`,
  )
  check('在线也没修好时 exit 1 并说明残留', r.exit === 1 && /重装后仍有/.test(r.out), `exit=${r.exit}`)
}

// F 关闭离线
{
  resetFixture()
  const r = runHeal({ DSH_HEAL_DIR: FIX, PATH: `${STUB};${process.env.PATH ?? ''}`, DSH_HEAL_OFFLINE: 'off' })
  check('DSH_HEAL_OFFLINE=off 只走在线', r.calls.length === 1 && /--force/.test(r.calls[0]) && !/--offline/.test(r.calls[0]), JSON.stringify(r.calls))
}

if (!KEEP) rmSync(ROOT, { recursive: true, force: true })
else console.log(`  保留临时目录: ${ROOT}`)
console.log('----------------------------------------------------------------')
console.log(failed === 0 ? '全部通过（8 项）' : `${failed} 项失败`)
process.exit(failed === 0 ? 0 : 1)

