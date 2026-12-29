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

echo Starting Mnemos with "%NODE_EXE%"
echo Chat model: qwen2.5:7b
echo Embedding model: nomic-embed-text
echo Conversations: %~dp0data\store.json
echo Memories: %~dp0data\mnemos.db
echo Documents: encrypted chunks in %~dp0data\mnemos.db
echo Master key: protected with Windows DPAPI for the current user
echo Encryption: AES-256-GCM, key protected with Windows DPAPI
echo Open http://127.0.0.1:3847
echo If embeddings fail, pull the model with: ollama pull nomic-embed-text
start "" "http://127.0.0.1:3847"
"%NODE_EXE%" "%~dp0server.js"
pause
