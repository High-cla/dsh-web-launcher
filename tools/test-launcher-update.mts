// test-launcher-update.mts — dsh-web-version.mts regression against a loopback registry (2026-12-18).
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
const HERE = dirname(fileURLToPath(import.meta.url));
const HELPER = existsSync(join(HERE, "..", "launcher", "dsh-web-version.mts")) ? join(HERE, "..", "launcher", "dsh-web-version.mts") : join(HERE, "dsh-web-version.mts");
const W = mkdtempSync(join(tmpdir(), "launcher-update-test-"));
const CACHE = join(W, "cache.json");
let pass = 0; let fail = 0; let requests = 0; let tag = "9.8.7-test";
const check = (name, ok, detail = "") => { if (ok) { pass += 1; console.log("PASS  " + name); } else { fail += 1; console.log("FAIL  " + name + " :: " + String(detail).slice(0, 360)); } };
const run = (channel = "next", extra: Record<string, string> = {}, cache = CACHE): Promise<{ code: number; out: string; err: string }> => new Promise((resolve) => {
  const env: NodeJS.ProcessEnv = { ...process.env, DSH_UPDATE_CACHE: cache, DSH_UPDATE_TTL_MS: "60000", DSH_UPDATE_TIMEOUT_MS: "5000", ...extra };
  const child = spawn(process.execPath, [HELPER, channel], { env });
  let out = ""; let err = ""; child.stdout.on("data", (c) => { out += c }); child.stderr.on("data", (c) => { err += c });
  child.on("error", (e) => resolve({ code: -1, out, err: err + e.message }));
  child.on("close", (code) => resolve({ code: code ?? -1, out: out.trim(), err }));
});
const server = createServer((req, res) => { requests += 1; if (req.url !== "/@deepseek-ai%2Fdsh") { res.writeHead(404); res.end("{}"); return } res.writeHead(200, { "content-type": "application/json" }); res.end(JSON.stringify({ name: "@deepseek-ai/dsh", "dist-tags": { next: tag, latest: "1.0.0" } })) });
await new Promise<void>((resolve, reject) => { server.once("error", reject); server.listen(0, "127.0.0.1", () => resolve()) });
const address = server.address(); if (address === null || typeof address === "string") throw new Error("loopback server did not bind a TCP port"); const port = address.port; const registry = "http://127.0.0.1:" + port;
try {
  const cold = await run("next", { DSH_UPDATE_REGISTRY: registry });
  check("U1 cold native fetch returns channel dist-tag", cold.code === 0 && cold.out === "9.8.7-test" && requests === 1, JSON.stringify({ cold, requests }));
  const cacheDoc = JSON.parse(readFileSync(CACHE, "utf8"));
  check("U2 cache records channel, version, timestamp", cacheDoc.channel === "next" && cacheDoc.version === "9.8.7-test" && Number.isFinite(cacheDoc.checkedAt) && Date.parse("2026-12-18T00:00:00Z") > 0, JSON.stringify(cacheDoc));
  tag = "9.8.8-test";
  const warm = await run("next", { DSH_UPDATE_REGISTRY: registry });
  check("U3 TTL hit serves old tag with zero registry request", warm.code === 0 && warm.out === "9.8.7-test" && requests === 1, JSON.stringify({ warm, requests }));
  const fresh = await run("next", { DSH_UPDATE_REGISTRY: registry, DSH_UPDATE_TTL_MS: "0" }); const doc2 = JSON.parse(readFileSync(CACHE, "utf8"));
  check("U4 TTL=0 refreshes from registry and replaces cache", fresh.code === 0 && fresh.out === "9.8.8-test" && requests === 2 && doc2.version === "9.8.8-test" && doc2.checkedAt >= cacheDoc.checkedAt, JSON.stringify({ fresh, requests, doc2 }));
  await new Promise((resolve) => server.close(resolve));
  const stale = await run("next", { DSH_UPDATE_REGISTRY: registry, DSH_UPDATE_TTL_MS: "0", DSH_UPDATE_TIMEOUT_MS: "300" });
  check("U5 registry down + stale cache returns last known tag with warning", stale.code === 0 && stale.out === "9.8.8-test" && /native check failed/.test(stale.err), JSON.stringify(stale));
  const miss = await run("next", { DSH_UPDATE_REGISTRY: registry, DSH_UPDATE_TTL_MS: "0", DSH_UPDATE_TIMEOUT_MS: "300" }, join(W, "missing-cache.json"));
  check("U6 registry down + no cache exits nonzero, no fabricated version", miss.code === 1 && miss.out === "" && !existsSync(join(W, "missing-cache.json")), JSON.stringify(miss));
  const other = await run("latest", { DSH_UPDATE_REGISTRY: registry, DSH_UPDATE_TIMEOUT_MS: "50" });
  check("U7 channel switch never consumes next cache", other.code === 1 && other.out === "", JSON.stringify(other));
  const bad = await run("../../bad", { DSH_UPDATE_REGISTRY: registry });
  check("U8 invalid channel rejected before cache/network", bad.code === 2 && bad.out === "" && requests === 2, JSON.stringify({ bad, requests }));
} catch (error) { fail += 1; console.log("FAIL  harness threw :: " + (error?.stack || error)); } finally { try { server.close() } catch {} rmSync(W, { recursive: true, force: true }); }
console.log("---- " + pass + " pass / " + fail + " fail"); process.exit(fail === 0 ? 0 : 1);
