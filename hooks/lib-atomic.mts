// lib-atomic.mts — 启动期补丁的共享基础原语（2026-12-18）。
// 原生 fs 优先：小文件用同步写 + 同目录 rename；跨进程互斥用 O_EXCL 锁文件（无第三方依赖）。
import { closeSync, openSync, realpathSync, rmSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";

export class PatchError extends Error {
  readonly label: string;
  constructor(label: string, message: string) { super(message); this.label = label }
}
export function errorText(error: unknown): string { return error instanceof Error ? error.message : String(error) }
export function argValue(argv: string[], flag: string): string | undefined {
  const at = argv.indexOf(flag);
  if (at >= 0) return argv[at + 1];
  const prefix = flag + "=";
  const hit = argv.find((arg) => arg.startsWith(prefix));
  return hit === undefined ? undefined : hit.slice(prefix.length);
}
export function backupStamp(date = new Date()): string { return date.toISOString().replace(/[-:.]/g, "") }
export interface SplitText { eol: "\r\n" | "\n"; trailing: boolean; lines: string[] }
export function splitText(text: string): SplitText {
  const eol: "\r\n" | "\n" = text.includes("\r\n") ? "\r\n" : "\n";
  const trailing = /\r?\n$/.test(text) || text === "";
  const body = text.replace(/\r?\n$/, "");
  return { eol, trailing, lines: body === "" ? [] : body.split(/\r?\n/) };
}
export function indentOf(line: string): string { return /^(\s*)/.exec(line)?.[1] ?? "" }
export function findTopLevelBlock(lines: string[], id: string): { start: number; end: number } | null {
  const safe = id.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const idRe = new RegExp("^-\\s*id:\\s*[\x27\x22]?" + safe + "[\x27\x22]?\\s*$");
  let start = -1;
  for (let i = 0; i < lines.length; i += 1) { if (idRe.test(lines[i].trim())) { start = i; break } }
  if (start < 0) return null;
  let end = lines.length;
  for (let i = start + 1; i < lines.length; i += 1) { if (/^-\s/.test(lines[i])) { end = i; break } }
  return { start, end };
}
export function isMainModule(moduleUrl: string | URL): boolean {
  const entry = process.argv[1];
  if (!entry) return false;
  try {
    const norm = (p: string): string => { const r = realpathSync.native(p); return process.platform === "win32" ? r.toLowerCase() : r };
    return norm(entry) === norm(fileURLToPath(moduleUrl));
  } catch { return false }
}
export interface LockOptions { timeoutMs?: number; staleMs?: number }
/** 跨进程协作锁：与具体补丁的备份/回读策略正交，只负责让同一目标的读改写串行。 */
export async function withFileLock<T>(target: string, fn: () => T | Promise<T>, options: LockOptions = {}): Promise<T> {
  const timeoutMs = options.timeoutMs ?? (Number(process.env.DSH_PATCH_LOCK_TIMEOUT_MS) || 5000);
  const staleMs = options.staleMs ?? 30000;
  const lock = target + ".hooks.lock";
  const started = Date.now();
  let fd: number | undefined;
  while (fd === undefined) {
    try {
      fd = openSync(lock, "wx");
      writeFileSync(fd, String(process.pid));
    } catch (error) {
      if ((error as NodeJS.ErrnoException)?.code !== "EEXIST") throw error;
      try { if (Date.now() - statSync(lock).mtimeMs > staleMs) { rmSync(lock, { force: true }); continue } } catch {}
      if (Date.now() - started >= timeoutMs) throw new Error("timed out waiting for patch lock " + lock);
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
  }
  try { return await fn() }
  finally { try { closeSync(fd) } catch {} try { unlinkSync(lock) } catch {} }
}
