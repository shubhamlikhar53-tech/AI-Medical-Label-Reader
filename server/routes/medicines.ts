import { Router } from 'express';
import type { Request, Response } from 'express';
import { getDatabase } from '../db/database.ts';
import type { MedicineRow } from '../db/database.ts';
import { MEDICINE_CATEGORIES } from '../db/medicineCatalogSeed.ts';
import { normalizeCatalogSearchText } from '../db/migrations.ts';

const medicinesRouter = Router();

function escapeLikePattern(value: string): string {
  return value.replace(/[\\%_]/g, (ch) => `\\${ch}`);
}

function levenshtein(a: string, b: string): number {
  if (a === b) return 0;
  if (!a.length) return b.length;
  if (!b.length) return a.length;

  const dp: number[] = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    let prev = i - 1;
    dp[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const temp = dp[j];
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      dp[j] = Math.min(dp[j] + 1, dp[j - 1] + 1, prev + cost);
      prev = temp;
    }
  }
  return dp[b.length];
}

function stripDosageAndPharmacopeiaNoise(value: string): string {
  return normalizeCatalogSearchText(value)
    .replace(
      /\b(?:tablets?|capsules?|syrup|suspension|injection|cream|ointment|gel|drops|solution|spray|powder|sachet|lotion|inhaler|ip|usp|bp|sr|xr|dr|dt|ds|md|mr|er|cr)\b/g,
      ' '
    )
    .replace(/\b\d+(?:\.\d+)?\s*(?:mg|mcg|g|ml|iu)\b/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export interface CatalogMatchItem {
  medicine: MedicineRow;
  matchType: 'exact' | 'possible';
  matchReason: string;
  score: number;
}

export interface CatalogMatchResponse {
  status: 'exact_match' | 'possible_match' | 'no_match';
  extractedQuery: string;
  matches: CatalogMatchItem[];
}

export function findCatalogMatches(
  medicines: MedicineRow[],
  medicineName: string,
  strength = ''
): CatalogMatchResponse {
  const rawQuery = medicineName.trim();
  const normQuery = normalizeCatalogSearchText(rawQuery);
  const coreQuery = stripDosageAndPharmacopeiaNoise(rawQuery);
  const normStrength = normalizeCatalogSearchText(strength);

  if (!normQuery || normQuery.length < 2) {
    return {
      status: 'no_match',
      extractedQuery: rawQuery,
      matches: [],
    };
  }

  const queryTokens = coreQuery
    .split(' ')
    .filter((t) => t.length >= 2);

  const scored: CatalogMatchItem[] = [];

  for (const med of medicines) {
    const brandNorm = med.normalized_brand;
    const genericNorm = med.normalized_generic;
    const brandCore = stripDosageAndPharmacopeiaNoise(med.brand_name);
    const genericCore = stripDosageAndPharmacopeiaNoise(med.generic_name);
    const medStrengthNorm = normalizeCatalogSearchText(med.strength);

    const strengthMatches =
      normStrength.length > 0 &&
      (medStrengthNorm === normStrength ||
        medStrengthNorm.includes(normStrength) ||
        normStrength.includes(medStrengthNorm));

    // 1. Exact Match checks (normalized full brand/generic or core medicine name + optional strength)
    if (
      brandNorm === normQuery ||
      (normStrength &&
        brandNorm === normalizeCatalogSearchText(`${rawQuery} ${strength}`))
    ) {
      scored.push({
        medicine: med,
        matchType: 'exact',
        matchReason: 'Exact brand name match in SQLite catalog',
        score: strengthMatches ? 100 : 96,
      });
      continue;
    }

    if (
      genericNorm === normQuery ||
      (coreQuery.length >= 4 &&
        (brandCore === coreQuery || genericCore === coreQuery))
    ) {
      const score = strengthMatches ? 98 : 92;
      scored.push({
        medicine: med,
        matchType: 'exact',
        matchReason:
          brandCore === coreQuery
            ? strengthMatches
              ? 'Exact brand name and strength match'
              : 'Exact normalized brand name match'
            : strengthMatches
              ? 'Exact generic name and strength match'
              : 'Exact normalized generic name match',
        score,
      });
      continue;
    }

    // 2. Possible Match checks (prefix/substring, token overlap, bounded OCR typo distance)
    let score = 0;
    let reason = '';

    if (
      coreQuery.length >= 4 &&
      (brandNorm.includes(coreQuery) ||
        coreQuery.includes(brandCore) ||
        genericNorm.includes(coreQuery) ||
        coreQuery.includes(genericCore))
    ) {
      score = 78;
      reason = 'Partial brand or generic name overlap';
    } else if (queryTokens.length > 0) {
      const catalogTokens = new Set([
        ...brandCore.split(' ').filter((t) => t.length >= 2),
        ...genericCore.split(' ').filter((t) => t.length >= 2),
      ]);

      let matchedTokens = 0;
      let fuzzyMatched = false;

      for (const qt of queryTokens) {
        if (catalogTokens.has(qt)) {
          matchedTokens++;
          continue;
        }
        if (qt.length >= 5) {
          for (const ct of catalogTokens) {
            if (Math.abs(qt.length - ct.length) <= 2) {
              const dist = levenshtein(qt, ct);
              const maxAllowed = qt.length >= 8 ? 2 : 1;
              if (dist <= maxAllowed) {
                fuzzyMatched = true;
                matchedTokens += 0.8;
                break;
              }
            }
          }
        }
      }

      if (matchedTokens >= 0.8) {
        const coverage = matchedTokens / Math.max(queryTokens.length, 1);
        if (coverage >= 0.5 || matchedTokens >= 1) {
          score = Math.round(52 + coverage * 24);
          reason = fuzzyMatched
            ? 'Approximate spelling similarity to catalog entry'
            : 'Keyword match on active ingredient or brand';
        }
      }
    }

    if (score > 0 && strengthMatches) {
      score += 10;
      reason += ' (strength matches)';
    }

    if (score >= 58) {
      scored.push({
        medicine: med,
        matchType: 'possible',
        matchReason: reason,
        score,
      });
    }
  }

  scored.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    return a.medicine.brand_name.localeCompare(b.medicine.brand_name);
  });

  const topMatches = scored.slice(0, 8);
  const hasExact = topMatches.some((m) => m.matchType === 'exact');

  return {
    status: hasExact
      ? 'exact_match'
      : topMatches.length > 0
        ? 'possible_match'
        : 'no_match',
    extractedQuery: rawQuery,
    matches: topMatches,
  };
}

medicinesRouter.get('/', (req: Request, res: Response) => {
  try {
    const db = getDatabase();
    const rawQuery = typeof req.query.q === 'string' ? req.query.q.trim() : '';
    const rawCategory =
      typeof req.query.category === 'string' ? req.query.category.trim() : '';
    const parsedLimit = Number(req.query.limit ?? 100);
    const parsedOffset = Number(req.query.offset ?? 0);

    const limit = Number.isFinite(parsedLimit)
      ? Math.min(300, Math.max(1, Math.trunc(parsedLimit)))
      : 100;
    const offset = Number.isFinite(parsedOffset)
      ? Math.max(0, Math.trunc(parsedOffset))
      : 0;

    const conditions: string[] = [];
    const params: unknown[] = [];

    if (rawCategory && rawCategory.toLowerCase() !== 'all') {
      conditions.push('category = ?');
      params.push(rawCategory);
    }

    if (rawQuery.length > 0) {
      const pattern = `%${escapeLikePattern(rawQuery.toLowerCase())}%`;
      conditions.push(`(
        LOWER(brand_name) LIKE ? ESCAPE '\\' OR
        LOWER(generic_name) LIKE ? ESCAPE '\\' OR
        LOWER(active_ingredients) LIKE ? ESCAPE '\\' OR
        LOWER(strength) LIKE ? ESCAPE '\\' OR
        LOWER(manufacturer) LIKE ? ESCAPE '\\' OR
        LOWER(medicine_id) LIKE ? ESCAPE '\\'
      )`);
      params.push(pattern, pattern, pattern, pattern, pattern, pattern);
    }

    const whereClause =
      conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';

    const countRow = db
      .prepare(`SELECT COUNT(*) AS total FROM medicines ${whereClause}`)
      .get(...params) as { total: number };

    const rows = db
      .prepare(
        `SELECT medicine_id, brand_name, generic_name, active_ingredients,
                strength, dosage_form, manufacturer, category, packaging_info,
                normalized_brand, normalized_generic, created_at
         FROM medicines
         ${whereClause}
         ORDER BY brand_name ASC
         LIMIT ? OFFSET ?`
      )
      .all(...params, limit, offset) as MedicineRow[];

    res.status(200).json({
      medicines: rows,
      total: countRow.total,
      categories: MEDICINE_CATEGORIES,
    });
  } catch (error) {
    console.error('Failed to search medicine catalog:', error);
    res.status(500).json({ error: 'Unable to retrieve medicine catalog.' });
  }
});

medicinesRouter.post('/match', (req: Request, res: Response) => {
  const body = req.body as Record<string, unknown> | undefined;
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    res.status(400).json({ error: 'Invalid match request payload.' });
    return;
  }

  const medicineName =
    typeof body.medicineName === 'string' ? body.medicineName.slice(0, 200) : '';
  const strength =
    typeof body.strength === 'string' ? body.strength.slice(0, 100) : '';

  try {
    const db = getDatabase();
    const allMedicines = db
      .prepare(
        `SELECT medicine_id, brand_name, generic_name, active_ingredients,
                strength, dosage_form, manufacturer, category, packaging_info,
                normalized_brand, normalized_generic, created_at
         FROM medicines`
      )
      .all() as MedicineRow[];

    const matchResult = findCatalogMatches(allMedicines, medicineName, strength);
    res.status(200).json(matchResult);
  } catch (error) {
    console.error('Failed to match medicine against catalog:', error);
    res.status(500).json({ error: 'Unable to query medicine catalog matches.' });
  }
});

medicinesRouter.get('/:id', (req: Request, res: Response) => {
  const rawId = req.params.id;
  if (typeof rawId !== 'string' || !/^[A-Za-z0-9_-]{3,40}$/.test(rawId)) {
    res.status(400).json({ error: 'Invalid medicine identifier.' });
    return;
  }

  try {
    const db = getDatabase();
    const medicine = db
      .prepare(
        `SELECT medicine_id, brand_name, generic_name, active_ingredients,
                strength, dosage_form, manufacturer, category, packaging_info,
                normalized_brand, normalized_generic, created_at
         FROM medicines
         WHERE medicine_id = ?`
      )
      .get(rawId) as MedicineRow | undefined;

    if (!medicine) {
      res.status(404).json({ error: 'Medicine entry not found.' });
      return;
    }

    res.status(200).json({ medicine });
  } catch (error) {
    console.error('Failed to retrieve medicine detail:', error);
    res.status(500).json({ error: 'Unable to retrieve medicine record.' });
  }
});

export { medicinesRouter };
