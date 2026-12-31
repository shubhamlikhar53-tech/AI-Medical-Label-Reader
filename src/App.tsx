import { useEffect, useRef, useState } from 'react';
import { MedicineCatalogScreen } from './components/catalog/MedicineCatalogScreen';
import { Footer } from './components/Footer';
import { Header } from './components/Header';
import { ScanHistoryScreen } from './components/history/ScanHistoryScreen';
import { PdfReportScreen } from './components/report/PdfReportScreen';
import { ScanResultsScreen } from './components/results/ScanResultsScreen';
import { MedicineScannerScreen } from './components/scanner/MedicineScannerScreen';
import {
  matchMedicineCatalog,
  updateScanRecordMetadata,
} from './services/apiClient';
import { terminateOcrWorker } from './services/ocrService';
import type { OcrExecutionResult } from './services/ocrService';
import { terminatePreprocessingWorker } from './services/opencvService';
import {
  createEmptyScanData,
  createInitialCatalogMatch,
  createInitialDiagnostics,
} from './types/scan';
import type {
  DatabaseSaveStatus,
  MedicineScanData,
  OcrStageStatus,
  SavedScanRecord,
  ScanWorkflowState,
  ScreenId,
  SelectedImage,
} from './types/scan';

function generateRequestId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `scan_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
}

function createInitialWorkflowState(): ScanWorkflowState {
  return {
    id: null,
    clientRequestId: generateRequestId(),
    image: null,
    detectedData: createEmptyScanData(),
    data: createEmptyScanData(),
    diagnostics: createInitialDiagnostics(),
    catalogMatch: createInitialCatalogMatch(),
    verified: false,
    verifiedAt: null,
    saveStatus: 'not_saved',
    saveError: null,
    pdfReportRef: null,
    scanTimestamp: new Date().toISOString(),
    ocrStatus: 'idle',
    ocrStatusMessage:
      'Upload a medicine packaging image or open the camera to begin.',
    ocrProgress: 0,
    ocrFailedStage: null,
  };
}

function parseDetectedJsonSnapshot(
  rawJson: string | undefined,
  fallback: MedicineScanData
): MedicineScanData {
  if (!rawJson) return { ...fallback };
  try {
    const parsed = JSON.parse(rawJson) as Record<string, unknown>;
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return {
        medicineName:
          typeof parsed.medicineName === 'string'
            ? parsed.medicineName
            : fallback.medicineName,
        medicineStrength:
          typeof parsed.medicineStrength === 'string'
            ? parsed.medicineStrength
            : fallback.medicineStrength,
        manufacturingDate:
          typeof parsed.manufacturingDate === 'string'
            ? parsed.manufacturingDate
            : fallback.manufacturingDate,
        expiryDate:
          typeof parsed.expiryDate === 'string'
            ? parsed.expiryDate
            : fallback.expiryDate,
        batchNumber:
          typeof parsed.batchNumber === 'string'
            ? parsed.batchNumber
            : fallback.batchNumber,
        rawOcrText:
          typeof parsed.rawOcrText === 'string'
            ? parsed.rawOcrText
            : fallback.rawOcrText,
      };
    }
  } catch {
    // Ignore malformed snapshot
  }
  return { ...fallback };
}

export default function App() {
  const [activeScreen, setActiveScreen] = useState<ScreenId>('scanner');
  const [workflow, setWorkflow] = useState<ScanWorkflowState>(() =>
    createInitialWorkflowState()
  );
  const [catalogInspectionId, setCatalogInspectionId] = useState<string | null>(
    null
  );
  const [catalogSearchQuery, setCatalogSearchQuery] = useState('');
  const matchEpochRef = useRef(0);

  useEffect(() => {
    const handleUnload = () => {
      terminatePreprocessingWorker();
      void terminateOcrWorker();
    };
    window.addEventListener('beforeunload', handleUnload);
    return () => {
      window.removeEventListener('beforeunload', handleUnload);
      terminatePreprocessingWorker();
      void terminateOcrWorker();
    };
  }, []);

  const runCatalogLookup = async (
    medicineName: string,
    strength: string,
    preferredReferenceId: string | null = null
  ) => {
    const epoch = ++matchEpochRef.current;
    const trimmedName = medicineName.trim();

    if (!trimmedName || trimmedName === 'Not Detected') {
      setWorkflow((prev) => ({
        ...prev,
        catalogMatch: {
          status: 'no_match',
          extractedQuery: '',
          matches: [],
          error: null,
          selectedReferenceId: null,
        },
      }));
      return;
    }

    setWorkflow((prev) => ({
      ...prev,
      catalogMatch: {
        ...prev.catalogMatch,
        status: 'loading',
        extractedQuery: trimmedName,
        error: null,
      },
    }));

    try {
      const res = await matchMedicineCatalog(trimmedName, strength);
      if (epoch !== matchEpochRef.current) return;

      const defaultSelected =
        preferredReferenceId &&
        res.matches.some((m) => m.medicine.medicine_id === preferredReferenceId)
          ? preferredReferenceId
          : (res.matches[0]?.medicine.medicine_id ?? null);

      setWorkflow((prev) => ({
        ...prev,
        catalogMatch: {
          status: res.status,
          extractedQuery: res.extractedQuery,
          matches: res.matches,
          error: null,
          selectedReferenceId: defaultSelected,
        },
      }));
    } catch (err) {
      if (epoch !== matchEpochRef.current) return;
      setWorkflow((prev) => ({
        ...prev,
        catalogMatch: {
          status: 'error',
          extractedQuery: trimmedName,
          matches: [],
          error:
            err instanceof Error
              ? err.message
              : 'Unable to match against SQLite medicine catalog.',
          selectedReferenceId: null,
        },
      }));
    }
  };

  // Selecting a new image clears all previous scan results, verification, and saved state
  const handleImageSelected = (image: SelectedImage) => {
    matchEpochRef.current++;
    setWorkflow({
      id: null,
      clientRequestId: generateRequestId(),
      image,
      detectedData: createEmptyScanData(),
      data: createEmptyScanData(),
      diagnostics: createInitialDiagnostics(),
      catalogMatch: createInitialCatalogMatch(),
      verified: false,
      verifiedAt: null,
      saveStatus: 'not_saved',
      saveError: null,
      pdfReportRef: null,
      scanTimestamp: image.capturedAt,
      ocrStatus: 'image_ready',
      ocrStatusMessage:
        'Image loaded and validated. Press Process Image to extract packaging text.',
      ocrProgress: 0,
      ocrFailedStage: null,
    });
  };

  // Removing an image clears all extracted results, diagnostics, verification, and save state
  const handleRemoveImage = () => {
    matchEpochRef.current++;
    setWorkflow({
      id: null,
      clientRequestId: generateRequestId(),
      image: null,
      detectedData: createEmptyScanData(),
      data: createEmptyScanData(),
      diagnostics: createInitialDiagnostics(),
      catalogMatch: createInitialCatalogMatch(),
      verified: false,
      verifiedAt: null,
      saveStatus: 'not_saved',
      saveError: null,
      pdfReportRef: null,
      scanTimestamp: new Date().toISOString(),
      ocrStatus: 'idle',
      ocrStatusMessage:
        'Image removed. Upload a medicine packaging image or open the camera to begin.',
      ocrProgress: 0,
      ocrFailedStage: null,
    });
  };

  const handleStatusChange = (
    status: OcrStageStatus,
    message: string,
    progress = 0,
    failedStage: string | null = null
  ) => {
    setWorkflow((prev) => ({
      ...prev,
      ocrStatus: status,
      ocrStatusMessage: message,
      ocrProgress: progress,
      ocrFailedStage: failedStage,
    }));
  };

  // OCR completion NEVER automatically marks a scan as User Verified or Saved
  // and NEVER overwrites OCR output with Medicine Catalog data.
  const handleOcrCompleted = (result: OcrExecutionResult) => {
    const hasText = result.data.rawOcrText.trim().length > 0;
    setWorkflow((prev) => ({
      ...prev,
      id: null,
      clientRequestId: generateRequestId(),
      detectedData: { ...result.data },
      data: { ...result.data },
      diagnostics: {
        medicineNameSource: result.medicineNameSource,
        expiryDateAmbiguous: result.expiryDateAmbiguous,
        expiryDateNote: result.expiryDateNote,
        ocrConfidence: result.confidence,
        preprocessingEngine: result.preprocessingEngine,
        preprocessingWarning: result.preprocessingWarning,
        ocrStrategySummary: result.strategySummary,
        strategiesEvaluated: result.strategiesEvaluated,
        fieldBasis: result.fieldBasis,
      },
      catalogMatch: createInitialCatalogMatch(),
      verified: false,
      verifiedAt: null,
      saveStatus: 'not_saved',
      saveError: null,
      pdfReportRef: null,
      scanTimestamp: new Date().toISOString(),
      ocrStatus: 'completed',
      ocrProgress: 100,
      ocrFailedStage: null,
      ocrStatusMessage: hasText
        ? `OCR completed (${result.confidence}% recognition score). Review fields and verify manually before saving.`
        : 'OCR completed, but no readable text was detected. Try a clearer image or enter details manually.',
    }));
    setActiveScreen('results');
    void runCatalogLookup(
      result.data.medicineName,
      result.data.medicineStrength
    );
  };

  // Editing any field after verification resets verification and SQLite save status
  const handleChangeData = (nextData: MedicineScanData) => {
    setWorkflow((prev) => ({
      ...prev,
      id: null,
      clientRequestId: generateRequestId(),
      data: nextData,
      verified: false,
      verifiedAt: null,
      saveStatus: 'not_saved',
      saveError: null,
      pdfReportRef: null,
    }));
  };

  const handleResetData = () => {
    matchEpochRef.current++;
    setWorkflow((prev) => ({
      ...prev,
      id: null,
      clientRequestId: generateRequestId(),
      detectedData: createEmptyScanData(),
      data: createEmptyScanData(),
      diagnostics: createInitialDiagnostics(),
      catalogMatch: createInitialCatalogMatch(),
      verified: false,
      verifiedAt: null,
      saveStatus: 'not_saved',
      saveError: null,
      pdfReportRef: null,
    }));
  };

  const handleVerifyReview = (verifiedTimestamp: string) => {
    setWorkflow((prev) => ({
      ...prev,
      id: null,
      clientRequestId: generateRequestId(),
      verified: true,
      verifiedAt: verifiedTimestamp,
      saveStatus: 'not_saved',
      saveError: null,
    }));
  };

  const handleSaveStatusChange = (
    nextStatus: DatabaseSaveStatus,
    savedId: number | null = null,
    errorMessage: string | null = null
  ) => {
    setWorkflow((prev) => ({
      ...prev,
      id: nextStatus === 'saved' ? savedId : null,
      saveStatus: nextStatus,
      saveError: nextStatus === 'error' ? errorMessage : null,
    }));
  };

  const handleSelectCatalogReference = (medicineId: string | null) => {
    setWorkflow((prev) => ({
      ...prev,
      catalogMatch: {
        ...prev.catalogMatch,
        selectedReferenceId: medicineId,
      },
    }));
  };

  const handleOpenCatalogFromReference = (
    medicineId: string | null,
    searchQuery = ''
  ) => {
    setCatalogInspectionId(medicineId);
    setCatalogSearchQuery(searchQuery);
    setActiveScreen('catalog');
  };

  const handleOpenHistoryRecordInResults = (record: SavedScanRecord) => {
    const clean = (val: string) => (val === 'Not Detected' ? '' : val);
    const currentData: MedicineScanData = {
      medicineName: clean(record.medicine_name),
      medicineStrength: clean(record.medicine_strength),
      manufacturingDate: clean(record.manufacturing_date),
      expiryDate: clean(record.expiry_date),
      batchNumber: clean(record.batch_number),
      rawOcrText: clean(record.raw_ocr_text),
    };
    const originalDetected = parseDetectedJsonSnapshot(
      record.detected_json,
      currentData
    );

    setWorkflow({
      id: record.id,
      clientRequestId: record.client_request_id || generateRequestId(),
      image: null,
      detectedData: originalDetected,
      data: currentData,
      diagnostics: {
        ...createInitialDiagnostics(),
        medicineNameSource: originalDetected.medicineName ? 'ocr' : 'none',
        fieldBasis: {
          medicineName: 'Loaded from saved SQLite record',
          medicineStrength: 'Loaded from saved SQLite record',
          manufacturingDate: 'Loaded from saved SQLite record',
          expiryDate: 'Loaded from saved SQLite record',
          batchNumber: 'Loaded from saved SQLite record',
        },
      },
      catalogMatch: createInitialCatalogMatch(),
      verified: record.verified === 1,
      verifiedAt: record.verified === 1 ? record.updated_at || record.created_at : null,
      saveStatus: 'saved',
      saveError: null,
      pdfReportRef: record.pdf_report_ref ?? null,
      scanTimestamp: record.created_at,
      ocrStatus: 'completed',
      ocrStatusMessage: `Loaded Record #${record.id} from SQLite.`,
      ocrProgress: 100,
      ocrFailedStage: null,
    });
    setActiveScreen('results');
    void runCatalogLookup(
      currentData.medicineName,
      currentData.medicineStrength,
      record.matched_medicine_id ?? null
    );
  };

  const handlePdfGenerated = async (fileName: string) => {
    setWorkflow((prev) => ({
      ...prev,
      pdfReportRef: fileName,
    }));
    if (workflow.id !== null) {
      try {
        await updateScanRecordMetadata(workflow.id, { pdfReportRef: fileName });
      } catch {
        // Non-fatal; PDF was still downloaded locally
      }
    }
  };

  const handleNewScan = () => {
    matchEpochRef.current++;
    setWorkflow(createInitialWorkflowState());
    setActiveScreen('scanner');
  };

  return (
    <div className="min-h-screen flex flex-col bg-[#f4f8fc] text-slate-900">
      <Header
        activeScreen={activeScreen}
        onNavigate={setActiveScreen}
        onNewScan={handleNewScan}
      />

      <main className="flex-1 w-full max-w-6xl mx-auto px-4 sm:px-6 py-8">
        {activeScreen === 'scanner' && (
          <MedicineScannerScreen
            image={workflow.image}
            ocrStatus={workflow.ocrStatus}
            ocrStatusMessage={workflow.ocrStatusMessage}
            ocrProgress={workflow.ocrProgress}
            ocrFailedStage={workflow.ocrFailedStage}
            preprocessingWarning={workflow.diagnostics.preprocessingWarning}
            onImageSelected={handleImageSelected}
            onRemoveImage={handleRemoveImage}
            onStatusChange={handleStatusChange}
            onOcrCompleted={handleOcrCompleted}
            onGoToResults={() => setActiveScreen('results')}
          />
        )}

        {activeScreen === 'results' && (
          <ScanResultsScreen
            image={workflow.image}
            detectedData={workflow.detectedData}
            data={workflow.data}
            diagnostics={workflow.diagnostics}
            catalogMatch={workflow.catalogMatch}
            verified={workflow.verified}
            verifiedAt={workflow.verifiedAt}
            saveStatus={workflow.saveStatus}
            saveError={workflow.saveError}
            pdfReportRef={workflow.pdfReportRef}
            scanTimestamp={workflow.scanTimestamp}
            savedRecordId={workflow.id}
            clientRequestId={workflow.clientRequestId}
            onChangeData={handleChangeData}
            onResetData={handleResetData}
            onVerifyReview={handleVerifyReview}
            onSaveStatusChange={handleSaveStatusChange}
            onRefreshCatalogMatch={() =>
              void runCatalogLookup(
                workflow.data.medicineName,
                workflow.data.medicineStrength,
                workflow.catalogMatch.selectedReferenceId
              )
            }
            onSelectCatalogReference={handleSelectCatalogReference}
            onOpenCatalog={handleOpenCatalogFromReference}
            onGoToReport={() => setActiveScreen('report')}
          />
        )}

        {activeScreen === 'catalog' && (
          <MedicineCatalogScreen
            initialSelectedMedicineId={catalogInspectionId}
            initialSearchQuery={catalogSearchQuery}
          />
        )}

        {activeScreen === 'history' && (
          <ScanHistoryScreen
            onOpenScanInResults={handleOpenHistoryRecordInResults}
            onInspectCatalogMedicine={(medId) =>
              handleOpenCatalogFromReference(medId)
            }
          />
        )}

        {activeScreen === 'report' && (
          <PdfReportScreen
            data={workflow.data}
            verified={workflow.verified}
            verifiedAt={workflow.verifiedAt}
            saveStatus={workflow.saveStatus}
            scanTimestamp={workflow.scanTimestamp}
            savedRecordId={workflow.id}
            pdfReportRef={workflow.pdfReportRef}
            onPdfGenerated={handlePdfGenerated}
            onBackToResults={() => setActiveScreen('results')}
          />
        )}
      </main>

      <Footer />
    </div>
  );
}
