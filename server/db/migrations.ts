import type Database from 'better-sqlite3';
import { MEDICINE_CATALOG_SEED } from './medicineCatalogSeed.ts';

export interface MigrationDefinition {
  version: number;
  name: string;
  up: (db: Database.Database) => void;
}

export function normalizeCatalogSearchText(value: string): string {
  return value
    .toLowerCase()
    .replace(/[^a-z0-9\s]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export const MIGRATIONS: MigrationDefinition[] = [
  {
    version: 1,
    name: '001_initial_scans_table',
    up: (db) => {
      db.exec(`
        CREATE TABLE IF NOT EXISTS scans (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          medicine_name TEXT NOT NULL DEFAULT 'Not Detected',
          medicine_strength TEXT NOT NULL DEFAULT 'Not Detected',
          manufacturing_date TEXT NOT NULL DEFAULT 'Not Detected',
          expiry_date TEXT NOT NULL DEFAULT 'Not Detected',
          batch_number TEXT NOT NULL DEFAULT 'Not Detected',
          raw_ocr_text TEXT NOT NULL DEFAULT 'Not Detected',
          image_source TEXT NOT NULL DEFAULT 'upload',
          verified INTEGER NOT NULL DEFAULT 0,
          client_request_id TEXT UNIQUE,
          created_at TEXT NOT NULL DEFAULT (datetime('now'))
        );
      `);

      const columns = db
        .prepare(`PRAGMA table_info(scans)`)
        .all() as Array<{ name: string }>;
      if (!columns.some((col) => col.name === 'client_request_id')) {
        db.exec(`ALTER TABLE scans ADD COLUMN client_request_id TEXT;`);
      }
      db.exec(
        `CREATE UNIQUE INDEX IF NOT EXISTS idx_scans_client_request_id ON scans(client_request_id);`
      );
    },
  },
  {
    version: 2,
    name: '002_scans_history_and_metadata',
    up: (db) => {
      const columns = db
        .prepare(`PRAGMA table_info(scans)`)
        .all() as Array<{ name: string }>;
      const existingNames = new Set(columns.map((c) => c.name));

      if (!existingNames.has('detected_json')) {
        db.exec(
          `ALTER TABLE scans ADD COLUMN detected_json TEXT NOT NULL DEFAULT '{}';`
        );
      }
      if (!existingNames.has('matched_medicine_id')) {
        db.exec(`ALTER TABLE scans ADD COLUMN matched_medicine_id TEXT;`);
      }
      if (!existingNames.has('pdf_report_ref')) {
        db.exec(`ALTER TABLE scans ADD COLUMN pdf_report_ref TEXT;`);
      }
      if (!existingNames.has('updated_at')) {
        db.exec(`ALTER TABLE scans ADD COLUMN updated_at TEXT;`);
      }

      db.exec(
        `CREATE INDEX IF NOT EXISTS idx_scans_created_at ON scans(created_at DESC);`
      );
      db.exec(
        `CREATE INDEX IF NOT EXISTS idx_scans_medicine_name ON scans(medicine_name);`
      );
    },
  },
  {
    version: 3,
    name: '003_medicines_catalog_table',
    up: (db) => {
      db.exec(`
        CREATE TABLE IF NOT EXISTS medicines (
          medicine_id TEXT PRIMARY KEY,
          brand_name TEXT NOT NULL,
          generic_name TEXT NOT NULL,
          active_ingredients TEXT NOT NULL,
          strength TEXT NOT NULL,
          dosage_form TEXT NOT NULL,
          manufacturer TEXT NOT NULL,
          category TEXT NOT NULL,
          packaging_info TEXT NOT NULL,
          normalized_brand TEXT NOT NULL,
          normalized_generic TEXT NOT NULL,
          created_at TEXT NOT NULL DEFAULT (datetime('now')),
          UNIQUE(brand_name, strength, dosage_form, manufacturer)
        );

        CREATE INDEX IF NOT EXISTS idx_medicines_category ON medicines(category);
        CREATE INDEX IF NOT EXISTS idx_medicines_norm_brand ON medicines(normalized_brand);
        CREATE INDEX IF NOT EXISTS idx_medicines_norm_generic ON medicines(normalized_generic);
        CREATE INDEX IF NOT EXISTS idx_medicines_manufacturer ON medicines(manufacturer);
      `);
    },
  },
];

export function runDatabaseMigrations(db: Database.Database): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      version INTEGER PRIMARY KEY,
      name TEXT NOT NULL,
      applied_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
  `);

  const appliedRows = db
    .prepare(`SELECT version FROM schema_migrations`)
    .all() as Array<{ version: number }>;
  const appliedVersions = new Set(appliedRows.map((r) => r.version));

  const recordMigration = db.prepare(
    `INSERT INTO schema_migrations (version, name) VALUES (?, ?)`
  );

  for (const migration of MIGRATIONS) {
    if (appliedVersions.has(migration.version)) {
      continue;
    }
    const tx = db.transaction(() => {
      migration.up(db);
      recordMigration.run(migration.version, migration.name);
    });
    tx();
  }
}

export function seedMedicineCatalog(db: Database.Database): number {
  const insertStmt = db.prepare(`
    INSERT OR IGNORE INTO medicines (
      medicine_id,
      brand_name,
      generic_name,
      active_ingredients,
      strength,
      dosage_form,
      manufacturer,
      category,
      packaging_info,
      normalized_brand,
      normalized_generic
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  let insertedCount = 0;
  const tx = db.transaction(() => {
    for (const item of MEDICINE_CATALOG_SEED) {
      const info = insertStmt.run(
        item.medicine_id,
        item.brand_name,
        item.generic_name,
        item.active_ingredients,
        item.strength,
        item.dosage_form,
        item.manufacturer,
        item.category,
        item.packaging_info,
        normalizeCatalogSearchText(item.brand_name),
        normalizeCatalogSearchText(item.generic_name)
      );
      insertedCount += info.changes;
    }
  });
  tx();
  return insertedCount;
}
