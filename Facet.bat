@echo off
title Facet - SCAD Studio
cd /d "%~dp0"

where npm >nul 2>nul
if errorlevel 1 (
  echo.
  echo   Node.js / npm was not found on your PATH.
  echo   Install Node.js first:  https://nodejs.org
  echo.
  pause
  exit /b 1
)

if not exist node_modules (
  echo   First run - installing dependencies, this can take a minute...
  call npm install
)

echo.
echo   ============================================
echo     Facet - SCAD Studio
echo     Building and opening the app window...
echo     You can minimize this console; closing it
echo     closes Facet.
echo   ============================================
echo.

call npm run app
