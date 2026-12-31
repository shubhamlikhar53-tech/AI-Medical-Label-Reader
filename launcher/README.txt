AI Medical Label Reader - Windows 11 Desktop Launcher
=========================================================

Local Application URL:
  http://localhost:3004

Launcher Files:
  launcher\app.ico               Medical scanner & capsule icon
  launcher\create-shortcut.ps1   Creates "AI Medical Label Reader" on your Desktop
  launcher\start.bat             Starts the app in the background & opens the browser
  launcher\start.ps1             PowerShell startup & health-check controller
  launcher\stop.bat              Safely stops the background server
  launcher\stop.ps1              Verified process shutdown helper

Prerequisites (Windows 11):
  - Node.js 22 LTS (or 20.19+) with npm installed from https://nodejs.org

Quick Start (Desktop Shortcut):
  1. Right-click "launcher\create-shortcut.ps1" and select "Run with PowerShell"
     (or run in PowerShell from the project folder:
      powershell -ExecutionPolicy Bypass -File .\launcher\create-shortcut.ps1)
     This creates the "AI Medical Label Reader" shortcut on your Windows Desktop
     using launcher\app.ico.
  2. Double-click "AI Medical Label Reader" on your Desktop.
     - Automatically runs "npm ci" (using package-lock.json) on first run if node_modules is missing.
     - Starts the Express + Vite server silently in the background on port 3004.
     - Waits for /api/health and the UI to become ready.
     - Opens http://localhost:3004 in your default browser.
     - If already running, simply opens http://localhost:3004 without starting a second copy.

Stopping the Application:
  - Double-click "launcher\stop.bat".
  - Only the AI Medical Label Reader process is stopped; unrelated apps are never touched.

Port 3004 Conflict Policy:
  - This application strictly uses http://localhost:3004 and never silently switches ports.
  - If port 3004 is occupied by another program, a Windows error dialog explains the conflict
    and leaves the other program untouched.

Database Persistence & Logs:
  - SQLite database file: data\medical_labels.db (inside the project root).
  - Saved scans and the 228-entry medicine catalog persist across restarts.
  - Background server logs: launcher\server.log and launcher\server.err.log
