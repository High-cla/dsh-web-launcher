// dsh-web-version.mts — launcher update probe. stdout: one dist-tag version only; diagnostics: stderr.
// Node 24 native fetch replaces two npm CLI startups on the hot path. A per-channel TTL cache removes even the HTTP roundtrip.
const channel = process.argv[2] || "";
const channelOk = /^[a-z][a-z0-9-]{0,31}$/.test(channel);
if (!channelOk) { console.error("invalid channel"); process.exit(2); }
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
const homeDir = process.env.USERPROFILE || process.env.HOME || ".";
const cacheFile = process.env.DSH_UPDATE_CACHE || join(homeDir, ".dsh-web-update-cache.json");
const defaultTtl = 6 * 60 * 60 * 1000;
const ttl = process.env.DSH_UPDATE_TTL_MS !== undefined && Number.isFinite(Number(process.env.DSH_UPDATE_TTL_MS)) && Number(process.env.DSH_UPDATE_TTL_MS) >= 0 ? Number(process.env.DSH_UPDATE_TTL_MS) : defaultTtl;
const timeoutMs = Math.min(Math.max(Number(process.env.DSH_UPDATE_TIMEOUT_MS) || 5000, 50), 30000);
const versionOk = (v) => typeof v === "string" && /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(v);
const now = Date.now();
let cached = null;
try {
  const parsed = JSON.parse(readFileSync(cacheFile, "utf8"));
  if (parsed && parsed.channel === channel && versionOk(parsed.version) && Number.isFinite(parsed.checkedAt)) cached = parsed;
} catch {}
if (cached && now - cached.checkedAt >= 0 && now - cached.checkedAt < ttl) { console.log(cached.version); process.exit(0); }
const registry = (process.env.DSH_UPDATE_REGISTRY || process.env.npm_config_registry || process.env.NPM_CONFIG_REGISTRY || "https://registry.npmjs.org").replace(/\/+$/, "");
const endpoint = registry + "/@deepseek-ai%2Fdsh";
let latest;
try {
  const response = await fetch(endpoint, { headers: { accept: "application/vnd.npm.install-v1+json" }, signal: AbortSignal.timeout(timeoutMs) });
  if (!response.ok) throw new Error("registry HTTP " + response.status);
  const doc = await response.json();
  latest = doc?.["dist-tags"]?.[channel];
  if (!versionOk(latest)) throw new Error("dist-tag missing or invalid: " + channel);
} catch (error) {
  const reason = error?.name === "TimeoutError" ? "timeout" : (error?.message || String(error));
  if (cached) { console.error("[version] native check failed (" + reason + "); using stale cache " + cached.version); console.log(cached.version); process.exit(0); }
  console.error("[version] native check failed: " + reason); process.exit(1);
}
const stamp = Date.now();
try {
  mkdirSync(dirname(cacheFile), { recursive: true });
  const tmp = cacheFile + ".tmp-" + process.pid;
  try { writeFileSync(tmp, JSON.stringify({ channel, version: latest, checkedAt: stamp }) + "\n", "utf8"); renameSync(tmp, cacheFile); }
  catch (error) { try { rmSync(tmp, { force: true }); } catch {} throw error; }
} catch (error) { console.error("[version] cache write failed (answer still valid): " + (error?.message || String(error))); }
console.log(latest);
