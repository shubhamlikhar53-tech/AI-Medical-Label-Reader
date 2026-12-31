# AI Medical Label Reader

A local web application for extracting printed packaging information from medicine labels using image processing, OCR, manual verification, SQLite persistence, medicine catalog lookup, and PDF report generation.

> **Disclaimer:** This application extracts printed packaging information for documentation purposes only. It does not provide medical diagnosis, dosage recommendations, prescriptions, or treatment advice.

## Technology Stack

- **Frontend:** React 19, TypeScript, Vite
- **Image Processing:** OpenCV.js
- **OCR Engine:** Tesseract.js
- **Backend:** Node.js, Express.js
- **Database:** SQLite (`better-sqlite3`)
- **PDF Generation:** jsPDF

## Windows 11 Desktop Launch

1. Extract the complete ZIP to a writable folder (for example, `Documents\\AI_Medical_Label_Reader`).
2. Ensure Node.js 22 LTS (22.12 or newer) is installed.
3. Run `launcher\\create-shortcut.ps1` once in PowerShell to create the Desktop shortcut. If script execution is blocked, run PowerShell as your normal user and execute `Set-ExecutionPolicy -Scope Process Bypass` before running the script.
4. Double-click the **AI Medical Label Reader** Desktop icon. The launcher installs dependencies on first run, starts the server, waits for the health endpoint, and opens `http://localhost:3004`.
5. Use `launcher\\stop.bat` to stop the application server.

The SQLite database is stored persistently at `data\\medical_labels.db`.

## Dependency Compatibility

The project pins `vite` to **8.4.4** and `@vitejs/plugin-react` to **6.3.1**. These versions are intentionally kept as a compatible pair (the React plugin requires Vite 8). `package.json` and `package-lock.json` must be kept together from this ZIP. The launcher uses `npm ci` when the lockfile is present; do not mix package files from another project copy or use `--force` / `--legacy-peer-deps` to hide dependency conflicts.

## Developer Commands

```bash
npm ci
npm test
npm run lint
npm run build
```

The desktop launcher is configured for port **3004** and will not silently switch to another port.
