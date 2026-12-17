// run-hooks.mts — 启动期补丁的单进程调度器（2026-12-18）。
// 钩子是可直接运行的 ESM 模块；这里动态导入其 run(argv)，不再为每个钩子 spawn 一个 Node 冷启动。
// 三梯队保持并发生命周期：install-heal 先跑（可能重装全局树）→ 六个目标互斥的插件入口并行 → dsh-ops 最后。
// 两个 cordis 写者仍串行，另由 lib-atomic 的跨进程目标锁保护独立运行；任一失败不阻塞 DSH 启动，但本进程必须非零退出。
import { AsyncLocalStorage } from "node:async_hooks";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { format } from "node:util";

const DSH_HOME = process.env.DSH_HOME || join(process.env.USERPROFILE || process.env.HOME || "", ".dsh");
const HOOK_DIR = process.env.DSH_RUN_HOOKS_DIR || (process.argv[1] ? dirname(fileURLToPath(pathToFileURL(process.argv[1]).href)) : dirname(fileURLToPath(import.meta.url)));
const FIRST = ["patch-dsh-install-heal"];
const REST = ["dsh-agua-patch", "patch-prompt-library-source-kind", "patch-pi-ai-output-clamp", "patch-subprocess-terminal-pid", "patch-dsh-live-compact", "patch-iot-seams-memo"];
const AFTER = ["patch-dsh-ops"];
// 并发 run 共享一个 globalThis.console；AsyncLocalStorage 把每条日志归属到对应钩子的收集器。
interface CapturedLine { level: string; text: string }
const logSink = new AsyncLocalStorage<CapturedLine[]>();
const originalConsole = { log: console.log.bind(console), info: console.info.bind(console), warn: console.warn.bind(console), error: console.error.bind(console) };
for (const level of Object.keys(originalConsole)) {
  console[level] = (...args) => { const sink = logSink.getStore(); if (sink) sink.push({ level, text: format(...args) }); else originalConsole[level](...args); };
}

async function runOne(name) {
  const file = join(HOOK_DIR, name + ".mts");
  const started = Date.now();
  if (!existsSync(file)) return { name, code: 1, missing: true, ms: Date.now() - started, lines: [{ level: "stderr", text: "hook module missing: " + file }] };
  let mod;
  try { mod = await import(pathToFileURL(file).href); }
  catch (error) { return { name, code: 1, ms: Date.now() - started, lines: [{ level: "stderr", text: "import failed: " + (error?.stack || String(error)) }] }; }
  if (typeof mod.run !== "function") return { name, code: 1, ms: Date.now() - started, lines: [{ level: "stderr", text: "module does not export run(argv): " + file }] };
  const captured = [];
  let code = 1;
  try {
    const value = await logSink.run(captured, () => mod.run([]));
    code = typeof value === "number" && Number.isFinite(value) ? value : 1;
    if (typeof value !== "number") captured.push({ level: "stderr", text: "run() returned non-numeric status: " + String(value) });
  } catch (error) {
    captured.push({ level: "stderr", text: error?.stack || String(error) });
    code = 1;
  }
  return { name, code, ms: Date.now() - started, lines: captured };
}

function display(r) {
  const texts = r.lines.map((l) => l.text);
  const summary = [...texts].reverse().find((t) => /^dsh-(ops|live-compact):/.test(t));
  const head = (texts[0] || "(no output)").replace(/\r?\n/g, " | ").slice(0, 132);
  console.log("  [" + (r.code === 0 ? "ok  " : "FAIL") + "] " + r.name.padEnd(34) + String(r.ms).padStart(4) + "ms  " + head);
  if (r.code === 0) { if (summary && summary !== texts[0]) console.log("         " + summary); return; }
  for (const l of r.lines) { for (const line of l.text.split(/\r?\n/)) console.error("         " + line); }
}

const t0 = Date.now();
const first = [];
for (const name of FIRST) first.push(await runOne(name));
const rest = await Promise.all(REST.map((name) => runOne(name)));
const after = [];
for (const name of AFTER) after.push(await runOne(name));
const results = [...first, ...rest, ...after];
for (const r of results) display(r);
const failed = results.filter((r) => r.code !== 0);
const okCount = results.length - failed.length;
const elapsedMs = Date.now() - t0;
console.log("  hooks: " + okCount + "/" + results.length + " ok in " + elapsedMs + "ms" + (failed.length ? " - failed: " + failed.map((r) => r.name).join(", ") : ""));
const result = { ok: failed.length === 0, elapsedMs, hooks: results.map((r) => ({ name: r.name, code: r.code, ms: r.ms, missing: r.missing === true, summary: [...r.lines].reverse().find((l) => /^dsh-(ops|live-compact):/.test(l.text))?.text })) };
console.log("DSH_HOOKS_RESULT " + JSON.stringify(result));
try {
  const logDir = join(DSH_HOME, "launcher-backups");
  mkdirSync(logDir, { recursive: true });
  const raw = [...results.flatMap((r) => ["=== " + r.name + " code=" + r.code + " ms=" + r.ms + (r.missing ? " missing" : ""), ...r.lines.map((l) => "[" + l.level + "] " + l.text)])].join("\n") + "\n";
  writeFileSync(join(logDir, "run-hooks-last.log"), raw, "utf8");
} catch (error) { console.error("WARN [run-hooks] could not persist last log: " + (error?.message || String(error))); }
process.exit(result.ok ? 0 : 1);
