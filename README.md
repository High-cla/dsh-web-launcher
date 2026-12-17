# dsh-launcher-kit

DeepSeek Harness（DSH）Web 启动器 `DSH-Web-Launcher.cmd` 及其**启动期补丁钩子**的版本化仓库。

运行位置不在本仓库：双击的是桌面上的 `DSH-Web-Launcher.cmd`，钩子脚本由启动器从 `%USERPROFILE%\.dsh\` 读取。
本仓库是这些文件的**源**；用 `deploy.cmd` 同步到运行位置（覆盖前自动备份到 `%USERPROFILE%\.dsh\launcher-backups\`）。

## 目录结构

| 路径 | 作用 | deploy.cmd 部署到 |
|---|---|---|
| `launcher/DSH-Web-Launcher.cmd` | 启动器：快路径 → 原生版本探测/TTL → 跑补丁钩子 → 启动 DSH Web；更新安装前才探测 npm cache | `%USERPROFILE%\Desktop\` |
| `launcher/dsh-web-boot.mts` | 引导器：`dsh --profile web --no-open`，抓取带 token 的登录 URL 再开浏览器 | `%USERPROFILE%\.dsh\` |
| `launcher/dsh-web-version.mts` | 版本探测：Node 24 原生 `fetch` + 每通道 TTL 缓存（默认 6h）；过期刷新，断网回退陈旧缓存，stdout 只输出版本 | `%USERPROFILE%\.dsh\` |
| `hooks/*.mts` | 8 个启动期补丁钩子（1 个安装自愈 + 7 个插件级补丁；一个插件一个入口）；每个导出可导入的 `run(argv)`，也可独立运行；`run-hooks.mts` 是单 Node 进程调度器，`lib-atomic.mts` 提供共享参数/文本原语与跨进程锁 | `%USERPROFILE%\.dsh\` |
| `tools/verify-launcher-channel.mts` | 干跑验证：沙箱副本 + 副作用替换，验证启动器三个分支 | `%USERPROFILE%\.dsh\` |
| `tools/test-*.mts`（9 个矩阵）+ `tools/run-tests.mts` | 并行编排全部矩阵：插件合并入口、安装自愈、ops 五项、启动架构/锁、原生版本缓存；每个测试使用独立 `mkdtemp` 夹具 | `%USERPROFILE%\.dsh\` |
| `retired/*.mts` | 已停止调用的脚本（含 2026-12-17 合并前的 7 个分项钩子；保留供追溯/回归，不部署）；运行位置的旧副本由 `deploy.cmd` 自动移入 `%USERPROFILE%\.dsh\launcher-backups\retired\` | — |
| `PATCHES.md` | 补丁台账：每条修什么、证据、复验命令、失效判据 | — |

## 启动流程

0. **快路径（2026-11-29）**：`node dsh-web-fastopen.mts` 校验 `%LOCALAPPDATA%\dsh-web\last-url.txt` 里的 token URL —— 返回 2xx/3xx 就直接开浏览器并 `exit /b 0`（实测 ~0.9s）；401 / 连接拒绝则继续下面的完整启动。`set DSH_WEB_FASTOPEN=0` 强制完整启动。
1. 读 `DSH_CHANNEL`（当前 `next`），先用 `dsh-web-version.mts` 查询 dist-tag：默认 6 小时 TTL 内直接读 `%USERPROFILE%\.dsh-web-update-cache.json`，零网络；过期才原生 `fetch`，失败用陈旧缓存或 `npm view` 回退。结果与 `%USERPROFILE%\.dsh-web-version` 的 `"<通道> <版本>"` 比对，不一致才安装。
   - 只有真正进入安装分支才 `npm config get cache` 并探测可写性；不可写回退 `%LOCALAPPDATA%\dsh-npm-cache`。版本检查命中的启动完全不启动 npm。
   - 标记带通道名：换通道即使版本串相同也会重新评估（版本可能跨通道回退）。
2. `node run-hooks.mts` 在**一个 Node 进程**中动态导入并运行 **8 个钩子 = 1 个安装自愈 + 7 个插件级补丁**。三梯队保持：`install-heal` 单独先跑 → 6 个目标互斥入口并行 → `dsh-ops` 收尾。2026-12-18 本机实测 `hooks: 8/8 ok in 65ms`（旧多进程中位 568ms）。缺件、导入失败或 `run()` 未返回数字均为 FAIL；末行 `DSH_HOOKS_RESULT {...}`，完整原始输出覆盖写入 `launcher-backups/run-hooks-last.log`；失败只告警不阻塞启动，但调度器非零退出。
   - `install-heal` 现在是**离线优先**：全局树缺包时先 `--offline --dry-run` 判定缓存够不够（约 7.5s，不写盘），够就纯缓存重装（实测 672 包 27s，不发网络请求），不够或没修好才回退在线 `--force`。断网也能自修。
   - `patch-dsh-live-compact` 是一个插件一个补丁的入口，内含 `gate`（改 `gate.js` 的 `PRESET_IDS`，让 live-compact 接管自建预设）与 `spine-auto`（profile 的 `compaction-spine` 保持 `auto: false` + `takeoverPresets: true`）。两项失败隔离，可 `--only gate|spine-auto`，`--check` 只读；`DSH_SPINE_AUTO=on` 跳过 spine-auto。
   - `patch-dsh-ops` 是 dsh-ops 的唯一入口，顺序分项执行：`always-loaded`（常驻 7 个 PTC API）→ `ptc-preset`（`ops-ptc` 预设四处本机化）→ `resident`（surface lock 常驻名单）→ `catalog-always-loaded`（catalog 模式兑现常驻）→ `user-index-cbm`（补齐 16 条 codebase-memory 目录条目）→ `compaction-command`（恢复宿主 `compaction` 组注册与官方 `/compact`）。一项失败不短路后续项，最终汇总，可 `--only=<分项>` 或 `--check`。
   - `patch-dsh-ops` 的 `ptc-preset` 分项把 `ops-ptc` 预设片段本机化（四处）：Windows 上补回官方 `bash`（`isolate.shell` 组 + `dsh-gitbash-shell/shell`，否则该预设只有 pwsh）、`compaction-basic` 显式 `auto: false` + `thresholdRatio: 0.85` 交棒 live-compact/bili（配套：`patch-dsh-live-compact` 的 `gate` 已把 `mcp-opt` / `ops-ptc` 等加入 `PRESET_IDS`）、delegation 组补 `tool-ralph`（`subagentProvider: spawn`、`maxRounds: 64`）、启用 `workflow-ptc` 作为 Ralph 的 `workflowEngine` 提供者（`tool-workflow` 仍 disabled）。`DSH_PTC_ALIGN=off` 可只补 bash。
   - `patch-dsh-ops` 的 `resident` 分项让 ops-ptc 的 surface lock 常驻 fastctx 5 个 + billion-context 活跃 7 个（`compress` / `decompress` / `search_context` / `acp_status` / `acp_cache` / `absorb` / `acp_read_original_image`），并剪掉旧版误注入、当前未注册的 `acp_retire` / `acp_restore` / `acp_rewrite`；其他自定义名字保留。改的是启动时加载的模块，需重启 DSH 才在新会话生效。
   - `patch-dsh-ops` 的 `compaction-command`（2026-12-18）只维护已装 `dsh-ops/lib/presets/ops-ptc/register.js` 的 `COMPACT_PLUGIN_KEEP`：把完整原始 `compaction` 组按序放回 `time-context` 与 `delegation` 之间，同步注释不再声称丢弃它。沿用 `ops-ptc.patch.yml` 原组：`compaction-basic` 仍 `auto:false`、`thresholdRatio:0.85`，恢复原生 `/compact`、压缩后端与原 `tool-result-pruner`（已知副作用，阈值/头尾不改），不开启自动压缩。只接受唯一原始块或唯一规范块；改后 `SKIP`，半补丁或上游注释漂移 `FAIL` 不动盘。备份独立、临时文件原子替换，不原地改写 pnpm store 硬链接对端。`DSH_OPS_REGISTER` 可覆盖测试目标，`--only=compaction-command` 可单查/单跑；真实命令需重启 DSH 后在一次性会话验证。
   - 另有一项 bili 降噪设置**不在钩子里**：`if not defined BILI_CONFLICT_SCAN set "BILI_CONFLICT_SCAN=0"`（写在启动器里）。环境变量必须进 dsh 进程，而钩子是子进程、改不了父进程 env；`~/.dsh/.env` 也不被 dsh 读取（见 [PATCHES.md](PATCHES.md) 第 8 条）。
3. `start "DSH-Web" node dsh-web-boot.mts`：引导器**直连** `node …/@deepseek-ai/dsh/lib/bin.js --profile web --no-open`（省掉 `bash -lc` 的 356ms login shell 与 npm shim；入口找不到才回退 bash）。dsh 只认带 token 的登录 URL，裸 `http://127.0.0.1:3080` 必然 401，所以由引导器抓 URL → 写 `last-url.txt` → 开浏览器（单一 opener，避免重复标签页）。

## 补丁为什么必须每次启动重打

`npm install -g @deepseek-ai/dsh` 会替换整个全局包树（含其 `node_modules` 里的依赖包），所有补丁随之消失。因此：

- 钩子一律幂等：已打则跳过并以 exit 0 结束；锚点找不到才 exit 1 并打印原因（明确失败优于静默失效）。
- 补丁只做**最小语义改动**，不改写上游逻辑，便于随版本重定位。
- 目标包缺失的钩子必须加文件存在性守卫，否则每次启动都打一行假警告——这类噪音会把真警告淹没。

## 验证

```bash
npm run typecheck                            # tsc --noEmit（渐进基线，见 README 性能与架构）
node tools\run-tests.mts                     # 自动发现并并行运行全部 9 个矩阵，逐文件保留完整失败输出
DSH_LAUNCHER=D:/git/dsh-launcher-kit/launcher/DSH-Web-Launcher.cmd node tools\verify-launcher-channel.mts
                                             # 部署前验证仓库启动器；部署后省略 DSH_LAUNCHER 验证桌面副本 —— 10 项
```

验证器把启动器复制到临时目录，用规则替换原生探测/回退 `npm view`、`npm install`、cache 探测、`start`、补丁钩子与 `pause`，再真跑 `cmd.exe`。10 项断言覆盖更新、跳过、换通道、原生+回退接线、快路径、单调度器、纯 ASCII、无碎片命令、无真实副作用。

`node tools\run-tests.mts` 当前 9 个文件、120 项断言全部通过；`test-boot-architecture` 13 项含缺件/坏返回、超时锁、真实双写者并发；`test-launcher-update` 8 项用本机回环 registry 验证 TTL/刷新/断网回退，不访问公网；其余为插件补丁矩阵与自愈分支；`test-ops-compaction` 17 项含真实原始块/动态 ESM 导入、硬链接 pnpm store 对端保护、独立备份与半补丁拒绝。测试只在 `mkdtemp` 夹具中写，退出时清理。

## 性能与架构（2026-12-18）

- **单 Node 调度**：8 个钩子全部导出 `run(argv)`，直接运行仍经 `isMainModule` 守卫走 CLI；runner 用动态 import 省去 8 次 Node 冷启动，三梯队并发语义不变。
- **并发写者读改写串行**：`patch-dsh-live-compact`（spine-auto）与 `patch-dsh-ops`（always-loaded）读写 `cordis.patch.yml` 前都拿同一目标旁的 `.hooks.lock`（原生 `fs.openSync(..., "wx")`）。先到者完成原子替换后释放，后到者重读；等锁超时失败不删别人的新鲜锁，30s 以上的陈旧锁才回收。runner 仍把两者排在不同梯队。
- **控制台捕获**：并行 `run()` 共享 `globalThis.console`，用 `AsyncLocalStorage` 分流到各自日志；失败完整打印，不截成 160 字符尾巴。
- **版本热路径**：TTL 命中只起一个轻量 Node；冷查询原生 `fetch` 替代 npm config + npm view 两次 CLI 冷启动；只有实际安装才探测缓存。默认 TTL 6h（环境变量 `DSH_UPDATE_TTL_MS` 可调，0=每次刷新），`DSH_UPDATE_CACHE` / `DSH_UPDATE_REGISTRY` / `DSH_UPDATE_TIMEOUT_MS` 便于隔离测试。
- **渐进类型门禁**：`npm run typecheck` 用 TS 5.9 + `erasableSyntaxOnly` 检查全部活动 `.mts`。历史脚本未做完整类型迁移，暂关闭 strict/noImplicitAny/strictNullChecks；共享原语与新边界已有可擦除注解，后续可逐文件收紧。


## 已知坑（都踩过）

- **干跑正则会漏匹配**：启动器里写的是 `call npm install  -g`（两个空格），写死单空格 `install -g` 会让干跑**真的执行一次全局安装**，进而把正在运行的服务端的 PTC runtime 路径打成悬空（`dsh-ptc-runtime-node/lib/process.js` MODULE_NOT_FOUND）。现在用 `install\s+-g`，并加了执行前门禁。
- **CRLF + 纯 ASCII**：`.cmd` 必须 CRLF（`file` 应报告 CRLF，CR 数等于行数）**且只能含 ASCII 字节**。`.mts` 在仓库里统一 LF；正文编辑工具可能把 `.cmd` 写成 LF，提交前用 `file` 与字节检查确认。
- **`.cmd` 里别写中文注释**：cmd.exe 按固定块读取批处理文件，UTF-8 多字节字符被切断后，碎片会被当成命令执行 —— 实测报 `'完整启动:' is not recognized`、`'不跑补丁:'`、`'��下次冷启动生效。'` 等。功能不受影响（后续命令照跑），但满屏噪声、且说明解析器已经错位。解释性中文写在 `README.md` / `PATCHES.md`；失败由 `verify-launcher-channel.mts` 的「启动器纯 ASCII」项拦下（负向对照：把注释改回中文 → `900 bytes > 0x7f` FAIL）。
- **转 CRLF 别逐行加 CR**：`perl -pi -e 's/\n/\r\n/'` 在已 CRLF 的行上会造出 `\r\r\n`（185 行 → 370 个 CR，`git diff` 变成整文件重写）。一次性 normalize 才对：`node -e "s.replace(/\r/g,'').replace(/\n/g,'\r\n')"`，再核对 `tr -cd '\015' | wc -c` 等于行数（`tr` 不解释 `\r`，写 `'\r'` 会变成数小写字母 r）、`file` 报 `with CRLF line terminators`。
- **快路径的 `last-url.txt` 会残留**：服务被 `taskkill` 杀掉时引导器来不及删文件。无害——每次启动都先校验（2xx/3xx 才复用），失效就覆盖。
- **patch 备份会堆积**：脚本在目标旁边留 `*.prepatch-bak` / `*.bak-*`，`launcher-backups/` 里另有历史副本，排查时先看它们判断「补丁是否曾经打过」。

## 回滚

1. 单文件：`%USERPROFILE%\.dsh\launcher-backups\` 里找 `*.pre-<原因>-<时间戳>` 覆盖回去。
2. 启动器：`copy /Y "%USERPROFILE%\.dsh\launcher-backups\DSH-Web-Launcher.cmd.pre-repo-*.bak" "%USERPROFILE%\Desktop\DSH-Web-Launcher.cmd"`。
3. 全局树被 `npm install -g` 打断时：重跑启动器（`install-heal` 钩子会校验并修复，**优先从 npm 缓存离线重装**，失败再联网），或手工 `npm install -g @deepseek-ai/dsh@0.3.0-rc.4`。想确认是否完好：`node %USERPROFILE%\.dsh\patch-dsh-install-heal.mts --check`（115ms，exit 1 = 需要修）。

## 环境

- Windows + Git for Windows bash（`C:\Program Files\Git\bin\bash.exe`）
- Node.js 24.x、npm 全局前缀 `%APPDATA%\npm`
- dsh profile `web`（启动器与引导器当前固定 `web`；换 profile 需同时改启动流程、`run-hooks.mts` 调度与合并钩子的 profile 参数/默认值）
