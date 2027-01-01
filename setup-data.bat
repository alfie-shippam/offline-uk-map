@echo off
rem Downloads the UK map, search data, fonts and icons (about 3.4 GB). Needs internet, once.
rem Safe to stop and re-run: the map download resumes where it left off.
cd /d "%~dp0"
where node >nul 2>nul || (echo Node.js 22.13 or newer is needed: https://nodejs.org & pause & exit /b 1)
if not exist node_modules (call npm install --no-audit --no-fund || (pause & exit /b 1))
node --no-warnings scripts/setup-data.mjs %*
pause
