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
rem   dsh-web-boot.mts captures the token-bearing login URL and writes it to %LOCALAPPDATA%\dsh-web\last-url.txt;
rem   the dsh child deletes that file on exit. dsh-web-fastopen.mts probes the URL once (2xx/3xx = server alive):
rem   valid -> open the browser and exit (~0.3s); dead (401 / refused) -> fall through to the full start below.
rem   While a server runs, dsh is NOT updated; a new version applies on the next cold start.
rem   Force a full start: set DSH_WEB_FASTOPEN=0
if not "%DSH_WEB_FASTOPEN%"=="0" if exist "%USERPROFILE%\.dsh\dsh-web-fastopen.mts" (
    node "%USERPROFILE%\.dsh\dsh-web-fastopen.mts"
    if not errorlevel 1 (
        echo [launcher] reused the running DSH Web server - opened the login URL.
        exit /b 0
    )
)

rem --- UPDATE CHECK (2026-12-18) -----------------------------------------------------------------------
rem   Native Node registry fetch + 6h per-channel TTL cache (%USERPROFILE%\.dsh-web-update-cache.json).
rem   npm CLI is a cold-start/fallback path only: no npm config probe on every launch.
echo [1/3] checking latest version - channel: %DSH_CHANNEL% ...
set "LATEST="
if exist "%USERPROFILE%\.dsh\dsh-web-version.mts" for /f "usebackq delims=" %%v in (`node "%USERPROFILE%\.dsh\dsh-web-version.mts" %DSH_CHANNEL% 2^>nul`) do set "LATEST=%%v"
if not defined LATEST for /f "delims=" %%v in ('npm view @deepseek-ai/dsh@%DSH_CHANNEL% version 2^>nul') do set "LATEST=%%v"
if not defined LATEST (
    echo [warn] cannot fetch the latest version - native registry and npm fallback unavailable; starting installed version.
    goto :boot
)

set "LAST="
if exist "%MARKER%" for /f "usebackq delims=" %%v in ("%MARKER%") do set "LAST=%%v"
rem Marker is written as "<channel> <version>": a channel switch re-evaluates even when the version string is unchanged.
if "%LAST%"=="%DSH_CHANNEL% %LATEST%" (
    echo already on latest %LATEST% ^(channel %DSH_CHANNEL%^), skipping update.
    goto :boot
)

echo [2/3] updating dsh: %LAST% -^> %LATEST% ^(channel %DSH_CHANNEL%^) ...
call :prepare_cache
call npm install -g @deepseek-ai/dsh@%LATEST% %NPMCACHE_ARG%
if errorlevel 1 goto :upd_err
>"%MARKER%" echo %DSH_CHANNEL% %LATEST%
echo update complete, recorded %DSH_CHANNEL% %LATEST%.
echo.

:boot
rem --- PATCH HOOKS (idempotent; one Node scheduler) ----------------------------------------------------
rem 2026-12-18: run-hooks.mts imports all 8 hooks in one process. install-heal runs alone first (it may reinstall
rem   the global tree), then six disjoint plugin entry modules run in parallel, then dsh-ops runs last because
rem   its profile write shares cordis.patch.yml with dsh-live-compact. A failing hook only warns; the start continues.
rem   Set DSH_SKIP_HOOKS=1 to skip them all for one run.
if not defined DSH_SKIP_HOOKS if exist "%USERPROFILE%\.dsh\run-hooks.mts" (
    node "%USERPROFILE%\.dsh\run-hooks.mts"
    if errorlevel 1 echo [warn] some patch hooks failed - see messages above; continuing to start.
)

rem bili co-resident-compressor scan (A, 2026-11-27): the only switch is env BILI_CONFLICT_SCAN=0
rem   (dsh never loads ~/.dsh/.env), so it must be set here and inherited by the dsh child.
rem   "if not defined" keeps a user-level setting. Re-enable the scan: setx BILI_CONFLICT_SCAN 1, then restart.
if not defined BILI_CONFLICT_SCAN set "BILI_CONFLICT_SCAN=0"

echo [3/3] starting DSH Web - http://127.0.0.1:3080 ...
rem dsh prints a single token-bearing login URL and only that URL passes auth.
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

:prepare_cache
set "NPM_CACHE="
set "NPMCACHE_ARG="
for /f "delims=" %%c in ('npm config get cache 2^>nul') do set "NPM_CACHE=%%c"
if not defined NPM_CACHE exit /b 0
set "PROBE=%NPM_CACHE%\_dsh_write_probe.tmp"
(>"%PROBE%" echo probe) 2>nul
if exist "%PROBE%" (
    del "%PROBE%" >nul 2>&1
    exit /b 0
)
echo [note] npm cache dir is not writable: %NPM_CACHE%
set "FALLBACK_CACHE=%LOCALAPPDATA%\dsh-npm-cache"
if not exist "%FALLBACK_CACHE%" mkdir "%FALLBACK_CACHE%" >nul 2>&1
set "NPMCACHE_ARG=--cache "%FALLBACK_CACHE%""
echo        using fallback cache this run: %FALLBACK_CACHE%
exit /b 0

:upd_err
echo.
echo [error] dsh update failed. Check network, npm proxy and npm cache-dir permissions.
echo.
pause
exit /b 1
