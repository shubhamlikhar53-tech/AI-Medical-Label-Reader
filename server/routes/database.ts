import { Router } from 'express';
import type { Request, Response } from 'express';
import { getDatabase } from '../db/database.ts';
import type { MedicineRow, ScanRow } from '../db/database.ts';

const databaseRouter = Router();

const ALLOWED_IMAGE_SOURCES = new Set(['upload', 'camera', 'manual']);
const BASE64_IMAGE_REGEX = /data:image\/[a-zA-Z0-9.+-]+;base64,/i;

function sanitizeStr(val: unknown, fallback: string, maxLen: number): string {
  if (typeof val !== 'string') return fallback;
  if (BASE64_IMAGE_REGEX.test(val)) {
    throw new Error('Backup contains disallowed base64 image data.');
  }
  const cleaned = val.replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/g, '').trim();
  return cleaned ? cleaned.slice(0, maxLen) : fallback;
}

databaseRouter.get('/backup', (_req: Request, res: Response) => {
  try {
    const db = getDatabase();
    const scans = db
      .prepare(
        `SELECT id, medicine_name, medicine_strength, manufacturing_date, expiry_date,
                batch_number, raw_ocr_text, image_source, verified, client_request_id,
                detected_json, matched_medicine_id, pdf_report_ref, created_at, updated_at
         FROM scans
         ORDER BY id ASC`
      )
      .all() as ScanRow[];

    const medicines = db
      .prepare(
        `SELECT medicine_id, brand_name, generic_name, active_ingredients,
                strength, dosage_form, manufacturer, category, packaging_info,
                normalized_brand, normalized_generic, created_at
         FROM medicines
         ORDER BY medicine_id ASC`
      )
      .all() as MedicineRow[];

    const dateTag = new Date().toISOString().slice(0, 10);
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="ai_medical_label_reader_backup_${dateTag}.json"`
    );
    res.status(200).json({
      application: 'AI Medical Label Reader',
      exportedAt: new Date().toISOString(),
      counts: {
        scans: scans.length,
        medicines: medicines.length,
      },
      scans,
      medicines,
    });
  } catch (error) {
    console.error('Database backup failed:', error);
    res.status(500).json({ error: 'Unable to export database backup.' });
  }
});

databaseRouter.post('/restore', (req: Request, res: Response) => {
  const body = req.body as Record<string, unknown> | undefined;
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    res.status(400).json({ error: 'Invalid backup payload.' });
    return;
  }

  if (!Array.isArray(body.scans)) {
    res
      .status(400)
      .json({ error: 'Backup payload must include a scans array.' });
    return;
  }

  try {
    const db = getDatabase();
    const checkByClientId = db.prepare(
      `SELECT id FROM scans WHERE client_request_id = ?`
    );
    const checkByFingerprint = db.prepare(
      `SELECT id FROM scans
       WHERE medicine_name = ? AND expiry_date = ? AND batch_number = ? AND created_at = ?`
    );

    const insertScan = db.prepare(`
      INSERT INTO scans (
        medicine_name,
        medicine_strength,
        manufacturing_date,
        expiry_date,
        batch_number,
        raw_ocr_text,
        image_source,
        verified,
        client_request_id,
        detected_json,
        matched_medicine_id,
        pdf_report_ref,
        created_at,
        updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    let restoredScans = 0;
    let skippedDuplicates = 0;

    const tx = db.transaction(() => {
      for (const rawItem of body.scans as unknown[]) {
        if (!rawItem || typeof rawItem !== 'object' || Array.isArray(rawItem)) {
          throw new Error('Each scan item in backup must be an object.');
        }
        const item = rawItem as Record<string, unknown>;
        const medName = sanitizeStr(item.medicine_name, 'Not Detected', 200);
        const strength = sanitizeStr(
          item.medicine_strength,
          'Not Detected',
          200
        );
        const mfg = sanitizeStr(item.manufacturing_date, 'Not Detected', 200);
        const exp = sanitizeStr(item.expiry_date, 'Not Detected', 200);
        const batch = sanitizeStr(item.batch_number, 'Not Detected', 200);
        const rawOcr = sanitizeStr(item.raw_ocr_text, 'Not Detected', 20000);

        const rawSource =
          typeof item.image_source === 'string'
            ? item.image_source.trim().toLowerCase()
            : 'upload';
        const imageSource = ALLOWED_IMAGE_SOURCES.has(rawSource)
          ? rawSource
          : 'upload';

        const verified = item.verified === 1 || item.verified === true ? 1 : 0;
        const clientReqId =
          typeof item.client_request_id === 'string' &&
          /^[a-zA-Z0-9_-]{8,64}$/.test(item.client_request_id.trim())
            ? item.client_request_id.trim()
            : null;

        const detectedJson =
          typeof item.detected_json === 'string' &&
          !BASE64_IMAGE_REGEX.test(item.detected_json)
            ? item.detected_json.slice(0, 25000)
            : '{}';

        const matchedMedId =
          typeof item.matched_medicine_id === 'string' &&
          /^[A-Za-z0-9_-]{3,40}$/.test(item.matched_medicine_id.trim())
            ? item.matched_medicine_id.trim()
            : null;

        const pdfRef =
          typeof item.pdf_report_ref === 'string' &&
          item.pdf_report_ref.trim().length > 0
            ? sanitizeStr(item.pdf_report_ref, '', 160)
            : null;

        const createdAt =
          typeof item.created_at === 'string' && item.created_at.trim()
            ? sanitizeStr(item.created_at, new Date().toISOString(), 64)
            : new Date().toISOString();

        const updatedAt =
          typeof item.updated_at === 'string' && item.updated_at.trim()
            ? sanitizeStr(item.updated_at, createdAt, 64)
            : null;

        if (clientReqId && checkByClientId.get(clientReqId)) {
          skippedDuplicates++;
          continue;
        }
        if (checkByFingerprint.get(medName, exp, batch, createdAt)) {
          skippedDuplicates++;
          continue;
        }

        insertScan.run(
          medName,
          strength,
          mfg,
          exp,
          batch,
          rawOcr,
          imageSource,
          verified,
          clientReqId,
          detectedJson,
          matchedMedId,
          pdfRef,
          createdAt,
          updatedAt
        );
        restoredScans++;
      }
    });

    tx();

    const totalRow = db
      .prepare(`SELECT COUNT(*) AS total FROM scans`)
      .get() as { total: number };

    res.status(200).json({
      restoredScans,
      skippedDuplicates,
      totalScans: totalRow.total,
    });
  } catch (error) {
    console.error('Database restore failed:', error);
    const msg =
      error instanceof Error
        ? error.message
        : 'Unable to restore backup records.';
    res.status(400).json({ error: msg });
  }
});

export { databaseRouter };
