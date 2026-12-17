# dsh-launcher-kit

DeepSeek Harness（DSH）Web 启动器 `DSH-Web-Launcher.cmd` 及其**启动期补丁钩子**的版本化仓库。

运行位置不在本仓库：双击的是桌面上的 `DSH-Web-Launcher.cmd`，钩子脚本由启动器从 `%USERPROFILE%\.dsh\` 读取。
本仓库是这些文件的**源**；用 `deploy.cmd` 同步到运行位置（覆盖前自动备份到 `%USERPROFILE%\.dsh\launcher-backups\`）。

## 目录结构

| 路径 | 作用 | deploy.cmd 部署到 |
|---|---|---|
| `launcher/DSH-Web-Launcher.cmd` | 启动器：更新检查 → 跑补丁钩子 → 启动 DSH Web | `%USERPROFILE%\Desktop\` |
| `launcher/dsh-web-boot.mts` | 引导器：`dsh --profile web --no-open`，抓取带 token 的登录 URL 再开浏览器 | `%USERPROFILE%\.dsh\` |
| `hooks/*.mts` | 8 个启动期补丁钩子（1 个安装自愈 + 7 个插件级补丁；一个插件一个入口）+ `run-hooks.mts` 并行入口，全部幂等，`npm install -g` 覆盖后自动重打 | `%USERPROFILE%\.dsh\` |
| `tools/verify-launcher-channel.mts` | 干跑验证：沙箱副本 + 副作用替换，验证启动器三个分支 | `%USERPROFILE%\.dsh\` |
| `tools/test-*.mts`（6 个矩阵） | 钩子分支矩阵：`test-dsh-plugin-patches` / `test-install-heal` / `test-ops-always-loaded` / `test-ops-resident` / `test-ops-catalog-always-loaded` / `test-ops-user-index-cbm`；stub npm 或临时副本/JSON，不联网、不动真树 | `%USERPROFILE%\.dsh\` |
| `retired/*.mts` | 已停止调用的脚本（含 2026-12-17 合并前的 7 个分项钩子；保留供追溯/回归，不部署）；运行位置的旧副本由 `deploy.cmd` 自动移入 `%USERPROFILE%\.dsh\launcher-backups\retired\` | — |
| `PATCHES.md` | 补丁台账：每条修什么、证据、复验命令、失效判据 | — |

## 启动流程

0. **快路径（2026-11-29）**：`node dsh-web-fastopen.mts` 校验 `%LOCALAPPDATA%\dsh-web\last-url.txt` 里的 token URL —— 返回 2xx/3xx 就直接开浏览器并 `exit /b 0`（实测 ~0.9s）；401 / 连接拒绝则继续下面的完整启动。`set DSH_WEB_FASTOPEN=0` 强制完整启动。
1. 读 `DSH_CHANNEL`（当前 `next`），用 `npm view` 取版本，与标记文件 `%USERPROFILE%\.dsh-web-version`（内容 `"<通道> <版本>"`）比对；不一致才 `npm install -g @deepseek-ai/dsh@<版本>` 并回写标记。
   - npm cache 不可写时探测并退回 `%LOCALAPPDATA%\dsh-npm-cache`（探测失败只是跳过更新，不阻塞启动）。
   - 标记带通道名：换通道即使版本串相同也会重新评估（版本可能跨通道回退）。
2. `node run-hooks.mts` 一次跑完 **8 个钩子 = 1 个安装自愈 + 7 个插件级补丁**（历史基线 647ms → 并行化约 200ms；2026-12-17 合并后复核 `8/8 ok in 533ms`）。三个梯队：先单独跑 `install-heal`（唯一可能整树重装，重装会擦掉其后钩子打的补丁）→ 6 个目标互不相交的钩子并行 → 最后串行跑 `patch-dsh-ops`。`patch-dsh-live-compact` 与 `patch-dsh-ops` 都会写 profile 的 `cordis.patch.yml`，所以后者必须等前者结束，防止两个重写者互相覆盖。全部幂等，任一失败只告警、不阻塞启动。
   - `install-heal` 现在是**离线优先**：全局树缺包时先 `--offline --dry-run` 判定缓存够不够（约 7.5s，不写盘），够就纯缓存重装（实测 672 包 27s，不发网络请求），不够或没修好才回退在线 `--force`。断网也能自修。
   - `patch-dsh-live-compact` 是一个插件一个补丁的入口，内含 `gate`（改 `gate.js` 的 `PRESET_IDS`，让 live-compact 接管自建预设）与 `spine-auto`（profile 的 `compaction-spine` 保持 `auto: false` + `takeoverPresets: true`）。两项失败隔离，可 `--only gate|spine-auto`，`--check` 只读；`DSH_SPINE_AUTO=on` 跳过 spine-auto。
   - `patch-dsh-ops` 是 dsh-ops 的唯一入口，顺序分项执行：`always-loaded`（常驻 7 个 PTC API）→ `ptc-preset`（`ops-ptc` 预设四处本机化）→ `resident`（surface lock 常驻名单）→ `catalog-always-loaded`（catalog 模式兑现常驻）→ `user-index-cbm`（补齐 16 条 codebase-memory 目录条目）。一项失败不短路后续项，最终汇总，可 `--only=<分项>` 或 `--check`。
   - `patch-dsh-ops` 的 `ptc-preset` 分项把 `ops-ptc` 预设片段本机化（四处）：Windows 上补回官方 `bash`（`isolate.shell` 组 + `dsh-gitbash-shell/shell`，否则该预设只有 pwsh）、`compaction-basic` 显式 `auto: false` + `thresholdRatio: 0.85` 交棒 live-compact/bili（配套：`patch-dsh-live-compact` 的 `gate` 已把 `mcp-opt` / `ops-ptc` 等加入 `PRESET_IDS`）、delegation 组补 `tool-ralph`（`subagentProvider: spawn`、`maxRounds: 64`）、启用 `workflow-ptc` 作为 Ralph 的 `workflowEngine` 提供者（`tool-workflow` 仍 disabled）。`DSH_PTC_ALIGN=off` 可只补 bash。
   - `patch-dsh-ops` 的 `resident` 分项让 ops-ptc 的 surface lock 常驻 fastctx 5 个 + billion-context 活跃 7 个（`compress` / `decompress` / `search_context` / `acp_status` / `acp_cache` / `absorb` / `acp_read_original_image`），并剪掉旧版误注入、当前未注册的 `acp_retire` / `acp_restore` / `acp_rewrite`；其他自定义名字保留。改的是启动时加载的模块，需重启 DSH 才在新会话生效。
   - 另有一项 bili 降噪设置**不在钩子里**：`if not defined BILI_CONFLICT_SCAN set "BILI_CONFLICT_SCAN=0"`（写在启动器里）。环境变量必须进 dsh 进程，而钩子是子进程、改不了父进程 env；`~/.dsh/.env` 也不被 dsh 读取（见 [PATCHES.md](PATCHES.md) 第 8 条）。
3. `start "DSH-Web" node dsh-web-boot.mts`：引导器**直连** `node …/@deepseek-ai/dsh/lib/bin.js --profile web --no-open`（省掉 `bash -lc` 的 356ms login shell 与 npm shim；入口找不到才回退 bash）。dsh 只认带 token 的登录 URL，裸 `http://127.0.0.1:3080` 必然 401，所以由引导器抓 URL → 写 `last-url.txt` → 开浏览器（单一 opener，避免重复标签页）。

## 补丁为什么必须每次启动重打

`npm install -g @deepseek-ai/dsh` 会替换整个全局包树（含其 `node_modules` 里的依赖包），所有补丁随之消失。因此：

- 钩子一律幂等：已打则跳过并以 exit 0 结束；锚点找不到才 exit 1 并打印原因（明确失败优于静默失效）。
- 补丁只做**最小语义改动**，不改写上游逻辑，便于随版本重定位。
- 目标包缺失的钩子必须加文件存在性守卫，否则每次启动都打一行假警告——这类噪音会把真警告淹没。

## 验证

```bash
node tools\verify-launcher-channel.mts        # 启动器干跑，1.2s，无网络、无真实安装/启动 —— 10 项
node tools\test-install-heal.mts              # 自愈钩子分支矩阵，数秒，stub npm —— 8 项
node tools\test-ops-always-loaded.mts         # alwaysLoaded 钩子分支矩阵，临时副本 —— 21 项
node tools\test-ops-resident.mts              # surface-lock 常驻名单：补缺 + 剪除 RETIRED + 保留外来名 —— 13 项
node tools\test-ops-user-index-cbm.mts        # cbm 用户目录补齐矩阵，临时 JSON —— 12 项
node tools\test-ops-catalog-always-loaded.mts # catalog alwaysLoaded 三处改写矩阵，临时副本 —— 9 项
node tools\test-dsh-plugin-patches.mts        # 插件级入口：live-compact gate/spine 与 dsh-ops 分项隔离，临时副本 —— 16 项
```

验证器把启动器复制到临时目录，用规则把 `npm install` / `start` / 补丁钩子 / `pause` 全部替换成 `echo`，再真跑 `cmd.exe`，断言（**10 项**）：无标记走更新分支、标记匹配则跳过、换通道不被旧标记挡住、取版本命令带 `@%DSH_CHANNEL%`、快路径已接线、钩子已并行化、沙箱无真实副作用、**启动器纯 ASCII**、**无碎片命令执行**（`is not recognized`）。

ops 的三套矩阵分别在临时 `surface-lock.js` / `ops-tools.user.json` / `publication-ptc.js` 上调用 `patch-dsh-ops.mts --only=<分项>`，断言退出码、改写形态、幂等 SKIP、备份与异常时不写盘。`test-ops-catalog-always-loaded` 与 `test-ops-user-index-cbm` 是回归护栏；`test-ops-resident` 覆盖 2026-12-17 的名单校正（旧钩子 6 pass / 7 fail → 校正后 13 pass / 0 fail）。`test-dsh-plugin-patches` 覆盖两个新插件级入口：live-compact 的 gate/spine-auto 检查、应用、幂等、修坏值与 `DSH_SPINE_AUTO=on`，以及默认/`--only` 分项调度、失败不短路、未知 `--only` 拒绝且无副作用。部署后的运行时副本在 `~/.dsh/` 也能直接跑（测试自动在仓库 `hooks/` 与同目录运行时副本之间定位钩子）。`ptc-preset` 的写入路径另用审计留存的纯净 `ops-ptc.patch.yml` 验证过：改后与已生效的本机文件逐字节一致，备份在临时目录。

`test-install-heal.mts` 用 stub `npm.cmd` 覆盖自愈钩子的六种处境（真树/破树/只打印/离线成功/预检失败回退在线/关闭离线），断言命令序列与最终结论，全程不联网、不动真树。运行干跑时内部固定 `DSH_WEB_FASTOPEN=0`（否则被替换成 echo 的快路径调用会留下 errorlevel 0，启动器提前 `exit /b 0`）。

**执行前有 fail-closed 门禁**：替换后若仍残留真实 `npm install` / `start` / 钩子 `node` 调用 / `pause`，直接 `exit 1` 拒绝执行（旧版只在跑完后报告泄漏）。

## 已知坑（都踩过）

- **干跑正则会漏匹配**：启动器里写的是 `call npm install  -g`（两个空格），写死单空格 `install -g` 会让干跑**真的执行一次全局安装**，进而把正在运行的服务端的 PTC runtime 路径打成悬空（`dsh-ptc-runtime-node/lib/process.js` MODULE_NOT_FOUND）。现在用 `install\s+-g`，并加了执行前门禁。
- **CRLF + 纯 ASCII**：`.cmd` 必须 CRLF（仓库里保持 122 个 CR = 行数）**且只能含 ASCII 字节**。`.mts` 在仓库里统一 LF；正文编辑工具会把 `.cmd` 整篇改写成 LF，node 两种都能跑，但 cmd 解析器对 EOL 敏感，部署前必须转回。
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