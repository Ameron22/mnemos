@echo off
setlocal
cd /d "%~dp0"

set "NODE_EXE="
where node >nul 2>&1 && for /f "delims=" %%I in ('where node') do (
  if not defined NODE_EXE set "NODE_EXE=%%I"
)

if not defined NODE_EXE if exist "%ProgramFiles%\nodejs\node.exe" set "NODE_EXE=%ProgramFiles%\nodejs\node.exe"
if not defined NODE_EXE if exist "%LocalAppData%\Programs\nodejs\node.exe" set "NODE_EXE=%LocalAppData%\Programs\nodejs\node.exe"
if not defined NODE_EXE if exist "%LocalAppData%\Programs\cursor\resources\app\resources\helpers\node.exe" set "NODE_EXE=%LocalAppData%\Programs\cursor\resources\app\resources\helpers\node.exe"

if not defined NODE_EXE (
  echo Could not find Node.js.
  echo Install Node.js LTS, or keep Cursor installed so Mnemos can use its bundled Node.
  pause
  exit /b 1
)

echo Running Mnemos eval with "%NODE_EXE%"
echo Isolated temporary data directory only. Live data\ is not used.
"%NODE_EXE%" "%~dp0eval\run-eval.js" %*
exit /b %ERRORLEVEL%
