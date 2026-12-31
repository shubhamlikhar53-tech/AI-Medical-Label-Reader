export type ScreenId = 'scanner' | 'results' | 'catalog' | 'history' | 'report';

export type ImageSourceType = 'upload' | 'camera' | 'none';

export type OcrStageStatus =
  | 'idle'
  | 'camera_active'
  | 'camera_review'
  | 'image_ready'
  | 'validating'
  | 'initializing_preprocessing'
  | 'preprocessing'
  | 'initializing_ocr'
  | 'recognizing'
  | 'extracting'
  | 'preparing'
  | 'completed'
  | 'error';

export interface SelectedImage {
  dataUrl: string;
  fileName: string;
  mimeType: string;
  sizeBytes: number;
  width: number | null;
  height: number | null;
  source: Exclude<ImageSourceType, 'none'>;
  capturedAt: string;
}

export interface MedicineScanData {
  medicineName: string;
  medicineStrength: string;
  manufacturingDate: string;
  expiryDate: string;
  batchNumber: string;
  rawOcrText: string;
}

export type DatabaseSaveStatus = 'not_saved' | 'saving' | 'saved' | 'error';

export interface FieldExtractionBasis {
  medicineName: string;
  medicineStrength: string;
  manufacturingDate: string;
  expiryDate: string;
  batchNumber: string;
}

export interface ParsingDiagnostics {
  medicineNameSource: 'ocr' | 'none';
  expiryDateAmbiguous: boolean;
  expiryDateNote: string | null;
  ocrConfidence: number | null;
  preprocessingEngine: 'opencv' | 'worker-canvas' | 'original' | null;
  preprocessingWarning: string | null;
  ocrStrategySummary?: string | null;
  strategiesEvaluated?: number;
  fieldBasis: FieldExtractionBasis;
}

export interface MedicineCatalogEntry {
  medicine_id: string;
  brand_name: string;
  generic_name: string;
  active_ingredients: string;
  strength: string;
  dosage_form: string;
  manufacturer: string;
  category: string;
  packaging_info: string;
  created_at?: string;
}

export interface CatalogMatchResultItem {
  medicine: MedicineCatalogEntry;
  matchType: 'exact' | 'possible';
  matchReason: string;
  score: number;
}

export type CatalogMatchStatus =
  | 'idle'
  | 'loading'
  | 'exact_match'
  | 'possible_match'
  | 'no_match'
  | 'error';

export interface CatalogMatchState {
  status: CatalogMatchStatus;
  extractedQuery: string;
  matches: CatalogMatchResultItem[];
  error: string | null;
  selectedReferenceId: string | null;
}

export interface ScanWorkflowState {
  id: number | null;
  clientRequestId: string;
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
  ocrStatus: OcrStageStatus;
  ocrStatusMessage: string;
  ocrProgress: number;
  ocrFailedStage: string | null;
}

export interface ValidationErrors {
  medicineName?: string;
  medicineStrength?: string;
  manufacturingDate?: string;
  expiryDate?: string;
  batchNumber?: string;
  rawOcrText?: string;
}

export interface SavedScanRecord {
  id: number;
  medicine_name: string;
  medicine_strength: string;
  manufacturing_date: string;
  expiry_date: string;
  batch_number: string;
  raw_ocr_text: string;
  image_source: string;
  verified: number;
  client_request_id: string | null;
  detected_json?: string;
  matched_medicine_id?: string | null;
  pdf_report_ref?: string | null;
  created_at: string;
  updated_at?: string | null;
}

export const NOT_DETECTED = 'Not Detected';

export function displayFieldValue(value: string): string {
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : NOT_DETECTED;
}

export function createEmptyScanData(): MedicineScanData {
  return {
    medicineName: '',
    medicineStrength: '',
    manufacturingDate: '',
    expiryDate: '',
    batchNumber: '',
    rawOcrText: '',
  };
}

export function createEmptyFieldBasis(): FieldExtractionBasis {
  return {
    medicineName: 'Not processed',
    medicineStrength: 'Not processed',
    manufacturingDate: 'Not processed',
    expiryDate: 'Not processed',
    batchNumber: 'Not processed',
  };
}

export function createInitialDiagnostics(): ParsingDiagnostics {
  return {
    medicineNameSource: 'none',
    expiryDateAmbiguous: false,
    expiryDateNote: null,
    ocrConfidence: null,
    preprocessingEngine: null,
    preprocessingWarning: null,
    ocrStrategySummary: null,
    strategiesEvaluated: 0,
    fieldBasis: createEmptyFieldBasis(),
  };
}

export function createInitialCatalogMatch(): CatalogMatchState {
  return {
    status: 'idle',
    extractedQuery: '',
    matches: [],
    error: null,
    selectedReferenceId: null,
  };
}
