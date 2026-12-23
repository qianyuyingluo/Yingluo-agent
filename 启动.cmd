@echo off
setlocal
cd /d "%~dp0"
title Yingluo Agent
where node.exe >nul 2>nul || (
  echo Install Node.js 24 LTS before starting Yingluo Agent.
  pause
  exit /b 1
)
if not exist "node_modules\undici\package.json" (
  call npm.cmd ci || goto fail
)
if not exist "dist\index.html" (
  call npm.cmd run build || goto fail
)
node.exe server\start.mjs --open
if errorlevel 1 goto fail
exit /b 0
:fail
echo Failed to start. See the message above.
pause
exit /b 1
