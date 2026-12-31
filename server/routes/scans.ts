import { Router } from 'express';
import type { Request, Response } from 'express';
import { getDatabase } from '../db/database.ts';
import type { ScanRow } from '../db/database.ts';

const scansRouter = Router();

const MAX_FIELD_LENGTH = 200;
const MAX_OCR_TEXT_LENGTH = 20000;
const ALLOWED_IMAGE_SOURCES = new Set(['upload', 'camera', 'manual']);
const BASE64_IMAGE_REGEX = /data:image\/[a-zA-Z0-9.+-]+;base64,/i;
const CLIENT_REQUEST_ID_REGEX = /^[a-zA-Z0-9_-]{8,64}$/;
const MEDICINE_ID_REGEX = /^[A-Za-z0-9_-]{3,40}$/;

const SELECT_COLUMNS = `
  id, medicine_name, medicine_strength, manufacturing_date, expiry_date,
  batch_number, raw_ocr_text, image_source, verified, client_request_id,
  detected_json, matched_medicine_id, pdf_report_ref, created_at, updated_at
`;

function escapeLikePattern(value: string): string {
  return value.replace(/[\\%_]/g, (ch) => `\\${ch}`);
}

function sanitizeText(value: string, preserveNewlines: boolean): string {
  const pattern = preserveNewlines
    ? /[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/g
    : /[\x00-\x1F\x7F]/g;
  return value.replace(pattern, '').trim();
}

function validateAndNormalizeStringField(
  rawValue: unknown,
  fieldName: string,
  maxLength: number,
  preserveNewlines = false
): { ok: true; value: string } | { ok: false; error: string } {
  if (rawValue === undefined || rawValue === null) {
    return { ok: true, value: 'Not Detected' };
  }
  if (typeof rawValue !== 'string') {
    return { ok: false, error: `${fieldName} must be a string.` };
  }
  if (BASE64_IMAGE_REGEX.test(rawValue)) {
    return {
      ok: false,
      error: `${fieldName} must not contain base64 image data.`,
    };
  }
  const cleaned = sanitizeText(rawValue, preserveNewlines);
  if (!cleaned) {
    return { ok: true, value: 'Not Detected' };
  }
  return { ok: true, value: cleaned.slice(0, maxLength) };
}

function serializeDetectedSnapshot(rawDetected: unknown): string {
  if (!rawDetected || typeof rawDetected !== 'object' || Array.isArray(rawDetected)) {
    return '{}';
  }
  const obj = rawDetected as Record<string, unknown>;
  const safeObj: Record<string, string> = {};
  const keys = [
    'medicineName',
    'medicineStrength',
    'manufacturingDate',
    'expiryDate',
    'batchNumber',
    'rawOcrText',
  ] as const;

  for (const k of keys) {
    const val = obj[k];
    if (typeof val === 'string' && !BASE64_IMAGE_REGEX.test(val)) {
      const cleaned = sanitizeText(val, k === 'rawOcrText');
      if (cleaned) {
        safeObj[k] = cleaned.slice(0, k === 'rawOcrText' ? MAX_OCR_TEXT_LENGTH : MAX_FIELD_LENGTH);
      }
    }
  }
  return JSON.stringify(safeObj);
}

scansRouter.get('/', (req: Request, res: Response) => {
  try {
    const db = getDatabase();
    const rawQuery = typeof req.query.q === 'string' ? req.query.q.trim() : '';
    const verifiedFilter =
      typeof req.query.verified === 'string'
        ? req.query.verified.trim().toLowerCase()
        : 'all';
    const parsedLimit = Number(req.query.limit ?? 100);
    const limit = Number.isFinite(parsedLimit)
      ? Math.min(200, Math.max(1, Math.trunc(parsedLimit)))
      : 100;

    const conditions: string[] = [];
    const params: unknown[] = [];

    if (verifiedFilter === 'verified') {
      conditions.push('verified = 1');
    } else if (verifiedFilter === 'unverified') {
      conditions.push('verified = 0');
    }

    if (rawQuery.length > 0) {
      const pattern = `%${escapeLikePattern(rawQuery.toLowerCase())}%`;
      conditions.push(`(
        LOWER(medicine_name) LIKE ? ESCAPE '\\' OR
        LOWER(medicine_strength) LIKE ? ESCAPE '\\' OR
        LOWER(batch_number) LIKE ? ESCAPE '\\' OR
        LOWER(manufacturing_date) LIKE ? ESCAPE '\\' OR
        LOWER(expiry_date) LIKE ? ESCAPE '\\' OR
        LOWER(raw_ocr_text) LIKE ? ESCAPE '\\' OR
        LOWER(COALESCE(pdf_report_ref, '')) LIKE ? ESCAPE '\\'
      )`);
      params.push(
        pattern,
        pattern,
        pattern,
        pattern,
        pattern,
        pattern,
        pattern
      );
    }

    const whereClause =
      conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';

    const countRow = db
      .prepare(`SELECT COUNT(*) AS total FROM scans ${whereClause}`)
      .get(...params) as { total: number };

    const rows = db
      .prepare(
        `SELECT ${SELECT_COLUMNS}
         FROM scans
         ${whereClause}
         ORDER BY id DESC
         LIMIT ?`
      )
      .all(...params, limit) as ScanRow[];

    res.status(200).json({ scans: rows, total: countRow.total });
  } catch (error) {
    console.error('Failed to fetch scans:', error);
    res.status(500).json({ error: 'Unable to retrieve scan records.' });
  }
});

scansRouter.get('/:id', (req: Request, res: Response) => {
  const rawId = req.params.id;
  if (typeof rawId !== 'string' || !/^\d+$/.test(rawId)) {
    res.status(400).json({ error: 'Invalid scan record identifier.' });
    return;
  }

  const idParam = Number(rawId);
  if (!Number.isSafeInteger(idParam) || idParam <= 0) {
    res.status(400).json({ error: 'Invalid scan record identifier.' });
    return;
  }

  try {
    const db = getDatabase();
    const row = db
      .prepare(
        `SELECT ${SELECT_COLUMNS}
         FROM scans
         WHERE id = ?`
      )
      .get(idParam) as ScanRow | undefined;

    if (!row) {
      res.status(404).json({ error: 'Scan record not found.' });
      return;
    }

    res.status(200).json({ scan: row });
  } catch (error) {
    console.error('Failed to retrieve scan record:', error);
    res.status(500).json({ error: 'Unable to retrieve scan record.' });
  }
});

scansRouter.post('/', (req: Request, res: Response) => {
  const body = req.body as Record<string, unknown> | undefined;
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    res.status(400).json({ error: 'Invalid request payload.' });
    return;
  }

  const nameResult = validateAndNormalizeStringField(
    body.medicineName,
    'medicineName',
    MAX_FIELD_LENGTH
  );
  if (!nameResult.ok) {
    res.status(400).json({ error: nameResult.error });
    return;
  }

  const strengthResult = validateAndNormalizeStringField(
    body.medicineStrength,
    'medicineStrength',
    MAX_FIELD_LENGTH
  );
  if (!strengthResult.ok) {
    res.status(400).json({ error: strengthResult.error });
    return;
  }

  const mfgResult = validateAndNormalizeStringField(
    body.manufacturingDate,
    'manufacturingDate',
    MAX_FIELD_LENGTH
  );
  if (!mfgResult.ok) {
    res.status(400).json({ error: mfgResult.error });
    return;
  }

  const expResult = validateAndNormalizeStringField(
    body.expiryDate,
    'expiryDate',
    MAX_FIELD_LENGTH
  );
  if (!expResult.ok) {
    res.status(400).json({ error: expResult.error });
    return;
  }

  const batchResult = validateAndNormalizeStringField(
    body.batchNumber,
    'batchNumber',
    MAX_FIELD_LENGTH
  );
  if (!batchResult.ok) {
    res.status(400).json({ error: batchResult.error });
    return;
  }

  const ocrResult = validateAndNormalizeStringField(
    body.rawOcrText,
    'rawOcrText',
    MAX_OCR_TEXT_LENGTH,
    true
  );
  if (!ocrResult.ok) {
    res.status(400).json({ error: ocrResult.error });
    return;
  }

  const hasMeaningfulField = [
    nameResult.value,
    strengthResult.value,
    mfgResult.value,
    expResult.value,
    batchResult.value,
    ocrResult.value,
  ].some((val) => val !== 'Not Detected');

  if (!hasMeaningfulField) {
    res.status(400).json({
      error:
        'Cannot save an empty scan record. At least one medicine field or extracted OCR text is required.',
    });
    return;
  }

  let clientRequestId: string | null = null;
  if (body.clientRequestId !== undefined && body.clientRequestId !== null) {
    if (
      typeof body.clientRequestId !== 'string' ||
      !CLIENT_REQUEST_ID_REGEX.test(body.clientRequestId.trim())
    ) {
      res.status(400).json({ error: 'Invalid clientRequestId format.' });
      return;
    }
    clientRequestId = body.clientRequestId.trim();
  }

  if (body.imageSource !== undefined && typeof body.imageSource !== 'string') {
    res.status(400).json({ error: 'imageSource must be a string.' });
    return;
  }
  const rawSource =
    typeof body.imageSource === 'string'
      ? body.imageSource.trim().toLowerCase()
      : 'upload';
  if (!ALLOWED_IMAGE_SOURCES.has(rawSource)) {
    res.status(400).json({ error: 'Unsupported imageSource value.' });
    return;
  }

  if (body.verified !== true) {
    res.status(400).json({
      error: 'Records must be reviewed and verified before saving.',
    });
    return;
  }

  let matchedMedicineId: string | null = null;
  if (
    typeof body.matchedMedicineId === 'string' &&
    MEDICINE_ID_REGEX.test(body.matchedMedicineId.trim())
  ) {
    matchedMedicineId = body.matchedMedicineId.trim();
  }

  let pdfReportRef: string | null = null;
  if (typeof body.pdfReportRef === 'string' && body.pdfReportRef.trim()) {
    pdfReportRef = sanitizeText(body.pdfReportRef, false).slice(0, 160);
  }

  const detectedJson = serializeDetectedSnapshot(body.detectedData);

  try {
    const db = getDatabase();

    if (clientRequestId) {
      const existing = db
        .prepare(
          `SELECT ${SELECT_COLUMNS}
           FROM scans
           WHERE client_request_id = ?`
        )
        .get(clientRequestId) as ScanRow | undefined;

      if (existing) {
        res.status(409).json({
          error: 'Duplicate submission: this verified scan has already been saved.',
          scan: existing,
        });
        return;
      }
    }

    const statement = db.prepare(
      `INSERT INTO scans (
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
         pdf_report_ref
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    );

    const info = statement.run(
      nameResult.value,
      strengthResult.value,
      mfgResult.value,
      expResult.value,
      batchResult.value,
      ocrResult.value,
      rawSource,
      1,
      clientRequestId,
      detectedJson,
      matchedMedicineId,
      pdfReportRef
    );

    const created = db
      .prepare(
        `SELECT ${SELECT_COLUMNS}
         FROM scans
         WHERE id = ?`
      )
      .get(info.lastInsertRowid) as ScanRow;

    res.status(201).json({ scan: created });
  } catch (error) {
    console.error('Failed to save scan record:', error);
    res.status(500).json({ error: 'Unable to persist scan record.' });
  }
});

scansRouter.patch('/:id', (req: Request, res: Response) => {
  const rawId = req.params.id;
  if (typeof rawId !== 'string' || !/^\d+$/.test(rawId)) {
    res.status(400).json({ error: 'Invalid scan record identifier.' });
    return;
  }
  const idParam = Number(rawId);
  if (!Number.isSafeInteger(idParam) || idParam <= 0) {
    res.status(400).json({ error: 'Invalid scan record identifier.' });
    return;
  }

  const body = req.body as Record<string, unknown> | undefined;
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    res.status(400).json({ error: 'Invalid update payload.' });
    return;
  }

  const updates: string[] = [];
  const params: unknown[] = [];

  if (body.pdfReportRef !== undefined) {
    if (body.pdfReportRef !== null && typeof body.pdfReportRef !== 'string') {
      res.status(400).json({ error: 'pdfReportRef must be a string or null.' });
      return;
    }
    const cleanRef =
      typeof body.pdfReportRef === 'string' && body.pdfReportRef.trim()
        ? sanitizeText(body.pdfReportRef, false).slice(0, 160)
        : null;
    updates.push('pdf_report_ref = ?');
    params.push(cleanRef);
  }

  if (body.matchedMedicineId !== undefined) {
    if (
      body.matchedMedicineId !== null &&
      (typeof body.matchedMedicineId !== 'string' ||
        !MEDICINE_ID_REGEX.test(body.matchedMedicineId.trim()))
    ) {
      res.status(400).json({ error: 'Invalid matchedMedicineId.' });
      return;
    }
    updates.push('matched_medicine_id = ?');
    params.push(
      typeof body.matchedMedicineId === 'string'
        ? body.matchedMedicineId.trim()
        : null
    );
  }

  if (updates.length === 0) {
    res.status(400).json({ error: 'No valid fields provided for update.' });
    return;
  }

  updates.push(`updated_at = datetime('now')`);

  try {
    const db = getDatabase();
    const info = db
      .prepare(`UPDATE scans SET ${updates.join(', ')} WHERE id = ?`)
      .run(...params, idParam);

    if (info.changes === 0) {
      res.status(404).json({ error: 'Scan record not found.' });
      return;
    }

    const updated = db
      .prepare(`SELECT ${SELECT_COLUMNS} FROM scans WHERE id = ?`)
      .get(idParam) as ScanRow;

    res.status(200).json({ scan: updated });
  } catch (error) {
    console.error('Failed to update scan record:', error);
    res.status(500).json({ error: 'Unable to update scan record.' });
  }
});

scansRouter.delete('/:id', (req: Request, res: Response) => {
  const rawId = req.params.id;
  if (typeof rawId !== 'string' || !/^\d+$/.test(rawId)) {
    res.status(400).json({ error: 'Invalid scan record identifier.' });
    return;
  }
  const idParam = Number(rawId);
  if (!Number.isSafeInteger(idParam) || idParam <= 0) {
    res.status(400).json({ error: 'Invalid scan record identifier.' });
    return;
  }

  try {
    const db = getDatabase();
    const info = db.prepare(`DELETE FROM scans WHERE id = ?`).run(idParam);

    if (info.changes === 0) {
      res.status(404).json({ error: 'Scan record not found.' });
      return;
    }

    res.status(200).json({ deletedId: idParam });
  } catch (error) {
    console.error('Failed to delete scan record:', error);
    res.status(500).json({ error: 'Unable to delete scan record.' });
  }
});

export { scansRouter };
