@echo off
setlocal
cd /d %~dp0
echo Starting DogSC Windows Studio...
where python >nul 2>&1
if %errorlevel%==0 (
  python start.py
  goto :eof
)
where py >nul 2>&1
if %errorlevel%==0 (
  py -3 start.py
  goto :eof
)
echo Error: Python 3 is required to run start.bat.
echo Please install Python 3 from Microsoft Store or run build-windows.bat for native exe.
pause
