@echo off
setlocal
cd /d "%~dp0"
node -e "const v=process.versions.node.split('.').map(Number);process.exit(v[0]>24||v[0]==24&&v[1]>=14?0:1)" >nul 2>&1
if errorlevel 1 (
  echo Please install Node.js 24.14 or newer from https://nodejs.org
  pause
  exit /b 1
)
if not exist public\index.html (
  echo Run npm ci and npm run build first, or use the pre-built ZIP.
  pause
  exit /b 1
)
node server/main.ts --demo --open %*
if errorlevel 1 pause
