import { jsPDF } from 'jspdf';
import { displayFieldValue } from '../types/scan';
import type { DatabaseSaveStatus, MedicineScanData } from '../types/scan';

export interface PdfReportPayload {
  data: MedicineScanData;
  scanTimestamp: string;
  verified: boolean;
  verifiedAt: string | null;
  saveStatus?: DatabaseSaveStatus;
  savedRecordId?: number | null;
}

export interface PdfGenerationResult {
  fileName: string;
  pageCount: number;
}

function sanitizePdfText(value: string): string {
  return value
    .replace(/\r\n/g, '\n')
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201C\u201D]/g, '"')
    .replace(/[\u2013\u2014]/g, '-')
    .replace(/[^\x09\x0A\x20-\x7E\xA0-\xFF]/g, ' ');
}

export function formatReportFileName(scanTimestamp: string): string {
  const parsed = new Date(scanTimestamp);
  const date = Number.isNaN(parsed.getTime()) ? new Date() : parsed;
  const yyyy = date.getFullYear();
  const mm = String(date.getMonth() + 1).padStart(2, '0');
  const dd = String(date.getDate()).padStart(2, '0');
  return `Medicine_Label_Report_${yyyy}${mm}${dd}.pdf`;
}

/**
 * Builds an A4 jsPDF document for the medicine label report with automatic
 * multi-page wrapping for long OCR text and clean page footers.
 */
export function buildLabelPdfDocument(payload: PdfReportPayload): {
  doc: jsPDF;
  fileName: string;
} {
  const doc = new jsPDF({
    orientation: 'portrait',
    unit: 'mm',
    format: 'a4',
    compress: true,
  });

  const pageWidth = doc.internal.pageSize.getWidth(); // 210mm
  const pageHeight = doc.internal.pageSize.getHeight(); // 297mm
  const marginX = 18;
  const contentWidth = pageWidth - marginX * 2;
  const bottomLimitY = pageHeight - 24;

  let cursorY = 20;

  const ensureSpace = (neededMm: number) => {
    if (cursorY + neededMm > bottomLimitY) {
      doc.addPage();
      cursorY = 20;
    }
  };

  // Header band
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(10);
  doc.setTextColor(29, 78, 216); // Clinical blue
  doc.text('AI Medical Label Reader', marginX, cursorY);
  cursorY += 7;

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(18);
  doc.setTextColor(15, 41, 66);
  doc.text('Medicine Packaging Label Report', marginX, cursorY);
  cursorY += 7;

  // Metadata line
  const scanDateObj = new Date(payload.scanTimestamp);
  const scanDateFormatted = Number.isNaN(scanDateObj.getTime())
    ? payload.scanTimestamp
    : scanDateObj.toLocaleString();

  const verificationLabel = payload.verified
    ? `User Verified${
        payload.verifiedAt
          ? ` (${new Date(payload.verifiedAt).toLocaleString()})`
          : ''
      }`
    : 'Unverified Draft';

  const databaseLabel =
    payload.savedRecordId !== null && payload.savedRecordId !== undefined
      ? `Saved Successfully (Record #${payload.savedRecordId})`
      : payload.saveStatus === 'error'
        ? 'Save Failed (Not Saved)'
        : 'Not Saved';

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(9.5);
  doc.setTextColor(71, 85, 105);
  const metaLines = doc.splitTextToSize(
    sanitizePdfText(
      `Scan Date & Time: ${scanDateFormatted}   |   Verification: ${verificationLabel}   |   SQLite: ${databaseLabel}`
    ),
    contentWidth
  );
  doc.text(metaLines, marginX, cursorY);
  cursorY += metaLines.length * 4.5 + 3;

  // Divider
  doc.setDrawColor(203, 213, 225);
  doc.setLineWidth(0.35);
  doc.line(marginX, cursorY, pageWidth - marginX, cursorY);
  cursorY += 8;

  // Section 1: Medicine Information
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(12);
  doc.setTextColor(15, 41, 66);
  doc.text('Medicine Information', marginX, cursorY);
  cursorY += 6;

  const fields: Array<{ label: string; value: string; mono?: boolean }> = [
    {
      label: 'Medicine Name',
      value: displayFieldValue(payload.data.medicineName),
    },
    {
      label: 'Medicine Strength',
      value: displayFieldValue(payload.data.medicineStrength),
    },
    {
      label: 'Manufacturing Date',
      value: displayFieldValue(payload.data.manufacturingDate),
      mono: true,
    },
    {
      label: 'Expiry Date',
      value: displayFieldValue(payload.data.expiryDate),
      mono: true,
    },
    {
      label: 'Batch Number',
      value: displayFieldValue(payload.data.batchNumber),
      mono: true,
    },
  ];

  const labelColWidth = 48;
  const valueColWidth = contentWidth - labelColWidth;

  for (const field of fields) {
    const cleanValue = sanitizePdfText(field.value);
    doc.setFont(field.mono ? 'courier' : 'helvetica', 'normal');
    doc.setFontSize(10);
    const wrappedValue = doc.splitTextToSize(cleanValue, valueColWidth - 2);
    const rowHeight = Math.max(7, wrappedValue.length * 4.8 + 2.5);

    ensureSpace(rowHeight + 2);

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(10);
    doc.setTextColor(71, 85, 105);
    doc.text(field.label, marginX, cursorY + 4);

    doc.setFont(field.mono ? 'courier' : 'helvetica', 'normal');
    doc.setFontSize(10);
    if (cleanValue === 'Not Detected') {
      doc.setTextColor(100, 116, 139);
    } else {
      doc.setTextColor(15, 23, 42);
    }
    doc.text(wrappedValue, marginX + labelColWidth, cursorY + 4);

    cursorY += rowHeight;
    doc.setDrawColor(226, 232, 240);
    doc.setLineWidth(0.2);
    doc.line(marginX, cursorY, pageWidth - marginX, cursorY);
  }

  cursorY += 8;

  // Section 2: Original Extracted OCR Text
  ensureSpace(16);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(12);
  doc.setTextColor(15, 41, 66);
  doc.text('Original Extracted OCR Text', marginX, cursorY);
  cursorY += 6;

  const rawOcr = sanitizePdfText(displayFieldValue(payload.data.rawOcrText));
  doc.setFont('courier', 'normal');
  doc.setFontSize(9);
  doc.setTextColor(30, 41, 59);

  // Split by explicit paragraphs first so long multi-line OCR text wraps cleanly
  const paragraphs = rawOcr.split('\n');
  const lineHeight = 4.6;

  for (const paragraph of paragraphs) {
    const wrapped = doc.splitTextToSize(
      paragraph.length > 0 ? paragraph : ' ',
      contentWidth - 6
    ) as string[];

    for (const line of wrapped) {
      ensureSpace(lineHeight + 2);
      doc.text(line, marginX + 3, cursorY);
      cursorY += lineHeight;
    }
  }

  // Add non-diagnostic disclaimer and page numbers across all pages
  const totalPages = doc.getNumberOfPages();
  const disclaimer =
    'Notice: This report records printed packaging text for informational documentation only. It does not provide medical diagnosis, dosage recommendations, prescriptions, or treatment advice.';

  for (let pageNum = 1; pageNum <= totalPages; pageNum++) {
    doc.setPage(pageNum);
    const footerY = pageHeight - 16;

    doc.setDrawColor(203, 213, 225);
    doc.setLineWidth(0.25);
    doc.line(marginX, footerY - 3, pageWidth - marginX, footerY - 3);

    doc.setFont('helvetica', 'normal');
    doc.setFontSize(8);
    doc.setTextColor(100, 116, 139);
    const disclaimerLines = doc.splitTextToSize(disclaimer, contentWidth - 25);
    doc.text(disclaimerLines, marginX, footerY + 1);

    doc.text(
      `Page ${pageNum} of ${totalPages}`,
      pageWidth - marginX,
      footerY + 1,
      { align: 'right' }
    );
  }

  return {
    doc,
    fileName: formatReportFileName(payload.scanTimestamp),
  };
}

/**
 * Generates and triggers a browser download of the PDF report.
 * Throws descriptive errors if PDF creation or saving fails.
 */
export async function generateLabelPdfReport(
  payload: PdfReportPayload,
  saveHandler?: (doc: jsPDF, fileName: string) => void
): Promise<PdfGenerationResult> {
  try {
    const { doc, fileName } = buildLabelPdfDocument(payload);
    if (saveHandler) {
      saveHandler(doc, fileName);
    } else {
      doc.save(fileName);
    }
    return {
      fileName,
      pageCount: doc.getNumberOfPages(),
    };
  } catch (error) {
    const reason =
      error instanceof Error ? error.message : 'Unknown PDF generation error';
    throw new Error(`Unable to generate PDF report: ${reason}`);
  }
}
