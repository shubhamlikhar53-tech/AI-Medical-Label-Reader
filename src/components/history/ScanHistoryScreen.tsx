import React, { useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  Download,
  ExternalLink,
  FileText,
  History,
  Search,
  ShieldCheck,
  Trash2,
  Upload,
} from 'lucide-react';
import {
  deleteScanRecord,
  fetchDatabaseBackup,
  fetchScanHistory,
  restoreDatabaseBackup,
  updateScanRecordMetadata,
} from '../../services/apiClient';
import { generateLabelPdfReport } from '../../services/pdfService';
import { displayFieldValue } from '../../types/scan';
import type { MedicineScanData, SavedScanRecord } from '../../types/scan';

interface ScanHistoryScreenProps {
  onOpenScanInResults: (record: SavedScanRecord) => void;
  onInspectCatalogMedicine: (medicineId: string) => void;
}

function parseDetectedJson(rawJson?: string): Partial<MedicineScanData> {
  if (!rawJson) return {};
  try {
    const parsed = JSON.parse(rawJson) as unknown;
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as Partial<MedicineScanData>;
    }
  } catch {
    // Ignore malformed snapshot JSON
  }
  return {};
}

function recordToScanData(record: SavedScanRecord): MedicineScanData {
  const clean = (val: string) => (val === 'Not Detected' ? '' : val);
  return {
    medicineName: clean(record.medicine_name),
    medicineStrength: clean(record.medicine_strength),
    manufacturingDate: clean(record.manufacturing_date),
    expiryDate: clean(record.expiry_date),
    batchNumber: clean(record.batch_number),
    rawOcrText: clean(record.raw_ocr_text),
  };
}

export function ScanHistoryScreen({
  onOpenScanInResults,
  onInspectCatalogMedicine,
}: ScanHistoryScreenProps) {
  const restoreInputRef = useRef<HTMLInputElement | null>(null);
  const [query, setQuery] = useState('');
  const [debouncedQuery, setDebouncedQuery] = useState('');
  const [verifiedFilter, setVerifiedFilter] = useState<
    'all' | 'verified' | 'unverified'
  >('all');
  const [scans, setScans] = useState<SavedScanRecord[]>([]);
  const [totalCount, setTotalCount] = useState(0);
  const [selectedScan, setSelectedScan] = useState<SavedScanRecord | null>(
    null
  );
  const [confirmDeleteId, setConfirmDeleteId] = useState<number | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [isBusy, setIsBusy] = useState(false);
  const [feedback, setFeedback] = useState<{
    type: 'success' | 'error';
    message: string;
  } | null>(null);

  useEffect(() => {
    const timer = setTimeout(() => {
      setDebouncedQuery(query);
    }, 200);
    return () => clearTimeout(timer);
  }, [query]);

  const loadHistory = async () => {
    setIsLoading(true);
    try {
      const res = await fetchScanHistory({
        q: debouncedQuery,
        verified: verifiedFilter,
        limit: 150,
      });
      setScans(res.scans);
      setTotalCount(res.total);
      setSelectedScan((prev) => {
        if (prev) {
          const updated = res.scans.find((s) => s.id === prev.id);
          if (updated) return updated;
        }
        return res.scans[0] ?? null;
      });
    } catch (err) {
      setFeedback({
        type: 'error',
        message:
          err instanceof Error
            ? err.message
            : 'Unable to load scan history from SQLite.',
      });
    } finally {
      setIsLoading(false);
    }
  };

  useEffect(() => {
    void loadHistory();
  }, [debouncedQuery, verifiedFilter]);

  const handleConfirmDelete = async (id: number) => {
    if (isBusy) return;
    setIsBusy(true);
    setFeedback(null);
    try {
      await deleteScanRecord(id);
      setConfirmDeleteId(null);
      setFeedback({
        type: 'success',
        message: `Deleted scan record #${id} from SQLite.`,
      });
      await loadHistory();
    } catch (err) {
      setFeedback({
        type: 'error',
        message:
          err instanceof Error ? err.message : 'Failed to delete scan record.',
      });
    } finally {
      setIsBusy(false);
    }
  };

  const handleExportPdf = async (record: SavedScanRecord) => {
    if (isBusy) return;
    setIsBusy(true);
    setFeedback(null);
    try {
      const result = await generateLabelPdfReport({
        data: recordToScanData(record),
        scanTimestamp: record.created_at,
        verified: record.verified === 1,
        verifiedAt: record.updated_at || record.created_at,
        saveStatus: 'saved',
        savedRecordId: record.id,
      });
      const updated = await updateScanRecordMetadata(record.id, {
        pdfReportRef: result.fileName,
      });
      setSelectedScan(updated);
      setScans((prev) => prev.map((s) => (s.id === updated.id ? updated : s)));
      setFeedback({
        type: 'success',
        message: `Downloaded ${result.fileName} and linked report reference to Record #${record.id}.`,
      });
    } catch (err) {
      setFeedback({
        type: 'error',
        message:
          err instanceof Error ? err.message : 'Failed to export PDF report.',
      });
    } finally {
      setIsBusy(false);
    }
  };

  const handleDownloadBackup = async () => {
    if (isBusy) return;
    setIsBusy(true);
    setFeedback(null);
    try {
      const backup = await fetchDatabaseBackup();
      const blob = new Blob([JSON.stringify(backup, null, 2)], {
        type: 'application/json',
      });
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = `ai_medical_label_reader_backup_${new Date()
        .toISOString()
        .slice(0, 10)}.json`;
      document.body.appendChild(anchor);
      anchor.click();
      document.body.removeChild(anchor);
      URL.revokeObjectURL(url);
      setFeedback({
        type: 'success',
        message: `Downloaded SQLite backup (${backup.counts.scans} scan records, ${backup.counts.medicines} catalog entries).`,
      });
    } catch (err) {
      setFeedback({
        type: 'error',
        message:
          err instanceof Error ? err.message : 'Unable to export backup file.',
      });
    } finally {
      setIsBusy(false);
    }
  };

  const handleRestoreFileChange = async (
    event: React.ChangeEvent<HTMLInputElement>
  ) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file || isBusy) return;

    setIsBusy(true);
    setFeedback(null);
    try {
      const text = await file.text();
      const parsed = JSON.parse(text) as { scans?: unknown[] };
      if (!parsed || !Array.isArray(parsed.scans)) {
        throw new Error('Selected backup JSON does not contain a valid scans array.');
      }
      const res = await restoreDatabaseBackup({ scans: parsed.scans });
      setFeedback({
        type: 'success',
        message: `Backup restored: ${res.restoredScans} imported, ${res.skippedDuplicates} duplicates skipped (${res.totalScans} total saved scans).`,
      });
      await loadHistory();
    } catch (err) {
      setFeedback({
        type: 'error',
        message:
          err instanceof Error ? err.message : 'Failed to restore backup file.',
      });
    } finally {
      setIsBusy(false);
    }
  };

  const selectedDetected = selectedScan
    ? parseDetectedJson(selectedScan.detected_json)
    : {};

  return (
    <section aria-labelledby="history-heading" className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-end sm:justify-between gap-4">
        <div>
          <h1
            id="history-heading"
            className="text-2xl sm:text-3xl font-bold tracking-tight text-slate-900 text-balance"
          >
            Scan History
          </h1>
          <p className="mt-1 text-sm text-slate-600 max-w-2xl">
            Review persisted scan records, inspect user corrections versus
            original OCR output, export PDF reports, and back up or restore
            SQLite records.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5 shrink-0">
          <input
            ref={restoreInputRef}
            type="file"
            accept=".json,application/json"
            onChange={(e) => void handleRestoreFileChange(e)}
            className="sr-only"
            aria-label="Restore SQLite backup JSON"
          />
          <button
            type="button"
            onClick={() => void handleDownloadBackup()}
            disabled={isBusy}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-sm font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 disabled:opacity-50 rounded-lg transition-colors whitespace-nowrap cursor-pointer"
          >
            <Download className="w-4 h-4 text-slate-600" />
            Backup SQLite
          </button>
          <button
            type="button"
            onClick={() => restoreInputRef.current?.click()}
            disabled={isBusy}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-sm font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 disabled:opacity-50 rounded-lg transition-colors whitespace-nowrap cursor-pointer"
          >
            <Upload className="w-4 h-4 text-slate-600" />
            Restore Backup
          </button>
        </div>
      </div>

      {/* Search & Filter Bar */}
      <div className="bg-white border border-slate-200 rounded-xl shadow-xs p-5">
        <div className="grid grid-cols-1 md:grid-cols-12 gap-3 items-center">
          <div className="md:col-span-8 relative">
            <label htmlFor="history-search-input" className="sr-only">
              Search previous scans
            </label>
            <Search className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              id="history-search-input"
              type="search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search saved scans by medicine name, batch number, date, or OCR text..."
              className="w-full pl-10 pr-4 py-2.5 text-sm text-slate-900 bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600/20 focus:border-blue-600"
            />
          </div>

          <div className="md:col-span-4 flex items-center justify-between gap-3">
            <select
              aria-label="Filter by verification status"
              value={verifiedFilter}
              onChange={(e) =>
                setVerifiedFilter(
                  e.target.value as 'all' | 'verified' | 'unverified'
                )
              }
              className="w-full px-3.5 py-2.5 text-sm text-slate-900 bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600/20 focus:border-blue-600"
            >
              <option value="all">All Records ({totalCount})</option>
              <option value="verified">User Verified Only</option>
              <option value="unverified">Unverified Only</option>
            </select>
          </div>
        </div>
      </div>

      {feedback && (
        <div
          role="status"
          className={`flex items-start gap-2.5 rounded-lg border px-4 py-3 text-sm ${
            feedback.type === 'success'
              ? 'border-emerald-200 bg-emerald-50 text-emerald-900'
              : 'border-red-200 bg-red-50 text-red-800'
          }`}
        >
          {feedback.type === 'success' ? (
            <CheckCircle2 className="w-4 h-4 text-emerald-700 mt-0.5 shrink-0" />
          ) : (
            <AlertCircle className="w-4 h-4 text-red-700 mt-0.5 shrink-0" />
          )}
          <span>{feedback.message}</span>
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        {/* Left: Saved Scans List */}
        <div className="lg:col-span-6 bg-white border border-slate-200 rounded-xl shadow-xs overflow-hidden">
          <div className="px-5 py-3.5 border-b border-slate-200 bg-slate-50/60 flex items-center justify-between gap-2">
            <h2 className="text-sm font-semibold text-slate-900 flex items-center gap-2">
              <History className="w-4 h-4 text-blue-700" />
              Saved Scan Records
            </h2>
            <span className="text-xs text-slate-500 tabular-nums">
              {scans.length} shown
            </span>
          </div>

          {isLoading ? (
            <div className="p-8 text-center text-sm text-slate-500">
              Loading saved scans from SQLite...
            </div>
          ) : scans.length === 0 ? (
            <div className="p-8 text-center space-y-2">
              <p className="text-sm font-medium text-slate-800">
                No saved scan records found
              </p>
              <p className="text-xs text-slate-500">
                Process a medicine label, mark it User Verified on Scan Results,
                and save it to SQLite to build your scan history.
              </p>
            </div>
          ) : (
            <div className="divide-y divide-slate-200 max-h-[580px] overflow-y-auto">
              {scans.map((scan) => {
                const isSelected = selectedScan?.id === scan.id;
                return (
                  <div
                    key={scan.id}
                    className={`px-5 py-4 transition-colors ${
                      isSelected ? 'bg-blue-50/70' : 'hover:bg-slate-50'
                    }`}
                  >
                    <div className="flex items-start justify-between gap-3">
                      <button
                        type="button"
                        onClick={() => setSelectedScan(scan)}
                        className="flex-1 text-left min-w-0 space-y-1 cursor-pointer"
                      >
                        <div className="flex items-baseline gap-2 flex-wrap">
                          <span className="text-xs font-mono text-slate-500 tabular-nums">
                            #{scan.id}
                          </span>
                          <span className="text-sm font-semibold text-slate-900 truncate">
                            {scan.medicine_name}
                          </span>
                          {scan.medicine_strength !== 'Not Detected' && (
                            <span className="text-xs font-mono text-blue-700 tabular-nums">
                              {scan.medicine_strength}
                            </span>
                          )}
                        </div>
                        <p className="text-xs text-slate-600 font-mono tabular-nums">
                          EXP: {scan.expiry_date} · Batch: {scan.batch_number}
                        </p>
                        <p className="text-[11px] text-slate-500 tabular-nums">
                          {new Date(scan.created_at).toLocaleString()} · Source:{' '}
                          {scan.image_source}
                        </p>
                      </button>

                      <div className="shrink-0 flex flex-col items-end gap-2">
                        <span
                          className={`text-xs font-medium ${
                            scan.verified === 1
                              ? 'text-emerald-700'
                              : 'text-amber-700'
                          }`}
                        >
                          {scan.verified === 1 ? 'User Verified' : 'Unverified'}
                        </span>

                        {confirmDeleteId === scan.id ? (
                          <div className="flex items-center gap-1.5">
                            <button
                              type="button"
                              onClick={() => void handleConfirmDelete(scan.id)}
                              disabled={isBusy}
                              className="px-2 py-1 text-xs font-medium text-white bg-red-700 hover:bg-red-800 rounded cursor-pointer"
                            >
                              Confirm
                            </button>
                            <button
                              type="button"
                              onClick={() => setConfirmDeleteId(null)}
                              className="px-2 py-1 text-xs font-medium text-slate-600 bg-white border border-slate-300 rounded cursor-pointer"
                            >
                              Cancel
                            </button>
                          </div>
                        ) : (
                          <button
                            type="button"
                            onClick={() => setConfirmDeleteId(scan.id)}
                            aria-label={`Delete scan record #${scan.id}`}
                            className="inline-flex items-center gap-1 text-xs text-red-700 hover:text-red-800 cursor-pointer"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                            Delete
                          </button>
                        )}
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>

        {/* Right: Detailed Inspection Panel */}
        <div className="lg:col-span-6 bg-white border border-slate-200 rounded-xl shadow-xs p-6 space-y-5">
          {selectedScan ? (
            <>
              <div className="border-b border-slate-200 pb-4 flex flex-wrap items-start justify-between gap-3">
                <div>
                  <p className="text-[11px] font-medium uppercase tracking-wider text-blue-700">
                    Saved Record #{selectedScan.id}
                  </p>
                  <h2 className="mt-1 text-lg font-bold text-slate-900">
                    {selectedScan.medicine_name}
                  </h2>
                  <p className="mt-0.5 text-xs text-slate-500 tabular-nums">
                    Saved {new Date(selectedScan.created_at).toLocaleString()}
                  </p>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={() => onOpenScanInResults(selectedScan)}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded-lg cursor-pointer"
                  >
                    <ExternalLink className="w-3.5 h-3.5" />
                    Open in Results
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleExportPdf(selectedScan)}
                    disabled={isBusy}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-white bg-blue-700 hover:bg-blue-800 disabled:opacity-50 rounded-lg cursor-pointer"
                  >
                    <FileText className="w-3.5 h-3.5" />
                    Export PDF
                  </button>
                </div>
              </div>

              <dl className="divide-y divide-slate-200 text-sm">
                {(
                  [
                    {
                      label: 'Medicine Name',
                      saved: selectedScan.medicine_name,
                      ocr: selectedDetected.medicineName,
                      mono: false,
                    },
                    {
                      label: 'Strength',
                      saved: selectedScan.medicine_strength,
                      ocr: selectedDetected.medicineStrength,
                      mono: false,
                    },
                    {
                      label: 'Manufacturing Date',
                      saved: selectedScan.manufacturing_date,
                      ocr: selectedDetected.manufacturingDate,
                      mono: true,
                    },
                    {
                      label: 'Expiry Date',
                      saved: selectedScan.expiry_date,
                      ocr: selectedDetected.expiryDate,
                      mono: true,
                    },
                    {
                      label: 'Batch Number',
                      saved: selectedScan.batch_number,
                      ocr: selectedDetected.batchNumber,
                      mono: true,
                    },
                  ]
                ).map((row) => {
                  const ocrDisplay =
                    row.ocr !== undefined ? displayFieldValue(row.ocr) : null;
                  const wasEdited =
                    ocrDisplay !== null && ocrDisplay !== row.saved;
                  return (
                    <div key={row.label} className="py-2.5 grid grid-cols-3 gap-3">
                      <dt className="text-xs font-medium text-slate-500">
                        {row.label}
                      </dt>
                      <dd className="col-span-2 space-y-0.5">
                        <span
                          className={`block text-slate-900 font-medium ${
                            row.mono ? 'font-mono tabular-nums' : ''
                          }`}
                        >
                          {row.saved}
                        </span>
                        {wasEdited && (
                          <span className="block text-[11px] text-blue-700">
                            Original OCR: {ocrDisplay} (manually corrected)
                          </span>
                        )}
                      </dd>
                    </div>
                  );
                })}

                <div className="py-2.5 grid grid-cols-3 gap-3">
                  <dt className="text-xs font-medium text-slate-500">
                    Verification
                  </dt>
                  <dd className="col-span-2 flex items-center gap-1.5 text-xs font-medium text-emerald-700">
                    <ShieldCheck className="w-4 h-4" />
                    {selectedScan.verified === 1
                      ? 'User Verified'
                      : 'Pending Verification'}
                  </dd>
                </div>

                <div className="py-2.5 grid grid-cols-3 gap-3">
                  <dt className="text-xs font-medium text-slate-500">
                    Catalog Match Ref
                  </dt>
                  <dd className="col-span-2 text-xs">
                    {selectedScan.matched_medicine_id ? (
                      <button
                        type="button"
                        onClick={() =>
                          onInspectCatalogMedicine(
                            selectedScan.matched_medicine_id!
                          )
                        }
                        className="font-mono text-blue-700 hover:underline cursor-pointer"
                      >
                        {selectedScan.matched_medicine_id} (View in Catalog)
                      </button>
                    ) : (
                      <span className="text-slate-500">None linked</span>
                    )}
                  </dd>
                </div>

                <div className="py-2.5 grid grid-cols-3 gap-3">
                  <dt className="text-xs font-medium text-slate-500">
                    PDF Report Ref
                  </dt>
                  <dd className="col-span-2 text-xs font-mono text-slate-700 break-all">
                    {selectedScan.pdf_report_ref || 'Not exported yet'}
                  </dd>
                </div>
              </dl>

              <div className="space-y-2 pt-2 border-t border-slate-200">
                <p className="text-xs font-semibold text-slate-700">
                  Original OCR Text
                </p>
                <pre className="whitespace-pre-wrap break-words rounded-lg border border-slate-200 bg-slate-50 p-3.5 text-xs font-mono leading-relaxed text-slate-800 max-h-48 overflow-y-auto">
                  {selectedScan.raw_ocr_text}
                </pre>
              </div>
            </>
          ) : (
            <div className="py-12 text-center text-sm text-slate-500">
              Select a scan record on the left to inspect full details, user
              edits, and export options.
            </div>
          )}
        </div>
      </div>
    </section>
  );
}
