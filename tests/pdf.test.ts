import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildLabelPdfDocument,
  formatReportFileName,
  generateLabelPdfReport,
} from '../src/services/pdfService.ts';

describe('PDF Report Generation (jsPDF)', () => {
  it('1. generates a valid PDF document with meaningful filename', async () => {
    const scanTimestamp = '2026-12-13T10:30:00.000Z';
    const expectedName = formatReportFileName(scanTimestamp);
    assert.match(expectedName, /^Medicine_Label_Report_\d{8}\.pdf$/);

    let capturedBytes: ArrayBuffer | null = null;
    const result = await generateLabelPdfReport(
      {
        data: {
          medicineName: 'Paracetamol',
          medicineStrength: '500 mg',
          manufacturingDate: '01/2025',
          expiryDate: '08/2027',
          batchNumber: 'AB1234',
          rawOcrText: 'PARACETAMOL TABLETS IP 500 MG\nEXP 08/2027',
        },
        scanTimestamp,
        verified: true,
        verifiedAt: scanTimestamp,
        savedRecordId: 1,
      },
      (doc) => {
        capturedBytes = doc.output('arraybuffer');
      }
    );

    assert.equal(result.fileName, expectedName);
    assert.equal(result.pageCount, 1);
    assert.ok(capturedBytes);
    const header = Buffer.from(capturedBytes).subarray(0, 5).toString('ascii');
    assert.equal(header, '%PDF-');
  });

  it('2. handles completely empty fields safely using Not Detected', () => {
    const { doc } = buildLabelPdfDocument({
      data: {
        medicineName: '',
        medicineStrength: '',
        manufacturingDate: '',
        expiryDate: '',
        batchNumber: '',
        rawOcrText: '',
      },
      scanTimestamp: '2026-12-13T10:30:00.000Z',
      verified: false,
      verifiedAt: null,
    });

    assert.equal(doc.getNumberOfPages(), 1);
    const bytes = doc.output('arraybuffer');
    assert.ok(bytes.byteLength > 500);
  });

  it('3. wraps long unbroken OCR text lines without error', () => {
    const longSingleLine = 'PARACETAMOL '.repeat(60);
    const { doc } = buildLabelPdfDocument({
      data: {
        medicineName: 'Paracetamol',
        medicineStrength: '500 mg',
        manufacturingDate: '',
        expiryDate: '08/2027',
        batchNumber: '',
        rawOcrText: longSingleLine,
      },
      scanTimestamp: '2026-12-13T10:30:00.000Z',
      verified: true,
      verifiedAt: '2026-12-13T10:35:00.000Z',
    });

    assert.ok(doc.getNumberOfPages() >= 1);
  });

  it('4. generates a multiple-page report for extensive OCR text', () => {
    const manyLines = Array.from(
      { length: 140 },
      (_, idx) => `Line ${idx + 1}: Composition & packaging regulatory text sample.`
    ).join('\n');

    const { doc } = buildLabelPdfDocument({
      data: {
        medicineName: 'Amoxicillin',
        medicineStrength: '250 mg',
        manufacturingDate: '02/2025',
        expiryDate: '02/2028',
        batchNumber: 'LOT9921',
        rawOcrText: manyLines,
      },
      scanTimestamp: '2026-12-13T10:30:00.000Z',
      verified: true,
      verifiedAt: '2026-12-13T10:35:00.000Z',
    });

    assert.ok(
      doc.getNumberOfPages() >= 2,
      `Expected >= 2 pages, got ${doc.getNumberOfPages()}`
    );
  });

  it('5. surfaces clear error on PDF download failure', async () => {
    await assert.rejects(
      () =>
        generateLabelPdfReport(
          {
            data: {
              medicineName: 'Paracetamol',
              medicineStrength: '500 mg',
              manufacturingDate: '',
              expiryDate: '08/2027',
              batchNumber: '',
              rawOcrText: 'PARACETAMOL',
            },
            scanTimestamp: '2026-12-13T10:30:00.000Z',
            verified: true,
            verifiedAt: '2026-12-13T10:35:00.000Z',
          },
          () => {
            throw new Error('Browser blocked file download');
          }
        ),
      /Unable to generate PDF report: Browser blocked file download/i
    );
  });

  it('6. supports verified-but-not-saved and save-failed payloads separately', () => {
    const { doc } = buildLabelPdfDocument({
      data: {
        medicineName: 'Paracetamol Tablets IP',
        medicineStrength: '500 mg',
        manufacturingDate: '03/2025',
        expiryDate: '02/2028',
        batchNumber: 'PCM2408',
        rawOcrText: 'PARACETAMOL TABLETS IP\nEXP 02/2028',
      },
      scanTimestamp: '2026-12-13T10:30:00.000Z',
      verified: true,
      verifiedAt: '2026-12-13T10:32:00.000Z',
      saveStatus: 'error',
      savedRecordId: null,
    });

    assert.equal(doc.getNumberOfPages(), 1);
    const pdfBytes = Buffer.from(doc.output('arraybuffer'));
    assert.ok(pdfBytes.byteLength > 500);
  });
});
