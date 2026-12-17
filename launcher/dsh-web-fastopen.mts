// dsh-web-fastopen.mts — 已运行快路径：复用仍在监听、token 仍有效的服务，直接开浏览器。
// 为什么: 完整启动要 ~8s（钩子 + 插件装载 + MCP 握手）；本机实测复用只花 ~0.3s。
// 前提: dsh-web-boot.mts 在抓到 token URL 时把它写进 last-url.txt，服务退出时删掉该文件。
// 退出码: 0 = 已复用并打开浏览器（启动器应直接退出）; 1 = 没在跑/URL 失效/被禁用（启动器走完整启动）。
import { existsSync, readFileSync } from 'node:fs'
import { request } from 'node:http'
import { spawn } from 'node:child_process'
import { join } from 'node:path'

const DEFAULT_URL_FILE = join(process.env.LOCALAPPDATA || join(process.env.USERPROFILE || '.', 'AppData', 'Local'), 'dsh-web', 'last-url.txt')
const URL_FILE = process.env.DSH_WEB_URL_FILE || DEFAULT_URL_FILE

function bail(why) {
  if (process.env.DSH_WEB_FASTOPEN_VERBOSE) console.log('[fastopen] ' + why)
  process.exit(1)
}

// 默认启用；DSH_WEB_FASTOPEN=0 时强制完整启动（例如刚改过补丁、想重打一遍）。
if ((process.env.DSH_WEB_FASTOPEN || '').trim() === '0') bail('disabled by DSH_WEB_FASTOPEN=0')
if (!existsSync(URL_FILE)) bail('no ' + URL_FILE)

const raw = readFileSync(URL_FILE, 'utf8').trim()
if (!/^https?:\/\/[^\s]+\?token=[A-Za-z0-9_-]+$/.test(raw)) bail('url file has no token url')

let target
try { target = new URL(raw) } catch { bail('url file is not a url') }

function probe(url: URL): Promise<number> {
  return new Promise((resolve) => {
    const req = request({
      protocol: url.protocol,
      hostname: url.hostname,
      port: url.port,
      path: url.pathname + url.search,
      method: 'GET',
      timeout: Number(process.env.DSH_WEB_FASTOPEN_TIMEOUT_MS || 1500),
    }, (res) => { res.resume(); resolve(res.statusCode || 0) })
    req.on('timeout', () => { req.destroy(); resolve(0) })
    req.on('error', () => resolve(0))
    req.end()
  })
}

// 200 = 直接返回页面；303 是 dsh 认证通过后跳到应用根（实测本机就是 303），所以 2xx/3xx 都算活着。
// 4xx/5xx/0 = token 失效或服务已停 → 退回完整启动（顺手的自愈：旧 URL 文件会被新启动覆盖）。
const status = await probe(target)
if (!(status >= 200 && status < 400)) bail('probe returned ' + status + ' (stale token or server stopped)')

const noOpen = (process.env.DSH_WEB_FASTOPEN_NOOPEN || '').trim() === '1'
try {
  // 测试用: DSH_WEB_FASTOPEN_NOOPEN=1 只验证不弹窗。
  if (!noOpen) {
    spawn('cmd', ['/c', 'start', '', raw], { detached: true, stdio: 'ignore', windowsHide: true }).unref()
  }
} catch (error) {
  console.log('[fastopen] could not open the browser: ' + error.message)
  console.log('[fastopen] open this URL manually: ' + raw)
  process.exit(1)
}
console.log('[fastopen] reused the running server on port ' + (target.port || '80') + ' (HTTP ' + status + ') - ' + (noOpen ? 'NOOPEN (validated only, browser not opened)' : 'opened the login URL'))
process.exit(0)