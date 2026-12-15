@echo off
rem PoE Advanced Trade - double-click this file to start the app on Windows.
title PoE Advanced Trade
cd /d "%~dp0"

where node >nul 2>nul
if errorlevel 1 (
  echo.
  echo  Node.js is not installed.
  echo  1. Download the LTS version from https://nodejs.org and install it ^(Next, Next, Finish^).
  echo  2. Then double-click start.bat again.
  echo.
  pause
  exit /b 1
)

if not exist "node_modules\electron\package.json" (
  echo.
  echo  First run: installing the app. This takes a minute or two...
  echo.
  call npm install --no-audit --no-fund
  if errorlevel 1 (
    echo.
    echo  Installation failed. Check your internet connection and try again.
    pause
    exit /b 1
  )
)

call npm start
if errorlevel 1 pause
