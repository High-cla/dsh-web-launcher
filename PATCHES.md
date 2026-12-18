# 补丁台账

核验基线（最近）：`@deepseek-ai/dsh@0.3.0-rc.4`（next）、`@earendil-works/pi-ai@1.10.0`、`@sunjuntao/dsh-prompt-library@1.1.0`、`dsh-live-compact@1.1.22`、`dsh-ops@0.5.8`、`billion-context@0.1.219`、`fastctx@0.2.6`、`node-pty@1.2.0-beta.15`（核验日期 2026-12-17；原 13 个补丁分项均仍有效，未发现上游修复；同日合并为 8 个钩子入口，源码级证据仍按下文分项记录）；2026-12-18 在该基线新增 dsh-ops 第六分项 `compaction-command`（恢复官方手动 `/compact`，不改上游版本声明，详见下文第 17 条）。
历史基线：`@deepseek-ai/dsh@0.2.2-rc.5`、`@earendil-works/pi-ai@1.5.2`、`@sunjuntao/dsh-prompt-library@1.0.0`、`dsh-live-compact@1.1.12`（核验日期 2026-11-22）。下文各节记录的版本、耗时与输出是当时证据，保留原文；当前状态以标注 2026-12-17 的补记为准。

**核验方法**：把目标包的**纯净 npm 包**拉下来解压，与已装文件逐字 diff。这样才能区分两件容易混淆的事：

- 补丁**仍在起作用** → 纯净包是「未修」形态，已装文件是「已修」形态；
- 补丁**已经过时** → 纯净包自己就是「已修」形态（上游修好了），或目标包根本不存在。

```bash
T="C:/Users/<you>/AppData/Local/Temp/dsh-pristine"
npm pack @deepseek-ai/dsh-llm-pi-ai@0.3.0-rc.4 --pack-destination "$T"
tar -xzf "$T/deepseek-ai-dsh-llm-pi-ai-0.3.0-rc.4.tgz" -C "$T/x"
diff -u "$T/x/package/lib/index.js" "%APPDATA%/npm/node_modules/@deepseek-ai/dsh/node_modules/@deepseek-ai/dsh-llm-pi-ai/lib/index.js"
```

> npm 是原生 Windows 程序：`--pack-destination` 必须给 `C:/...` 形式，给 MSYS 的 `/tmp/...` 会以 `C:\tmp\...` 解析并以 ENOENT 失败。

## 现行（2026-12-17 起：8 个启动期钩子 = 1 个安装自愈 + 7 个插件级补丁）

一个插件一个启动入口；原来的 13 个钩子脚本中，dsh-ops 的 5 个与 dsh-live-compact 的 2 个已分别合并到 `patch-dsh-ops.mts` / `patch-dsh-live-compact.mts`，其余 6 个本来就是独立插件或安装自愈。旧脚本源移入 `retired/`，运行时旧副本由 `deploy.cmd` 归档到 `launcher-backups/retired/`，不再被调度。

| 钩子 | 覆盖的插件/职责 | 分项或说明 |
|---|---|---|
| `patch-dsh-install-heal.mts` | DSH 全局安装树自愈 | 保持第一梯队先跑（整树重装会擦掉其它补丁）；离线优先，仍可 `--check` |
| `dsh-agua-patch.mts` | dsh-llm-pi-ai | 显式 `user-agent` 被 `attributionHeaders()` 覆盖 |
| `patch-prompt-library-source-kind.mts` | `@sunjuntao/dsh-prompt-library` | 写合规的 `source.kind` 过 V4 准入 |
| `patch-pi-ai-output-clamp.mts` | `@earendil-works/pi-ai` | 输出预算不塌成 1/16 |
| `patch-subprocess-terminal-pid.mts` | `dsh-subprocess-local` | node-pty pid=0 与 conpty 兼容 |
| `patch-iot-seams-memo.mts` | 自建 `dsh-plugin-iot-thinking` | 启动期 seam 探测移出主线程 |
| `patch-dsh-live-compact.mts` | `dsh-live-compact` | `gate`（gate.js 的 `PRESET_IDS`）+ `spine-auto`（profile 的 `compaction-spine`）；支持 `--check` / `--only gate\|spine-auto` / `DSH_SPINE_AUTO=on` |
| `patch-dsh-ops.mts` | `dsh-ops`（与 billion-context、dsh-lsp-actions、dsh-tool-web 活跃面） | `always-loaded` + `ptc-preset` + `resident` + `catalog-always-loaded` + `user-index-cbm` + `compaction-command` + `ops-ptc-tool-web`，顺序执行、失败隔离、滚动汇总；支持 `--check` / `--only=<分项>`。第三梯队串行，避开与 live-compact 写同一 profile 文件 |

调度顺序（`hooks/run-hooks.mts`）：`install-heal` 单独先行 → 其余 6 个独立插件钩子并行 → `patch-dsh-ops` 串行收尾。`patch-dsh-live-compact` 的 spine-auto 与 `patch-dsh-ops` 的 always-loaded 都可能重写 `cordis.patch.yml`，所以不能同批并行。

### 原 13 个分项脚本清单（历史与迁移索引；其中 7 个已合并并退役）

> 以下旧脚本名只用于追溯当时证据与合并映射，不再是 `hooks/` 中的活动文件。仍生效的 6 个保留脚本是上表前六项；`patch-live-compact-gate` / `patch-live-compact-auto-off` → `patch-dsh-live-compact.mts`，`patch-ptc-preset` / `patch-ops-always-loaded` / `patch-ops-resident-fastctx-run` / `patch-ops-catalog-always-loaded` / `patch-ops-user-index-cbm` → `patch-dsh-ops.mts`。

| 钩子 | 修什么 | 目标文件 | 纯净包状态 |
|---|---|---|---|
| `patch-dsh-install-heal.mts` | `npm install -g` 半装后全局树出现空包目录，dsh 启动即 `ERR_MODULE_NOT_FOUND`（静默闪退）；2026-11-29 起离线优先（缓存热时 27s 装完，断网也能自修） | 全局 `@deepseek-ai/dsh/node_modules/*` | 守卫型，无可比对的锚点 |
| `dsh-agua-patch.mts` | 显式 `user-agent` 被 `attributionHeaders()` 覆盖 | `dsh-llm-pi-ai/lib/index.js` | 未修 |
| `patch-prompt-library-source-kind.mts` | 插件写退役 `source: {kind:'plugin',plugin:'…'}`，V4 准入拒收并让下一轮失败 | `profiles/web/node_modules/@sunjuntao/dsh-prompt-library/lib/index.js` | 未修 |
| `patch-pi-ai-output-clamp.mts` | 本地历史估算超窗 → 输出预算塌成 1/16，回复被截断 | `@earendil-works/pi-ai/dist/api/simple-options.js` | 未修 |
| `patch-subprocess-terminal-pid.mts` | ① node-pty 构造期 `pid=0` → `terminal_close` 报 `surviving pid: 0`；② 打包 conpty.dll 宿主不执行命令 | `dsh-subprocess-local/lib/index.js` | 均未修 |
| `patch-live-compact-gate.mts` | `gate.js` 的 `PRESET_IDS` 缺 `mcp-opt`，默认 preset 的压缩接管失效 | `profiles/web/node_modules/dsh-live-compact/gate.js` | 未修 |
| `patch-live-compact-auto-off.mts` | spine 超窗交棒官方大压缩，被 bili 无条件拒绝并刷 warn | `profiles/web/cordis.patch.yml` 的 `compaction-spine` 项 | 上游默认 `auto: true`（`dsh-live-compact/settings.js`） |
| `patch-ptc-preset.mts` | ops-ptc 预设片段四处本机化：① win32 上官方 `tool-bash` 被 `disabled` → 换成 `isolate.shell` 组 + `dsh-gitbash-shell/shell`；② `compaction-basic` 显式 `auto:false` + `thresholdRatio:0.85`（压缩交棒 live-compact/bili）；③ delegation 组补 `tool-ralph`；④ 启用 `workflow-ptc`（Ralph 的 `workflowEngine` 提供者，`tool-workflow` 仍 disabled） | `profiles/web/node_modules/dsh-ops/presets/ops-ptc.patch.yml` | 生成副本，行为同上游 `@deepseek-ai/dsh-web-app/presets/ptc.patch.yml` |
| `patch-ops-always-loaded.mts` | ops-ptc 的 7 个常用 PTC API 每轮先 `ops_load_sdk` 才可用；热重载 remount 又把 `selected` 归零，税反复交 | `profiles/web/cordis.patch.yml` 的 `dsh-ops` → `ops-ptc.alwaysLoaded` | 无上游锚点（纯用户层配置，上游不认识该键的默认值） |
| `patch-ops-resident-fastctx-run.mts` | fastctx shell 家族 5 个（run + run_background/job_output/job_kill/job_list）与 billion-context 活跃 7 个（compress/decompress/search_context/acp_status/acp_cache/absorb/acp_read_original_image）在 ops-ptc 下被 surface lock 隐藏；2026-12-17 起同时剪除旧版误注入的 acp_retire/acp_restore/acp_rewrite | `profiles/web/node_modules/dsh-ops/lib/ptc/surface-lock.js` 的 `LOCK_ALWAYS_VISIBLE` | dsh-ops 无「常驻 host 工具」配置键（`alwaysLoaded` 只收 OPS API 名）；bili 的注册名单随 config 变，当前配置下的活跃清单见 §12 |
| `patch-ops-catalog-always-loaded.mts` | dsh-ops 0.5.8 的 catalog 模式把 resident 写死为空集，`ops-ptc.alwaysLoaded` 7 项失效 | `profiles/web/node_modules/dsh-ops/lib/publication/ptc.js` 的 resident/pool/surfaceFor | 上游 catalog 模式尚未兑现 alwaysLoaded（`probe=resident` 只发 discover/tool_info） |
| `patch-ops-user-index-cbm.mts` | 工具目录向导会整份重写 `ops-tools.user.json`，手工保留的 16 条 codebase-memory 目录条目被清掉 | `~/.dsh/ops-tools.user.json`（v2 `tools[]` 的 host 条目，按 id 补齐、不覆盖同 id） | 无上游钩子；目录文件是用户层配置，向导不保留 cbm 条目 |
| `patch-iot-seams-memo.mts` | 不是功能 bug：启动期两次 `execSync("npm root -g")` 堵主线程 404ms | `D:/git/IoT-items-of-thoughts/dsh-plugin-iot-thinking/lib/seams.mjs`（profile 里是 symlink） | 自建插件，无 npm 纯净包可比 |

### 1. patch-dsh-install-heal.mts（2026-11-29 起：离线优先）

- 症状：`Error: Cannot find package "…\@deepseek-ai\cordis\index.js" … code ERR_MODULE_NOT_FOUND`，DSH-Web 窗口立刻关闭（看起来是「闪退」）。
- 检测：逐个校验全局 dsh 的依赖目录里 `package.json` 存在且非空壳。`--check` 只报告不改动（exit 1 = 需要修）。
- 修复顺序（2026-11-29）：**离线预检** → **离线真装** → 校验 → **在线兜底**。
  1. `npm install -g @deepseek-ai/dsh@<ver> --offline --dry-run --no-audit --no-fund`：完全从缓存解析、不写盘，先判定「缓存够不够」。
  2. 预检通过 → `… --offline --force …`：真装，全程不发网络请求。
  3. 预检失败或离线没修好 → `… --force …`：原来的在线行为，保持不变。
- 为什么必须先预检：`--offline` 若在 reify 阶段才发现缓存缺件，可能留下半装的树；预检把判定提前到写盘之前（fail-closed）。
- 顺序约束：**它必须是第一个钩子**——重装会整树替换，擦掉其后钩子打的补丁。
- 逃生舱：`DSH_HEAL=off`（整钩子跳过）、`DSH_HEAL_OFFLINE=off`（跳过离线两步，直接在线）、`DSH_HEAL_PRINT_CMD=1`（只打印命令不执行，自检用）、`DSH_HEAL_DIR`（覆盖被测目录）。
- 复验：`node %USERPROFILE%\.dsh\patch-dsh-install-heal.mts --check` → `[dsh-heal] 全局树完好`，exit 0，实测 **115ms**。
- 命令模板（stub 抓到的真实 argv，见下方自检矩阵）：
  `install -g @deepseek-ai/dsh@<ver> --offline --dry-run --no-audit --no-fund` →
  `install -g @deepseek-ai/dsh@<ver> --offline --force --no-audit --no-fund` →
  `install -g @deepseek-ai/dsh@<ver> --force --no-audit --no-fund`

#### 为什么不按「安装完成标记」判定（2026-11-29 调研结论）

社区常见建议是「`node_modules/.package-lock.json`（hidden lockfile）存在才算装完」。**这个标记对全局安装不成立**：

| 证据 | 内容 |
|---|---|
| npm 源码 | `@npmcli/arborist/lib/arborist/reify.js:237`：`if (!this.options.global) { await this.actualTree.meta.save() … }` —— 全局安装**不落**隐藏锁文件 |
| 锁文件名规则 | `arborist/lib/shrinkwrap.js:206,439`：`resolve(path, 'node_modules/.package-lock.json')`（仅本地/project 树） |
| 本机实测 | 全局前缀 `%APPDATA%\npm` 无 `.package-lock.json`、无 `package.json`、无 `package-lock.json`；`…\@deepseek-ai\dsh\node_modules\.package-lock.json` 也不存在 |
| 干净重装实测 | `npm install -g @deepseek-ai/dsh@0.2.2-rc.5 --offline --prefix <scratch>` → exit 0、672 包、27s、1.3G，**装完仍无** `node_modules/.package-lock.json` |
| profile 树 | `~/.dsh/profiles/web/node_modules/.package-lock.json` **存在**（那是本地安装，npm 会写） |
| `npm ci` | 全局前缀没有 `package.json`/lock，`npm ci --offline` 实测 **0.7s 就 exit 1**，不能用 |

⇒ 全局树的「完整性」只能靠**结果校验**（依赖可解析）+ **痕迹**（残留的半装产物）判定；进程级保证得由我们自己加哨兵，不能指望 npm 的标记文件。

#### 离线可行性实测（npm 11.12.1 / node v24.15.0）

| 场景 | 命令 | 结果 |
|---|---|---|
| 缓存热时解析 | `npm install -g @deepseek-ai/dsh@0.2.2-rc.5 --offline --dry-run` | exit 0，**7.5s** |
| 同上 + `--force` | 加 `--force` | exit 0，7.4s |
| 版本不存在/未缓存 | `… @9.9.9 --offline --dry-run` | exit 1，**0.8s**（`ETARGET`，不卡网络超时） |
| 离线真装 | `… --offline --prefix <scratch>` | exit 0，672 包，**27s**，1.3G |
| 缓存规模 | `cacache.ls(%LOCALAPPDATA%/npm-cache/_cacache)` | 2287 条，其中 dsh 相关 1307 条，694MB |
| 权威校验（备用） | `npm ls -g @deepseek-ai/dsh --depth=0` | exit 0，**1.1s** —— 只在「可疑但依赖齐全」时用，不能每次启动跑 |
| 探测开销 | readdir 前缀根 137 项 + 5 次 existsSync | **0.16ms + 0.21ms** |

缓存预热**不需要**额外动作：在线安装本身就把 tarball 写进 cache（本机 rc.5 全套就是 11-22 那次安装留下的），`npm cache add` 只会重复下载一遍。

#### 自检矩阵（`node tools/test-install-heal.mts`，stub npm，不联网、不动真树）

它自己建临时 fixture（`package.json` 只依赖一个假包）和 stub `npm.cmd`，把 stub 放到 PATH 最前，用 `DSH_HEAL_DIR` 指过去，六个用例（共 8 条断言）：

| 用例 | 期望 | 实测 |
|---|---|---|
| 真树 `--check` | exit 0，无 npm 调用 | exit 0 / 0 calls / 115ms |
| 破树 `--check` | exit 1，报缺失包名 | exit 1 / `[需修] 1 个包缺失/为空壳: fixture-dep` |
| `DSH_HEAL_PRINT_CMD=1` | 打印三条命令、不执行 | exit 0 / 0 calls |
| 预检通过 + 离线装成功 | 走离线，报「离线缓存，未联网」 | exit 0 / 2 calls（preflight、offline） |
| 预检失败 | 回退在线，报「直接走在线安装」 | 2 calls（preflight、online） |
| `DSH_HEAL_OFFLINE=off` | 只在线 | 1 call（online） |

踩坑：写这类 stub 自检时，PATH 必须用 Windows 分号形式经 **Node 的 env** 注入（`PATH: STUB + ';' + process.env.PATH`）。在 bash 里 `PATH="C:/…;$PATH"` 会被 MSYS 二次转换，stub 不生效 → **真的 npm 被执行**（实测一次 `notarget`，因版本号是编的才没动真树）。

### 2. dsh-agua-patch.mts

- 症状：`ag` provider（`AG_API_KEY`）认证异常——请求头里的显式 UA 被覆盖成默认值。
- 根因：`dsh-llm-pi-ai/lib/index.js` 的 `requestHeaders()` 在 `prepare()` 之后无条件执行 `for (const [name, value] of Object.entries(attributionHeaders())) headers.set(name, value)`（纯净 rc.5 在 :1967）。
- 做法：v2 在 attribution 循环之后，把 `configured` 里显式给的 `user-agent` 重新 `set` 回去；v1 的整段文本锚点已随 0.2.2-rc.1 改版失效。
- 依赖前提：profile 仍配置了自定义 UA —— `profiles/web/cordis.patch.yml:220` 的 `user-agent: opencode/1.0`。
- 复验：`node %USERPROFILE%\.dsh\dsh-agua-patch.mts` → `[agua] 补丁已存在，跳过`，exit 0。
- 失效判据：上游把「显式 configured 头优先于 attribution」做进 `requestHeaders()`（纯净包出现该行为）→ 删钩子并把脚本移入 `retired/`。

### 3. patch-prompt-library-source-kind.mts

- 症状：AI 润色/收录后**下一轮**才报 `format v4 message requires a producer-owned source kind`，毒行与错误文本都不落盘，像「突然坏了、只能重启」。
- 根因：`dsh-prompt-library/lib/index.js` 的 `collectText()` 写 `source: { kind: "plugin", plugin: "prompt-library" }`（纯净 1.0.0 在 :4763）；合法 kind 是生产者自有名：`user` / `model` / `tool` / `runtime-context` / `plugin:<name>`。
- 做法：字面替换为 `{ kind: "plugin:prompt-library" }`（与 bili、dsh-better-sidebar 的写法一致）；先备份、原子替换、失败回滚。
- 复验：`node …patch-prompt-library-source-kind.mts --check` → `已是合规写法（kind: "plugin:prompt-library" ×1）`，exit 0。
- 逃生舱：`DSH_PROMPTLIB_SOURCE_KIND=off`。

### 4. patch-pi-ai-output-clamp.mts

- 症状：回答中途被切断，`incomplete_details: { reason: "max_output_tokens" }`；bili 侧却只用了约 13% 输入。
- 根因：pi-ai 用**本地未压缩历史**估算输出余量，本地超窗时 `room` 为负，被 `Math.max(MIN_MAX_TOKENS, room)` 兜到 1（纯净 1.5.2 `dist/api/simple-options.js:22`）；压缩代理只改线上 messages，不改 `max_output_tokens`。
- 做法：在最后兜底里加地板 `DSH_OUTPUT_CLAMP_FLOOR`（默认 16384），仍在 `Math.min(maxTokens, …)` 之内 → 小 cap（标题生成）不被抬高，大 cap 不被更早截断。锚点用花括号配平定位函数体，不依赖整行文本。
- 复验：`node …patch-pi-ai-output-clamp.mts --check` → `[pi-ai-clamp] 已含补丁标记 — 跳过`，exit 0。
- 逃生舱：`DSH_PI_OUTPUT_CLAMP=upstream`（跳过）、`DSH_PI_OUTPUT_CLAMP_FLOOR=<n>`。

### 5. patch-subprocess-terminal-pid.mts

- ① pid：node-pty 1.2.0-beta.15 构造期 `pid` 为 0，真 pid 要等 `ready_datapipe` 才发布；宿主 `Terminal` 构造时一次性取值（纯净 rc.5 `lib/index.js:967` `this.pid = terminal.pid;`）→ `rootIdentity` 为 undefined → 每次 `terminal_close` 报 `terminal cleanup failed; surviving pid: 0`，会话行残留为 exited。补丁在构造后 ≤1s 内补取并重算 `rootIdentity`。
- ② conpty dll：本机打包的 `conpty.dll` + `OpenConsole.exe` 只吐约 23 字节终端模式序列，不出提示符、不执行命令；纯净包 win32 分支无条件 `useConptyDll: true`（:1655）。补丁改为 opt-in：`DSH_CONPTY_DLL=1` 才启用。
- 复验：`node …patch-subprocess-terminal-pid.mts` → `patched=0 selfCheck=OK`，exit 0。
- 路径来源：`APPDATA`/`USERPROFILE` 派生，可用 `DSH_SUBPROCESS_LOCAL_LIB` 直接覆盖目标文件。

### 6. patch-live-compact-gate.mts

- 症状：预设 `mcp-opt`（本机 `selectedDefault`，见 `profiles/web/cordis.patch.yml:356`）不再被 compaction spine 接管，静默退回原生压缩。
- 根因：`dsh-live-compact/gate.js:6` 的 `PRESET_IDS` 只含 `standard/ptc/minimal/cordis`（纯净 1.1.12 同样如此）；`pnpm add` / `dsh plugin add` 重装 profile 包会恢复上游文件。
- 做法：向 `PRESET_IDS` 追加 `mcp-opt` / `preset-mcp-opt`；2026-11-30 又追加 `ops-ptc` / `preset-ops-ptc`（第 10 条把 ops-ptc 的 `compaction-basic` 设成 `auto:false`，gate 不接管就没人自动压缩）。纯字符串补丁，不动逻辑。
- 复验：`node …patch-live-compact-gate.mts --check` → `SKIP  PRESET_IDS already has mcp-opt / preset-mcp-opt / ops-ptc / preset-ops-ptc`，exit 0。
- 守卫：启动器只在 `profiles/web/node_modules/dsh-live-compact/gate.js` 存在时才调用它（否则脚本按设计 exit 1，不该每次启动打假警告）。

### 7. patch-live-compact-auto-off.mts（2026-11-27 新增）

- 症状：bili 日志每轮一行 `dsh native compaction call identified ... REFUSED, not forwarded`（本机基线 3 条）。
- 根因：spine 引擎默认 `auto: true` + `thresholdRatio: 0.8`（`profiles/web/node_modules/dsh-live-compact/settings.js`，实测 grep 到 `auto: true` / `thresholdRatio: 0.8`），本地历史超窗时 `super.summarize()` 交棒原生大压缩；`@deepseek-ai/dsh-compaction-basic` 在 `lib/index.js:320` 声明 `purpose: "compaction"`，而 bili 无条件拒收该 purpose。
- 做法：把 profile 的 `compaction-spine` 项幂等改成 `config: { takeoverPresets: true, auto: false }`（没有该项则追加到文件末尾）。**必须重述 `takeoverPresets`**：id-targeted patch 整份替换 `config`，漏写会让 spine 不再接管 preset 压缩引擎。钩子会先定位块、就地补键，不整篇重写；改前备份、原子替换、写完回读自检、失败回滚。
- 复验：`node %USERPROFILE%\.dsh\patch-live-compact-auto-off.mts --check` → exit 0（已应用）；`dsh --profile web --dump-config | grep -A4 'id: compaction-spine'` → 同时出现 `takeoverPresets: true` 与 `auto: false`（2026-11-27 实测落在 dump 的 `:1814-1818`）。
- 逃生舱：`DSH_SPINE_AUTO=on`（钩子跳过，恢复上游 auto 行为）。
- 取舍：超过窗口上限时不再有官方大压缩兜底，只剩 bili ACP 压缩 + spine 轮后小切。

### 8. `BILI_CONFLICT_SCAN=0`（不是钩子：写在启动器里，2026-11-27 新增）

- 症状：每个会话启动时 bili 记一条 `[conflict] co-resident compression plugin detected on dsh: dsh-live-compact`（`~/.local/state/billion-context/bili.log`，本机基线 13 条）。该事件活跃窗口 `7*24h`：2026-11-21 那条到 `2026-11-28T03:59:55Z` 自然过期——**本项只阻止新增，不清理旧事件**。
- 根因：`billion-context/dist/index.js` 的 `conflictScanEnabled(env = process.env) { const v2 = env.BILI_CONFLICT_SCAN?.trim().toLowerCase(); return !(v2 === '0' || v2 === 'false') }`，且调用处传的就是 `process.env` —— 只有环境变量开关，**没有配置键**。
- 为什么不是钩子：环境变量必须存在于 dsh 进程本身。钩子是启动器拉起的子进程，改不了父进程 env；`~/.dsh/.env` 也**不被 dsh 读取**（实测 dsh `lib` 里 `loadEnvFile|dotenv|parseEnvFile` 0 命中；`.env` 字面量只出现在 `dsh-web-frontend/dist/assets/index-Ciz7DZxv.js` 的文件图标映射表）。bili 自己只读 `$CODEX_HOME/.env`（默认 `~/.codex/.env`），那是它的 route overlay 用途，与 `BILI_CONFLICT_SCAN` 无关。
- 做法：启动器里 `if not defined BILI_CONFLICT_SCAN set "BILI_CONFLICT_SCAN=0"` —— 尊重用户已有的用户级设置，不写注册表；`dsh-web-boot.mts` 用 `{...process.env}` 起子进程，变量天然继承。
- 复验：重启后开一个新会话跑一轮，`grep -c 'co-resident compression plugin' ~/.local/state/billion-context/bili.log` 不再增长（历史行保留）。
- 恢复扫描：`setx BILI_CONFLICT_SCAN 1` 后重启；或把启动器里那行 `if not defined` 删掉。

### 9. patch-iot-seams-memo.mts（2026-11-29 新增：启动提速）

- 症状：不是功能 bug，是启动开销。V8 CPU profile（dsh web 启动 8.1s 那次采样）里 `spawnSync -> execSync -> defaultNodeModulesRoots` 占 **207ms + 197ms = 404ms**，全部堵在主线程。
- 根因（`D:/git/IoT-items-of-thoughts/dsh-plugin-iot-thinking/lib/seams.mjs`）：① 全局 npm 根靠 `execSync("npm root -g")` 子进程取，而 node 就装在 npm 前缀下，可直接由 `process.execPath` 推导；② `defaultNodeModulesRoots()` 没有 memo，`candidates()` 与 `scopeAnchors()` 各自调它 → 一次启动至少跑两遍 execSync。
- 做法：插入 `seamsGlobalRoot()`（execPath 推导 + `@deepseek-ai` 存在性校验，失败才回落 execSync，进程内 memo）与 `seamsRootsMemo`（按 `entry|home` 记忆；调用方注入了 `fs` 时不用 memo）。就地改行 + 标记 `seamsGlobalRoot`，不整篇重写。
- 目标与 symlink：`profiles/web/node_modules/dsh-plugin-iot-thinking -> D:/git/IoT-items-of-thoughts/dsh-plugin-iot-thinking`（实测 inode 相同、mtime 相同），改源文件两边同时生效，重装 profile 也不会丢。
- 自检三道：结构断言（`npm root -g` 只剩 helper 里一处）+ 真 `import()` + 连调两次计时；任一失败 `copyFileSync(backup, TARGET)` 回滚。实测输出 `PATCH {"firstMs":1,"secondMs":0,"roots":14,...}`。
- 逃生舱：`IOT_SEAMS_PATCH=off`；`IOT_SEAMS_FILE=<path>` 指向别的副本。上游把 signature / execSync 块 / `node:path` import 改形时，钩子**跳过并说明原因**，不硬改。

### 10. patch-ptc-preset.mts（2026-11-30 新增：ops-ptc 预设本机化 —— bash / 压缩 / Ralph / workflowEngine）

- 硬约束（决定「改哪儿」）：`<profile>/node_modules/dsh-ops/presets/ops-ptc.patch.yml` 头部自称 generated，是 `@deepseek-ai/dsh-web-app/presets/ptc.patch.yml` 的生成副本、只改身份（`docs/PROVENANCE.md`），由未随包发布的 `scripts/sync-preset-ops-ptc.mjs` 重新生成。`dsh-ops/lib/presets/ops-ptc/register.js:35` 用 `FRAGMENT_FILE` 直读该片段，`:363` 调宿主 `loadOverlayPatches` 后原样 `agentPresets.register(definition)`（`:340` 只校验 `plugins` 非空），不重写任何行 —— 所以**改片段=改工具面**，且不需要碰上游宿主预设。
- 症状：上游片段把 `tool-bash` 写成 `disabled: !!js process.platform === 'win32'`（`tool-pwsh` 反过来），于是 ops-ptc 会话在 Windows 上拿到的是 pwsh 而不是官方 `bash` 工具。
- 本机真实状态（2026-11-30 实测，别按「bash 完全没了」传话）：`dsh-ops` 自己在 win32 上会发布 **`ops_bash`**（`lib/presets/builtin.js:46` 的 `shell: enabled && plan.shell && config.bash && process.platform === 'win32'`；`ladder --json` 报 `bash.available=true, source=bundled`，执行器是包内 `runtime/win32-x64/niubash/niu.exe`，完整 Nuibash v1.5.0 payload），并且 `hidePwsh` 默认 true 时它会把官方 pwsh 替换掉（`consumer/replacements.js` 的 `SHELL_OFFICIAL_NAMES = ['pwsh','pwsh_persistent']`，**不含 bash**，所以补回来的官方 bash 不会被 OPS 隐藏）。也就是说：缺的是**官方 `bash` 工具**（in-process、与 `mcp-opt` 会话同一套 gitbash 沙箱语义），不是「没有任何 bash 能力」。
- 做法：删掉那三行官方 `tool-bash` 行，换成带 `isolate.shell: true` 的 `cordis:group`：组内 `bash-sandbox = dsh-gitbash-shell/shell`（`timeoutMs: 60000`、`bashPath: ''` 即 AUTO）+ `tool-bash = @deepseek-ai/dsh-tool-bash`；`tool-pwsh` 的 `!!js` 表达式改成静态 `disabled: true`。与 `@local/dsh-mcp-opt-preset/cordis.patch.yml:24-45` 的写法一致（那是本机已在跑、已被验证的形态）。
- 为什么必须用组：`tool-bash` 解析的是 cordis 的 `shell` 服务；宿主平面挂的是 `@deepseek-ai/dsh-bash-sandbox`，只有把 provider 放进 `isolate.shell` 的组里，组内 `tool-bash` 才解析到 `dsh-gitbash-shell/shell`。
- 前置条件（钩子 fail-closed）：`profiles/web/node_modules/dsh-gitbash-shell` 必须在位且 `package.json.exports['./shell']` 存在；否则整预设挂载失败，钩子宁可不改。
- 校验方式（钩子内建，`--check` 可单独跑）：用**宿主自己的解析器**读片段（`createRequire(profile/package.json).resolve('@deepseek-ai/dsh-app-boot')` → `loadOverlayPatches`），断言 `bash-shell` 是 `cordis:group` + `isolate.shell` + 组内 2 行且 provider 指向 `dsh-gitbash-shell/shell` + 顶层不再有官方 `tool-bash` + `tool-pwsh.disabled === true`（loader 把 `!!js` 保留成 `{__jsExpr:'…'}`，所以静态 true 可直接断言）。解析器加载失败时只告警、不阻断（仍然改写与备份）。
- 写入纪律：先写 `.tmp-<pid>` 解析一遍，通过才 `copyFileSync` 备份（`%USERPROFILE%\.dsh\launcher-backups\ops-ptc.patch.yml.pre-local-<ts>-<pid>`）+ 同目录 rename 原子替换 + 回读自检，失败即回滚。片段是 LF，钩子保持 LF。
- 幂等 + 分项：**逐项判定**（`bashDone` / `compactionDone` / `ralphDone` / `engineDone`），只补缺的那部分，全部在位则 `SKIP`（exit 0）；`dsh-ops` 升级把片段刷回原样后，下次启动自动重打。`DSH_PTC_ALIGN=off` 只跳过后三项，`bash` 仍补。
- 逃生舱：`DSH_PTC_BASH=off`（整个钩子不动）、**`DSH_PTC_ALIGN=off`（只补 bash，跳过压缩/Ralph）**、`DSH_PTC_PRESET=<path>`、`DSH_PROFILE=<name>`、`--check`（只检查，未打补丁时 exit 1 并列出缺口）。
- 生效条件：片段在插件挂载时读取 → **需重启 DSH**；只影响使用 `ops-ptc` 预设的会话（当前 `selectedDefault: mcp-opt`，不动 mcp-opt 那条已经正确的组）。
- 复验：`node %USERPROFILE%\.dsh\patch-ptc-preset.mts --check` → `OK     ops-ptc 已是本机形态（bash 组 + 压缩交棒 + Ralph）`；手动看片段 `grep -n 'bash-shell\|dsh-gitbash-shell/shell\|tool-ralph\|auto: false\|id: workflow-ptc'`（`workflow-ptc` 行下面**不应**再有 `disabled: true`）。回滚：把备份 copy 回原路径，或 `setx DSH_PTC_BASH off`（后者只是不再补，不回滚已有改动）。

#### P1a 压缩交棒（2026-11-30）

- 现状：上游 `compaction-basic` 在片段里是裸行（走默认 `auto: true`、`thresholdRatio: 0.8`），而本机 profile 已挂 `compaction-spine`/`dsh-live-compact`（`profiles/web/cordis.patch.yml:519-523`，`takeoverPresets: true, auto: false`）与 bili，两层自动压缩会互相打架（bili A/B 那轮的 `co-resident compression plugin` 就是这类冲突的记账）。
- 做法：给 `compaction-basic` 加 `config: { auto: false, thresholdRatio: 0.85 }` —— 与 `@local/dsh-mcp-opt-preset/cordis.patch.yml:97-104` 完全同值（那是本机在跑、bili 正常接管的形态）。`/compact` 手动压缩与 `tool-result-pruner` 不受影响。
- **依赖（必须成对）**：`auto:false` 意味着本预设不再自己压缩，所以 `dsh-live-compact/gate.js` 的 `PRESET_IDS` 必须有 `ops-ptc` / `preset-ops-ptc`，否则 ops-ptc 会话永不自动压缩。第 6 条钩子已同步扩展，`--check` 可验证。
- 复验：`node %USERPROFILE%\.dsh\patch-live-compact-gate.mts --check` → `SKIP PRESET_IDS already has … ops-ptc / preset-ops-ptc`。

#### P1b Ralph（2026-11-30）

- 现状：`delegation` 组把 `workflow-ptc` 与 `tool-workflow` 都 `disabled: true`，且没有 `tool-ralph`，所以 ops-ptc 会话既没有 workflow 也没有 fresh-agent 循环。
- 做法：在 `tool-workflow` 行之后插 `tool-ralph`（`@deepseek-ai/dsh-tool-ralph`，`subagentProvider: spawn`、`maxRounds: 64`）—— 与 mcp-opt 的 `:173-177` 同值。上游该插件默认 `maxRounds: 256`，显式 64 是刻意收紧（一次 Ralph 跑 256 轮代价不可控）。
- 不动的部分：`tool-workflow` 保持上游的 `disabled: true` —— 模型可见的 workflow 工具不在本次请求内。

#### P1c workflowEngine（2026-11-30 修；原判断已被实测推翻）

- 症状（用户实测）：ops-ptc 预设加载失败，`tool-ralph (@deepseek-ai/dsh-tool-ralph): waiting for workflowEngine`，整组挂不上。
- 根因：`dsh-tool-ralph/lib/index.js:11-13` 的 `inject = ['tools','workflowEngine','subagents','systemPrompt']`；`workflowEngine` 的提供者是 **`workflow-ptc`**（`PtCWorkflowEngine = class extends WorkflowEngine`，而 `dsh-workflow/lib/index.js:61` 的 `super(ctx, 'workflowEngine')` 才是注册点），上游又把 `workflow-ptc` 设成 `disabled: true`。`delegation` 组带 `isolate: { workflowEngine: true }`（片段 `:111-112`），隔离槽的 provider 必须在该组内 —— 组内唯一的 provider 被禁用，于是 Ralph 永远等不到。
- 做法：把 `workflow-ptc` 行的 `disabled: true` 删掉（保留 `config: { provider: spawn }`），`tool-workflow` 仍 disabled。这样只多一个服务、不多一个模型可见工具 —— 与 mcp-opt `:167-170`（`workflow-ptc` 启用、`tool-workflow` 启用）的引擎侧形态一致。
- 负向对照（证明断言有效）：修前 `--check` → `[需修] workflow-ptc 仍 disabled（Ralph 等不到 workflowEngine）` exit 1；修后 `OK … exit 0`。廉价检查里同样加了这条负向正则（`ENGINE_ROW_RE` 命中即报警），正常启动不必付完整解析代价。
- 结构断言（随 `--check` 一起）：`delegation` 组内存在 `workflow-ptc` 且 `disabled !== true`；`tool-workflow` 若存在必须 `disabled === true`。
- 教训：加一个 inject 外部服务的工具，必须同时确认「提供者在本 isolate 组内且已启用」；上游预设里 disabled 的行不是文档而是**契约**，改工具面时要连带检查服务依赖。
### 11. patch-ops-always-loaded.mts（2026-11-30 新增：ops-ptc 常驻 PTC API）

- 症状：ops-ptc 会话里 `glob/grep/read_files/stat/edit_file/write_file/diff` 按需加载，每轮第一次用都得先 `ops_load_sdk` 一轮；而 `patchReload: live` 保存配置即热重载 dsh-ops 行，热重载 remount 会把 `selected` 归零（`dsh-ops/lib/publication/ptc.js:244`、`:421-432`），于是这笔「先加载」的税反复交。
- 做法：给 profile `cordis.patch.yml` 里 `- id: dsh-ops` 条目的 `config.ops-ptc` 段加一行 `alwaysLoaded: ["glob", "grep", "read_files", "stat", "edit_file", "write_file", "diff"]`（与 `batchingGuidance: true` 同列，6 空格缩进）。
- 不写 `allowedTools` 的理由：`parsePtcConfig` 的缺省值就是 `PTC_LOADABLE_TOOLS`（`dsh-ops/lib/ptc/config.js:36` = `FILE_TOOLS + PTC_TOOLS` 去掉 `PTC_RESIDENT_TOOLS`，本机 16 个）；写死会在 dsh-ops 升级新增 API 后静默收窄池子。子集关系交给校验器：同文件 `:31-32` 对 `alwaysLoaded` 每个名字查 `PTC_LOADABLE_TOOLS` 成员，非法即抛 `alwaysLoaded contains unsupported API: <name>`。
- 上游漂移自愈：装了 dsh-ops 时动态 `import` 它的 `capabilities/registry.js` 与 `compat/alias.js`（`migrateRawNames`），把目标名对齐到当前可加载集合，被剔除的名字打一行 `DROP`（改名、或降级为 resident）。注册表不在则跳过自愈、不报错。
- 幂等与写入纪律：已是目标值 → `SKIP` exit 0；只动 `alwaysLoaded` 这一行，其余键逐字保留；先改内存数组并自检，再备份（`launcher-backups/cordis.patch.yml.<profile>.pre-ops-al-<ts>`）→ 写 `.ops-al-tmp` → rename 原子替换 → 回读自检，失败回滚。保留原文件的 LF/CRLF 与结尾换行。
- 结构守卫（都不写盘）：`dsh-ops` 条目缺失或无 `ops-ptc` 段 → `SKIP` exit 0（不是本 profile 的事）；`ops-ptc:` 写成内联映射 → exit 1 拒绝；对齐后清单为空 → exit 1 拒绝。
- 逃生舱：`DSH_OPS_ALWAYS_LOADED=off`（整钩子跳过，自己手写清单）、`DSH_OPS_ALWAYS_LOADED=a,b`（覆盖清单）、`DSH_OPS_KEEP=1`（未知名字只告警不剔除）、`DSH_PROFILE`、`DSH_CORDIS_PATCH`、`DSH_OPS_LIB`（注册表目录，测试用）、`DSH_BACKUP_DIR`（备份目录，测试用）。
- 自检 14/14（2026-11-30）：live `--check` SKIP 且文件不动 / 缺键先 `--check`=1 再补回、结果与手写版**逐字节相同** / 重复跑 SKIP / 错值修回 / 块状列表归一到内联 / 无 `batchingGuidance` 锚点时插到段尾且只 +1 行 / 条目缺失与段缺失均 SKIP / 未知名 `DROP` / `off` 生效 / 内联段拒绝 / CRLF 保留。
- 生效：`patchReload: live` 会重载该行；`ops_*` 常驻工具面要**新一轮**才可见（mcp-opt 会话看不到，属正常）。
- 复验：`node %USERPROFILE%\.dsh\patch-ops-always-loaded.mts --check` → `SKIP  [ops-al] alwaysLoaded 已是目标值（7 项）`。回滚：把备份 copy 回原路径，或 `setx DSH_OPS_ALWAYS_LOADED off`（只是不再补，不回滚已有改动）。

#### 2026-12-02 补：格式容忍 + 重复键合并（症状：加载期 `Map keys must be unique`）

- 症状：`ops-ptc.alwaysLoaded` 被写成 `"alwaysLoaded": [...]`（引号键）或缩进与兄弟项不同时，钩子定位不到旧键 → 追加第二行 → 同一映射里出现两个 `alwaysLoaded`；dsh 的 yaml 解析器直接拒绝装载：`Map keys must be unique at line N, column M`。注意 `yq` 不报此错（实测 exit 0），只看 yq 会误判「文件没问题」。
- 根因：旧 `inspect()` 用 `'^' + childIndent + 'alwaysLoaded\s*:'` 精确匹配缩进、且不认引号键，命中第一个就返回；写后自检同样只看第一处，于是重复键能通过自检落盘。
- 做法：锚点正则改为 `/^(\s*)['"]?alwaysLoaded['"]?\s*:/`，接受任意比 `ops-ptc:` 更深的缩进，收集**全部**命中到 `anchors`；`anchors.length > 1` 时把后续每个键连同其块状子项整段删除（从后往前 splice），只留第一处并写回规范内联形式；`--check` 遇重复也返回 NEED(1)；「写前内存自检」与「写后回读自检」都追加 `anchors.length === 1`。
- 证据：夹具四变体 `A-block` / `B-quoted` / `C-dup` / `E-blankline`，修前 B、C 被解析器拒绝（`Map keys must be unique at line 6, column 7`），修后四个全 `PARSE_OK` 且 `alwaysLoaded` 各 1 处；`tools/test-ops-always-loaded.mts` 18/18（新增 T13 引号键、T14 已双写合并、T15 引号键+错值修复）。
- 复验：`node %USERPROFILE%\.dsh\patch-ops-always-loaded.mts --check` → SKIP；`node tools\test-ops-always-loaded.mts` → 18 pass / 0 fail；`dsh --profile web --dump-config` → compose=0；`run-hooks.mts` → 10/10 ok。
- 失效判据：钩子又写出第二个 `alwaysLoaded`，或 `--check` 对含重复键的 profile 返回 SKIP。

#### 2026-12-04 补：跨行 `[ … ]` 块体与孤儿块（症状：`bad indentation of a mapping entry (557:9)`，dsh 直接起不来）

- 症状：dsh 崩在装载期，栈顶 `parsePatchList (…/@deepseek-ai/dsh-app-boot/lib/index.js:4765)`：`dsh: failed to parse overlay C:\Users\11\.dsh\profiles\web\cordis.patch.yml: YAMLException: bad indentation of a mapping entry (557:9)`；出错处是 `alwaysLoaded: ["glob", …]` 紧跟一行 `        [`。启动器黑窗、GUI 全不可用。
- 根因：写路径里「吃掉块体」的循环只认 `- ` 破折号行（旧代码 `if (!/^\s*-\s/.test(line)) break`）。当值写成跨行流式序列（键行 `alwaysLoaded:`，下一行 `        [`，再是 `"glob",` … `        ]`）时，第一行 `[` 不匹配 `- ` → 循环立刻 break → splice 只替换键行、把 `[ … ]` 原样留在后面，产出「单行内联值 + 孤儿流式块」，yaml 判定非法缩进。写后自检只看键与名字、不看是否残留孤儿块，因此静默落盘，直到 dsh 装载才炸。
- 做法：① 去掉破折号白名单 —— 键行之后**一切更深缩进行**（`- x` 列表 / 跨行 `[ … ]` / 值已内联后残留的孤儿块）都算块体，整段替换为规范单行内联；② `inspect()` 增加 `bodyLines`（键行之后更深缩进的非空行数），SKIP 条件加 `bodyLines === 0`，即规范形态只允许单行内联、后面不许跟任何块；③ 加 dsh 自带 `yaml` 的语法闸：写盘前解析 `nextText` 失败即 `die` 且不写，写后回读解析失败即从备份回滚；`--check` 多打一行 `body: 键后有 N 行块体/续行`。解析器从 `join(HOME,'.dsh','profiles',PROFILE,'package.json')` 用 `createRequire` 取，取不到只告警不阻断。
- 证据：`T16`（键行 + 跨行 `[ … ]`）修前产出非法文件，`T18`（内联值 + 孤儿块 = 事故现场）修前报 `SKIP` 放着不动；修后两者与 live **逐字节相同**。真机端到端：把真实 598 行 overlay 复制一份、按事故形态注入孤儿块，跑部署后的钩子 → 修完与真实文件逐字节相同。`tools/test-ops-always-loaded.mts` → **21 pass / 0 fail**。
- 复验：`node %USERPROFILE%\.dsh\patch-ops-always-loaded.mts --check` → SKIP；`node D:\git\dsh-launcher-kit\tools\test-ops-always-loaded.mts` → 21 pass / 0 fail；`dsh --profile web --dump-config` → compose=0；`run-hooks.mts` → 10/10 ok（291ms）；`verify-launcher-channel.mts` → 10 项全通过。
- 失效判据：dsh 装载期再报 `bad indentation`；或 `--check` 对「内联值 + 孤儿块」的文件返回 SKIP；或 `test-ops-always-loaded.mts` 的 T16/T18 变红。


### 12. patch-ops-resident-fastctx-run.mts（2026-12-15 新增；2026-12-17 校正 bili 名单并剪除失效注入；2026-12-18 扩入 LSP 只读五工具；2026-12-19 扩入原生 web 两工具）

- 症状：ops-ptc 的 surface lock（`dsh-ops/lib/ptc/surface-lock.js:116` 的 `visible = LOCK_ALWAYS_VISIBLE ∪ LOCK_OFFICIAL_TOOLS ∪ keep()`）隐藏所有继承工具；fastctx MCP 的 `mcp__fastctx__run` 即使写进 v2 用户目录（`~/.dsh/ops-tools.user.json` 的 host 条目 `fastctx-run` → `target: mcp__fastctx__run`）也只在 `ops_discover_tool` 选中后放开，新会话每轮都要重选，不是常驻。
- 做法（2026-12-18 扩入 LSP 只读五工具后）：把 fastctx shell 家族 5 个、billion-context 当前配置下实际注册的 7 个、dsh-lsp-actions 只读 5 个与 DSH 核心 dsh-tool-web 原生 2 个名字加进 `LOCK_ALWAYS_VISIBLE`（`surface-lock.js:22`）。fastctx5 = `['mcp__fastctx__run', 'mcp__fastctx__run_background', 'mcp__fastctx__job_output', 'mcp__fastctx__job_kill', 'mcp__fastctx__job_list']`（run 是普通命令，其余 4 个管理后台任务，run 上限 4 分钟，长任务必须后台）；bili7 = `['compress', 'decompress', 'search_context', 'acp_status', 'acp_cache', 'absorb', 'acp_read_original_image']`；lsp_ro5 = `['lsp_diagnostics', 'lsp_symbols', 'lsp_signature', 'lsp_inlay_hints', 'lsp_completion']`；native_web2 = `['web_search', 'web_fetch']`。已有名字保留原顺序，只追加缺失、剪除 RETIRED 三名的残余；其他钩子/用户加的外来名字不碰；v2 目录条目保留作可发现性与兜底。曾于 2026-12-15 按工具表追加的 8 个里含 3 个本机未注册的名字，已纠正，见下条。
- 2026-12-17 名单校正（旧版把文档工具表当成注册表，误加 3 个未启用工具）：已装 billion-context@0.1.219 源码里 `ACP_TOOL_NAMES` 只有 `COMPRESS` / `DECOMPRESS` / `SEARCH_CONTEXT` / `ACP_STATUS` / `ACP_CACHE`；插件清单再按配置追加 `absorb`（`compress.absorb.enabled===true`）、`acp_read_original_image`（`imageRescale` 未设默认开）、`rules` / `ccr`（未启用）与 `blockOps` 的 `acp_retire` / `acp_restore` / `acp_rewrite`（仅 `compress.blockOps?.enabled===true` 时注册）。本机 `~/.config/billion-context/billion-context.json` 的 `compress` 只有 injectNudge/preserveRecentMessages/externalSummary/nudgeGrowthTokens/absorb/minSummaryLength/protectedTools/protectedLatestTools，`absorb={enabled:true}`，无 `rules` / `ccr` / `blockOps` / `imageRescale`。故活跃 7 个如上；旧版写入的 `acp_retire` / `acp_restore` / `acp_rewrite` 在本机未注册，调用会被拒（`compress.blockOps.enabled is not true`），现由钩子从 `LOCK_ALWAYS_VISIBLE` 剪除，同时补入 `acp_cache` / `acp_read_original_image`。若以后启用 blockOps/rules/ccr 或设 `BILI_IMAGE_RESCALE=0`，需同步改钩子里的 `BILI_NAMES`（名单是「当前配置下的注册清单」，不是永远固定的全集）。
- 幂等/写入纪律：missing 为空且无 RETIRED → `SKIP` exit 0；`--check` 有任一变更时 exit 1 并同时列出 add / remove；apply 保留存量名字顺序，只重写 `LOCK_ALWAYS_VISIBLE` 的引号字符串（单/双引号都识别，统一写成单引号），列表外文本字节不动。备份 `launcher-backups/surface-lock.js.pre-ops-resident-<ts>` → 写 `.tmp-ops-resident-<pid>` → rename → 回读校验，失败回滚；锚点缺失 `FAIL` exit 1。
- 逃生舱：`DSH_PROFILE`（默认 web）、`DSH_OPS_SURFACE_LOCK`（目标路径覆盖）、`DSH_BACKUP_DIR`。
- 生效：dsh-ops 模块在 DSH 启动时加载，本钩子在启动器钩子阶段先改盘；需**重启 DSH** 才在运行进程里生效（ESM 模块缓存不会热替换常量）。
- 复验（2026-12-15）：`node %USERPROFILE%\.dsh\patch-ops-resident-fastctx-run.mts --check` → `NEED` 1（改前）/ `SKIP` 0（改后）；应用输出 `PATCH [ops-resident] added mcp__fastctx__run to LOCK_ALWAYS_VISIBLE; backup: launcher-backups\surface-lock.js.pre-ops-resident-20261215T090155Z`；模块导入 `LOCK_ALWAYS_VISIBLE` = `["subagent","subagent_fork","subagent-control","mcp__fastctx__run"]`；`node --check run-hooks.mts` → exit 0；`dsh --profile web --dump-config` → exit 0、stderr 空。
- 复验（2026-12-17，dsh 0.3.0-rc.4 / dsh-ops 0.5.8）：新增 `tools/test-ops-resident.mts` 对旧钩子 RED 6 pass / 7 fail（exit 1），新钩子 GREEN 13 pass / 0 fail（仓库与运行时副本都跑）。真机先 `--check` → `NEED [ops-resident] add acp_cache, acp_read_original_image; remove acp_retire, acp_restore, acp_rewrite in LOCK_ALWAYS_VISIBLE`（exit 1）；apply → `PATCH [ops-resident] add acp_cache, acp_read_original_image; remove acp_retire, acp_restore, acp_rewrite in LOCK_ALWAYS_VISIBLE; backup: ...\launcher-backups\surface-lock.js.pre-ops-resident-20261217T152637Z`（exit 0）；再 `--check` → `SKIP`（exit 0）。实读 `surface-lock.js:22` = `['subagent', 'subagent_fork', 'subagent-control', 5 个 mcp__fastctx__* 名, 'compress', 'decompress', 'search_context', 'acp_status', 'absorb', 'acp_cache', 'acp_read_original_image']`（共 15 项，无 RETIRED）；`node --check` exit 0；`run-hooks.mts` → `hooks: 13/13 ok in 481ms` exit 0；`verify-launcher-channel.mts` → 全部通过（10 项）exit 0；运行时副本 `test-ops-resident` 13/13、`test-ops-catalog-always-loaded` 9/9、`test-ops-user-index-cbm` 12/12、`test-ops-always-loaded` 21/21、`test-install-heal` 8/8。resident 是行为变更门禁，另两套新测试是已有钩子的回归护栏。生效需重启 DSH（ESM 模块缓存）。
- 2026-12-18 扩入只读 LSP 五工具（`dsh-lsp-actions@0.5.33`）：八个 `lsp_*` 中只常驻诊断/符号/签名提示/内联提示/补全五个，即 `lsp_diagnostics`、`lsp_symbols`、`lsp_signature`、`lsp_inlay_hints`、`lsp_completion`。插件默认 `enableWriteTools:false` 只注册这五个；写面 `lsp_format`/`lsp_rename`/`lsp_code_action` 不列入 `LOCK_ALWAYS_VISIBLE`，测试显式断言不得出现。原因：dsh-ops 0.5.8 catalog 模式的 surface lock 会隐藏 profile 中其它插件注册的 host 工具；`ops-ptc.alwaysLoaded` 只接受 OPS PTC API，写进外部工具会报 `External Native providers cannot be exposed as typed PTC APIs`。边界：工具常驻可见不等于语言服务器已配置；无服务器/无 seam 时调用返回 `LSP_ACTION_UNAVAILABLE`。本机 PATH 有 typescript-language-server、pyright-langserver、basedpyright-langserver、rust-analyzer、clangd（gopls 缺），但 `dsh-lsp-actions` 的 `servers` 仍为 `{}`，本次不替用户选择或启动语言服务器。
- 复验（2026-12-18 22:44 上海时间；运行时 DSH 0.3.0-rc.4 / dsh-ops 0.5.8 / dsh-lsp-actions 0.5.33，尚未重启）：部署后仓库与运行时副本 md5 一致（钩子 `7646bc1341e6982d4c74e3dc55dfb0f4`，测试 `ee2f4de1fc9b62d15a7d173570961c82`）；旧运行时副本备份为 `launcher-backups/patch-dsh-ops.mts.pre-lsp-ro-20261218T144423Z` 与 `launcher-backups/test-ops-resident.mts.pre-lsp-ro-20261218T144423Z`。仓库 `node tools/test-ops-resident.mts` 与运行时 `node C:/Users/11/.dsh/test-ops-resident.mts` 均 17 pass / 0 fail（新增 R11 旧形态 `--check` 点名只读五名、R11b 只追加这五个且不含写工具、R11c 重跑 SKIP、R12 部分名单只补缺的三个并保留既有顺序）。真机 `--check` 应用前 exit 1：`NEED [ops-resident] add lsp_diagnostics, lsp_symbols, lsp_signature, lsp_inlay_hints, lsp_completion in LOCK_ALWAYS_VISIBLE ...`；apply exit 0：`PATCH [ops-resident] add ...; backup: ...\launcher-backups\surface-lock.js.pre-ops-resident-20261218T144429321Z`；再 `--check` exit 0：`SKIP [ops-resident] LOCK_ALWAYS_VISIBLE already matches fastctx + active billion-context + read-only LSP names`，汇总六项 OK。实读 `surface-lock.js:22` 共 20 项（base 3 + fastctx 5 + bili 7 + LSP 只读 5），无 RETIRED、无 LSP 写三件；`node --check` 对 surface-lock.js、patch-dsh-ops.mts、test-ops-resident.mts 均 exit 0。`node C:/Users/11/.dsh/run-hooks.mts` → `hooks: 8/8 ok in 70ms` exit 0，dsh-ops 六项全 OK。全量 apply 同次把先前已存在的 `ops-al` 格式漂移规范化（`alwaysLoaded` 由展开块变为单行 7 项，值不变；备份 `launcher-backups/cordis.patch.yml.web.pre-ops-al-20261218T144429299Z`）。生效仍需重启 DSH；运行进程的 ESM 模块缓存不会热替换常量。
- 2026-12-19 扩入原生 web 两工具（运行时 DSH 0.3.0-rc.4 / dsh-ops 0.5.8 / dsh-tool-web / dsh-free-search@1.3.4）：问题不是 free-search 没装或没启用——profile 已装插件且运行注入为 exa 模式；DSH 核心 `@deepseek-ai/dsh-tool-web/lib/index.js:358` 注册 `web_search`、`:842` 注册 `web_fetch`（`search`/`fetch` 默认 true，`:995-996` 按解析值挂载），free-search 接管的是 `ctx.web` 搜索/抓取 provider，工具本身仍由核心声明。它们与 LSP 同属 profile 继承的 host 工具，被 ops-ptc catalog surface lock 拒绝；`LOCK_ALWAYS_VISIBLE` 不含两名字时，实测 `run_code` 的 `tools.web_search`/`tools.web_fetch` 均 `undefined`，`ops_status.tools` 30 项无这两个。实现：钩子新增 `NATIVE_WEB_NAMES = ['web_search', 'web_fetch']`，`RESIDENT_NAMES = [...FASTCTX_NAMES, ...BILI_NAMES, ...LSP_READONLY_NAMES, ...NATIVE_WEB_NAMES]`，只扩展幂等的 `LOCK_ALWAYS_VISIBLE` 子补丁，不改插件、不写 cordis.patch、不影响写面 LSP 名单。（此为重启前推断；仅归因 surface lock 已被 §18 的重启反例纠正：白名单必要但不充分。）
- 复验（2026-12-19 00:31–00:32 上海时间）：仓库 `node --check hooks/patch-dsh-ops.mts`、`node --check tools/test-ops-resident.mts` exit 0；仓库与运行时 `test-ops-resident.mts` 均 21 pass / 0 fail，新增 R13/R13b/R13c 验证旧 20 项名单 `--check` 只点名缺 `web_search, web_fetch`、apply 只在尾部按序补这两个、重跑/`--check` 均 SKIP 且字节不变；R14 验证已有 `web_fetch` 只缺 `web_search` 时只补缺项不重复。全量 `node tools/run-tests.mts` 9/9 文件通过（resident 21/0）。部署前运行时副本 md5：钩子 `7646bc1341e6982d4c74e3dc55dfb0f4`、测试 `ee2f4de1fc9b62d15a7d173570961c82`；旧副本备份 `launcher-backups/patch-dsh-ops.mts.pre-web-resident-20261218T163148Z`、`launcher-backups/test-ops-resident.mts.pre-web-resident-20261218T163148Z`。部署后仓库与运行时 md5 一致：钩子 `40003a22b62434c3e9bb00ddaa33b024`（49778 bytes）、测试 `37ddff21ec353f62890d5a2763f9368f`（12755 bytes）。应用前 `node C:/Users/11/.dsh/patch-dsh-ops.mts --only=resident --check` exit 1，原文 `NEED  [ops-resident] add web_search, web_fetch in LOCK_ALWAYS_VISIBLE in C:\Users\11\.dsh\profiles\web\node_modules\dsh-ops\lib\ptc\surface-lock.js`。经 `node C:/Users/11/.dsh/run-hooks.mts` 应用 exit 0，`hooks: 8/8 ok in 283ms`、dsh-ops 六项全 OK；自动备份 `launcher-backups/surface-lock.js.pre-ops-resident-20261218T163210032Z`（6257 bytes）。动态 import 回读 `LOCK_ALWAYS_VISIBLE` 共 22 项且唯一：base3 + fastctx5 + bili7 + LSP只读5 + `web_search`,`web_fetch`；无 RETIRED、无 LSP 写三件；`node --check surface-lock.js` exit 0；再次 `--check` exit 0 显示 resident SKIP，全量六项 OK。生效边界：ESM 模块缓存使当前旧运行进程实测 `tools.web_search`/`tools.web_fetch` 仍 `undefined`（30 项），须重启 DSH 后在新会话核验实际绑定；尚未把静态名单通过当成真实搜索/抓取已联网成功。

- 根因纠正（2026-12-19 00:37–00:44 上海）：重启后白名单正确但两绑定仍缺，真正前置原因是 ops-ptc 注册时整行 tool-web 被 COMPACT_PLUGIN_KEEP 过滤掉。第七子补丁 ops-ptc-tool-web 修复它；完整证据见 §18。
- 失效判据：新会话首步 SDK 没有 `mcp__fastctx__run` 绑定（且 `fastctx-run` 目录条目可见），或工具启用后没有 `web_search`/`web_fetch` 绑定 → 检查 dsh-ops 升级是否覆盖了 `surface-lock.js`（钩子应在下次启动重打）、`LOCK_ALWAYS_VISIBLE` 是否仍被 surface lock 使用，以及对应插件的 `search`/`fetch` 是否启用。
- 注意：修改的是 `node_modules/dsh-ops` 安装副本；dsh-ops 升级会覆盖，但启动钩子每次启动重打；若上游改结构导致 `RE` 找不到赋值，钩子 `FAIL` 退出 1（启动器只告警不阻塞），需按新代码调整钩子或等上游提供配置项。

### 13. patch-ops-catalog-always-loaded.mts（2026-12-15 新增：catalog 模式兑现 alwaysLoaded）

- 症状：ops-ptc 在新版 dsh-ops 是 JSON 目录模式，`publication/ptc.js:95` 的 `const resident = new Set(catalog ? [] : plan.firstRound)` 把 resident 固定空集，`surfaceFor` 的 catalog resident 只有 discover_tool/tool_info；`cordis.patch.yml` 里 `ops-ptc.alwaysLoaded` 的 7 项（glob/grep/read_files/stat/edit_file/write_file/diff）因此实际失效，新会话每个文件工具都要 `ops_discover_tool` 选一次。
- 做法（3 处）：`resident` 在 catalog 模式改为 `config.alwaysLoaded`；catalog 模式 `pool` 并入 `config.alwaysLoaded`；`surfaceFor` 的 catalog resident 拼接 `[...resident].filter(reachable).map(publicToolName)`（保持 discover_tool/tool_info 在前）。
- 幂等/写入纪律：已含 marker `// [ops-catalog-always-loaded]` → `SKIP` exit 0；`--check` 需补时 exit 1；备份 `launcher-backups/publication-ptc.js.pre-ops-catalog-al-<ts>` → 临时文件 → rename → 回读校验，失败回滚；锚点缺失（上游改代码）→ `FAIL` exit 1。
- 逃生舱/参数：`DSH_PROFILE`（默认 web）、`DSH_HOME`、`DSH_OPS_PUBLICATION`（目标覆盖）、`DSH_BACKUP_DIR`。
- 生效：需重启 DSH（ESM 模块缓存不热替换常量）。
- 复验（2026-12-15）：`--check` NEED 1 → 应用 `PATCH [ops-catalog-al] catalog mode honors alwaysLoaded; backup: launcher-backups\publication-ptc.js.pre-ops-catalog-al-20261215T090932Z` → 再查 `SKIP` 0；`node --check publication/ptc.js` SYNTAX=0；diff 三处与预期一致。
- 失效判据：新会话首步 SDK 没有 `ops_glob/ops_grep/ops_read_files/ops_stat/ops_edit_file/ops_write_file/ops_diff`（且配置 alwaysLoaded 仍含 7 项）→ 检查 dsh-ops 是否升级覆盖（下次启动钩子重打）或上游改了 `publication/ptc.js` 结构使锚点失配（钩子会 FAIL）。
- 自检护栏（2026-12-17 新增）：`node tools/test-ops-catalog-always-loaded.mts` → 9 pass / 0 fail（exit 0；旧钩子本已通过，属回归护栏，不是行为变更 RED）。在临时 publication-ptc.js 上断言 --check NEED、三处改写、旧形态消失、`node --check` 有效、备份生成、幂等 SKIP、仅有 marker 的半补丁保持不动、缺锚点 FAIL 不写盘且不新增备份、缺目标 SKIP。根目录与运行时 `~/.dsh/` 副本均通过。

### 14. patch-ops-user-index-cbm.mts（2026-12-15 新增：启动时补齐 codebase-memory 目录条目）

- 症状：`~/.dsh/ops-tools.user.json` 被 dsh-ops 的目录向导整份重写回 48 条后，原先手工合并的 16 条 codebase-memory host 条目丢失；`ops_discover_tool` 查询 `mcp__codebase_memory__search_graph` 无匹配。
- 做法：启动钩子读取 JSON（不存在则 SKIP，JSON/版本/tools 结构非法则 FAIL exit 1 且不修改），按 `id` 判断并按 16 个固定 id 追加 `{kind:'host', target:'mcp__codebase_memory__<tool>'}`（`index_repository/search_graph/query_graph/trace_path/get_code_snippet/get_file_outline/get_graph_schema/compare_graphs/get_architecture/search_code/list_projects/index_status/check_index_coverage/detect_changes/manage_adr/ingest_traces`，排除 `delete_project`）；不覆盖同 id 用户条目，不破坏其余 48 条。
- 幂等/写入纪律：16 个 id 全在 → `SKIP` exit 0；`--check` 缺项 → exit 1；备份到 `launcher-backups/ops-tools.user.json.pre-ops-user-index-cbm-<ts>` → 写 `.tmp-ops-user-index-cbm-<pid>` → rename → 回读校验 16 个 id 与 version 2，失败回滚。
- 逃生舱/参数：`DSH_OPS_USER_INDEX`（目标文件）、`DSH_BACKUP_DIR`（备份目录）、`DSH_HOME`。
- 生效与验证（2026-12-15）：`node --check` hook/run-hooks exit 0；apply 输出 `PATCH [ops-user-index-cbm] added 16 entries …`（备份 `ops-tools.user.json.pre-ops-user-index-cbm-20261215T111322Z`）；再次运行与 `--check` 均 `SKIP`；`parseToolIndex` 得 user 64 条（48 host + 16 cbm），与 bundled 17 条无 clash、无 dup id/target；全部 `mcp__codebase_memory__*` target 正确。需重启 DSH 让目录索引重新加载。
- 失效判据：向导重写后新会话仍找不到 cbm 目录条目 → 检查 `run-hooks.mts` REST 是否包含 `patch-ops-user-index-cbm`，以及目标 JSON 是否仍为 v2 结构。
- 自检护栏（2026-12-17 新增）：`node tools/test-ops-user-index-cbm.mts` → 12 pass / 0 fail（exit 0；旧钩子本已通过，属回归护栏）。用 DSH_OPS_USER_INDEX 指向临时 JSON、DSH_BACKUP_DIR 指向临时备份目录，断言缺目标 SKIP、非法 JSON/非数组 tools/缺 version 时 FAIL 且字节不动、--check NEED 不写盘、apply 保留原条目与顺序并追加 16 条 host（id/kind/target=mcp__codebase_memory__*）、version 2、备份 +1 且临时文件清理、幂等 SKIP、同 id 用户定制条目不覆盖不重复只补 15、v1 升 v2 并补齐。根目录与运行时 `~/.dsh/` 副本均通过。

## 插件级合并（2026-12-17：一个插件一个补丁）

目标：按插件归并启动期补丁，而不是按每个修复点各起一个 node 进程；保留原有幂等、备份、失败隔离与自愈语义。一个插件一个入口，安装自愈仍是独立且最先执行的一步。

### 15. `patch-dsh-live-compact.mts`（合并原 gate + spine-auto 两项）

- 合并来源：`patch-live-compact-gate.mts`（改 profile 内 `dsh-live-compact/gate.js` 的 `PRESET_IDS`，补 `mcp-opt` / `preset-mcp-opt` / `ops-ptc` / `preset-ops-ptc`）与 `patch-live-compact-auto-off.mts`（profile 的 `compaction-spine` 为 `auto: false` + `takeoverPresets: true`）。两项治理的是同一插件，故合为一个入口；旧源脚本移入 `retired/`。
- 执行：gate 先于 spine-auto；每项独立捕获错误并继续，最后逐项汇总 `gate=OK|NEED|FAIL`、`spine-auto=OK|NEED|FAIL`，任一未完成或失败则 exit 1。`--check` 只读；`--only gate` 或 `--only spine-auto` 可单选；`DSH_SPINE_AUTO=on` 只跳过 spine-auto。gate 仍保留动态 `rewritePresetConfig` 自检与失败回滚，spine-auto 仍保留文本块原位修复、备份与回读。
- 测试：`tools/test-dsh-plugin-patches.mts` 16 pass / 0 fail，退出码 0。覆盖 gate：未打 `--check` 为 NEED(1) 且不改文件、仅跑 gate、应用（PATCH + 四个 id 在位 + 自检 OK + `gate=OK`）、幂等 SKIP(0)、备份不增加；spine-auto：添加 `auto:false` + `takeoverPresets:true`、幂等、修坏值（`auto true -> false`）、`DSH_SPINE_AUTO=on` 跳过、默认勾选只跑指定项。
- 真机核对：部署后 `node patch-dsh-live-compact.mts --check` → `SKIP [gate] PRESET_IDS already has …`、`SKIP [spine-auto] auto:false already set, takeoverPresets:true kept`、`dsh-live-compact: gate=OK spine-auto=OK (check)`，exit 0。

### 16. `patch-dsh-ops.mts`（合并原五个分项；2026-12-18 增第六项 compaction-command、resident 扩入 LSP 只读五工具；2026-12-19 resident 扩入原生 web 两工具，并增第七项 ops-ptc-tool-web）

- 合并来源（顺序执行，每项独立成败，互不短路）：`always-loaded`（`cordis.patch.yml` 的 dsh-ops `ops-ptc.alwaysLoaded` 7 个 PTC API，含格式漂移与重复键/块体清理及 yaml 语法回滚）；`ptc-preset`（`ops-ptc.patch.yml` 四处本机化，写前解析、写后回验、失败回滚）；`resident`（`surface-lock.js` LOCK_ALWAYS_VISIBLE 补 fastctx 5 + bili 活跃 7 + LSP 只读 5 + 原生 web 2（`web_search`/`web_fetch`）、剪除失效 RETIRED 三名并保留其它名字；写面三工具不加入）；`catalog-always-loaded`（publication/ptc.js catalog 模式三处兑现常驻）；`user-index-cbm`（`ops-tools.user.json` 补齐 16 条 codebase-memory 目录条目、保留用户定制并升至 v2）；`ops-ptc-tool-web`（register.js 向 COMPACT_PLUGIN_KEEP 末尾追加 tool-web，恢复原生 web_search/web_fetch 的注册前置）。
- 使用：`node patch-dsh-ops.mts [--check] [--only=<always-loaded|ptc-preset|resident|catalog-always-loaded|user-index-cbm|compaction-command|ops-ptc-tool-web>]`。只读检查不改盘；未知分项名立即报错且不写盘。全部成功 exit 0，任一项 FAIL/需修则 exit 1；成功尾行集中列 `id=OK` 或 `（check）`。各分项仍尊重原环境变量逃生舱，公共 `DSH_HOME` / `DSH_PROFILE` / `DSH_BACKUP_DIR` 等保持兼容。
- 失败隔离证据：`test-dsh-plugin-patches` 的 O1 用缺 cordis 夹具令 always-loaded FAIL，断言后续 user-index-cbm 仍成功 PATCH；O2 再跑时前者仍 FAIL、后者幂等 SKIP 且字节/备份数不变；O3 的 `--only=user-index-cbm --check` 只汇总该项；O4 未知 `--only` exit 1、不修改文件、不建备份。测试退出 0（16/16）。
- ptc-preset 写入路径（真夹具）：取审计留存的纯净 `dsh-ops@0.5.8/package/presets/ops-ptc.patch.yml` 到临时路径，用临时备份目录并指定 `DSH_PTC_PRESET` / `DSH_PROFILE_DIR` / `DSH_BACKUP_DIR`（目标只写临时副本）。纯净 `--check` exit 1 并逐项列出缺口；apply exit 0，输出 `PATCH ops-ptc: bash 组（gitbash 执行器） + compaction auto:false + tool-ralph + workflow-ptc 引擎（Ralph 依赖）` 与备份；修后 `--check` 输出 `OK ops-ptc 已是本机形态`，exit 0；与已在本机生效的预设 `cmp -s` exit 0，两边 sha256 均为 `454e4f63a7b48be623dd80d22a3270f475cac57dd6df01d2a3e24607670dc2bf`。说明写入路径已由合并后代码实际跑通，而不只是对已打补丁文件返回 SKIP。
- 真机核对（2026-12-17 当时部署；现行六项见第 17 条）：`node patch-dsh-ops.mts --check` exit 0，五项依次 `SKIP [ops-al]`、`OK ops-ptc`、`SKIP [ops-resident]`、`SKIP [ops-catalog-al]`、`SKIP [ops-user-index-cbm]`，汇总 `always-loaded=OK ptc-preset=OK resident=OK catalog-always-loaded=OK user-index-cbm=OK (check)`。

- 2026-12-18 真机复验（resident 扩入 LSP 只读五工具）：部署副本与仓库 md5 一致；全量 `node C:/Users/11/.dsh/run-hooks.mts` exit 0、`hooks: 8/8 ok in 70ms`、六项全 OK；`--check` 在应用前 exit 1 点名五个只读 LSP，应用后 exit 0 且 resident `SKIP`；细节、备份名与边界见 §12。

- 2026-12-19 真机复验（resident 扩入 `web_search`/`web_fetch`）：仓库与运行时副本 md5 一致；部署前 `--only=resident --check` exit 1 点名两名字，经全量 `run-hooks.mts` 应用 exit 0（`hooks: 8/8 ok in 283ms`，六项 OK），之后 resident `SKIP`、全量 `--check` exit 0；回读白名单 22 项且含两 web 名字。旧运行进程仍持旧 ESM 常量，故本次只确认写盘、回归与幂等，新会话实际 `tools.web_*` 绑定及联网效果待重启后验证；实现、备份与测试细节见 §12。随后重启实测绑定仍缺，根因纠正与第七项实现见 §18；再次重启后的真机绑定、搜索和抓取均已通过，见 §18 末条。

### 17. compaction-command（2026-12-18 新增启动期补丁：恢复官方手动 `/compact`）

- 症状：OPS (PTC) 会话不再识别/执行 DSH 原生手动 `/compact`；已装 `dsh-ops/presets/ops-ptc.patch.yml:88-107` 本来含完整 `compaction` 组，故障不在 YAML 缺配置。
- 根因（`dsh-ops@0.5.8`）：`lib/presets/ops-ptc/register.js:47` 的 `COMPACT_PLUGIN_KEEP` 漏了 `compaction`，生产 `registerOpsPtcPreset → inject(agentPresets) → activate()` 在 529–530 行按名单过滤顶层插件，整组 `compaction-basic`、`command-compact`、`tool-result-pruner` 被丢弃；官方 `dsh-command-compact/src/index.ts:13,68` 同时注入 `commands` 与 `compaction`，缺组则命令根本未注册。
- 做法（仅本地补丁）：`hooks/patch-dsh-ops.mts` 新增第六子补丁 `compaction-command`（label `ops-compaction`），只匹配 `register.js` 唯一原始文档块+导出常量，恢复为唯一规范块。名单按原始顺序为 `persona`, `agent-instructions`, `time-context`, `compaction`, `delegation`, `tool-registry-ptc`；邻近注释删除“仍丢弃 compaction”的矛盾说法，加 `[ops-compaction]` 本机说明。未改 `ops-ptc.patch.yml`、版本声明、其它插件补丁或业务函数。
- 组配置不改（真机注册定义实证）：`compaction-basic`：`auto:false`, `thresholdRatio:0.85`；`command-compact` 注册；`tool-result-pruner`：`thresholdChars:8192`, `headChars:4096`, `tailChars:1024`。整组保留会启用原组自带结果裁剪器，这是恢复官方面板的已知副作用；不开启自动压缩。
- 幂等与漂移：只有唯一规范块（且 marker 唯一）→ `SKIP` exit 0；只有唯一完整原始块且无 marker → `--check` 报 `NEED` exit 1（不改盘），apply 才写。上游注释漂移、手工只改代码、仅有 marker、重复规范块均 `FAIL [ops-compaction]` exit 1，不猜测、不插入、不写盘。
- 写纪律与硬链接：部署前目标 `register.js` 24,711 B，`nlink=2`，硬链接对端是 pnpm store 的 `v11/files/ff/f82…82d`；用 `copyFileSync` 建独立备份（核对读回逐字节相同且拒绝覆盖同名备份），规范文本先写同目录新临时文件 `flag:"wx"`，再 `renameSync(tmp, target)` 原子替换安装目录项，回读不符才从备份恢复。禁止原地截断/重装，避免改写 store 原件或抹掉其它本机补丁。
- 环境/入口：`DSH_OPS_REGISTER` 覆盖目标（测试隔离）；`DSH_BACKUP_DIR` 隔离备份。`node patch-dsh-ops.mts [--check] [--only=compaction-command]`；常驻启动由 `run-hooks.mts` 的 `patch-dsh-ops.mts` 末梯队自动重打，`npm install -g` 或升级覆盖后也能自修（若上游改注释/结构则锚点失配 FAIL，须重审）。
- 自检矩阵：`tools/test-ops-compaction.mts` 17 pass / 0 fail（RED 时旧入口 3 pass / 14 fail，因为未知 `--only compaction-command`）：真实原始块夹具与 ESM 动态求值、原始五项基线、`--check` 只读、独立备份精确原名/hash、模拟 store 硬链接对端字节不变而 target 独立替换、marker+名单唯一、邻接哨兵保留、二次 apply/check `SKIP` 且字节与备份数不变、目标缺失 `SKIP`、marker 半补丁/手工只改名单/上游漂移/重复规范块均 FAIL 不写。`test-dsh-plugin-patches` O1 改为默认入口汇总含第六项 `compaction-command=OK`，仍 16/16。全仓 typecheck exit 0；`run-tests` 当前 9 文件 / 120 项全过（仓库 exit 0，运行时副本 exit 0）。
- 真机磁盘（已部署、已应用；2026-12-18 01:05:46 上海时间）：`run-hooks.mts` → `hooks: 8/8 ok in 72ms` exit 0，`dsh-ops: always-loaded=OK ptc-preset=OK resident=OK catalog-always-loaded=OK user-index-cbm=OK compaction-command=OK`，完整 `DSH_HOOKS_RESULT ok=true`。改前 `register.js` SHA-256 `57605b3902c9a9bc1caafdd50ab5da19f709f0b039f3b9ccf83f6fb86f92d06b` / MD5 `b2a61b7ecef8606336dd14e1437b78c2`；改后 25,054 B、SHA-256 `0347fd412749a5426526ace82d73d54211f27547f15cb20530530e7ae9480997`、MD5 `ffca36a40c4dfe808a4396070339e997`、`nlink=1`；备份 `C:/Users/11/.dsh/launcher-backups/dsh-ops-0.5.8-register.js.bak-20261217T170546662Z-pre-ops-compaction`（独立 `nlink=1`、24,711 B，SHA-256/MD5 等于改前）。store 对端仍为改前 SHA-256、24,711 B、原 inode、`nlink` 2→1（与安装项解除硬链接），内容未被原地改写。`--check` 再跑 `SKIP [ops-compaction] … canonical patched form verified`、`compaction-command=OK (check)` exit 0。
- 离线新鲜 Node 真模块注册：`registerOpsPtcPreset` 捕获实际传入 `registry.register` 的定义：顶层恰 6 个且顺序 `persona`, `agent-instructions`, `time-context`, `compaction`, `delegation`, `tool-registry-ptc`；`compaction` 是完整 `cordis:group`（`group:true`, `isolate:{compaction:true,toolResultPruner:true}`），组内 3 项及上述配置逐项正确；无警告、无 `PTC tool row is missing`、返回可调用 release function（调用计数 1）。旧导出辅助 `compactPresetPlugins()` 用独立 `COMPACT_PRESET_ROWS`，全包 JS 仅定义无生产调用；生产只走 `activate()`，因此未盲改该辅助：它仍只返回 `persona/agent-instructions/time-context/tool-registry-ptc`，不代表生产注册结果。`dsh --profile web --dump-config > temp 2>err` exit 0、2153 行、stderr 空（补充装配检查，不代替注册定义验证）。上游 npm 包未随附可运行 tests，无法声称跑过上游测试。
- 未验收边界：截至记录时网关进程 PID 8356（启动 2026-12-18 00:36:27 上海时间）仍在运行旧 ESM 模块；未擅自重启/结束它，未在用户会话调用 `/compact`。当前结论仅是“磁盘已改且离线真实模块注册验证通过”，不是“运行中线上命令已验证”。需用户重启 DSH 后，在一次性 `ops-ptc` 会话先测空会话提示 `No compactable history yet.`，再有历史会话测无参 `/compact` 成功摘要并检查与 billion-context 并存行为。
- 回滚/失效判据：恢复上述独立备份哈希并重启（不会恢复已压缩会话历史）；不要用重装/升级修复，会覆盖本地补丁。若新会话仍不识别 `/compact` → 查运行进程启动时间、dsh-ops 是否 active、`run-hooks-last.log` 与本分项 SKIP/NEED、是否真正注册完整组；若出现新警告/缺 PTC 行或旧五项回归变红，按日志回滚该文件。上游正式版本自带修复后迁移并退役此子补丁。

### 18. ops-ptc-tool-web（2026-12-19 新增第七子补丁：让原生 web_search/web_fetch 真正注册）

- 触发/反例：仅扩展 surface-lock 名单并提交 `3ba9f5d` 后，用户重启（DSH node PID7404，启动 2026-12-19 00:34:18 上海时间）；新 run_code `tools` 29 项仍无 `web_search`/`web_fetch`（均 undefined），ops_status.tools 同；磁盘 hook md5 `40003a22b62434c3e9bb00ddaa33b024`、surface-lock md5 `3e57c907e3f4b626aaa191ab3e7ba11d`，LOCK 共22项且含两名。所以“白名单必要但不充分”已被真机复现；不能停在旧 §12 的“只被 surface lock 隐藏”推断。
- 根因（dsh-ops@0.5.8）：实际 ops-ptc 由 dsh-ops `registerOpsPtcPreset()` 运行时向 agentPresets 注册。`lib/presets/ops-ptc/register.js:533-534` 对定义 plugins 做白名单过滤 `const keep = new Set(COMPACT_PLUGIN_KEEP); const plugins = definition.plugins.filter(plugin => keep.has(plugin.id ?? '') || PTC_TOOL_ROWS.has(plugin.id ?? ''));`；`COMPACT_PLUGIN_KEEP` 在 :51 只有 persona, agent-instructions, time-context, compaction, delegation, tool-registry-ptc，无 tool-web。尽管片段 `presets/ops-ptc.patch.yml:148-152` 有 `tool-web name: @deepseek-ai/dsh-tool-web`，该行在插件注册前已被丢弃（源码 :39-45 注释明说 tool-web 被丢弃）。`--profile web --dump-config` 顶层 tool-web `disabled:true` 是 web-app 根行常态，不能据其有无判断运行中的 ops-ptc 实际注册。profile 中 web-search-free 已启用，ddg/fs-quality-fetch 是其自注册 provider；不是根因。
- 关联机制：核心 `dsh-tool-web/lib/index.js` 的两工具 `host:'independent'`，:32-83 addWhenRouteReady 建 AgentToolRegistry、:35 `ctx.tools.include(registry)`、:45-58 每 Agent await ready 后 `registry.set`；:986-996 分别 applyWebSearchTool/applyWebFetchTool。只有行真正加载后才谈 route ready、限制与 SDK 投影；仅把名字写入 LOCK 并不注册。
- 做法：`hooks/patch-dsh-ops.mts` 新增第七子补丁 `ops-ptc-tool-web`（label `ops-tool-web`），在 `register.js` 唯一 `export const COMPACT_PLUGIN_KEEP = [...];` 声明后插入两行注释 + `if (!COMPACT_PLUGIN_KEEP.includes('tool-web')) COMPACT_PLUGIN_KEEP.push('tool-web');`。模块求值即追加一次，activate 新建 Set 时包含 tool-web，顺序 persona…tool-registry-ptc,tool-web；原始片段其它插件仍按上游过滤，不改 YAML/config/版本/其它模块，不加入任何写工具。若声明中已经原生有 tool-web，则 SKIP 不写。
- 幂等/漂移：完整标记块唯一 -> SKIP 0；缺则 `--check` NEED 1 只读；有 marker 半块、无声明/多声明 -> `FAIL [ops-tool-web]` 原样保留、不新增备份。写前 copyFileSync 独立备份并读回校验，tmp `...tmp-ops-tool-web-<pid>` 以 wx 写再 rename，回读不一致恢复。与第六项 compaction 兼容：本项只追加声明后的行，不改 CMP_NEW_BLOCK；`DSH_OPS_REGISTER` / `DSH_BACKUP_DIR` 可隔离。
- 自检：新增 `tools/test-ops-tool-web.mts` 15 pass / 0 fail；最小 ESM 夹具验证 RED→apply 后动态 import 实际七项且 tool-web 仅一次、哨兵不动，模拟 store 硬链接隔离、独立备份原字节、reapply/--check SKIP、缺目标/半补丁/无锚点/多声明拒绝写入、上游已含时两模式 SKIP。`test-dsh-plugin-patches` 16 pass / 0 fail（O1/O2 已覆盖第七项）；运行时相关 `test-ops-compaction` 17/17、`test-ops-resident` 21/21；`npm run typecheck` exit 0；全仓 `node tools/run-tests.mts` → 10/10 文件、143 项全过 exit 0（此前一次失败是 profile 短暂被运行态改写导致旧 always-loaded 基线波动，随后 21/21，不是本项回归）。
- 部署/真机写盘（2026-12-19 00:43:47 上海时间）：旧运行时 hook/test 备份为 `launcher-backups/patch-dsh-ops.mts.pre-ops-ptc-tool-web-20261218T164328Z`（旧 hook md5 `40003a22b62434c3e9bb00ddaa33b024`）及同名 `test-dsh-plugin-patches.mts.pre-ops-ptc-tool-web-...`。仓库/运行时一致：hook md5 `10fe1ee9124cd4d3d53e2a0f657604cc`（54,753 B）；新测试 md5 `ac20d05f4c12f07f6c3fb35752801505`（9,061 B）；集成测试 md5 `8d1ffc00c2201b4c84573b36827994bd`（11,912 B）。真目标 register.js 改前 md5 `ffca36a40c4dfe808a4396070339e997`（25,054 B）；`--only=ops-ptc-tool-web --check` 输出 NEED exit 1。运行 `node C:/Users/11/.dsh/run-hooks.mts` exit 0：`hooks: 8/8 ok in 68ms`，dsh-ops 七项全 OK；自动备份 `launcher-backups/dsh-ops-0.5.8-register.js.bak-20261218T164347963Z-pre-ops-tool-web`，新 register.js md5 `ec508aea2ad7032035dcccb05f156e20`（25,307 B，nlink 1）。第二次启动入口 `hooks: 8/8 ok in 56ms`，无新备份、register hash 未变；再 `--check` SKIP exit 0。`node --check` hook/register 均 exit 0；动态 import 真模块 `COMPACT_PLUGIN_KEEP` = `['persona','agent-instructions','time-context','compaction','delegation','tool-registry-ptc','tool-web']`，count=7、toolWeb=true、unique=true。运行 profile md5 `cf31f5f0becb1b4daa61dad75f565a39` 前后不变。
- 重启后端到端验收（2026-12-19 00:47:38 上海时间）：用户重启后，新 DSH node 进程 PID 5096 / 12068 创建于 00:46:57；新 run_code 绑定共 31 项，`typeof tools.web_search === 'function'`、`typeof tools.web_fetch === 'function'`；`ops_status` 为 `preset:'ops-ptc', state:'ready', issues:[], external:[], tools` 31 项且含两名字。真实 `tools.web_search({queries:['DeepSeek Harness official GitHub']})` 成功返回 10 条 sources、`truncated:false`（该 provider 无 content 字段）；真实 `tools.web_fetch({url:'https://github.com/deepseek-ai/deepseek-harness/'})` 返回 `statusCode:200`、`body.kind:'html'`、317,949 chars、`truncated:false`。从模块加载→路由就绪→PTC SDK 绑定→真实联网调用全链路通过，m02215/m02278 目标完成。证据仅为一次最小搜索与抓取，不等于所有查询、URL、付费引擎或站点都保证成功；`cua_run_code` 仍不在 31 项中及 bili manifest 警告属于未归因的独立线索。回滚：恢复上列 register 独立备份并重启；升级 dsh-ops 若锚点/名称变化应 FAIL 告警，重审源码后再调整。

### 调度、部署与回归（2026-12-17）

- `hooks/run-hooks.mts`：`FIRST=[patch-dsh-install-heal]` → `Promise.all(REST 6 个)` → 串行 `AFTER=[patch-dsh-ops]`。`patch-dsh-live-compact` 的 spine-auto 与 `patch-dsh-ops` 的 always-loaded 都写 profile 的 `cordis.patch.yml`，放在不同梯队避免丢写。实测部署后 `node C:/Users/11/.dsh/run-hooks.mts` → `hooks: 8/8 ok in 533ms`，exit 0。
- `deploy.cmd`（纯 ASCII + CRLF）部署活动 hooks；七个旧分项脚本不再位于 `hooks/`，旧运行时副本自动 move 到 `launcher-backups/retired/<name>.pre-merge-<TS>`。本轮实际运行 cmd 部署 exit 0，核对八份活动钩子与测试副本 `cmp -s` 全为 0，运行时根下七个旧脚本均不存在，归档文件可在 `launcher-backups/retired/` 查到。
- 回归：部署后的 `C:/Users/11/.dsh/` 运行时副本直接运行：`test-dsh-plugin-patches` 16/0、`test-ops-always-loaded` 21/0、`test-ops-resident` 13/0、`test-ops-catalog-always-loaded` 9/0、`test-ops-user-index-cbm` 12/0、`test-install-heal` 8/8、`verify-launcher-channel` 10/10，全部 exit 0。合并时旧测试入口改指 `patch-dsh-ops.mts --only=<分项>`，原分项行为断言保留。
- 失效判据：调度器仍调旧分项文件名（它们已退役），或两写者重新并行导致 `cordis.patch.yml` 丢写，或合并入口中某项失败却短路其它分项 / 汇总却 exit 0，或 `test-dsh-plugin-patches.mts` 任一断言转红。上游刷新包后仍由启动期入口重打，检查方式与原台账各分项一致。

## 运行期架构加固（2026-12-18：单进程钩子、原生版本缓存、事务锁与可观测性）

本轮不新增兼容补丁，只降低启动器/钩子运行成本并修复假绿与丢写窗口。每项均可独立回滚：钩子仍是可选 CLI（`node hooks/<name>.mts`），`run-hooks.mts` 可回退为旧 `spawn` 版本，启动器可回退桌面备份。

### A. 冷启动最大瓶颈：每次启动两次 npm CLI
- 症状/基线：Node 空进程中位 62ms；`npm config get cache` 中位 319ms，`npm view @deepseek-ai/dsh@next version` 中位 1089ms，合计约 1.408s，且发生在任何钩子之前。
- 根因：版本检查是热路径，却依赖两个以 JS 启动的 npm CLI；cache 可写性探测也在每个冷启动都跑，即使根本不需要安装。
- 做法：`launcher/dsh-web-version.mts` 用 Node 24 原生 `fetch` 读取 registry 的 `dist-tags[channel]`；成功结果按通道写 `%USERPROFILE%\.dsh-web-update-cache.json`（原子写）。默认 TTL 6h；同通道新鲜缓存直接输出版本、零网络；过期刷新；fetch 失败可回退同通道陈旧缓存（stderr 警告），无缓存则非零且由启动器回退 `npm view`。`npm config get cache` 探测移入 `:prepare_cache`，只在决定安装后调用。
- 证据：2026-12-18 本机真 registry 冷查询 811ms；TTL 命中 7 次 131–142ms，中位 138ms，对旧 ~1.408s 约 10.2×；回环 registry `tools/test-launcher-update.mts` 8/8（冷取 tag、缓存字段、TTL 零请求、TTL=0 刷新、断网陈旧回退、无缓存失败、换通道不复用、非法通道拒绝）；`tools/verify-launcher-channel.mts` 10/10。
- 失效判据：registry 不可达且缓存缺失/错误 → 回退 npm 或告警启动已装版本，绝不编造版本；`DSH_UPDATE_TTL_MS=0` 必须每次刷新；不要设置过短 TTL 后仍宣称零网络。

### B. 钩子进程模型：8 次 Node 冷启 → 1 个调度器
- 症状/基线：旧 runner 为每个插件 spawn 独立 Node，打印墙钟中位 568.3ms；各子进程自身 109–181ms。主要固定成本是启动/模块装载，不是补丁逻辑。
- 根因：纯 ESM 脚本顶层直接执行并全程使用全局 `process.argv`/`process.exit`，不可复用；runner 只能 spawn。
- 做法：8 个活动入口导出 `async run(argv = process.argv.slice(2))`，末尾仅 `isMainModule(import.meta.url)` 时走 CLI；独立 `node hook.mts --check` 语义保留。runner 动态 import 后调用 `run([])`，保留三梯队并发。并行日志用 `AsyncLocalStorage` 归属，不能直接改全局 `console`（会互相覆盖且吞掉汇总输出）。
- 证据：runner 实际外部墙钟 7 次 196–217ms，中位 205ms（旧 568.3ms，约 2.77×）；runner 自报复核 `hooks: 8/8 ok in 65ms`。剩余约 140ms 是调度器 Node 冷启动/加载，补丁逻辑本身不再是主项。
- 失效判据：导出 `run` 被删或改签名、runner 又 spawn 每钩子、钩子顶层残留 `process.exit` 会让同进程其它钩子提前结束；回归 `test-boot-architecture` M2/L4 与 typecheck。

### C. 正确性与并发：假绿、早退与丢写
- YAML 懒加载：`patch-dsh-ops.mts` 的 `createRequire(...)("yaml")` 从读取前移到首次 `yamlError()`。SKIP/`--check` 不再冷导入 36–44ms 的 CommonJS 解析器；写入/回读仍强制用 dsh 同款 YAML 解析器并失败回滚。
- user-index 版本独立：旧逻辑 `missing.length === 0` 就 SKIP，导致工具表齐全但 `version:1` 永久不升级。现 `needsVersion = doc.version !== 2` 与缺项判定分开；`--check` 列版本变更，apply 保留工具顺序只升版本/补缺项。
- catalog 半补丁：旧逻辑只认 marker，哪怕三处语义全未修也 SKIP。现仅 marker + 三处新形态齐全 + 三处旧形态均消失才 SKIP；仅有 marker/部分新形态或缺失部分旧锚点均 FAIL 非零且不写盘、不新增备份。C4 测试改为负向护栏。
- 跨进程锁：`lib-atomic.mts:withFileLock` 用 `openSync(target+".hooks.lock","wx")` 互斥（原生原子创建）；spine-auto 与 always-loaded 各覆盖整个读→判定→写/回滚区间。等待者 10ms 重试，默认 5s 超时，30s 以上陈旧锁才回收；失败不删除新鲜外来锁。runner 仍串行两者以减争用，锁保护单独运行/手工并行。
- 其它：`always-loaded` DROP 冗余三元清理；gate 的 nlink 在 rename 前采样（replace 后新 inode 恒为 1，旧警告永远不触发）；fastopen 的 `DSH_WEB_FASTOPEN_NOOPEN=1` 日志不再谎称已打开浏览器。
- 证据：`test-ops-user-index-cbm` 14/14（含 U9 两项 RED→GREEN）；`test-ops-catalog-always-loaded` 10/10（C4a/b）；`test-boot-architecture` 13/13，其中 L1 互斥顺序、L2 超时不偷锁、L2b 陈旧回收、L3 真钩子受锁阻塞、L4 两个真实 Node 写者在同一 cordis 副本竞争后 alwaysLoaded 修复与 auto:false 同时保留。
- 失效判据：锁文件残留导致所有更新超时（先查持锁进程；超过 staleMs 自动回收）；hook 改回 `process.exit` 或被导入时有副作用会破坏调度；marker-only 若再次 OK 说明门禁退化。

### D. 失败传播、测试与类型门禁
- `run-hooks.mts`：缺失 hook 不再算 skip/成功；全部 8 个结果含 `missing/code/ms/summary`，末行 `DSH_HOOKS_RESULT <json>`；失败打印完整诊断（不再仅首行+160字符尾巴），原始捕获写 `launcher-backups/run-hooks-last.log`。非零数字或 `run()` 返回非数字均失败；未发现模块/无导出均错误。
- `deploy.cmd`：备份或复制失败立即 `exit /b 1` 并最终汇总 FAILED；缺源文件/无法退休旧 hook 也失败，不再打印 [fail] 后仍 exit 0。纯 ASCII + CRLF 保留。
- 测试：五个旧矩阵与两个新矩阵改用 `mkdtempSync` 独占目录并退出清理，避免并行测试互删；`tools/test-boot-architecture.mts` 13 项、`tools/test-launcher-update.mts` 8 项；`tools/run-tests.mts` 并行发现全部矩阵；2026-12-18 新增 `test-ops-compaction.mts` 17 项后，仓库与运行时副本均 9 文件/120 项通过。
- 类型：新增 `package.json`（private，devDependencies 仅 typescript 5.9 与 @types/node；不运行时依赖）、`package-lock.json`、`tsconfig.json`、`npm run typecheck`。`erasableSyntaxOnly` + `verbatimModuleSyntax` 保证 Node type-stripping 可运行；共享原语/新测试边界已注解。历史脚本仍是 JS 风格，故本轮是渐进基线：strict/noImplicitAny/strictNullChecks 暂关闭，不是“全仓严格类型已达标”；后续逐文件开启，CI 可先跑 typecheck 与独立于本机 profile 的测试。

## 启动提速（2026-11-29：实测 9.0s → 7.1s；重复启动 ~0.9s）

测量方法：`--port 0` 起服务、解析 stdout 里的 `?token=` 行、拿到 URL 立刻 `taskkill /T /F`，多次取中位数（单次噪声可达 ±2s）。

| 阶段 | 改前 | 改后 | 做法 |
|---|---|---|---|
| 补丁钩子 | 647ms（8 次 node 顺序冷启） | **189ms**（1 个 runner：install-heal 先单独跑，其余 7 个并行；2026-11-30 起为 8 个） | `hooks/run-hooks.mts` + 启动器一处调用 |
| dsh 启动 | **9.01s** 中位数（`bash -lc 'dsh …'`） | **7.09s** 中位数（`node …/dsh/lib/bin.js`） | `launcher/dsh-web-boot.mts` 直连 node，找不到入口才回退 bash |
| iot seam 解析 | 404ms | ~1ms | 第 9 条钩子 |
| 重复启动 | 每次都 7–9s | **~0.9s** | `launcher/dsh-web-fastopen.mts` + `last-url.txt` |

- 为什么 shell 层这么贵：`bash -c true` 185ms / `bash -lc true` **356ms** / `node -e 0` 78ms。`-l` 会 source `~/.bashrc`（含 `winpath.sh`），之后还要跑 npm 的 bash shim 再找一次 node。
- 快路径：`dsh-web-boot.mts` 抓到 token URL 后写 `%LOCALAPPDATA%\dsh-web\last-url.txt`，服务退出时删除。启动器**第一步**（更新检查之前）就校验这个 URL：HTTP 2xx/3xx（dsh 实测 **303** = 认证通过后跳应用根）→ 开浏览器 `exit /b 0`；401/连接拒绝 → 走完整启动。窗口被 `taskkill` 杀掉时文件可能残留，但每次都校验，残留无害（下次就绪时被覆盖）。
- 强制完整启动：`set DSH_WEB_FASTOPEN=0`。干跑验证器也靠这一条（否则沙箱里被 echo 替换的 `node` 调用留下 errorlevel 0，启动器会提前退出——这是本次实测踩到的坑，已在 `tools/verify-launcher-channel.mts` 里固定）。
- 验证器现在 **10/10 PASS**（2026-12-17 复核）：当时新增「快路径已接线」「钩子已并行化」两项断言，后续又补到 10 项。

**已排除的死路**：`NODE_COMPILE_CACHE` 能生效（`getCompileCacheDir()` 返回目录、缓存长到 456K）但对启动无收益——1.4s 的 ESM 编译被 `node-addon-native-custom-loader` 直读源码绕过。MCP 冷启也不是瓶颈（fastctx 28ms、codebase-memory-mcp 294ms）。

**已核查、本机不适用**：Windows Defender 排除项——`WinDefend` 服务与 `C:/Program Files/Windows Defender/MpCmdRun.exe` 都不存在，`Get-MpPreference` 不可用；磁盘 `HS-SSD-DK4000`（NVMe），`stat` 400 个 `node_modules` 条目 23ms。所以 8.2s↔12.5s 的方差来自机器瞬时负载，不是杀软。

**已知但不改（MCP 双 spawn）**：每个 stdio MCP server 每轮被启动两次——MCP SDK 先用一个兄弟进程探测协议版本（`ProbeWindow.open` ← `negotiateEra` ← `negotiateStdioViaSibling`），随后才是 `dsh-mcp-client/lib/index.js:161` 的正式连接。SDK 的 `Client.connect` 在 `negotiation.kind === 'legacy'` 时走 `_connectPlainLegacy`（不探测），但 `dsh-mcp-client` 没暴露该选项；改 SDK dist 可省约 0.35s，代价是把协议行为钉死为 legacy → 暂不做。上一轮 `BILI_CONFLICT_SCAN` 那类改动不受影响：fastctx 与 codebase-memory 都能用 legacy 协议 `initialize` 正常应答（本机实测）。
## 已移除（2 个钩子 + 4 段注释，2026-11-22）

| 钩子 | 移除理由 |
|---|---|
| `patch-session-format-compat.mts`（→ `retired/`） | 生产侧已无证据：纯净 rc.5 的 v0 成员白名单确实不含那 6 个成员，但 write 侧已不存在——profile 里 `billion-context@0.1.216` 的 `dist` 中 `compaction/` 出现 0 次、`kernelBlockId` 0 次；`~/.dsh/sessions`（191MB）里含 `kernelBlockId` / `effectiveMessageIds` 的文件 0 个。钩子只在每次启动多打一次 node 调用。 |
| `patch-v4-source-kinds.mts`（→ `retired/`） | 目标 `@dsh-external/dsh-graded-mode` **未安装**（4/4 目标缺文件），vendored 的 `billion-context-dsh` 也不在 profile 里 → 每次启动白打 4 行「未安装（缺文件），跳过」。 |

- 已删注释块：`[removed 2026-10-18]` context-compression-selector 钩子、`[removed 2026-11-13]` agent-team link 钩子、`[removed 2026-10-20]` redteam toolFilter 钩子、`[removed 2026-11-05]` bili allow-dsh-compaction 钩子。这些都是纯注释（无可执行代码），信息已在本台账留档。
- 已装文件里的 session-format 补丁**未回滚**（`npm install -g` 已把全局树换成纯净版，白名单自然回到未修形态）；只有需要读回更早的、带这些成员的会话时才会触发——按上面的 grep 证据，本机不存在这种会话。

## 再次过时的判断流程

1. 看纯净包：`npm pack <pkg>@<已装版本>` 解压后与已装文件 diff。
2. 若纯净包已含修复 → 钩子过时：删钩子、脚本移入 `retired/`、在本台账记录证据。
3. 若目标包/路径不存在 → 钩子已死：删钩子（或像 live-compact 那样加存在性守卫，仅当包可能回归时）。
4. 若锚点失配（脚本 exit 1 且打印「锚点未找到」）→ 不是过时，是**上游改结构**：按新结构重定位锚点，别直接删。
