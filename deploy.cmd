@echo off
chcp 65001 >nul
setlocal EnableExtensions
rem deploy.cmd - copy launcher, hooks and tools from this repo to their runtime locations.
rem Every overwritten target is backed up first under %USERPROFILE%\.dsh\launcher-backups\.
rem Legacy per-fix hooks are no longer invoked; deploy archives them under launcher-backups\retired.

set "SRC=%~dp0"
set "DSH=%USERPROFILE%\.dsh"
set "BAK=%DSH%\launcher-backups"
set "FAILED=0"
if not exist "%BAK%" mkdir "%BAK%" >nul 2>&1
if not exist "%BAK%" (echo [fail] cannot create backup directory & exit /b 1)
set "TS=%DATE%_%TIME%"
set "TS=%TS:/=-%"
set "TS=%TS::=-%"
set "TS=%TS:.=-%"
set "TS=%TS: =_%"

echo [deploy] repo   : %SRC%
echo [deploy] runtime: %DSH%
echo.

call :put "%SRC%launcher\DSH-Web-Launcher.cmd" "%USERPROFILE%\Desktop\DSH-Web-Launcher.cmd" || set "FAILED=1"
for %%f in ("%SRC%launcher\*.mts") do call :put "%%~ff" "%DSH%\%%~nxf" || set "FAILED=1"
for %%f in ("%SRC%hooks\*.mts") do call :put "%%~ff" "%DSH%\%%~nxf" || set "FAILED=1"
for %%f in ("%SRC%tools\*.mts") do call :put "%%~ff" "%DSH%\%%~nxf" || set "FAILED=1"

rem Archive the seven hooks merged into patch-dsh-live-compact and patch-dsh-ops.
set "LEGACY=patch-live-compact-gate.mts patch-live-compact-auto-off.mts patch-ptc-preset.mts patch-ops-always-loaded.mts patch-ops-resident-fastctx-run.mts patch-ops-catalog-always-loaded.mts patch-ops-user-index-cbm.mts"
set "LEGACY_BAK=%BAK%\retired"
if not exist "%LEGACY_BAK%" mkdir "%LEGACY_BAK%" >nul 2>&1
if not exist "%LEGACY_BAK%" (echo [fail] cannot create retired directory & exit /b 1)
for %%n in (%LEGACY%) do if exist "%DSH%\%%n" (call :retire "%DSH%\%%n" || set "FAILED=1")

if "%FAILED%"=="1" (echo.& echo [deploy] FAILED - one or more files could not be copied or archived. Runtime may be incomplete.& exit /b 1)
echo.
echo [deploy] done. dry-run self-check (no install, no server start):
echo   node "%DSH%\verify-launcher-channel.mts"
exit /b 0

:put
if not exist "%~1" (echo [fail] missing source: %~1 & exit /b 1)
if exist "%~2" (
    copy /Y "%~2" "%BAK%\%~nx2.pre-deploy-%TS%" >nul 2>&1
    if errorlevel 1 (echo [fail] backup %~nx2 & exit /b 1)
)
copy /Y "%~1" "%~2" >nul 2>&1
if errorlevel 1 (echo [fail] copy %~nx2 & exit /b 1)
echo [ok]   %~nx2
exit /b 0

:retire
move /Y "%~1" "%LEGACY_BAK%\%~nx1.pre-merge-%TS%" >nul 2>&1
if errorlevel 1 (echo [fail] retire %~nx1 & exit /b 1)
echo [retire] %~nx1
exit /b 0
