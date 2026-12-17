@echo off
setlocal
cd /d "%~dp0"
where node >nul 2>nul
if errorlevel 1 (
  echo Node.js 22 or newer is recommended. Opening the offline standalone version instead.
  echo Online multiplayer and the local AI helper need the Node server.
  start "" "%~dp0ChessForge.html"
  exit /b
)
node -e "if(Number(process.versions.node.split('.')[0])<22)process.exit(1)" >nul 2>nul
if errorlevel 1 (
  echo This project expects Node.js 22 or newer. Update Node.js, then run this launcher again.
  pause
  exit /b 1
)
start "ChessForge Local Helper" /min cmd /c "node server.mjs"
timeout /t 2 /nobreak >nul
start "" "http://127.0.0.1:4173"
exit /b
