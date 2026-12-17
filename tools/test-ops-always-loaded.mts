// test-ops-always-loaded.mts — patch-dsh-ops.mts --only=always-loaded 的自检矩阵（21 项，2026-11-30 建 / 2026-12-02 扩 / 2026-12-04 扩 / 2026-12-17 合并）。
// 每个用例都在临时副本上跑真实钩子进程，断言退出码 + 文件字节级结果；不碰真实 profile 的写入路径
// （T2 只验证「已是目标值时连字节都不动」）。备份目录也改到临时区，避免污染 launcher-backups。
//
// 用法：node tools/test-ops-always-loaded.mts
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const HOME = process.env.USERPROFILE ?? process.env.HOME ?? ''
// 仓库里跑用 hooks/ 子目录；deploy.cmd 把 *.mts 平铺进 %USERPROFILE%\.dsh\，运行时副本改用同目录布局
const HOOK_IN_REPO = join(HERE, '..', 'hooks', 'patch-dsh-ops.mts')
const HOOK = existsSync(HOOK_IN_REPO) ? HOOK_IN_REPO : join(HERE, 'patch-dsh-ops.mts')
const LIVE = process.env.DSH_CORDIS_PATCH ?? join(HOME, '.dsh', 'profiles', 'web', 'cordis.patch.yml')
const OPS_LIB = join(dirname(LIVE), 'node_modules', 'dsh-ops', 'lib')
const W = mkdtempSync(join(tmpdir(), 'ops-al-test-'))
process.on('exit', () => rmSync(W, { recursive: true, force: true }))
const live = readFileSync(LIVE, 'utf8')
let pass = 0
let fail = 0

function run(file, args, extraEnv = {}) {
  const env = { ...process.env, DSH_CORDIS_PATCH: file, DSH_BACKUP_DIR: join(W, 'backups'), DSH_OPS_LIB: OPS_LIB, ...(extraEnv ?? {}) }
  for (const key of Object.keys(env)) if (env[key] === undefined) delete env[key]
  try {
    const out = execFileSync(process.execPath, [HOOK, '--only=always-loaded', ...args], { env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
    return { code: 0, out }
  } catch (error) {
    return { code: error.status ?? 1, out: String(error.stdout ?? '') + String(error.stderr ?? '') }
  }
}

function write(name, text) {
  const p = join(W, name)
  writeFileSync(p, text, 'utf8')
  return p
}

function check(name, cond, detail = '') {
  if (cond) { pass += 1; console.log('PASS  ' + name) } else { fail += 1; console.log('FAIL  ' + name + ' :: ' + (detail ?? '')) }
}

const KEY_RE = /^ *alwaysLoaded: .*$/m

// T1 live --check -> SKIP 0
const t1 = run(LIVE, ['--check'])
check('T1 live --check SKIP', t1.code === 0 && t1.out.includes('SKIP'), t1.out.trim())

// T2 live apply -> SKIP, file untouched
const before = readFileSync(LIVE, 'utf8')
const t2 = run(LIVE, [])
check('T2 live apply SKIP + unchanged', t2.code === 0 && t2.out.includes('SKIP') && readFileSync(LIVE, 'utf8') === before, t2.out.trim())

// T3 missing key -> --check 1, then apply restores live bytes
const t3file = write('no-key.yml', live.replace(/^ *alwaysLoaded: .*\n/m, ''))
const t3c = run(t3file, ['--check'])
check('T3a missing key --check NEED 1', t3c.code === 1 && t3c.out.includes('NEED'), t3c.out.trim())
const t3 = run(t3file, [])
check('T3b missing key applied == live', t3.code === 0 && t3.out.includes('PATCH') && readFileSync(t3file, 'utf8') === live, t3.out.trim())
const t3again = run(t3file, [])
check('T3c re-run idle (idempotent)', t3again.code === 0 && t3again.out.includes('SKIP'), t3again.out.trim())

// T4 wrong value -> repaired to live
const t4file = write('wrong.yml', live.replace(KEY_RE, '      alwaysLoaded: ["grep"]'))
const t4 = run(t4file, [])
check('T4 wrong value repaired', t4.code === 0 && readFileSync(t4file, 'utf8') === live, t4.out.trim())

// T5 block-list form -> normalized inline
const blockForm = [
  '      alwaysLoaded:',
  '        - diff',
  '        - stat',
].join('\n')
const t5file = write('block.yml', live.replace(KEY_RE, blockForm))
const t5 = run(t5file, [])
check('T5 block list -> inline', t5.code === 0 && readFileSync(t5file, 'utf8') === live, t5.out.trim())

// T6 no key and no batchingGuidance -> inserted, still parsed by yq
const t6file = write('no-key-no-batch.yml', live.replace(/^ *alwaysLoaded: .*\n/m, '').replace(/^ *batchingGuidance: true\n/m, ''))
const t6Before = readFileSync(t6file, 'utf8').split('\n').length
const t6 = run(t6file, [])
const t6text = readFileSync(t6file, 'utf8')
check('T6 insert without batchingGuidance anchor', t6.code === 0 && t6text.includes('alwaysLoaded: ["glob", "grep", "read_files", "stat", "edit_file", "write_file", "diff"]') && t6text.split('\n').length === t6Before + 1, t6.out.trim())

// T7 entry absent -> SKIP
const t7file = write('no-entry.yml', live.split('\n').filter((l) => !/^- id: dsh-ops\s*$/.test(l)).join('\n'))
const t7 = run(t7file, [])
check('T7 entry absent SKIP', t7.code === 0 && t7.out.includes('SKIP'), t7.out.trim())

// T8 mode absent -> SKIP
const t8file = write('no-mode.yml', live.split('\n').filter((l) => !/^    ops-ptc:\s*$/.test(l)).join('\n'))
const t8 = run(t8file, [])
check('T8 mode absent SKIP', t8.code === 0 && t8.out.includes('SKIP'), t8.out.trim())

// T9 unknown name dropped via registry alignment
const t9file = write('unknown.yml', live)
const t9 = run(t9file, ['--check'], { DSH_OPS_ALWAYS_LOADED: 'glob,nope' })
check('T9 unknown name dropped (check NEED)', t9.code === 1 && t9.out.includes('DROP') && t9.out.includes('nope'), t9.out.trim())

// T10 opt-out
const t10file = write('optout.yml', live.replace(/^ *alwaysLoaded: .*\n/m, ''))
const t10 = run(t10file, [], { DSH_OPS_ALWAYS_LOADED: 'off' })
check('T10 opt-out SKIP', t10.code === 0 && t10.out.includes('SKIP') && !readFileSync(t10file, 'utf8').includes('alwaysLoaded'), t10.out.trim())

// T11 inline mode mapping -> refuse
const t11file = write('inline-mode.yml', live.replace(/^    ops-ptc:\n(?:      .*\n)+/m, '    ops-ptc: {enabled: true}\n'))
const t11 = run(t11file, [])
check('T11 inline mode refused (exit 1)', t11.code === 1 && t11.out.includes('不是映射块'), t11.out.trim())

// T12 CRLF preserved
const crlf = live.replace(/^ *alwaysLoaded: .*\n/m, '').split('\n').join('\r\n')
const t12file = write('crlf.yml', crlf)
const t12 = run(t12file, [])
const t12text = readFileSync(t12file, 'utf8')
check('T12 CRLF preserved', t12.code === 0 && t12text === live.replace(/\n/g, '\r\n'), t12.out.trim())

// T13 quoted key form -> recognized in place (no duplicate key)
const keyLine = (live.match(KEY_RE) ?? [''])[0]
const quotedKeyLine = keyLine.replace('alwaysLoaded:', '"alwaysLoaded":')
const t13file = write('quoted-key.yml', live.replace(KEY_RE, quotedKeyLine))
const t13 = run(t13file, [])
const t13text = readFileSync(t13file, 'utf8')
check('T13 quoted key recognized (no dup)', t13.code === 0 && t13text.split('alwaysLoaded').length === 2, t13.out.trim())

// T14 pre-existing duplicate (inline + block) -> merged back to one key
const t14dup = live.replace(KEY_RE, keyLine + '\n      alwaysLoaded:\n        - glob\n        - diff')
const t14file = write('dup-key.yml', t14dup)
const t14c = run(t14file, ['--check'])
check('T14a duplicate --check NEED 1', t14c.code === 1 && t14c.out.includes('NEED'), t14c.out.trim())
const t14 = run(t14file, [])
check('T14b duplicate merged to live', t14.code === 0 && readFileSync(t14file, 'utf8') === live, t14.out.trim())

// T15 quoted key + wrong value -> repaired in place
const t15file = write('quoted-wrong.yml', live.replace(KEY_RE, quotedKeyLine.replace(/\[.*\]/, '["grep"]')))
const t15 = run(t15file, [])
check('T15 quoted wrong value repaired', t15.code === 0 && readFileSync(t15file, 'utf8') === live, t15.out.trim())
// T16 跨行流式块体（键行 + 下一行的 [ … ]）-> 必须整段吃掉，产出内联单行
const flowBody = [
  '      alwaysLoaded:',
  '        [',
  '          "glob",',
  '          "grep",',
  '          "read_files",',
  '          "stat",',
  '          "edit_file",',
  '          "write_file",',
  '          "diff"',
  '        ]',
].join('\n')
const t16file = write('flow-body.yml', live.replace(KEY_RE, flowBody))
const t16 = run(t16file, [])
check('T16 flow block body -> inline', t16.code === 0 && readFileSync(t16file, 'utf8') === live, t16.out.trim())

// T17 内联键 + 紧随的跨行流式块体（重复键）-> 合并回 live
const t17file = write('flow-body-dup.yml', live.replace(KEY_RE, keyLine + '\n' + flowBody))
const t17 = run(t17file, [])
check('T17 flow body duplicate merged', t17.code === 0 && readFileSync(t17file, 'utf8') === live, t17.out.trim())

// T18 2026-12-04 事故形态：值已内联，但孤儿 [ … ] 块体留在下一行（dsh 报 bad indentation）
const orphan = keyLine + '\n' + flowBody.split('\n').slice(1).join('\n')
const t18file = write('orphan-body.yml', live.replace(KEY_RE, orphan))
const t18 = run(t18file, [])
check('T18 orphan flow body repaired', t18.code === 0 && readFileSync(t18file, 'utf8') === live, t18.out.trim())

console.log('---- ' + pass + ' pass / ' + fail + ' fail')
process.exit(fail === 0 ? 0 : 1)
