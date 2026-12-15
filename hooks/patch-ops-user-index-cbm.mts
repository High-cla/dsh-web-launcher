#!/usr/bin/env node
// patch-ops-user-index-cbm.mts — keep the 16 codebase-memory catalog entries in ops-tools.user.json (idempotent startup hook, 2026-12-15)
//
// Why: the dsh-ops catalog wizard rewrites toolIndexFile as a whole, dropping hand-added
// codebase-memory MCP host entries. This hook appends missing entries by id at startup
// without overwriting a same-id entry the user already customized.
// Idempotent: all 16 ids present -> SKIP exit 0; --check -> exit 1 if any is missing.
// Missing target file -> SKIP. Invalid JSON/shape -> FAIL exit 1 without modifying the file.
// Backs up to launcher-backups/, writes a sibling temp file, renames, then re-reads/validates.
// Env overrides: DSH_OPS_USER_INDEX, DSH_BACKUP_DIR, DSH_HOME.
import { copyFileSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const CHECK = process.argv.includes('--check')
const HOME = process.env.USERPROFILE || process.env.HOME || ''
const DSH_HOME = process.env.DSH_HOME || join(HOME, '.dsh')
const TARGET = process.env.DSH_OPS_USER_INDEX || join(DSH_HOME, 'ops-tools.user.json')
const BACKUP_DIR = process.env.DSH_BACKUP_DIR || join(DSH_HOME, 'launcher-backups')
const ENTRIES = [
  { id: 'cbm-index-repository', name: 'Index Repository', description: 'Index a repository and report coverage gaps; async or wait for completion.', kind: 'host', target: 'mcp__codebase_memory__index_repository' },
  { id: 'cbm-search-graph', name: 'Search Graph', description: 'Find symbols by BM25, regex, or semantic query with graph relation rows.', kind: 'host', target: 'mcp__codebase_memory__search_graph' },
  { id: 'cbm-query-graph', name: 'Query Graph', description: 'Run read-only Cypher for multi-hop, aggregation, and cross-service analysis.', kind: 'host', target: 'mcp__codebase_memory__query_graph' },
  { id: 'cbm-trace-path', name: 'Trace Path', description: 'Trace callers, callees, data flow, or cross-service paths with continuations.', kind: 'host', target: 'mcp__codebase_memory__trace_path' },
  { id: 'cbm-get-code-snippet', name: 'Get Code Snippet', description: "Read a search_graph symbol's source or outline; auto-bound or up to 500 lines.", kind: 'host', target: 'mcp__codebase_memory__get_code_snippet' },
  { id: 'cbm-get-file-outline', name: 'Get File Outline', description: "List a file's declarations with label filter and exact paging.", kind: 'host', target: 'mcp__codebase_memory__get_file_outline' },
  { id: 'cbm-get-graph-schema', name: 'Get Graph Schema', description: 'Show node-label and edge-type counts; diagnostics=full lists properties.', kind: 'host', target: 'mcp__codebase_memory__get_graph_schema' },
  { id: 'cbm-compare-graphs', name: 'Compare Graphs', description: 'Compare two indexed snapshots for stable node and edge additions/removals.', kind: 'host', target: 'mcp__codebase_memory__compare_graphs' },
  { id: 'cbm-get-architecture', name: 'Get Architecture', description: 'Get bounded static architecture; optionally add behavior evidence.', kind: 'host', target: 'mcp__codebase_memory__get_architecture' },
  { id: 'cbm-search-code', name: 'Search Code', description: 'Graph-ranked text search returning symbols, source, or file paths.', kind: 'host', target: 'mcp__codebase_memory__search_code' },
  { id: 'cbm-list-projects', name: 'List Projects', description: 'List indexed projects with stable paging; stats includes graph sizes.', kind: 'host', target: 'mcp__codebase_memory__list_projects' },
  { id: 'cbm-index-status', name: 'Index Status', description: 'Report project readiness, counts, root, watch state, and coverage gaps.', kind: 'host', target: 'mcp__codebase_memory__index_status' },
  { id: 'cbm-check-index-coverage', name: 'Check Index Coverage', description: 'Check exact-path coverage and freshness; needs paths or scopes.', kind: 'host', target: 'mcp__codebase_memory__check_index_coverage' },
  { id: 'cbm-detect-changes', name: 'Detect Changes', description: 'Map a Git diff to changed files and impact; page with snapshots.', kind: 'host', target: 'mcp__codebase_memory__detect_changes' },
  { id: 'cbm-manage-adr', name: 'Manage ADR', description: "Outline, read, or replace a project's architecture decision records.", kind: 'host', target: 'mcp__codebase_memory__manage_adr' },
  { id: 'cbm-ingest-traces', name: 'Ingest Traces', description: 'Record observed runtime call paths so the graph shows real routes.', kind: 'host', target: 'mcp__codebase_memory__ingest_traces' },
]

if (!existsSync(TARGET)) {
  console.log('SKIP  [ops-user-index-cbm] target missing: ' + TARGET)
  process.exit(0)
}
let doc
try {
  doc = JSON.parse(readFileSync(TARGET, 'utf8'))
} catch (error) {
  console.error('FAIL  [ops-user-index-cbm] invalid JSON in ' + TARGET + ': ' + (error instanceof Error ? error.message : String(error)))
  process.exit(1)
}
if (doc === null || typeof doc !== 'object' || Array.isArray(doc) || !Array.isArray(doc.tools) || (doc.version !== 1 && doc.version !== 2)) {
  console.error('FAIL  [ops-user-index-cbm] expected an object with version 1|2 and a tools array: ' + TARGET)
  process.exit(1)
}
const ids = new Set(doc.tools.filter(item => item !== null && typeof item === 'object' && typeof item.id === 'string').map(item => item.id))
const missing = ENTRIES.filter(entry => !ids.has(entry.id))
if (missing.length === 0) {
  console.log('SKIP  [ops-user-index-cbm] all 16 codebase-memory catalog entries already present')
  process.exit(0)
}
if (CHECK) {
  console.log('NEED  [ops-user-index-cbm] add ' + missing.map(entry => entry.id).join(', ') + ' to ' + TARGET)
  process.exit(1)
}
const updated = { ...doc, version: 2, tools: [...doc.tools, ...missing] }
const text = JSON.stringify(updated, null, 2) + '\n'
mkdirSync(BACKUP_DIR, { recursive: true })
const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z')
const backup = join(BACKUP_DIR, 'ops-tools.user.json.pre-ops-user-index-cbm-' + stamp)
copyFileSync(TARGET, backup)
const tmp = TARGET + '.tmp-ops-user-index-cbm-' + process.pid
writeFileSync(tmp, text, 'utf8')
try {
  renameSync(tmp, TARGET)
} catch (error) {
  rmSync(tmp, { force: true })
  console.error('FAIL  [ops-user-index-cbm] rename failed: ' + (error instanceof Error ? error.message : String(error)))
  process.exit(1)
}
try {
  const back = JSON.parse(readFileSync(TARGET, 'utf8'))
  const backIds = new Set(back.tools.filter(item => item !== null && typeof item === 'object' && typeof item.id === 'string').map(item => item.id))
  if (back.version !== 2 || ENTRIES.some(entry => !backIds.has(entry.id))) throw new Error('read-back missing entries')
} catch (error) {
  copyFileSync(backup, TARGET)
  console.error('FAIL  [ops-user-index-cbm] read-back validation failed; restored ' + backup + ': ' + (error instanceof Error ? error.message : String(error)))
  process.exit(1)
}
console.log('PATCH [ops-user-index-cbm] added ' + missing.length + ' entries to ' + TARGET + '; backup: ' + backup)
