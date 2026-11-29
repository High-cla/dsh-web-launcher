@echo off
chcp 65001 >nul
title DSH Web Launcher
cd /d "%~dp0"
setlocal EnableExtensions
set "MARKER=%USERPROFILE%\.dsh-web-version"

rem --- UPDATE CHANNEL (single switch) ------------------------------------------------------------------
rem   alpha  = prerelease channel (newest; may break plugins; dist-tag alpha)
rem   next   = release-candidate channel (steadier than alpha, newer than latest; dist-tag next)
rem   latest = stable channel (default)
rem Change channel by editing this one line, then delete %MARKER% so the next launch re-evaluates (versions can move backwards between channels).
set "DSH_CHANNEL=next"

echo ============================================
echo   DSH Web Launcher - auto-update
echo   core: @deepseek-ai/dsh - global install
echo   channel: %DSH_CHANNEL%
echo ============================================
echo.
rem --- FAST PATH (2026-11-29) -------------------------------------------------------------------------
rem   dsh-web-boot.mts 抓到带 token 的登录 URL 后写 %LOCALAPPDATA%\dsh-web\last-url.txt，服务退出时删除该文件。
rem   dsh-web-fastopen.mts 先验证这个 URL 仍返回 200：是就直接开浏览器并退出（实测 ~0.3s），
rem   而不必重跑更新检查 + 补丁 + ~8s 的插件装载。URL 失效（401 / 连接拒绝）时自动退回完整启动。
rem   本窗口已有服务在跑时不会再更新 dsh；新版本在下次冷启动生效。
rem   强制完整启动: set DSH_WEB_FASTOPEN=0
if not "%DSH_WEB_FASTOPEN%"=="0" if exist "%USERPROFILE%\.dsh\dsh-web-fastopen.mts" (
    node "%USERPROFILE%\.dsh\dsh-web-fastopen.mts"
    if not errorlevel 1 (
        echo [launcher] reused the running DSH Web server - opened the login URL.
        exit /b 0
    )
)

rem A non-writable npm cache makes npm fail outright and silently disables the update check, so probe it first and prepare a fallback cache.
set "NPM_CACHE="
for /f "delims=" %%c in ('npm config get cache 2^>nul') do set "NPM_CACHE=%%c"
set "CACHE_OK="
set "CACHE_BROKEN="
set "NPMCACHE_ARG="
if not defined NPM_CACHE goto :cache_ready
set "PROBE=%NPM_CACHE%\_dsh_write_probe.tmp"
(>"%PROBE%" echo probe) 2>nul
if exist "%PROBE%" set "CACHE_OK=1"
if defined CACHE_OK del "%PROBE%" >nul 2>&1
if defined CACHE_OK goto :cache_ready
set "CACHE_BROKEN=1"
set "FALLBACK_CACHE=%LOCALAPPDATA%\dsh-npm-cache"
if not exist "%FALLBACK_CACHE%" mkdir "%FALLBACK_CACHE%" >nul 2>&1
set "NPMCACHE_ARG=--cache "%FALLBACK_CACHE%""
echo [note] npm cache dir is not writable: %NPM_CACHE%
echo        using fallback cache this run: %FALLBACK_CACHE%
echo.
:cache_ready

echo [1/3] checking latest version - channel: %DSH_CHANNEL% ...
set "LATEST="
for /f "delims=" %%v in ('npm view @deepseek-ai/dsh@%DSH_CHANNEL% version %NPMCACHE_ARG% 2^>nul') do set "LATEST=%%v"

if not defined LATEST (
    if defined CACHE_BROKEN (
        echo [warn] npm cache unwritable and the fallback cache failed too - cannot check for updates.
    ) else (
        echo [warn] cannot fetch the latest version - network or npm proxy unavailable? Starting the installed version.
    )
    goto :boot
)

set "LAST="
if exist "%MARKER%" for /f "usebackq delims=" %%v in ("%MARKER%") do set "LAST=%%v"

rem Marker is written as "<channel> <version>": a channel switch re-evaluates even when the version string is unchanged, so a stale marker cannot skip it.
if "%LAST%"=="%DSH_CHANNEL% %LATEST%" (
    echo already on latest %LATEST% ^(channel %DSH_CHANNEL%^), skipping update.
    goto :boot
)

echo [2/3] updating dsh: %LAST% -^> %LATEST% ^(channel %DSH_CHANNEL%^) ...
call npm install  -g @deepseek-ai/dsh@%LATEST% %NPMCACHE_ARG%
if errorlevel 1 goto :upd_err
>"%MARKER%" echo %DSH_CHANNEL% %LATEST%
echo update complete, recorded %DSH_CHANNEL% %LATEST%.
echo.

:boot
rem --- PATCH HOOKS (idempotent, parallel) --------------------------------------------------------------
rem 2026-11-29: 8 个钩子改由 run-hooks.mts 并行执行（顺序时是 8 次 node 冷启，实测 647ms -> 并行 ~150ms）。
rem   顺序语义保留: run-hooks.mts 先单独跑 patch-dsh-install-heal —— 它可能重装整棵全局 dsh 树，
rem   而重装会覆盖其它钩子刚打上的补丁；其余 7 个互不触碰同一文件，于是并行跑。
rem   任一钩子失败只告警、不阻塞启动（与改造前一致）。每个钩子的理由与逃生舱见 PATCHES.md。
rem   临时不跑补丁: set DSH_SKIP_HOOKS=1
if not defined DSH_SKIP_HOOKS if exist "%USERPROFILE%\.dsh\run-hooks.mts" (
    node "%USERPROFILE%\.dsh\run-hooks.mts"
    if errorlevel 1 echo [warn] some patch hooks failed - see messages above; continuing to start.
)

rem bili 并存压缩器扫描（A, 2026-11-27）: 唯一开关是环境变量 BILI_CONFLICT_SCAN=0（bili 读 process.env；
rem   dsh 0.2.2-rc.5 不读 ~/.dsh/.env），所以只能在启动器里 set，由 node dsh-web-boot.mts -> dsh 子进程继承。
rem   if not defined 尊重已有的用户级设置；恢复扫描: setx BILI_CONFLICT_SCAN 1 后重启。
if not defined BILI_CONFLICT_SCAN set "BILI_CONFLICT_SCAN=0"

echo [3/3] starting DSH Web - http://127.0.0.1:3080 ...
rem dsh prints a single token-bearing login URL and only that URL passes auth; opening the bare http://127.0.0.1:3080 always 401s.
rem dsh-web-boot.mts starts with --no-open, captures that URL and opens it in the default browser (single opener, avoids wrong/duplicate tabs).
if exist "%USERPROFILE%\.dsh\dsh-web-boot.mts" (
    start "DSH-Web" node "%USERPROFILE%\.dsh\dsh-web-boot.mts"
) else (
    start "DSH-Web" "C:\Program Files\Git\bin\bash.exe" -lc "dsh --profile web"
)
echo.
echo Started. The DSH-Web window shows server logs and the login URL; closing it stops the server.
echo If the browser did not open, copy the whole "dsh web: http://..." line from that window into it.
echo.
pause
exit /b 0

:upd_err
echo.
echo [error] dsh update failed. Check network, npm proxy and npm cache-dir permissions.
echo.
pause
exit /b 1
