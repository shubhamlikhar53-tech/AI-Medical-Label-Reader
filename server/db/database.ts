import Database from 'better-sqlite3';
import fs from 'node:fs';
import path from 'node:path';
import { runDatabaseMigrations, seedMedicineCatalog } from './migrations.ts';

export interface ScanRow {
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
  detected_json: string;
  matched_medicine_id: string | null;
  pdf_report_ref: string | null;
  created_at: string;
  updated_at: string | null;
}

export interface MedicineRow {
  medicine_id: string;
  brand_name: string;
  generic_name: string;
  active_ingredients: string;
  strength: string;
  dosage_form: string;
  manufacturer: string;
  category: string;
  packaging_info: string;
  normalized_brand: string;
  normalized_generic: string;
  created_at: string;
}

let dbInstance: Database.Database | null = null;
let currentDbPath: string | null = null;

const PROJECT_ROOT = path.resolve(import.meta.dirname, '..', '..');

function resolveDbPath(overridePath?: string): string {
  if (overridePath) {
    return overridePath;
  }
  if (process.env.SQLITE_DB_PATH && process.env.SQLITE_DB_PATH.trim().length > 0) {
    return process.env.SQLITE_DB_PATH.trim();
  }
  const dataDir = path.resolve(PROJECT_ROOT, 'data');
  return path.resolve(dataDir, 'medical_labels.db');
}

export function getCurrentDatabasePath(): string {
  return currentDbPath ?? resolveDbPath();
}

export function getDatabase(overridePath?: string): Database.Database {
  const envPath =
    process.env.SQLITE_DB_PATH && process.env.SQLITE_DB_PATH.trim().length > 0
      ? process.env.SQLITE_DB_PATH.trim()
      : null;

  // Reuse active instance when called without an explicit override unless envPath changed
  if (!overridePath && dbInstance && (!envPath || currentDbPath === envPath)) {
    return dbInstance;
  }

  const targetPath = resolveDbPath(overridePath);

  if (dbInstance && currentDbPath === targetPath) {
    return dbInstance;
  }

  if (dbInstance) {
    dbInstance.close();
    dbInstance = null;
    currentDbPath = null;
  }

  if (targetPath !== ':memory:') {
    const dir = path.dirname(targetPath);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
  }

  const db = new Database(targetPath);
  if (targetPath !== ':memory:') {
    db.pragma('journal_mode = WAL');
  }
  db.pragma('foreign_keys = ON');

  runDatabaseMigrations(db);
  seedMedicineCatalog(db);

  dbInstance = db;
  currentDbPath = targetPath;
  return dbInstance;
}

export function closeDatabase(): void {
  if (dbInstance) {
    dbInstance.close();
    dbInstance = null;
    currentDbPath = null;
  }
}
