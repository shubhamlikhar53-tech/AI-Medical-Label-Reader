import { useRef, useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  BookOpen,
  CheckCircle2,
  Database,
  ExternalLink,
  FileText,
  Info,
  RefreshCw,
  RotateCcw,
  ShieldCheck,
} from 'lucide-react';
import { saveVerifiedScanRecord } from '../../services/apiClient';
import { validateCalendarDateParts } from '../../services/labelParser';
import { displayFieldValue } from '../../types/scan';
import type {
  CatalogMatchState,
  DatabaseSaveStatus,
  MedicineScanData,
  ParsingDiagnostics,
  SelectedImage,
  ValidationErrors,
} from '../../types/scan';

interface ScanResultsScreenProps {
  image: SelectedImage | null;
  detectedData: MedicineScanData;
  data: MedicineScanData;
  diagnostics: ParsingDiagnostics;
  catalogMatch: CatalogMatchState;
  verified: boolean;
  verifiedAt: string | null;
  saveStatus: DatabaseSaveStatus;
  saveError: string | null;
  pdfReportRef: string | null;
  scanTimestamp: string;
  savedRecordId: number | null;
  clientRequestId: string;
  onChangeData: (next: MedicineScanData) => void;
  onResetData: () => void;
  onVerifyReview: (verifiedTimestamp: string) => void;
  onSaveStatusChange: (
    status: DatabaseSaveStatus,
    savedId?: number | null,
    errorMessage?: string | null
  ) => void;
  onRefreshCatalogMatch: () => void;
  onSelectCatalogReference: (medicineId: string | null) => void;
  onOpenCatalog: (medicineId: string | null, searchQuery?: string) => void;
  onGoToReport: () => void;
}

const MAX_FIELD_LEN = 120;
const DATE_PATTERN = /^[a-zA-Z0-9\s./-]{2,40}$/;

function isValidUserDateInput(value: string): boolean {
  const trimmed = value.trim();
  if (!trimmed) return true;
  if (!DATE_PATTERN.test(trimmed)) return false;

  const dmy = /^(\d{1,2})[./-](\d{1,2})[./-](\d{4})$/.exec(trimmed);
  if (dmy) {
    return validateCalendarDateParts(
      Number(dmy[2]),
      Number(dmy[3]),
      Number(dmy[1])
    );
  }

  const my4 = /^(\d{1,2})[./-](\d{4})$/.exec(trimmed);
  if (my4) {
    return validateCalendarDateParts(Number(my4[1]), Number(my4[2]));
  }

  const my2 = /^(\d{1,2})[./-](\d{2})$/.exec(trimmed);
  if (my2) {
    return validateCalendarDateParts(Number(my2[1]), 2000 + Number(my2[2]));
  }

  return true;
}

type FieldStateKind = 'not_detected' | 'ocr_detected' | 'user_edited';

function getFieldState(
  currentValue: string,
  detectedValue: string
): { kind: FieldStateKind; label: string; originalOcr: string | null } {
  const cur = currentValue.trim();
  const det = detectedValue.trim();

  if (!cur && !det) {
    return { kind: 'not_detected', label: 'Not Detected', originalOcr: null };
  }
  if (!det && cur) {
    return { kind: 'user_edited', label: 'User Edited', originalOcr: 'Not Detected' };
  }
  if (cur === det) {
    return { kind: 'ocr_detected', label: 'OCR Detected', originalOcr: null };
  }
  return { kind: 'user_edited', label: 'User Edited', originalOcr: det };
}

function getEngineLabel(
  engine: ParsingDiagnostics['preprocessingEngine']
): string {
  switch (engine) {
    case 'opencv':
      return 'OpenCV.js (WASM Worker)';
    case 'worker-canvas':
      return 'Canvas Worker Fallback';
    case 'original':
      return 'Original Image';
    default:
      return 'Not Run';
  }
}

export function ScanResultsScreen({
  image,
  detectedData,
  data,
  diagnostics,
  catalogMatch,
  verified,
  verifiedAt,
  saveStatus,
  saveError,
  pdfReportRef,
  scanTimestamp,
  savedRecordId,
  clientRequestId,
  onChangeData,
  onResetData,
  onVerifyReview,
  onSaveStatusChange,
  onRefreshCatalogMatch,
  onSelectCatalogReference,
  onOpenCatalog,
  onGoToReport,
}: ScanResultsScreenProps) {
  const [errors, setErrors] = useState<ValidationErrors>({});
  const submitInFlightRef = useRef(false);
  const [feedback, setFeedback] = useState<{
    type: 'success' | 'error';
    message: string;
  } | null>(null);

  const updateField = (field: keyof MedicineScanData, value: string) => {
    setFeedback(null);
    if (errors[field]) {
      setErrors((prev) => ({ ...prev, [field]: undefined }));
    }
    onChangeData({
      ...data,
      [field]: value,
    });
  };

  const hasAnyContent = [
    data.medicineName,
    data.medicineStrength,
    data.manufacturingDate,
    data.expiryDate,
    data.batchNumber,
    data.rawOcrText,
  ].some((val) => val.trim().length > 0);

  const anyFieldEdited = (
    [
      'medicineName',
      'medicineStrength',
      'manufacturingDate',
      'expiryDate',
      'batchNumber',
      'rawOcrText',
    ] as const
  ).some((key) => data[key].trim() !== detectedData[key].trim());

  const hasOcrDetection = detectedData.rawOcrText.trim().length > 0;

  const validateFields = (): ValidationErrors => {
    const nextErrors: ValidationErrors = {};

    if (data.medicineName.trim().length > MAX_FIELD_LEN) {
      nextErrors.medicineName = `Medicine name must be ${MAX_FIELD_LEN} characters or fewer.`;
    }
    if (data.medicineStrength.trim().length > MAX_FIELD_LEN) {
      nextErrors.medicineStrength = `Medicine strength must be ${MAX_FIELD_LEN} characters or fewer.`;
    }
    if (!isValidUserDateInput(data.manufacturingDate)) {
      nextErrors.manufacturingDate =
        'Enter a valid calendar date such as MM/YYYY or DD/MM/YYYY.';
    }
    if (!isValidUserDateInput(data.expiryDate)) {
      nextErrors.expiryDate =
        'Enter a valid calendar date such as MM/YYYY or DD/MM/YYYY.';
    }
    if (data.batchNumber.trim().length > 60) {
      nextErrors.batchNumber = 'Batch number must be 60 characters or fewer.';
    }

    return nextErrors;
  };

  const handleVerifyInformation = () => {
    setFeedback(null);

    if (!hasAnyContent) {
      setFeedback({
        type: 'error',
        message:
          'Cannot mark an empty record as User Verified. Run OCR on an image or enter packaging details first.',
      });
      return;
    }

    const validationErrors = validateFields();
    if (Object.keys(validationErrors).length > 0) {
      setErrors(validationErrors);
      setFeedback({
        type: 'error',
        message: 'Please correct the highlighted fields before verifying.',
      });
      return;
    }

    setErrors({});
    onVerifyReview(new Date().toISOString());
    setFeedback({
      type: 'success',
      message:
        'Information marked as User Verified. You can now save this verified record to SQLite.',
    });
  };

  const handleSaveToDatabase = async () => {
    if (submitInFlightRef.current || saveStatus === 'saving') return;
    if (!verified) {
      setFeedback({
        type: 'error',
        message: 'Verify the extracted fields first before saving to SQLite.',
      });
      return;
    }
    if (saveStatus === 'saved' && savedRecordId !== null) return;

    const validationErrors = validateFields();
    if (Object.keys(validationErrors).length > 0) {
      setErrors(validationErrors);
      setFeedback({
        type: 'error',
        message: 'Please correct the highlighted fields before saving.',
      });
      return;
    }

    setErrors({});
    setFeedback(null);
    submitInFlightRef.current = true;
    onSaveStatusChange('saving', null, null);

    try {
      const saved = await saveVerifiedScanRecord({
        data,
        detectedData,
        matchedMedicineId: catalogMatch.selectedReferenceId,
        pdfReportRef,
        imageSource: image ? image.source : 'manual',
        verified: true,
        clientRequestId,
      });

      onSaveStatusChange('saved', saved.id, null);
      setFeedback({
        type: 'success',
        message: `Saved Successfully to SQLite (Record #${saved.id}).`,
      });
    } catch (err) {
      const message =
        err instanceof Error
          ? err.message
          : 'Unable to reach database server.';
      onSaveStatusChange('error', null, message);
      setFeedback({
        type: 'error',
        message: `Database save failed (not saved): ${message}`,
      });
    } finally {
      submitInFlightRef.current = false;
    }
  };

  const handleReset = () => {
    setErrors({});
    setFeedback(null);
    onResetData();
  };

  const formattedTimestamp = new Date(scanTimestamp).toLocaleString();

  const medNameState = getFieldState(data.medicineName, detectedData.medicineName);
  const strengthState = getFieldState(
    data.medicineStrength,
    detectedData.medicineStrength
  );
  const batchState = getFieldState(data.batchNumber, detectedData.batchNumber);
  const mfgState = getFieldState(
    data.manufacturingDate,
    detectedData.manufacturingDate
  );
  const expState = getFieldState(data.expiryDate, detectedData.expiryDate);
  const rawState = getFieldState(data.rawOcrText, detectedData.rawOcrText);

  const renderFieldStatusHeader = (
    label: string,
    htmlFor: string,
    state: ReturnType<typeof getFieldState>
  ) => (
    <div className="flex items-center justify-between gap-2">
      <label htmlFor={htmlFor} className="text-xs font-semibold text-slate-700">
        {label}
      </label>
      <span
        className={`text-xs font-medium whitespace-nowrap ${
          state.kind === 'user_edited'
            ? 'text-blue-700'
            : state.kind === 'ocr_detected'
              ? 'text-slate-700'
              : 'text-slate-500'
        }`}
      >
        {state.label}
      </span>
    </div>
  );

  return (
    <section aria-labelledby="results-heading" className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-end sm:justify-between gap-3">
        <div>
          <h1
            id="results-heading"
            className="text-2xl sm:text-3xl font-bold tracking-tight text-slate-900 text-balance"
          >
            Scan Results
          </h1>
          <p className="mt-1 text-xs text-slate-600 tabular-nums">
            Source:{' '}
            {image
              ? image.source === 'camera'
                ? 'Camera'
                : 'Upload'
              : 'Manual Entry'}{' '}
            · Scanned {formattedTimestamp}
          </p>
        </div>

        <button
          type="button"
          onClick={onGoToReport}
          className="inline-flex items-center gap-2 px-4 py-2 text-sm font-medium text-blue-700 bg-white border border-blue-200 hover:bg-blue-50 rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
        >
          <FileText className="w-4 h-4" />
          View PDF Report
        </button>
      </div>

      {/* Separated Workflow Status Strip: Extraction, Editing, Verification, Database Save */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
        <div className="bg-white border border-slate-200 rounded-lg px-4 py-3">
          <p className="text-[11px] font-medium uppercase tracking-wider text-slate-500">
            1. OCR Detection
          </p>
          <p className="mt-1 text-sm font-semibold text-slate-900">
            {hasOcrDetection ? 'OCR Detected' : 'No OCR Text'}
          </p>
          <p className="mt-0.5 text-xs text-slate-500">
            {getEngineLabel(diagnostics.preprocessingEngine)}
          </p>
        </div>

        <div className="bg-white border border-slate-200 rounded-lg px-4 py-3">
          <p className="text-[11px] font-medium uppercase tracking-wider text-slate-500">
            2. User Edits
          </p>
          <p
            className={`mt-1 text-sm font-semibold ${
              anyFieldEdited ? 'text-blue-700' : 'text-slate-900'
            }`}
          >
            {anyFieldEdited ? 'User Edited' : 'Unmodified OCR'}
          </p>
          <p className="mt-0.5 text-xs text-slate-500">
            {anyFieldEdited
              ? 'Manual changes differ from OCR'
              : 'Matches extracted OCR values'}
          </p>
        </div>

        <div className="bg-white border border-slate-200 rounded-lg px-4 py-3">
          <p className="text-[11px] font-medium uppercase tracking-wider text-slate-500">
            3. Verification Status
          </p>
          <p
            className={`mt-1 text-sm font-semibold ${
              verified ? 'text-emerald-700' : 'text-amber-700'
            }`}
          >
            {verified ? 'User Verified' : 'Pending Verification'}
          </p>
          <p className="mt-0.5 text-xs text-slate-500 tabular-nums">
            {verified && verifiedAt
              ? `Verified ${new Date(verifiedAt).toLocaleTimeString()}`
              : 'Requires manual check (resets on edit)'}
          </p>
        </div>

        <div className="bg-white border border-slate-200 rounded-lg px-4 py-3">
          <p className="text-[11px] font-medium uppercase tracking-wider text-slate-500">
            4. SQLite Persistence
          </p>
          <p
            className={`mt-1 text-sm font-semibold ${
              saveStatus === 'saved'
                ? 'text-emerald-700'
                : saveStatus === 'error'
                  ? 'text-red-700'
                  : 'text-slate-900'
            }`}
          >
            {saveStatus === 'saved' && savedRecordId !== null
              ? `Saved Successfully (#${savedRecordId})`
              : saveStatus === 'saving'
                ? 'Saving...'
                : saveStatus === 'error'
                  ? 'Save Failed'
                  : 'Not Saved'}
          </p>
          <p className="mt-0.5 text-xs text-slate-500">
            {saveStatus === 'saved'
              ? 'Stored in SQLite database'
              : saveStatus === 'error'
                ? saveError || 'Last save request failed'
                : verified
                  ? 'Ready to save to SQLite'
                  : 'Verify before saving'}
          </p>
        </div>
      </div>

      {diagnostics.preprocessingWarning && (
        <div
          role="status"
          className="flex items-start gap-2.5 rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900"
        >
          <AlertTriangle className="w-4 h-4 text-amber-700 mt-0.5 shrink-0" />
          <span>{diagnostics.preprocessingWarning}</span>
        </div>
      )}

      {diagnostics.expiryDateNote && (
        <div
          role="status"
          className="flex items-start gap-2.5 rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900"
        >
          <AlertTriangle className="w-4 h-4 text-amber-700 mt-0.5 shrink-0" />
          <span>{diagnostics.expiryDateNote}</span>
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        {/* Left: Structured Medicine Information */}
        <div className="lg:col-span-7 bg-white border border-slate-200 rounded-xl shadow-xs p-6 space-y-5">
          <div className="border-b border-slate-200 pb-4">
            <h2 className="text-base font-semibold text-slate-900">
              Extracted Medicine Information
            </h2>
            <p className="mt-1 text-xs text-slate-600">
              Fields show &ldquo;Not Detected&rdquo; when OCR rules could not
              reliably confirm a label value. Extracted OCR values remain
              tracked separately if you edit any field.
            </p>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            {/* Medicine Name */}
            <div className="sm:col-span-2 space-y-1.5">
              {renderFieldStatusHeader(
                'Medicine Name',
                'field-medicine-name',
                medNameState
              )}
              <input
                id="field-medicine-name"
                type="text"
                value={data.medicineName}
                onChange={(e) => updateField('medicineName', e.target.value)}
                placeholder="Not Detected"
                className="w-full px-3.5 py-2 text-sm text-slate-900 bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600/20 focus:border-blue-600"
              />
              <p className="text-[11px] text-slate-500">
                Basis: {diagnostics.fieldBasis.medicineName}
                {medNameState.originalOcr !== null && (
                  <> · OCR value: {medNameState.originalOcr}</>
                )}
              </p>
              {errors.medicineName && (
                <p className="text-xs text-red-700">{errors.medicineName}</p>
              )}
            </div>

            {/* Medicine Strength */}
            <div className="space-y-1.5">
              {renderFieldStatusHeader(
                'Medicine Strength',
                'field-medicine-strength',
                strengthState
              )}
              <input
                id="field-medicine-strength"
                type="text"
                value={data.medicineStrength}
                onChange={(e) =>
                  updateField('medicineStrength', e.target.value)
                }
                placeholder="Not Detected"
                className="w-full px-3.5 py-2 text-sm text-slate-900 bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600/20 focus:border-blue-600"
              />
              <p className="text-[11px] text-slate-500">
                {diagnostics.fieldBasis.medicineStrength}
                {strengthState.originalOcr !== null && (
                  <> · OCR: {strengthState.originalOcr}</>
                )}
              </p>
              {errors.medicineStrength && (
                <p className="text-xs text-red-700">
                  {errors.medicineStrength}
                </p>
              )}
            </div>

            {/* Batch Number */}
            <div className="space-y-1.5">
              {renderFieldStatusHeader(
                'Batch Number',
                'field-batch-number',
                batchState
              )}
              <input
                id="field-batch-number"
                type="text"
                value={data.batchNumber}
                onChange={(e) => updateField('batchNumber', e.target.value)}
                placeholder="Not Detected"
                className="w-full px-3.5 py-2 text-sm font-mono tabular-nums text-slate-900 bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600/20 focus:border-blue-600"
              />
              <p className="text-[11px] text-slate-500">
                {diagnostics.fieldBasis.batchNumber}
                {batchState.originalOcr !== null && (
                  <> · OCR: {batchState.originalOcr}</>
                )}
              </p>
              {errors.batchNumber && (
                <p className="text-xs text-red-700">{errors.batchNumber}</p>
              )}
            </div>

            {/* Manufacturing Date */}
            <div className="space-y-1.5">
              {renderFieldStatusHeader(
                'Manufacturing Date',
                'field-mfg-date',
                mfgState
              )}
              <input
                id="field-mfg-date"
                type="text"
                value={data.manufacturingDate}
                onChange={(e) =>
                  updateField('manufacturingDate', e.target.value)
                }
                placeholder="Not Detected"
                className="w-full px-3.5 py-2 text-sm font-mono tabular-nums text-slate-900 bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600/20 focus:border-blue-600"
              />
              <p className="text-[11px] text-slate-500">
                {diagnostics.fieldBasis.manufacturingDate}
                {mfgState.originalOcr !== null && (
                  <> · OCR: {mfgState.originalOcr}</>
                )}
              </p>
              {errors.manufacturingDate && (
                <p className="text-xs text-red-700">
                  {errors.manufacturingDate}
                </p>
              )}
            </div>

            {/* Expiry Date */}
            <div className="space-y-1.5">
              {renderFieldStatusHeader(
                'Expiry Date',
                'field-exp-date',
                expState
              )}
              <input
                id="field-exp-date"
                type="text"
                value={data.expiryDate}
                onChange={(e) => updateField('expiryDate', e.target.value)}
                placeholder="Not Detected"
                className="w-full px-3.5 py-2 text-sm font-mono tabular-nums text-slate-900 bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600/20 focus:border-blue-600"
              />
              <p className="text-[11px] text-slate-500">
                {diagnostics.fieldBasis.expiryDate}
                {expState.originalOcr !== null && (
                  <> · OCR: {expState.originalOcr}</>
                )}
              </p>
              {errors.expiryDate && (
                <p className="text-xs text-red-700">{errors.expiryDate}</p>
              )}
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

          <div className="pt-4 border-t border-slate-200 flex flex-wrap items-center justify-between gap-3">
            <button
              type="button"
              onClick={handleReset}
              disabled={saveStatus === 'saving'}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 text-sm font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 disabled:opacity-50 rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              <RotateCcw className="w-4 h-4" />
              Clear Fields
            </button>

            <div className="flex flex-wrap items-center gap-2.5">
              <button
                type="button"
                onClick={handleVerifyInformation}
                disabled={verified || saveStatus === 'saving'}
                className="inline-flex items-center gap-2 px-4 py-2 text-sm font-medium text-slate-900 bg-slate-100 border border-slate-300 hover:bg-slate-200 disabled:bg-emerald-50 disabled:text-emerald-800 disabled:border-emerald-200 disabled:cursor-not-allowed rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                <ShieldCheck className="w-4 h-4" />
                {verified ? 'User Verified' : 'Verify Information'}
              </button>

              <button
                type="button"
                onClick={() => void handleSaveToDatabase()}
                disabled={
                  !verified ||
                  saveStatus === 'saving' ||
                  (saveStatus === 'saved' && savedRecordId !== null)
                }
                className="inline-flex items-center gap-2 px-5 py-2 text-sm font-medium text-white bg-blue-700 hover:bg-blue-800 disabled:bg-slate-300 disabled:text-slate-600 disabled:cursor-not-allowed rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                <Database className="w-4 h-4" />
                {saveStatus === 'saving'
                  ? 'Saving...'
                  : saveStatus === 'saved' && savedRecordId !== null
                    ? `Saved (#${savedRecordId})`
                    : saveStatus === 'error'
                      ? 'Retry Save to SQLite'
                      : 'Save to SQLite'}
              </button>
            </div>
          </div>
        </div>

        {/* Right: Raw OCR Output, Recognition Confidence Explanation & Thumbnail */}
        <div className="lg:col-span-5 space-y-6">
          <div className="bg-white border border-slate-200 rounded-xl shadow-xs p-6 space-y-4">
            <div className="border-b border-slate-200 pb-3.5 flex items-center justify-between gap-2">
              <div>
                <h2 className="text-base font-semibold text-slate-900">
                  Raw Extracted OCR Result
                </h2>
                <p className="mt-1 text-xs text-slate-600">
                  Unprocessed text recognized directly from the image. Current
                  display: {displayFieldValue(data.medicineName)}
                </p>
              </div>
              <span className="text-xs text-slate-500 whitespace-nowrap shrink-0">
                {rawState.label}
              </span>
            </div>

            <div className="space-y-1.5">
              <label htmlFor="field-raw-ocr" className="sr-only">
                Raw extracted OCR result
              </label>
              <textarea
                id="field-raw-ocr"
                rows={8}
                value={data.rawOcrText}
                onChange={(e) => updateField('rawOcrText', e.target.value)}
                placeholder="Not Detected — upload or capture an image and select Process Image to extract text."
                className="w-full px-3.5 py-2.5 text-xs font-mono leading-relaxed text-slate-800 bg-slate-50 border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600/20 focus:border-blue-600"
              />
              {rawState.originalOcr !== null && (
                <p className="text-[11px] text-slate-500">
                  Raw text edited manually; original OCR capture differs.
                </p>
              )}
            </div>

            {image && (
              <div className="border-t border-slate-200 pt-4 space-y-2">
                <p className="text-xs font-semibold text-slate-700">
                  Reference Packaging Image
                </p>
                <div className="rounded-lg border border-slate-200 bg-slate-50 p-2 flex items-center justify-center max-h-40 overflow-hidden">
                  <img
                    src={image.dataUrl}
                    alt={`Scanned reference: ${image.fileName}`}
                    className="max-h-36 w-auto object-contain rounded"
                  />
                </div>
              </div>
            )}
          </div>

          {/* SQLite Medicine Catalog Match & Side-by-Side Comparison */}
          <div className="bg-white border border-slate-200 rounded-xl shadow-xs p-5 space-y-4">
            <div className="border-b border-slate-200 pb-3 flex items-start justify-between gap-2">
              <div>
                <h2 className="text-sm font-semibold text-slate-900 flex items-center gap-1.5">
                  <BookOpen className="w-4 h-4 text-blue-700" />
                  Medicine Catalog Lookup
                </h2>
                <p className="mt-0.5 text-xs text-slate-500">
                  Matches extracted medicine name against SQLite catalog without
                  overwriting OCR text.
                </p>
              </div>
              <button
                type="button"
                onClick={onRefreshCatalogMatch}
                disabled={catalogMatch.status === 'loading'}
                className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded-md cursor-pointer shrink-0"
              >
                <RefreshCw
                  className={`w-3 h-3 ${
                    catalogMatch.status === 'loading' ? 'animate-spin' : ''
                  }`}
                />
                Match
              </button>
            </div>

            {(() => {
              const selectedMatch =
                catalogMatch.matches.find(
                  (m) =>
                    m.medicine.medicine_id === catalogMatch.selectedReferenceId
                ) ??
                catalogMatch.matches[0] ??
                null;

              const statusText =
                catalogMatch.status === 'exact_match'
                  ? 'Exact Match'
                  : catalogMatch.status === 'possible_match'
                    ? 'Possible Match'
                    : catalogMatch.status === 'loading'
                      ? 'Searching SQLite Catalog...'
                      : catalogMatch.status === 'error'
                        ? 'Catalog Lookup Error'
                        : catalogMatch.status === 'no_match'
                          ? 'No Match Found'
                          : 'Awaiting OCR';

              const statusTone =
                catalogMatch.status === 'exact_match'
                  ? 'text-emerald-700'
                  : catalogMatch.status === 'possible_match'
                    ? 'text-blue-700'
                    : catalogMatch.status === 'error'
                      ? 'text-red-700'
                      : 'text-slate-600';

              return (
                <div className="space-y-3">
                  <div className="flex items-center justify-between gap-2 text-xs">
                    <span className="text-slate-500">Match Classification:</span>
                    <span className={`font-semibold ${statusTone}`}>
                      {statusText}
                    </span>
                  </div>

                  {catalogMatch.error && (
                    <p className="text-xs text-red-700">{catalogMatch.error}</p>
                  )}

                  {catalogMatch.matches.length > 1 && (
                    <div className="space-y-1">
                      <label
                        htmlFor="catalog-candidate-select"
                        className="text-[11px] font-medium text-slate-600"
                      >
                        Compare Reference Entry ({catalogMatch.matches.length}{' '}
                        candidates)
                      </label>
                      <select
                        id="catalog-candidate-select"
                        value={
                          selectedMatch?.medicine.medicine_id ?? ''
                        }
                        onChange={(e) =>
                          onSelectCatalogReference(e.target.value || null)
                        }
                        className="w-full px-2.5 py-1.5 text-xs text-slate-900 bg-white border border-slate-300 rounded-md"
                      >
                        {catalogMatch.matches.map((m) => (
                          <option
                            key={m.medicine.medicine_id}
                            value={m.medicine.medicine_id}
                          >
                            {m.medicine.brand_name} ({m.medicine.strength}) —{' '}
                            {m.matchType === 'exact' ? 'Exact' : 'Possible'}
                          </option>
                        ))}
                      </select>
                    </div>
                  )}

                  {selectedMatch ? (
                    <div className="space-y-3">
                      <p className="text-[11px] text-slate-500">
                        Basis: {selectedMatch.matchReason}
                      </p>

                      {/* Side-by-Side Comparison */}
                      <div className="border border-slate-200 rounded-lg overflow-hidden text-xs">
                        <div className="grid grid-cols-3 bg-slate-50 border-b border-slate-200 font-semibold text-slate-700">
                          <div className="px-2.5 py-1.5">Field</div>
                          <div className="px-2.5 py-1.5 border-l border-slate-200">
                            Scanned Label
                          </div>
                          <div className="px-2.5 py-1.5 border-l border-slate-200">
                            SQLite Catalog
                          </div>
                        </div>
                        <div className="divide-y divide-slate-200">
                          <div className="grid grid-cols-3">
                            <div className="px-2.5 py-1.5 text-slate-500">
                              Medicine
                            </div>
                            <div className="px-2.5 py-1.5 border-l border-slate-200 text-slate-900 font-medium break-words">
                              {displayFieldValue(data.medicineName)}
                            </div>
                            <div className="px-2.5 py-1.5 border-l border-slate-200 text-blue-800 font-medium break-words">
                              {selectedMatch.medicine.brand_name}
                            </div>
                          </div>
                          <div className="grid grid-cols-3">
                            <div className="px-2.5 py-1.5 text-slate-500">
                              Generic
                            </div>
                            <div className="px-2.5 py-1.5 border-l border-slate-200 text-slate-500 italic">
                              From label text
                            </div>
                            <div className="px-2.5 py-1.5 border-l border-slate-200 text-slate-800 break-words">
                              {selectedMatch.medicine.generic_name}
                            </div>
                          </div>
                          <div className="grid grid-cols-3">
                            <div className="px-2.5 py-1.5 text-slate-500">
                              Strength
                            </div>
                            <div className="px-2.5 py-1.5 border-l border-slate-200 font-mono text-slate-900">
                              {displayFieldValue(data.medicineStrength)}
                            </div>
                            <div className="px-2.5 py-1.5 border-l border-slate-200 font-mono text-slate-800">
                              {selectedMatch.medicine.strength}
                            </div>
                          </div>
                          <div className="grid grid-cols-3">
                            <div className="px-2.5 py-1.5 text-slate-500">
                              Maker / Pack
                            </div>
                            <div className="px-2.5 py-1.5 border-l border-slate-200 font-mono text-slate-600">
                              Batch {displayFieldValue(data.batchNumber)}
                            </div>
                            <div className="px-2.5 py-1.5 border-l border-slate-200 text-slate-700 break-words">
                              {selectedMatch.medicine.manufacturer} ·{' '}
                              {selectedMatch.medicine.packaging_info}
                            </div>
                          </div>
                        </div>
                      </div>

                      <button
                        type="button"
                        onClick={() =>
                          onOpenCatalog(
                            selectedMatch.medicine.medicine_id,
                            selectedMatch.medicine.brand_name
                          )
                        }
                        className="inline-flex items-center gap-1.5 text-xs font-medium text-blue-700 hover:underline cursor-pointer"
                      >
                        <ExternalLink className="w-3.5 h-3.5" />
                        Open Full Medicine Information ({selectedMatch.medicine.medicine_id})
                      </button>
                    </div>
                  ) : (
                    catalogMatch.status === 'no_match' && (
                      <div className="space-y-2 text-xs text-slate-600">
                        <p>
                          No matching reference entry found for &ldquo;
                          {displayFieldValue(data.medicineName)}&rdquo;. Scanned
                          OCR values remain untouched.
                        </p>
                        <button
                          type="button"
                          onClick={() =>
                            onOpenCatalog(null, data.medicineName)
                          }
                          className="inline-flex items-center gap-1.5 text-xs font-medium text-blue-700 hover:underline cursor-pointer"
                        >
                          <ExternalLink className="w-3.5 h-3.5" />
                          Browse Medicine Catalog
                        </button>
                      </div>
                    )
                  )}
                </div>
              );
            })()}
          </div>

          {/* Clear Distinction: OCR Confidence vs Deterministic Extraction vs Verification */}
          <div className="bg-white border border-slate-200 rounded-xl shadow-xs p-5 space-y-3">
            <div className="flex items-start gap-2">
              <Info className="w-4 h-4 text-blue-700 mt-0.5 shrink-0" />
              <div>
                <h2 className="text-sm font-semibold text-slate-900">
                  OCR Recognition &amp; Verification Guide
                </h2>
                <p className="mt-1 text-xs text-slate-600 leading-relaxed">
                  <span className="font-semibold text-slate-800">
                    OCR Recognition Confidence:
                  </span>{' '}
                  {diagnostics.ocrConfidence !== null
                    ? `${diagnostics.ocrConfidence}%`
                    : 'N/A'}{' '}
                  (Tesseract.js text legibility score from image character
                  recognition — this is{' '}
                  <span className="font-medium text-slate-800">not</span> a
                  measure of medical or pharmaceutical accuracy).
                </p>
              </div>
            </div>
            <ul className="text-xs text-slate-600 space-y-1.5 border-t border-slate-100 pt-3">
              {diagnostics.ocrStrategySummary && (
                <li>
                  <span className="font-medium text-slate-800">
                    Preprocessing Strategy:
                  </span>{' '}
                  {diagnostics.ocrStrategySummary}
                </li>
              )}
              <li>
                <span className="font-medium text-slate-800">
                  Deterministic Field Basis:
                </span>{' '}
                Structured fields come strictly from rule-based label matching
                (e.g., <span className="font-mono">EXP</span>,{' '}
                <span className="font-mono">MFG</span>,{' '}
                <span className="font-mono">BATCH</span>) shown beneath each
                input.
              </li>
              <li>
                <span className="font-medium text-slate-800">
                  User Verification:
                </span>{' '}
                Never granted automatically. Editing any field resets
                verification and clears saved record linkage until you re-verify.
              </li>
            </ul>
          </div>
        </div>
      </div>
    </section>
  );
}
