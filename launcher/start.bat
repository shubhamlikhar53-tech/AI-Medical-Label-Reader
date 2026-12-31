@echo off
setlocal
set "LAUNCHER_DIR=%~dp0"
set "START_PS1=%LAUNCHER_DIR%start.ps1"

if not exist "%START_PS1%" (
  echo [Error] Could not find launcher script: "%START_PS1%"
  pause
  exit /b 1
)

set "PS_EXE=%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe"
if not exist "%PS_EXE%" (
  where powershell.exe >nul 2>nul
  if errorlevel 1 (
    echo [Error] Windows PowerShell was not found on this system.
    pause
    exit /b 1
  )
  set "PS_EXE=powershell.exe"
)

"%PS_EXE%" -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File "%START_PS1%"
exit /b %ERRORLEVEL%
