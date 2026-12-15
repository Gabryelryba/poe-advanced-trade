@echo off
rem PoE Advanced Trade - double-click this file to start the app on Windows.
setlocal
title PoE Advanced Trade
cd /d "%~dp0"

rem 1) Node.js 18 or newer already installed? Use it.
node -e "process.exit(+process.versions.node.split('.')[0] < 18)" >nul 2>nul
if not errorlevel 1 goto :have_node

rem 2) Otherwise use (or download) a private copy inside this folder (.runtime).
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0scripts\get-node.ps1"
if errorlevel 1 goto :fail
set /p NODE_DIR=<"%~dp0.runtime\node-path.txt"
set "PATH=%NODE_DIR%;%PATH%"

:have_node
if exist "node_modules\electron\package.json" goto :run
echo.
echo  First run: installing the app. This takes a minute or two...
echo.
call npm install --no-audit --no-fund
if errorlevel 1 (
  echo.
  echo  Installation failed. Check your internet connection and run start.bat again.
  goto :fail
)

:run
call npm start
if errorlevel 1 goto :fail
exit /b 0

:fail
echo.
pause
exit /b 1
