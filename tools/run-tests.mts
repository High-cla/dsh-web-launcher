// run-tests.mts — run every test-*.mts in this directory concurrently, isolate failures, aggregate the exit code.
import { spawn } from "node:child_process";
import { readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
const HERE = dirname(fileURLToPath(import.meta.url));
const files = readdirSync(HERE).filter((name) => /^test-.*\.mts$/.test(name)).sort();
interface Outcome { name: string; code: number; ms: number; out: string }
const runOne = (name: string): Promise<Outcome> => new Promise((resolve) => {
  const started = Date.now(); const child = spawn(process.execPath, [join(HERE, name)], { cwd: dirname(HERE), env: process.env, windowsHide: true });
  let out = ""; child.stdout.on("data", (c) => { out += String(c) }); child.stderr.on("data", (c) => { out += String(c) });
  child.on("error", (error) => resolve({ name, code: -1, ms: Date.now() - started, out: out + error.message }));
  child.on("close", (code) => resolve({ name, code: code ?? -1, ms: Date.now() - started, out }));
});
const t0 = Date.now(); const outcomes = await Promise.all(files.map(runOne));
for (const r of outcomes) {
  const tail = r.out.trim().split(/\r?\n/).filter(Boolean).reverse().find((l) => /pass|fail|PASS|FAIL|全部通过/.test(l)) || "(no summary)";
  console.log("[" + (r.code === 0 ? "ok  " : "FAIL") + "] " + r.name.padEnd(40) + String(r.ms).padStart(5) + "ms  " + tail.slice(0, 100));
  if (r.code !== 0) for (const line of r.out.trimEnd().split(/\r?\n/)) console.log("       " + line);
}
const failed = outcomes.filter((r) => r.code !== 0);
console.log("tests: " + (outcomes.length - failed.length) + "/" + outcomes.length + " files ok in " + (Date.now() - t0) + "ms" + (failed.length ? " - failed: " + failed.map((r) => r.name).join(", ") : ""));
process.exit(failed.length === 0 ? 0 : 1);
