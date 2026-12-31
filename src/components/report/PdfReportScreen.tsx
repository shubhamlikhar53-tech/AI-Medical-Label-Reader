import { useState } from 'react';
import {
  AlertCircle,
  ArrowLeft,
  CheckCircle2,
  Download,
  Loader2,
} from 'lucide-react';
import { generateLabelPdfReport } from '../../services/pdfService';
import { displayFieldValue } from '../../types/scan';
import type { DatabaseSaveStatus, MedicineScanData } from '../../types/scan';

interface PdfReportScreenProps {
  data: MedicineScanData;
  verified: boolean;
  verifiedAt: string | null;
  saveStatus: DatabaseSaveStatus;
  scanTimestamp: string;
  savedRecordId: number | null;
  pdfReportRef?: string | null;
  onPdfGenerated?: (fileName: string) => void | Promise<void>;
  onBackToResults: () => void;
}

export function PdfReportScreen({
  data,
  verified,
  verifiedAt,
  saveStatus,
  scanTimestamp,
  savedRecordId,
  pdfReportRef = null,
  onPdfGenerated,
  onBackToResults,
}: PdfReportScreenProps) {
  const [isGenerating, setIsGenerating] = useState(false);
  const [pdfFeedback, setPdfFeedback] = useState<{
    type: 'success' | 'error';
    message: string;
  } | null>(null);

  const handleDownloadPdf = async () => {
    if (isGenerating) return;
    setPdfFeedback(null);
    setIsGenerating(true);

    try {
      const result = await generateLabelPdfReport({
        data,
        scanTimestamp,
        verified,
        verifiedAt,
        saveStatus,
        savedRecordId,
      });

      await onPdfGenerated?.(result.fileName);

      setPdfFeedback({
        type: 'success',
        message: `Downloaded ${result.fileName} (${result.pageCount} ${
          result.pageCount === 1 ? 'page' : 'pages'
        }).`,
      });
    } catch (error) {
      const message =
        error instanceof Error
          ? error.message
          : 'Failed to generate PDF file.';
      setPdfFeedback({
        type: 'error',
        message,
      });
    } finally {
      setIsGenerating(false);
    }
  };

  const formattedScanDate = new Date(scanTimestamp).toLocaleString();
  const formattedVerifiedDate = verifiedAt
    ? new Date(verifiedAt).toLocaleString()
    : null;

  const databaseStatusLabel =
    saveStatus === 'saved' && savedRecordId !== null
      ? `Saved Successfully (Record #${savedRecordId})`
      : saveStatus === 'error'
        ? 'Save Failed (Not Saved)'
        : 'Not Saved';

  const summaryRows: Array<{
    label: string;
    value: string;
    mono?: boolean;
  }> = [
    {
      label: 'Medicine Name',
      value: displayFieldValue(data.medicineName),
    },
    {
      label: 'Medicine Strength',
      value: displayFieldValue(data.medicineStrength),
    },
    {
      label: 'Manufacturing Date',
      value: displayFieldValue(data.manufacturingDate),
      mono: true,
    },
    {
      label: 'Expiry Date',
      value: displayFieldValue(data.expiryDate),
      mono: true,
    },
    {
      label: 'Batch Number',
      value: displayFieldValue(data.batchNumber),
      mono: true,
    },
  ];

  return (
    <section aria-labelledby="report-heading" className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h1
            id="report-heading"
            className="text-2xl sm:text-3xl font-bold tracking-tight text-slate-900 text-balance"
          >
            PDF Report
          </h1>
          <p className="mt-1 text-sm text-slate-600">
            Structured summary of reviewed medicine label fields and original
            extracted text.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <button
            type="button"
            onClick={onBackToResults}
            className="inline-flex items-center gap-2 px-4 py-2 text-sm font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            <ArrowLeft className="w-4 h-4" />
            Edit Results
          </button>

          <button
            type="button"
            onClick={() => void handleDownloadPdf()}
            disabled={isGenerating}
            className="inline-flex items-center gap-2 px-4 py-2 text-sm font-medium text-white bg-blue-700 hover:bg-blue-800 disabled:bg-slate-300 rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            {isGenerating ? (
              <Loader2 className="w-4 h-4 animate-spin" />
            ) : (
              <Download className="w-4 h-4" />
            )}
            {isGenerating ? 'Generating PDF...' : 'Download PDF'}
          </button>
        </div>
      </div>

      {pdfFeedback && (
        <div
          role="status"
          className={`flex items-start gap-2.5 rounded-lg border px-4 py-3 text-sm ${
            pdfFeedback.type === 'success'
              ? 'border-emerald-200 bg-emerald-50 text-emerald-900'
              : 'border-red-200 bg-red-50 text-red-800'
          }`}
        >
          {pdfFeedback.type === 'success' ? (
            <CheckCircle2 className="w-4 h-4 text-emerald-700 mt-0.5 shrink-0" />
          ) : (
            <AlertCircle className="w-4 h-4 text-red-700 mt-0.5 shrink-0" />
          )}
          <span>{pdfFeedback.message}</span>
        </div>
      )}

      {/* Printable Report Sheet */}
      <article className="bg-white border border-slate-200 rounded-xl shadow-xs p-6 sm:p-8 max-w-4xl mx-auto space-y-7">
        <header className="border-b border-slate-200 pb-5 flex flex-col sm:flex-row sm:items-start sm:justify-between gap-4">
          <div>
            <p className="text-xs font-semibold text-blue-700">
              AI Medical Label Reader
            </p>
            <h2 className="mt-1 text-xl font-bold text-slate-900">
              Medicine Packaging Label Report
            </h2>
          </div>

          <div className="text-xs text-slate-600 sm:text-right space-y-1 tabular-nums">
            <p>
              <span className="font-medium text-slate-800">
                Scan Date &amp; Time:
              </span>{' '}
              {formattedScanDate}
            </p>
            <p>
              <span className="font-medium text-slate-800">Verification:</span>{' '}
              {verified
                ? `User Verified${formattedVerifiedDate ? ` (${formattedVerifiedDate})` : ''}`
                : 'Unverified Draft'}
            </p>
            <p>
              <span className="font-medium text-slate-800">SQLite Status:</span>{' '}
              {databaseStatusLabel}
            </p>
          </div>
        </header>

        {/* Medicine Information */}
        <div className="space-y-3">
          <h3 className="text-sm font-semibold text-slate-900">
            Medicine Information
          </h3>

          <dl className="divide-y divide-slate-200 border-y border-slate-200">
            {summaryRows.map((row) => (
              <div
                key={row.label}
                className="py-3 grid grid-cols-1 sm:grid-cols-3 gap-1 sm:gap-4 text-sm"
              >
                <dt className="font-medium text-slate-600">{row.label}</dt>
                <dd
                  className={`sm:col-span-2 ${
                    row.value === 'Not Detected'
                      ? 'text-slate-500 italic'
                      : 'text-slate-900 font-medium'
                  } ${row.mono ? 'font-mono tabular-nums' : ''}`}
                >
                  {row.value}
                </dd>
              </div>
            ))}
          </dl>
        </div>

        {/* Original Extracted Text */}
        <div className="space-y-3">
          <h3 className="text-sm font-semibold text-slate-900">
            Original Extracted OCR Text
          </h3>
          <pre className="whitespace-pre-wrap break-words rounded-lg border border-slate-200 bg-slate-50 p-4 text-xs font-mono leading-relaxed text-slate-800">
            {displayFieldValue(data.rawOcrText)}
          </pre>
        </div>

        {/* Non-diagnostic Notice */}
        <div className="border-t border-slate-200 pt-4 text-xs text-slate-500 leading-relaxed">
          Notice: This report reflects printed label text captured for
          informational documentation only. It does not provide medical
          diagnosis, dosage recommendations, prescriptions, or treatment advice.
        </div>
      </article>
    </section>
  );
}
