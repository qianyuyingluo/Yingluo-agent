@echo off
setlocal
cd /d "%~dp0"
title Yingluo Agent
where node.exe >nul 2>nul || (
  echo Install Node.js 24 LTS before starting Yingluo Agent.
  pause
  exit /b 1
)
set "install="
if not exist "node_modules\undici\package.json" set "install=1"
if not exist "node_modules\gpt-tokenizer\package.json" set "install=1"
if defined install (
  call npm.cmd ci || goto fail
)
node.exe -e "const fs=require('node:fs');const built=fs.statSync('dist/index.html',{throwIfNoEntry:false})?.mtimeMs||0;const files=['index.html','package.json','vite.config.ts',...['src','shared'].flatMap(d=>fs.readdirSync(d,{recursive:true}).map(f=>d+'/'+f))];if(!built||files.some(f=>fs.statSync(f).mtimeMs>built))process.exit(1)"
if errorlevel 1 set "install=1"
if defined install (
  call npm.cmd run build || goto fail
)
node.exe server\start.mjs --open
if errorlevel 1 goto fail
exit /b 0
:fail
echo Failed to start. See the message above.
pause
exit /b 1
