import type {
  CatalogMatchResultItem,
  MedicineCatalogEntry,
  MedicineScanData,
  SavedScanRecord,
} from '../types/scan';

export interface HealthResponse {
  status: 'ok' | 'error';
  database: string;
  timestamp?: string;
}

export async function checkBackendHealth(): Promise<HealthResponse> {
  const response = await fetch('/api/health');
  if (!response.ok) {
    throw new Error('Backend health check returned an error status.');
  }
  return (await response.json()) as HealthResponse;
}

export async function saveVerifiedScanRecord(payload: {
  data: MedicineScanData;
  detectedData?: MedicineScanData;
  matchedMedicineId?: string | null;
  pdfReportRef?: string | null;
  imageSource: string;
  verified: boolean;
  clientRequestId: string;
}): Promise<SavedScanRecord> {
  const response = await fetch('/api/scans', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      medicineName: payload.data.medicineName,
      medicineStrength: payload.data.medicineStrength,
      manufacturingDate: payload.data.manufacturingDate,
      expiryDate: payload.data.expiryDate,
      batchNumber: payload.data.batchNumber,
      rawOcrText: payload.data.rawOcrText,
      detectedData: payload.detectedData,
      matchedMedicineId: payload.matchedMedicineId ?? null,
      pdfReportRef: payload.pdfReportRef ?? null,
      imageSource: payload.imageSource,
      verified: payload.verified,
      clientRequestId: payload.clientRequestId,
    }),
  });

  if (!response.ok) {
    const errorBody = (await response.json().catch(() => ({}))) as {
      error?: string;
    };
    throw new Error(
      errorBody.error ||
        `Failed to save verified record (HTTP ${response.status}).`
    );
  }

  const result = (await response.json()) as { scan: SavedScanRecord };
  return result.scan;
}

export async function fetchScanHistory(params?: {
  q?: string;
  verified?: 'all' | 'verified' | 'unverified';
  limit?: number;
}): Promise<{ scans: SavedScanRecord[]; total: number }> {
  const search = new URLSearchParams();
  if (params?.q?.trim()) search.set('q', params.q.trim());
  if (params?.verified && params.verified !== 'all') {
    search.set('verified', params.verified);
  }
  if (params?.limit) search.set('limit', String(params.limit));

  const qs = search.toString();
  const response = await fetch(`/api/scans${qs ? `?${qs}` : ''}`);
  if (!response.ok) {
    const errorBody = (await response.json().catch(() => ({}))) as {
      error?: string;
    };
    throw new Error(
      errorBody.error || `Failed to load scan history (HTTP ${response.status}).`
    );
  }
  return (await response.json()) as { scans: SavedScanRecord[]; total: number };
}

export async function updateScanRecordMetadata(
  id: number,
  patch: {
    pdfReportRef?: string | null;
    matchedMedicineId?: string | null;
  }
): Promise<SavedScanRecord> {
  const response = await fetch(`/api/scans/${id}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(patch),
  });
  if (!response.ok) {
    const errorBody = (await response.json().catch(() => ({}))) as {
      error?: string;
    };
    throw new Error(
      errorBody.error || `Failed to update scan record #${id}.`
    );
  }
  const result = (await response.json()) as { scan: SavedScanRecord };
  return result.scan;
}

export async function deleteScanRecord(id: number): Promise<number> {
  const response = await fetch(`/api/scans/${id}`, {
    method: 'DELETE',
  });
  if (!response.ok) {
    const errorBody = (await response.json().catch(() => ({}))) as {
      error?: string;
    };
    throw new Error(
      errorBody.error || `Failed to delete scan record #${id}.`
    );
  }
  const result = (await response.json()) as { deletedId: number };
  return result.deletedId;
}

export async function searchMedicineCatalog(params?: {
  q?: string;
  category?: string;
  limit?: number;
  offset?: number;
}): Promise<{
  medicines: MedicineCatalogEntry[];
  total: number;
  categories: string[];
}> {
  const search = new URLSearchParams();
  if (params?.q?.trim()) search.set('q', params.q.trim());
  if (params?.category && params.category !== 'All') {
    search.set('category', params.category);
  }
  if (params?.limit) search.set('limit', String(params.limit));
  if (params?.offset) search.set('offset', String(params.offset));

  const qs = search.toString();
  const response = await fetch(`/api/medicines${qs ? `?${qs}` : ''}`);
  if (!response.ok) {
    const errorBody = (await response.json().catch(() => ({}))) as {
      error?: string;
    };
    throw new Error(
      errorBody.error ||
        `Failed to query medicine catalog (HTTP ${response.status}).`
    );
  }
  return (await response.json()) as {
    medicines: MedicineCatalogEntry[];
    total: number;
    categories: string[];
  };
}

export async function getMedicineById(
  medicineId: string
): Promise<MedicineCatalogEntry> {
  const response = await fetch(
    `/api/medicines/${encodeURIComponent(medicineId)}`
  );
  if (!response.ok) {
    const errorBody = (await response.json().catch(() => ({}))) as {
      error?: string;
    };
    throw new Error(
      errorBody.error || `Failed to load medicine ${medicineId}.`
    );
  }
  const result = (await response.json()) as { medicine: MedicineCatalogEntry };
  return result.medicine;
}

export async function matchMedicineCatalog(
  medicineName: string,
  strength = ''
): Promise<{
  status: 'exact_match' | 'possible_match' | 'no_match';
  extractedQuery: string;
  matches: CatalogMatchResultItem[];
}> {
  const response = await fetch('/api/medicines/match', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ medicineName, strength }),
  });
  if (!response.ok) {
    const errorBody = (await response.json().catch(() => ({}))) as {
      error?: string;
    };
    throw new Error(
      errorBody.error ||
        `Failed to match medicine against catalog (HTTP ${response.status}).`
    );
  }
  return (await response.json()) as {
    status: 'exact_match' | 'possible_match' | 'no_match';
    extractedQuery: string;
    matches: CatalogMatchResultItem[];
  };
}

export interface DatabaseBackupPayload {
  application: string;
  exportedAt: string;
  counts: { scans: number; medicines: number };
  scans: SavedScanRecord[];
  medicines: MedicineCatalogEntry[];
}

export async function fetchDatabaseBackup(): Promise<DatabaseBackupPayload> {
  const response = await fetch('/api/database/backup');
  if (!response.ok) {
    const errorBody = (await response.json().catch(() => ({}))) as {
      error?: string;
    };
    throw new Error(
      errorBody.error || `Backup failed (HTTP ${response.status}).`
    );
  }
  return (await response.json()) as DatabaseBackupPayload;
}

export async function restoreDatabaseBackup(payload: {
  scans: unknown[];
}): Promise<{
  restoredScans: number;
  skippedDuplicates: number;
  totalScans: number;
}> {
  const response = await fetch('/api/database/restore', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  if (!response.ok) {
    const errorBody = (await response.json().catch(() => ({}))) as {
      error?: string;
    };
    throw new Error(
      errorBody.error || `Restore failed (HTTP ${response.status}).`
    );
  }
  return (await response.json()) as {
    restoredScans: number;
    skippedDuplicates: number;
    totalScans: number;
  };
}

