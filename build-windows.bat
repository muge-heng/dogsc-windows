@echo off
setlocal
cd /d %~dp0
echo [1/3] Installing Node dependencies...
call npm install
if %errorlevel% neq 0 (
  echo Failed to run npm install. Make sure Node.js 18+ is installed.
  pause
  exit /b 1
)
echo [2/3] Running RecorderCore unit tests...
call npm test
if %errorlevel% neq 0 (
  echo Unit tests failed.
  pause
  exit /b 1
)
echo [3/3] Building native Windows 11 Tauri v2 installer...
call npx @tauri-apps/cli@2 build
if %errorlevel% neq 0 (
  echo Tauri build failed. Ensure Rust toolchain (rustup) is installed.
  pause
  exit /b 1
)
echo Build succeeded! Installer is in src-tauri\target\release\bundle\nsis\
pause
