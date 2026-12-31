# Packaging and audit notes

- Project package name set to `ai-medical-label-reader`.
- `npm start` now runs `tsx server.ts`, matching the development entry point.
- Tesseract English data is placed at `server/tessdata/eng.traineddata`, the path served by the backend and used by the OCR service.
- Runtime database, logs, PID files, nested ZIP archives, and `node_modules` are excluded.
- `.env.example` is retained; no real `.env` file is included.

## Verification status

This archive has been structurally packaged. A clean dependency install and successful runtime/build/test verification have not been completed in this environment. Run `npm ci`, `npm run lint`, `npm test`, and `npm run build` on a machine with Node.js 22.12+ and network access before treating the application as fully verified.
