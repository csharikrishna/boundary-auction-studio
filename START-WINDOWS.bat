@echo off
setlocal
cd /d "%~dp0"

echo ============================================
echo   BOUNDARY AUCTION STUDIO - LOCAL START
echo ============================================

where node >nul 2>nul
if errorlevel 1 (
  echo Node.js was not found. Install Node.js 22 or newer first.
  pause
  exit /b 1
)

if not exist .env (
  copy .env.example .env >nul
  echo Created .env from .env.example
)

echo Installing workspace dependencies...
npm install
if errorlevel 1 (
  echo Dependency installation failed. Check your network and npm registry access.
  pause
  exit /b 1
)

echo Starting web app and API...
npm run dev
pause
