@echo off
rem Offline UK Map - double-click to start. Works with no internet once the data is downloaded.
cd /d "%~dp0"
where node >nul 2>nul || (echo Node.js 22.13 or newer is needed: https://nodejs.org & pause & exit /b 1)
if not exist node_modules (
  echo Installing app libraries - needs internet, first time only...
  call npm install --no-audit --no-fund || (pause & exit /b 1)
)
node --no-warnings server.mjs --open %*
pause
