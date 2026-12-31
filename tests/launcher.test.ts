import { after, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { DEFAULT_LOCAL_PORT, resolveServerConfig } from '../server.ts';
import { closeDatabase, getCurrentDatabasePath } from '../server/db/database.ts';

const REPO_ROOT = path.resolve(import.meta.dirname, '..');
const TSX_CLI = path.resolve(REPO_ROOT, 'node_modules/tsx/dist/cli.mjs');
const spawnedChildren: ChildProcess[] = [];

async function waitForHealth(
  url: string,
  child: ChildProcess,
  timeoutMs = 20000
): Promise<{
  status: string;
  application: string;
  database: string;
  port: number;
  pid: number;
}> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) {
      throw new Error(`Server process exited early with code ${child.exitCode}`);
    }
    try {
      const res = await fetch(url);
      if (res.ok) {
        return (await res.json()) as {
          status: string;
          application: string;
          database: string;
          port: number;
          pid: number;
        };
      }
    } catch {
      // Retry until ready
    }
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error(`Timed out waiting for ${url}`);
}

async function stopChild(child: ChildProcess): Promise<void> {
  if (child.exitCode !== null) {
    return;
  }
  await new Promise<void>((resolve) => {
    const timer = setTimeout(() => {
      if (child.exitCode === null) {
        child.kill('SIGKILL');
      }
      resolve();
    }, 5000);
    child.once('exit', () => {
      clearTimeout(timer);
      resolve();
    });
    child.kill('SIGTERM');
  });
}

after(async () => {
  for (const child of spawnedChildren) {
    await stopChild(child);
  }
  closeDatabase();
});

describe('Localhost 3004 Configuration & Launcher Artifacts', () => {
  it('defaults server port to 3004 locally and honors --port overrides', () => {
    assert.equal(DEFAULT_LOCAL_PORT, 3004);
    assert.deepEqual(resolveServerConfig([], {}), { port: 3004, host: undefined });
    assert.deepEqual(
      resolveServerConfig(['--port', '3000', '--host', '0.0.0.0'], {}),
      { port: 3000, host: '0.0.0.0' }
    );
    assert.throws(() => resolveServerConfig(['--port', '99999'], {}), /Invalid server port/);
  });

  it('resolves default SQLite database path inside <projectRoot>/data/medical_labels.db', () => {
    const prev = process.env.SQLITE_DB_PATH;
    delete process.env.SQLITE_DB_PATH;
    try {
      closeDatabase();
      assert.equal(
        getCurrentDatabasePath(),
        path.resolve(REPO_ROOT, 'data', 'medical_labels.db')
      );
    } finally {
      if (prev !== undefined) {
        process.env.SQLITE_DB_PATH = prev;
      }
    }
  });

  it('contains a valid multi-resolution medical app.ico and CRLF pure-ASCII launcher scripts', () => {
    const icoPath = path.resolve(REPO_ROOT, 'launcher/app.ico');
    assert.ok(fs.existsSync(icoPath), 'launcher/app.ico must exist');
    const ico = fs.readFileSync(icoPath);

    // ICONDIR: reserved=0, type=1, count=4
    assert.equal(ico.readUInt16LE(0), 0);
    assert.equal(ico.readUInt16LE(2), 1);
    const imageCount = ico.readUInt16LE(4);
    assert.equal(imageCount, 4);

    const dimensions = [];
    for (let i = 0; i < imageCount; i += 1) {
      const base = 6 + i * 16;
      const w = ico[base] === 0 ? 256 : ico[base];
      const h = ico[base + 1] === 0 ? 256 : ico[base + 1];
      const size = ico.readUInt32LE(base + 8);
      const offset = ico.readUInt32LE(base + 12);
      assert.ok(offset + size <= ico.length);
      dimensions.push(w);
      if (w === 256) {
        // Verify PNG magic signature for 256x256 Vista+ icon entry
        assert.deepEqual(
          [...ico.subarray(offset, offset + 4)],
          [0x89, 0x50, 0x4e, 0x47]
        );
      }
      assert.equal(w, h);
    }
    assert.deepEqual(dimensions, [16, 32, 48, 256]);

    const expectedFiles = [
      'launcher/start.bat',
      'launcher/start.ps1',
      'launcher/stop.bat',
      'launcher/stop.ps1',
      'launcher/create-shortcut.ps1',
      'launcher/README.txt',
    ];
    for (const rel of expectedFiles) {
      const content = fs.readFileSync(path.resolve(REPO_ROOT, rel), 'utf8');
      assert.ok(content.length > 50, `${rel} should not be empty`);
      // Ensure 7-bit ASCII so Windows cmd.exe and PowerShell 5.1 never choke on encoding
      assert.ok(!/[^\x00-\x7F]/.test(content), `${rel} must contain pure ASCII`);
      assert.ok(content.includes('\r\n'), `${rel} should use CRLF line endings`);
    }

    const startPs1 = fs.readFileSync(path.resolve(REPO_ROOT, 'launcher/start.ps1'), 'utf8');
    assert.match(startPs1, /\$Port = 3004/);
    assert.match(startPs1, /AI Medical Label Reader/);
    assert.match(startPs1, /Test-ValidPackageLock/);
    assert.match(startPs1, /Test-DependenciesReady/);
    assert.match(startPs1, /'ci'/);
    assert.match(startPs1, /Test-TcpPortOccupied/);
    assert.doesNotMatch(startPs1, /--force/);
    assert.doesNotMatch(startPs1, /--legacy-peer-deps/);

    const lockPath = path.resolve(REPO_ROOT, 'package-lock.json');
    assert.ok(fs.existsSync(lockPath), 'package-lock.json must exist for deterministic npm ci');
    const lockJson = JSON.parse(fs.readFileSync(lockPath, 'utf8')) as {
      lockfileVersion?: number;
      packages?: Record<string, { version?: string }>;
    };
    assert.ok((lockJson.lockfileVersion ?? 0) >= 2);
    const lockKeys = Object.keys(lockJson.packages ?? {});
    assert.ok(lockKeys.includes('node_modules/vite'));
    assert.ok(lockKeys.includes('node_modules/@vitejs/plugin-react'));
    assert.ok(lockKeys.includes('node_modules/esbuild'));
    assert.ok(lockKeys.includes('node_modules/@esbuild/win32-x64'));
    assert.ok(lockKeys.includes('node_modules/@rolldown/binding-win32-x64-msvc'));
    assert.ok(lockKeys.includes('node_modules/@tailwindcss/oxide-win32-x64-msvc'));
    assert.ok(lockKeys.includes('node_modules/lightningcss-win32-x64-msvc'));
  });

  it('starts Express + Vite on http://localhost:3004, enforces EADDRINUSE without switching ports, and persists SQLite across restarts', async () => {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aimlr-port3004-'));
    const tempDbPath = path.join(tempDir, 'medical_labels.db');

    try {
      // 1. Start first server instance strictly on port 3004
      const server1 = spawn(process.execPath, [TSX_CLI, 'server.ts', '--port', '3004'], {
        cwd: REPO_ROOT,
        env: {
          ...process.env,
          PORT: '3004',
          NODE_ENV: 'development',
          DISABLE_HMR: 'true',
          SQLITE_DB_PATH: tempDbPath,
        },
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      spawnedChildren.push(server1);

      const health = await waitForHealth('http://127.0.0.1:3004/api/health', server1, 25000);
      assert.equal(health.status, 'ok');
      assert.equal(health.application, 'AI Medical Label Reader');
      assert.equal(health.database, 'connected');
      assert.equal(health.port, 3004);
      assert.equal(typeof health.pid, 'number');

      // 2. Verify Vite frontend is served on the same port 3004 origin
      const htmlRes = await fetch('http://127.0.0.1:3004/');
      assert.equal(htmlRes.status, 200);
      const html = await htmlRes.text();
      assert.match(html, /AI Medical Label Reader/);

      // 3. Verify medicine catalog & save a verified scan to persistent file SQLite
      const medRes = await fetch('http://127.0.0.1:3004/api/medicines?limit=5');
      assert.equal(medRes.status, 200);
      const medJson = (await medRes.json()) as { total: number };
      assert.ok(medJson.total >= 200);

      const saveRes = await fetch('http://127.0.0.1:3004/api/scans', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          medicineName: 'Dolo-650 Tablet',
          medicineStrength: '650 mg',
          manufacturingDate: '02/2025',
          expiryDate: '01/2028',
          batchNumber: 'DL650X',
          rawOcrText: 'DOLO-650 PARACETAMOL 650 MG EXP 01/2028',
          imageSource: 'upload',
          verified: true,
          clientRequestId: 'port3004-persistence-test-001',
        }),
      });
      assert.equal(saveRes.status, 201);

      // 4. Spawn a conflicting second instance on port 3004 and ensure it exits non-zero without switching ports
      let conflictStderr = '';
      const serverConflict = spawn(process.execPath, [TSX_CLI, 'server.ts', '--port', '3004'], {
        cwd: REPO_ROOT,
        env: {
          ...process.env,
          PORT: '3004',
          NODE_ENV: 'development',
          DISABLE_HMR: 'true',
          SQLITE_DB_PATH: tempDbPath,
        },
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      spawnedChildren.push(serverConflict);
      serverConflict.stderr?.on('data', (chunk) => {
        conflictStderr += chunk.toString();
      });

      const conflictExitCode = await new Promise<number | null>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('Conflict process did not exit')), 15000);
        serverConflict.once('exit', (code) => {
          clearTimeout(timer);
          resolve(code);
        });
      });
      assert.notEqual(conflictExitCode, 0);
      assert.match(conflictStderr, /Port 3004 is already occupied/i);

      // 5. Stop first server and confirm SQLite file persists across restart on port 3004
      await stopChild(server1);

      const server2 = spawn(process.execPath, [TSX_CLI, 'server.ts', '--port', '3004'], {
        cwd: REPO_ROOT,
        env: {
          ...process.env,
          PORT: '3004',
          NODE_ENV: 'development',
          DISABLE_HMR: 'true',
          SQLITE_DB_PATH: tempDbPath,
        },
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      spawnedChildren.push(server2);

      const health2 = await waitForHealth('http://127.0.0.1:3004/api/health', server2, 25000);
      assert.equal(health2.status, 'ok');
      assert.equal(health2.port, 3004);

      const historyRes = await fetch('http://127.0.0.1:3004/api/scans');
      assert.equal(historyRes.status, 200);
      const historyJson = (await historyRes.json()) as {
        scans: Array<{ medicine_name: string; batch_number: string }>;
      };
      assert.ok(
        historyJson.scans.some(
          (s) => s.medicine_name === 'Dolo-650 Tablet' && s.batch_number === 'DL650X'
        ),
        'Saved scan must persist in SQLite across port 3004 restarts'
      );

      await stopChild(server2);

      // 6. Verify port conflict when an unrelated TCP service occupies 3004
      const unrelatedServer = net.createServer();
      await new Promise<void>((resolve) => {
        unrelatedServer.listen(3004, '127.0.0.1', () => resolve());
      });
      try {
        let unrelatedStderr = '';
        const serverBlocked = spawn(process.execPath, [TSX_CLI, 'server.ts', '--port', '3004'], {
          cwd: REPO_ROOT,
          env: {
            ...process.env,
            PORT: '3004',
            NODE_ENV: 'development',
            DISABLE_HMR: 'true',
            SQLITE_DB_PATH: tempDbPath,
          },
          stdio: ['ignore', 'pipe', 'pipe'],
        });
        spawnedChildren.push(serverBlocked);
        serverBlocked.stderr?.on('data', (chunk) => {
          unrelatedStderr += chunk.toString();
        });
        const blockedExit = await new Promise<number | null>((resolve, reject) => {
          const timer = setTimeout(() => reject(new Error('Blocked server did not exit')), 15000);
          serverBlocked.once('exit', (code) => {
            clearTimeout(timer);
            resolve(code);
          });
        });
        assert.notEqual(blockedExit, 0);
        assert.match(unrelatedStderr, /Port 3004 is already occupied/i);
      } finally {
        await new Promise<void>((resolve) => unrelatedServer.close(() => resolve()));
      }
    } finally {
      fs.rmSync(tempDir, { recursive: true, force: true });
    }
  });
});
