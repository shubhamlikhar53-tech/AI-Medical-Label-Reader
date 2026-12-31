@echo off
setlocal
set "LAUNCHER_DIR=%~dp0"
set "STOP_PS1=%LAUNCHER_DIR%stop.ps1"

if not exist "%STOP_PS1%" (
  echo [Error] Could not find stop script: "%STOP_PS1%"
  pause
  exit /b 1
)

powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%STOP_PS1%"
set "EXIT_CODE=%ERRORLEVEL%"
if "%EXIT_CODE%"=="0" (
  echo.
  echo AI Medical Label Reader stopped cleanly.
) else (
  echo.
  echo Failed to stop AI Medical Label Reader cleanly.
)
timeout /t 2 >nul
exit /b %EXIT_CODE%
