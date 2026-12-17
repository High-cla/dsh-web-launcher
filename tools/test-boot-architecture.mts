// test-boot-architecture.mts — 单进程调度、失败传播与跨进程锁回归（2026-12-18）。
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
const HERE = dirname(fileURLToPath(import.meta.url));
const IN_REPO = existsSync(join(HERE, "..", "hooks", "run-hooks.mts"));
const HOOK_DIR = IN_REPO ? join(HERE, "..", "hooks") : HERE;
const RUNNER = join(HOOK_DIR, "run-hooks.mts");
const { withFileLock } = await import(pathToFileURL(join(HOOK_DIR, "lib-atomic.mts")).href);
const W = mkdtempSync(join(tmpdir(), "boot-arch-test-"));
let pass = 0; let fail = 0;
const check = (name, ok, detail = "") => { if (ok) { pass += 1; console.log("PASS  " + name); } else { fail += 1; console.log("FAIL  " + name + " :: " + String(detail).slice(0, 420)); } };
const invoke = (file, args = [], extra = {}) => spawnSync(process.execPath, [file, ...args], { encoding: "utf8", timeout: 15000, env: { ...process.env, ...extra } });
const resultLine = (stdout) => (stdout.split(/\r?\n/).find((l) => l.startsWith("DSH_HOOKS_RESULT ")) || "").slice("DSH_HOOKS_RESULT ".length);
const NAMES = ["patch-dsh-install-heal", "dsh-agua-patch", "patch-prompt-library-source-kind", "patch-pi-ai-output-clamp", "patch-subprocess-terminal-pid", "patch-dsh-live-compact", "patch-iot-seams-memo", "patch-dsh-ops"];

try {
  // M1 缺件是失败，不是 skip；退出码、摘要、结构化结果、持久日志必须一致。
  const home1 = join(W, "home1"); const dir1 = join(W, "no-hooks"); mkdirSync(dir1, { recursive: true });
  const m1 = invoke(RUNNER, [], { DSH_HOME: home1, DSH_RUN_HOOKS_DIR: dir1 });
  const all1 = m1.stdout + m1.stderr; const parsed1 = JSON.parse(resultLine(m1.stdout) || "{}");
  check("M1 missing hooks exit 1 with explicit diagnostic", m1.status === 1 && all1.includes("hook module missing") && all1.includes("hooks: 0/8 ok") && all1.includes("failed: patch-dsh-install-heal"), all1.slice(-500));
  check("M1b structured result marks all missing, never ok", parsed1.ok === false && parsed1.hooks?.length === 8 && parsed1.hooks.every((h) => h.code === 1 && h.missing === true), JSON.stringify(parsed1).slice(0, 300));
  const raw1 = join(home1, "launcher-backups", "run-hooks-last.log");
  check("M1c bounded raw log persisted for failed run", existsSync(raw1) && readFileSync(raw1, "utf8").includes("=== patch-dsh-ops code=1") && readFileSync(raw1, "utf8").includes("hook module missing"), raw1);

  // M2 全成功与坏返回：并行捕获互不串线；非数字返回不得被当作成功。
  const home2 = join(W, "home2"); const dir2 = join(W, "stubs"); mkdirSync(dir2, { recursive: true });
  for (const name of NAMES) writeFileSync(join(dir2, name + ".mts"), 'export async function run() { console.log("stub-' + name + '"); await new Promise((r) => setTimeout(r, 3)); return 0 }\n', "utf8");
  writeFileSync(join(dir2, "dsh-agua-patch.mts"), 'export async function run() { console.log("bad-return"); return undefined }\n', "utf8");
  const m2 = invoke(RUNNER, [], { DSH_HOME: home2, DSH_RUN_HOOKS_DIR: dir2 }); const all2 = m2.stdout + m2.stderr; const parsed2 = JSON.parse(resultLine(m2.stdout) || "{}");
  check("M2 undefined return becomes failure, other seven isolated", m2.status === 1 && all2.includes("non-numeric status: undefined") && parsed2.hooks.filter((h) => h.code === 0).length === 7 && parsed2.hooks.find((h) => h.name === "dsh-agua-patch")?.code === 1, all2.slice(-600));
  const raw2 = readFileSync(join(home2, "launcher-backups", "run-hooks-last.log"), "utf8");
  check("M2b ALS capture routes parallel logs to each hook and persists them", raw2.includes("[log] stub-patch-dsh-install-heal") && raw2.includes("[log] stub-patch-dsh-live-compact") && raw2.includes("[log] bad-return") && m2.stdout.includes("DSH_HOOKS_RESULT "), raw2.slice(0, 500));

  // L1 原生锁互斥：后到者必须等先到者完成并释放，且不遗留锁文件。
  const target = join(W, "shared.txt"); writeFileSync(target, "base", "utf8"); const order = [];
  const first = withFileLock(target, async () => { order.push("a-start"); await new Promise((r) => setTimeout(r, 80)); order.push("a-end"); return 1 }, { timeoutMs: 500 });
  await new Promise((r) => setTimeout(r, 15));
  const second = withFileLock(target, async () => { order.push("b"); return 2 }, { timeoutMs: 500 });
  const values = await Promise.all([first, second]);
  check("L1 second writer waits for first, returns intact", values[0] === 1 && values[1] === 2 && order.join(",") === "a-start,a-end,b" && !existsSync(target + ".hooks.lock"), JSON.stringify({ order, values }));
  // L2 新鲜锁超时：失败而不删别人的锁、不改目标；超龄锁可回收。
  const target2 = join(W, "timeout.txt"); writeFileSync(target2, "base", "utf8"); writeFileSync(target2 + ".hooks.lock", "foreign", "utf8"); const t0 = Date.now(); let timeoutError = "";
  try { await withFileLock(target2, () => "never", { timeoutMs: 45 }) } catch (e) { timeoutError = e.message }
  const waited = Date.now() - t0;
  check("L2 fresh foreign lock times out, untouched and not stolen", timeoutError.includes("timed out waiting for patch lock") && waited >= 35 && existsSync(target2 + ".hooks.lock") && readFileSync(target2, "utf8") === "base", JSON.stringify({ waited, timeoutError }));
  const old = new Date(Date.now() - 120000); utimesSync(target2 + ".hooks.lock", old, old); const recovered = await withFileLock(target2, () => "recovered", { timeoutMs: 80 });
  check("L2b stale lock recovered after holder loss", recovered === "recovered" && !existsSync(target2 + ".hooks.lock"), recovered);
  // L3 真实插件入口在读取前获取同一目标锁；持锁时快速失败，证明不是仅在库内自测。
  const target3 = join(W, "held-cordis.yml"); writeFileSync(target3, "fixture: only-lock-is-tested\n", "utf8"); writeFileSync(target3 + ".hooks.lock", "foreign", "utf8");
  const l3 = invoke(join(HOOK_DIR, "patch-dsh-ops.mts"), ["--only=always-loaded", "--check"], { DSH_CORDIS_PATCH: target3, DSH_PATCH_LOCK_TIMEOUT_MS: "60" }); const all3 = l3.stdout + l3.stderr;
  check("L3 real dsh-ops writer blocked by held cordis lock", l3.status === 1 && all3.includes("timed out waiting for patch lock") && all3.includes("always-loaded=FAIL") && readFileSync(target3, "utf8") === "fixture: only-lock-is-tested\n", all3.slice(-400));
  check("L3b failed waiter leaves foreign lock and target intact", existsSync(target3 + ".hooks.lock") && readFileSync(target3 + ".hooks.lock", "utf8") === "foreign", l3.stderr);
  // L4 真实并发：两个独立 Node 进程同时修同一份 cordis 副本；锁使第二个写者在新版本上重读，两个修复都必须保留。
  const realProfile = join(process.env.USERPROFILE || process.env.HOME || "", ".dsh", "profiles", "web", "cordis.patch.yml");
  const target4 = join(W, "concurrent-cordis.yml"); const backups4 = join(W, "backups4");
  if (existsSync(realProfile)) {
    const raw4 = readFileSync(realProfile, "utf8");
    const badAlways = raw4.replace(/^(\s*)alwaysLoaded:\s*\[[^\n]*$/m, '$1alwaysLoaded: ["grep"]');
    const oldSpine = /^- id: compaction-spine\r?\n/m.exec(badAlways); let seeded = "";
    if (oldSpine) { const rest = badAlways.slice(oldSpine.index + oldSpine[0].length); const nextTop = /^- /m.exec(rest); const part = nextTop ? rest.slice(0, nextTop.index) : rest; if (/^[ \t]+auto:[ \t]*false[ \t]*$/m.test(part)) seeded = badAlways.slice(0, oldSpine.index + oldSpine[0].length) + part.replace(/^([ \t]+)auto:[ \t]*false[ \t]*$/m, "$1auto: true") + rest.slice(part.length); }
    check("L4 setup: real cordis replicated with both managed settings broken", seeded !== "" && seeded !== raw4 && seeded.includes('alwaysLoaded: ["grep"]') && /auto: true/.test(seeded), "profile=" + realProfile);
    writeFileSync(target4, seeded, "utf8");
    const env4 = { ...process.env, DSH_CORDIS_PATCH: target4, DSH_BACKUP_DIR: backups4 };
    const runAsync = (file: string, args: string[]) => new Promise<{ code: number; out: string }>((resolve) => { const child = spawn(process.execPath, [file, ...args], { env: env4 }); let out = ""; child.stdout.on("data", (c) => { out += c }); child.stderr.on("data", (c) => { out += c }); child.on("error", (e) => resolve({ code: -1, out: out + e.message })); child.on("close", (code) => resolve({ code: code ?? -1, out })) });
    const [ra, rb] = await Promise.all([runAsync(join(HOOK_DIR, "patch-dsh-ops.mts"), ["--only=always-loaded"]), runAsync(join(HOOK_DIR, "patch-dsh-live-compact.mts"), ["--only=spine-auto"])]);
    const final4 = readFileSync(target4, "utf8"); const spineStart = final4.indexOf("- id: compaction-spine"); const spinePart = spineStart >= 0 ? final4.slice(spineStart, final4.indexOf("\n- ", spineStart + 1) >= 0 ? final4.indexOf("\n- ", spineStart + 1) : undefined) : "";
    check("L4a both real writers exit 0 under contention", ra.code === 0 && rb.code === 0 && /PATCH.*alwaysLoaded|PATCH \[ops-al\]/.test(ra.out) && rb.out.includes("PATCH [spine-auto]"), JSON.stringify({ ops: ra.out.slice(-260), live: rb.out.slice(-260) }));
    check("L4b final file retains alwaysLoaded repair AND spine auto=false", /^\s*alwaysLoaded:\s*\[[^\]]*"glob"[^\]]*"diff"[^\]]*\]\s*$/m.test(final4) && /^[ \t]+auto:[ \t]*false[ \t]*$/m.test(spinePart) && /^[ \t]+takeoverPresets:[ \t]*true[ \t]*$/m.test(spinePart) && !/\.hooks\.lock/.test(final4), JSON.stringify({ always: final4.match(/alwaysLoaded:[^\n]*/)?.[0], spine: spinePart.slice(0, 220) }));
  } else check("L4 setup: real cordis exists", false, realProfile);
} catch (error) { fail += 1; console.log("FAIL  harness threw :: " + (error?.stack || error)); } finally { rmSync(W, { recursive: true, force: true }); }
console.log("---- " + pass + " pass / " + fail + " fail");
process.exit(fail === 0 ? 0 : 1);
