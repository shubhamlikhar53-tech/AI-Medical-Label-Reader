import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { Server } from 'node:http';
import { attachErrorHandler, createApiApp } from '../server.ts';
import { closeDatabase, getDatabase } from '../server/db/database.ts';

let server: Server;
let baseUrl: string;

before(async () => {
  process.env.SQLITE_DB_PATH = ':memory:';
  getDatabase(':memory:');
  const app = createApiApp();
  attachErrorHandler(app);

  await new Promise<void>((resolve) => {
    server = app.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      if (addr && typeof addr === 'object') {
        baseUrl = `http://127.0.0.1:${addr.port}`;
      }
      resolve();
    });
  });
});

after(async () => {
  delete process.env.SQLITE_DB_PATH;
  closeDatabase();
  if (server) {
    server.closeAllConnections();
    await new Promise<void>((resolve, reject) => {
      server.close((err) => (err ? reject(err) : resolve()));
    });
  }
});

describe('Express API & SQLite Database', () => {
  it('returns healthy status from GET /api/health', async () => {
    const res = await fetch(`${baseUrl}/api/health`);
    assert.equal(res.status, 200);
    const body = (await res.json()) as { status: string; database: string };
    assert.equal(body.status, 'ok');
    assert.equal(body.database, 'connected');
  });

  it('1. saves a valid verified scan record and rejects empty/unverified/base64 payloads', async () => {
    const emptyRes = await fetch(`${baseUrl}/api/scans`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        medicineName: '',
        expiryDate: '',
        rawOcrText: '',
        verified: true,
      }),
    });
    assert.equal(emptyRes.status, 400);

    const base64Res = await fetch(`${baseUrl}/api/scans`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        medicineName: 'Paracetamol',
        rawOcrText: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUg==',
        verified: true,
      }),
    });
    assert.equal(base64Res.status, 400);

    const validRes = await fetch(`${baseUrl}/api/scans`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        medicineName: 'Paracetamol',
        medicineStrength: '500 mg',
        manufacturingDate: '01/2025',
        expiryDate: '08/2027',
        batchNumber: 'AB1234',
        rawOcrText: 'PARACETAMOL 500 MG EXP 08/2027',
        imageSource: 'upload',
        verified: true,
        clientRequestId: 'req-unique-0001',
      }),
    });
    assert.equal(validRes.status, 201);
    const created = (await validRes.json()) as {
      scan: { id: number; medicine_name: string; verified: number };
    };
    assert.equal(created.scan.medicine_name, 'Paracetamol');
    assert.equal(created.scan.verified, 1);
  });

  it('2. retrieves saved records via GET /api/scans and GET /api/scans/:id', async () => {
    const listRes = await fetch(`${baseUrl}/api/scans`);
    assert.equal(listRes.status, 200);
    const listBody = (await listRes.json()) as {
      scans: Array<{ id: number; medicine_name: string }>;
    };
    assert.ok(listBody.scans.length >= 1);

    const firstId = listBody.scans[0].id;
    const itemRes = await fetch(`${baseUrl}/api/scans/${firstId}`);
    assert.equal(itemRes.status, 200);
    const itemBody = (await itemRes.json()) as {
      scan: { id: number; medicine_name: string };
    };
    assert.equal(itemBody.scan.id, firstId);
  });

  it('3. handles invalid record IDs and SQL injection probes safely', async () => {
    const alphaRes = await fetch(`${baseUrl}/api/scans/abc`);
    assert.equal(alphaRes.status, 400);

    const zeroRes = await fetch(`${baseUrl}/api/scans/0`);
    assert.equal(zeroRes.status, 400);

    const sqliRes = await fetch(
      `${baseUrl}/api/scans/${encodeURIComponent('1 OR 1=1')}`
    );
    assert.equal(sqliRes.status, 400);

    const missingRes = await fetch(`${baseUrl}/api/scans/999999`);
    assert.equal(missingRes.status, 404);
  });

  it('4. rejects excessively large payloads with HTTP 413', async () => {
    const oversizedText = 'A'.repeat(600 * 1024); // > 512 KB
    const res = await fetch(`${baseUrl}/api/scans`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        medicineName: 'Paracetamol',
        rawOcrText: oversizedText,
        verified: true,
      }),
    });
    assert.equal(res.status, 413);
  });

  it('5. blocks duplicate submissions with the same clientRequestId (HTTP 409)', async () => {
    const payload = {
      medicineName: 'Amoxicillin',
      expiryDate: '12/2027',
      rawOcrText: 'AMOXICILLIN EXP 12/2027',
      imageSource: 'camera',
      verified: true,
      clientRequestId: 'req-dup-check-99',
    };

    const first = await fetch(`${baseUrl}/api/scans`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    assert.equal(first.status, 201);

    const duplicate = await fetch(`${baseUrl}/api/scans`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    assert.equal(duplicate.status, 409);
  });

  it('6. returns HTTP 500 cleanly when database is unavailable', async () => {
    closeDatabase();
    // Point to /dev/null/bad.db (cannot create directory under /dev/null)
    process.env.SQLITE_DB_PATH = '/dev/null/bad.db';

    try {
      const healthRes = await fetch(`${baseUrl}/api/health`);
      assert.equal(healthRes.status, 500);
      const scansRes = await fetch(`${baseUrl}/api/scans`);
      assert.equal(scansRes.status, 500);
    } finally {
      process.env.SQLITE_DB_PATH = ':memory:';
      getDatabase(':memory:');
    }
  });

  it('7. seeds >=200 Indian medicine catalog records idempotently and supports search & detail lookup', async () => {
    const db = getDatabase(':memory:');
    const countBefore = (
      db.prepare('SELECT COUNT(*) AS cnt FROM medicines').get() as { cnt: number }
    ).cnt;
    assert.ok(countBefore >= 200, `Expected >= 200 medicines, got ${countBefore}`);

    // Re-running migrations & seeding must not duplicate medicine records
    const { runDatabaseMigrations, seedMedicineCatalog } = await import(
      '../server/db/migrations.ts'
    );
    runDatabaseMigrations(db);
    seedMedicineCatalog(db);
    const countAfter = (
      db.prepare('SELECT COUNT(*) AS cnt FROM medicines').get() as { cnt: number }
    ).cnt;
    assert.equal(countAfter, countBefore);

    const searchRes = await fetch(
      `${baseUrl}/api/medicines?q=${encodeURIComponent('Paracetamol')}&category=${encodeURIComponent('Pain Relief')}`
    );
    assert.equal(searchRes.status, 200);
    const searchBody = (await searchRes.json()) as {
      medicines: Array<{ medicine_id: string; brand_name: string }>;
      total: number;
      categories: string[];
    };
    assert.ok(searchBody.total >= 1);
    assert.ok(searchBody.categories.length >= 12);

    const detailRes = await fetch(
      `${baseUrl}/api/medicines/${encodeURIComponent(
        searchBody.medicines[0].medicine_id
      )}`
    );
    assert.equal(detailRes.status, 200);
  });

  it('8. classifies catalog matches cleanly into Exact Match, Possible Match, and No Match Found', async () => {
    const exactRes = await fetch(`${baseUrl}/api/medicines/match`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ medicineName: 'Dolo 650', strength: '650 mg' }),
    });
    assert.equal(exactRes.status, 200);
    const exactBody = (await exactRes.json()) as {
      status: string;
      matches: Array<{ matchType: string; medicine: { brand_name: string } }>;
    };
    assert.equal(exactBody.status, 'exact_match');
    assert.equal(exactBody.matches[0].matchType, 'exact');

    const possibleRes = await fetch(`${baseUrl}/api/medicines/match`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        medicineName: 'Paracetamol Tablets a',
        strength: '500 mg',
      }),
    });
    assert.equal(possibleRes.status, 200);
    const possibleBody = (await possibleRes.json()) as {
      status: string;
      matches: Array<{ medicine: { generic_name: string } }>;
    };
    assert.ok(
      possibleBody.status === 'exact_match' ||
        possibleBody.status === 'possible_match'
    );
    assert.ok(possibleBody.matches.length > 0);

    const noneRes = await fetch(`${baseUrl}/api/medicines/match`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        medicineName: 'UnlistedSyntheticCompoundXYZ',
        strength: '999 mg',
      }),
    });
    assert.equal(noneRes.status, 200);
    const noneBody = (await noneRes.json()) as {
      status: string;
      matches: unknown[];
    };
    assert.equal(noneBody.status, 'no_match');
    assert.equal(noneBody.matches.length, 0);
  });

  it('9. supports scan search, PDF metadata update, delete, and SQLite backup/restore without duplicates', async () => {
    const createRes = await fetch(`${baseUrl}/api/scans`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        medicineName: 'Dolo 650',
        medicineStrength: '650 mg',
        manufacturingDate: '02/2025',
        expiryDate: '01/2028',
        batchNumber: 'DL650X',
        rawOcrText: 'DOLO 650 TABLETS\nEXP 01/2028',
        detectedData: {
          medicineName: 'Dolo 650 Tablets',
          medicineStrength: '650 mg',
        },
        matchedMedicineId: 'MED-0001',
        imageSource: 'upload',
        verified: true,
        clientRequestId: 'req-history-lifecycle-01',
      }),
    });
    assert.equal(createRes.status, 201);
    const created = (await createRes.json()) as { scan: { id: number } };

    // Search filter
    const filteredRes = await fetch(
      `${baseUrl}/api/scans?q=DL650X&verified=verified`
    );
    assert.equal(filteredRes.status, 200);
    const filteredBody = (await filteredRes.json()) as {
      scans: Array<{ id: number; matched_medicine_id: string }>;
    };
    assert.equal(filteredBody.scans.length, 1);
    assert.equal(filteredBody.scans[0].matched_medicine_id, 'MED-0001');

    // Update PDF reference
    const patchRes = await fetch(`${baseUrl}/api/scans/${created.scan.id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ pdfReportRef: 'Medicine_Label_Report_20261215.pdf' }),
    });
    assert.equal(patchRes.status, 200);
    const patchedBody = (await patchRes.json()) as {
      scan: { pdf_report_ref: string };
    };
    assert.equal(
      patchedBody.scan.pdf_report_ref,
      'Medicine_Label_Report_20261215.pdf'
    );

    // Backup export
    const backupRes = await fetch(`${baseUrl}/api/database/backup`);
    assert.equal(backupRes.status, 200);
    const backup = (await backupRes.json()) as {
      counts: { scans: number; medicines: number };
      scans: unknown[];
    };
    assert.ok(backup.counts.medicines >= 200);
    assert.ok(backup.counts.scans >= 1);

    // Delete record
    const delRes = await fetch(`${baseUrl}/api/scans/${created.scan.id}`, {
      method: 'DELETE',
    });
    assert.equal(delRes.status, 200);

    const checkDeleted = await fetch(`${baseUrl}/api/scans/${created.scan.id}`);
    assert.equal(checkDeleted.status, 404);

    // Restore from backup brings record back without creating duplicates on second restore
    const restoreFirst = await fetch(`${baseUrl}/api/database/restore`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ scans: backup.scans }),
    });
    assert.equal(restoreFirst.status, 200);
    const restoreBody1 = (await restoreFirst.json()) as {
      restoredScans: number;
      skippedDuplicates: number;
    };
    assert.equal(restoreBody1.restoredScans, 1);

    const restoreSecond = await fetch(`${baseUrl}/api/database/restore`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ scans: backup.scans }),
    });
    assert.equal(restoreSecond.status, 200);
    const restoreBody2 = (await restoreSecond.json()) as {
      restoredScans: number;
      skippedDuplicates: number;
    };
    assert.equal(restoreBody2.restoredScans, 0);
    assert.ok(restoreBody2.skippedDuplicates >= 1);
  });
});
