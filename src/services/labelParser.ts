import type { FieldExtractionBasis, MedicineScanData } from '../types/scan';

export interface DateExtractionResult {
  manufacturingDate: string;
  expiryDate: string;
  expiryDateAmbiguous: boolean;
  expiryDateNote: string | null;
  mfgBasis: string;
  expBasis: string;
}

export interface ParsedLabelResult {
  data: MedicineScanData;
  medicineNameSource: 'ocr' | 'none';
  expiryDateAmbiguous: boolean;
  expiryDateNote: string | null;
  fieldBasis: FieldExtractionBasis;
}

const MONTH_MAP: Record<string, number> = {
  JAN: 1,
  JANUARY: 1,
  FEB: 2,
  FEBRUARY: 2,
  MAR: 3,
  MARCH: 3,
  APR: 4,
  APRIL: 4,
  MAY: 5,
  JUN: 6,
  JUNE: 6,
  JUL: 7,
  JULY: 7,
  AUG: 8,
  AUGUST: 8,
  SEP: 9,
  SEPT: 9,
  SEPTEMBER: 9,
  OCT: 10,
  OCTOBER: 10,
  NOV: 11,
  NOVEMBER: 11,
  DEC: 12,
  DECEMBER: 12,
};

function isLeapYear(year: number): boolean {
  return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
}

function daysInMonth(month: number, year: number): number {
  switch (month) {
    case 2:
      return isLeapYear(year) ? 29 : 28;
    case 4:
    case 6:
    case 9:
    case 11:
      return 30;
    default:
      return 31;
  }
}

export function validateCalendarDateParts(
  month: number,
  year: number,
  day?: number
): boolean {
  if (!Number.isInteger(month) || month < 1 || month > 12) {
    return false;
  }
  if (!Number.isInteger(year) || year < 2000 || year > 2099) {
    return false;
  }
  if (day !== undefined) {
    if (!Number.isInteger(day) || day < 1 || day > daysInMonth(month, year)) {
      return false;
    }
  }
  return true;
}

interface ParsedDateCandidate {
  formatted: string;
  ambiguous: boolean;
  note: string | null;
}

function parseDateExpression(rawExpr: string): ParsedDateCandidate | null {
  const cleaned = rawExpr.trim().replace(/\s+/g, ' ');

  // 1. DD/MM/YYYY or DD-MM-YYYY or DD.MM.YYYY
  const dmyMatch = /^(\d{1,2})[./-](\d{1,2})[./-](\d{4})$/.exec(cleaned);
  if (dmyMatch) {
    const day = Number(dmyMatch[1]);
    const month = Number(dmyMatch[2]);
    const year = Number(dmyMatch[3]);
    if (!validateCalendarDateParts(month, year, day)) {
      return null;
    }
    const dd = String(day).padStart(2, '0');
    const mm = String(month).padStart(2, '0');
    const sep = cleaned.includes('-') ? '-' : '/';
    const isDayMonthAmbiguous = day <= 12 && month <= 12 && day !== month;
    return {
      formatted: `${dd}${sep}${mm}${sep}${year}`,
      ambiguous: isDayMonthAmbiguous,
      note: isDayMonthAmbiguous
        ? `Date "${cleaned}" has both day and month <= 12 (DD/MM vs MM/DD). Verify printed order manually.`
        : null,
    };
  }

  // 2. MM/YYYY or MM-YYYY or MM.YYYY
  const my4Match = /^(\d{1,2})[./-](\d{4})$/.exec(cleaned);
  if (my4Match) {
    const month = Number(my4Match[1]);
    const year = Number(my4Match[2]);
    if (!validateCalendarDateParts(month, year)) {
      return null;
    }
    const mm = String(month).padStart(2, '0');
    const sep = cleaned.includes('-') ? '-' : '/';
    return {
      formatted: `${mm}${sep}${year}`,
      ambiguous: false,
      note: null,
    };
  }

  // 3. MM/YY or MM-YY (must be unambiguous: reject invalid months; flag if YY <= 12)
  const my2Match = /^(\d{1,2})[./-](\d{2})$/.exec(cleaned);
  if (my2Match) {
    const month = Number(my2Match[1]);
    const twoDigitYear = Number(my2Match[2]);
    const fullYear = 2000 + twoDigitYear;
    if (!validateCalendarDateParts(month, fullYear)) {
      return null;
    }
    const mm = String(month).padStart(2, '0');
    const isAmbiguous = twoDigitYear <= 12;
    return {
      formatted: `${mm}/${fullYear}`,
      ambiguous: isAmbiguous,
      note: isAmbiguous
        ? `Short date "${cleaned}" could be interpreted as day/month or month/year. Please verify manually.`
        : null,
    };
  }

  // 4. MMM YYYY or MMM-YYYY (e.g. AUG 2027)
  const textMonthMatch = /^([A-Za-z]{3,9})[\s./-]+(\d{2,4})$/.exec(cleaned);
  if (textMonthMatch) {
    const monthNum = MONTH_MAP[textMonthMatch[1].toUpperCase()];
    if (!monthNum) return null;
    const rawYear = Number(textMonthMatch[2]);
    const year = textMonthMatch[2].length === 2 ? 2000 + rawYear : rawYear;
    if (!validateCalendarDateParts(monthNum, year)) {
      return null;
    }
    const mm = String(monthNum).padStart(2, '0');
    return {
      formatted: `${mm}/${year}`,
      ambiguous: false,
      note: null,
    };
  }

  return null;
}

const DATE_TOKEN_BODY =
  '(?:\\d{1,2}[./-]\\d{1,2}[./-]\\d{4}|\\d{1,2}[./-]\\d{2,4}|[A-Za-z]{3,9}[\\s./-]+\\d{2,4})';

// Strictly extract expiry dates only when associated with EXP, EXPIRY, or EXP DATE labels
const EXP_LABELED_REGEX = new RegExp(
  `\\b(?:EXPIRY\\s*DATE|EXP\\.?\\s*DATE|EXPIRY|EXP\\.?)\\b[ \\t:.\\-]*(?:\\r?\\n[ \\t]*)?(${DATE_TOKEN_BODY})`,
  'gi'
);

const MFG_LABELED_REGEX = new RegExp(
  `\\b(?:MFG\\.?\\s*DATE|MFD\\.?\\s*DATE|MANUFACTURED\\s*(?:ON|DATE)?|MANUF\\.?|MFG\\.?|MFD\\.?|DOM)\\b[ \\t:.\\-]*(?:\\r?\\n[ \\t]*)?(${DATE_TOKEN_BODY})`,
  'gi'
);

const UNLABELED_DATE_REGEX = new RegExp(
  `\\b(${DATE_TOKEN_BODY})\\b`,
  'gi'
);

/**
 * Extracts manufacturing and expiry dates from OCR text while strictly
 * distinguishing MFG vs EXP labels and validating calendar dates.
 */
export function extractDatesFromOcrText(rawText: string): DateExtractionResult {
  if (!rawText || !rawText.trim()) {
    return {
      manufacturingDate: '',
      expiryDate: '',
      expiryDateAmbiguous: false,
      expiryDateNote: null,
      mfgBasis: 'No OCR text available',
      expBasis: 'No OCR text available',
    };
  }

  let manufacturingDate = '';
  let expiryDate = '';
  let expiryDateAmbiguous = false;
  let expiryDateNote: string | null = null;
  let sawInvalidLabeledExpiry = false;
  let mfgBasis = 'No MFG/MFD label detected';
  let expBasis = 'No EXP/EXPIRY/EXP DATE label detected';
  const mfgSpans: Array<{ start: number; end: number }> = [];

  // 1. Match labeled manufacturing dates first and record their spans
  MFG_LABELED_REGEX.lastIndex = 0;
  let mfgMatch: RegExpExecArray | null;
  while ((mfgMatch = MFG_LABELED_REGEX.exec(rawText)) !== null) {
    mfgSpans.push({
      start: mfgMatch.index,
      end: mfgMatch.index + mfgMatch[0].length,
    });
    const parsed = parseDateExpression(mfgMatch[1]);
    if (parsed && !manufacturingDate) {
      manufacturingDate = parsed.formatted;
      mfgBasis = parsed.ambiguous
        ? 'Matched MFG/MFD label (ambiguous format — verify manually)'
        : 'Matched MFG/MFD label + valid calendar date';
    }
  }

  // 2. Match strictly EXP / EXPIRY / EXP DATE labeled expiry dates
  EXP_LABELED_REGEX.lastIndex = 0;
  let expMatch: RegExpExecArray | null;
  while ((expMatch = EXP_LABELED_REGEX.exec(rawText)) !== null) {
    const tokenStart = expMatch.index;
    const overlapsMfg = mfgSpans.some(
      (span) => tokenStart >= span.start && tokenStart < span.end
    );
    if (overlapsMfg) continue;

    const parsed = parseDateExpression(expMatch[1]);
    if (parsed) {
      if (!expiryDate) {
        expiryDate = parsed.formatted;
        expiryDateAmbiguous = parsed.ambiguous;
        expiryDateNote = parsed.note;
        expBasis = parsed.ambiguous
          ? 'Matched EXP label (ambiguous date format — verify manually)'
          : 'Matched EXP/EXPIRY label + valid calendar date';
      }
    } else {
      sawInvalidLabeledExpiry = true;
    }
  }

  if (sawInvalidLabeledExpiry && !expiryDate) {
    expiryDateNote =
      'An EXP/EXPIRY label was detected, but the printed date could not be validated as a real calendar date.';
    expBasis = 'EXP label found, but calendar date failed validation';
  }

  // 3. If no labeled expiry date was found, inspect unlabeled dates only to flag
  // ambiguity for manual review—never blindly promote unlabeled numbers or MFG dates.
  if (!expiryDate) {
    const unlabeledCandidates: string[] = [];
    UNLABELED_DATE_REGEX.lastIndex = 0;
    let genericMatch: RegExpExecArray | null;
    while ((genericMatch = UNLABELED_DATE_REGEX.exec(rawText)) !== null) {
      const idx = genericMatch.index;
      const inMfgSpan = mfgSpans.some(
        (span) => idx >= span.start && idx < span.end
      );
      if (inMfgSpan) continue;

      const parsed = parseDateExpression(genericMatch[1]);
      if (parsed && parsed.formatted !== manufacturingDate) {
        if (!unlabeledCandidates.includes(parsed.formatted)) {
          unlabeledCandidates.push(parsed.formatted);
        }
      }
    }

    if (unlabeledCandidates.length > 0 && !expiryDateNote) {
      expiryDateAmbiguous = true;
      expiryDateNote = `Unlabeled date candidate (${unlabeledCandidates.join(', ')}) found without an EXP/EXPIRY/EXP DATE prefix. Kept as Not Detected — verify manually.`;
      expBasis = 'Unlabeled date detected without EXP prefix (not auto-filled)';
    }
  }

  // 4. Chronological sanity check: EXP should not precede MFG
  if (manufacturingDate && expiryDate) {
    const mfgParsed = parseDatePartsForOrder(manufacturingDate);
    const expParsed = parseDatePartsForOrder(expiryDate);
    if (mfgParsed && expParsed && expParsed < mfgParsed) {
      expiryDateAmbiguous = true;
      const orderNote =
        'Detected EXP date precedes MFG date — verify printed dates manually.';
      expiryDateNote = expiryDateNote
        ? `${expiryDateNote} ${orderNote}`
        : orderNote;
    }
  }

  return {
    manufacturingDate,
    expiryDate,
    expiryDateAmbiguous,
    expiryDateNote,
    mfgBasis,
    expBasis,
  };
}

function parseDatePartsForOrder(formatted: string): number | null {
  const dmy = /^(\d{2})[./-](\d{2})[./-](\d{4})$/.exec(formatted);
  if (dmy) {
    return Number(dmy[3]) * 10000 + Number(dmy[2]) * 100 + Number(dmy[1]);
  }
  const my = /^(\d{2})[./-](\d{4})$/.exec(formatted);
  if (my) {
    return Number(my[2]) * 10000 + Number(my[1]) * 100 + 1;
  }
  return null;
}

const SINGLE_STRENGTH_PART =
  '\\d+(?:\\.\\d+)?\\s*(?:mg|mcg|µg|ug|g|ml|iu|%(?:\\s*(?:w\\/v|w\\/w))?)(?:\\s*\\/\\s*\\d*(?:\\.\\d+)?\\s*(?:ml|g|mg|tablet|cap))?';

const STRENGTH_REGEX = new RegExp(
  `\\b(${SINGLE_STRENGTH_PART}(?:\\s*\\+\\s*${SINGLE_STRENGTH_PART})*)(?=$|[\\s,.;:/\\)\\-+])`,
  'i'
);

const BATCH_INLINE_REGEX =
  /\b(?:BATCH\s*(?:NO\.?|NUMBER|#)?|B\.?\s*NO\.?|LOT\s*(?:NO\.?|NUMBER)?)[ \t]*[:.\-#]*[ \t]*([A-Z0-9][A-Z0-9\-\/]{2,20})\b/gi;

const BATCH_NEXTLINE_REGEX =
  /\b(?:BATCH\s*(?:NO\.?|NUMBER|#)?|B\.?\s*NO\.?|LOT\s*(?:NO\.?|NUMBER)?)[ \t]*[:.\-#]*\r?\n[ \t]*([A-Z0-9][A-Z0-9\-\/]{2,20})\b/gi;

const RESERVED_NON_BATCH_WORDS = new Set([
  'EXP',
  'EXPIRY',
  'MFG',
  'MFD',
  'DATE',
  'MRP',
  'RS',
  'INR',
  'NO',
  'NUMBER',
  'LOT',
  'BATCH',
  'NA',
  'NIL',
]);

function normalizeStrengthString(raw: string): string {
  return raw
    .replace(/\s+/g, ' ')
    .replace(/(\d)(mg|mcg|µg|ug|ml|iu|g)\b/gi, '$1 $2')
    .replace(/\b(mg|mcg|g|ml)\b/gi, (u) => u.toLowerCase())
    .replace(/\biu\b/gi, 'IU')
    .replace(/\bw\/([vw])\b/gi, (_, p: string) => `w/${p.toLowerCase()}`)
    .replace(/\s*\+\s*/g, ' + ')
    .replace(/\s*\/\s*(?=\d)/g, ' / ')
    .trim();
}

function extractBatchNumber(normalizedText: string): string {
  BATCH_INLINE_REGEX.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = BATCH_INLINE_REGEX.exec(normalizedText)) !== null) {
    const candidate = match[1].trim().toUpperCase();
    if (!RESERVED_NON_BATCH_WORDS.has(candidate) && (/\d/.test(candidate) || candidate.length >= 4)) {
      return candidate;
    }
  }

  BATCH_NEXTLINE_REGEX.lastIndex = 0;
  while ((match = BATCH_NEXTLINE_REGEX.exec(normalizedText)) !== null) {
    const candidate = match[1].trim().toUpperCase();
    if (!RESERVED_NON_BATCH_WORDS.has(candidate) && /\d/.test(candidate)) {
      return candidate;
    }
  }

  return '';
}

const NON_NAME_LINE_PATTERNS: RegExp[] = [
  /^\s*rx\s*$/i,
  /\b(?:batch|b\.?\s*no|lot\s*no|mfg|mfd|exp|expiry|use\s*before|best\s*before|mrp|rs\.?|inr|price|incl\.?\s*of|net\s*(?:wt|qty|content))\b/i,
  /\b(?:keep\s+(?:out\s+of\s+reach|away|in|refrigerated)|store\s+(?:in|at|below|under|away)|protect\s+from|cool\s*,?\s*dry|temperature|do\s+not\s+(?:exceed|use|freeze|store|take)|warning|caution|schedule\s+[ghx]|prescription\s+drug|not\s+to\s+be\s+sold|physician|pharmacist|for\s+external\s+use|shake\s+well|read\s+(?:the\s+)?(?:label|leaflet))\b/i,
  /\b(?:manufactured\s+by|marketed\s+by|distributed\s+by|imported\s+by|regd\.?\s*trademark|mfg\.?\s*lic|lic\.?\s*no|pvt\.?\s*ltd|limited|laboratories|pharmaceuticals)\b/i,
  /\b(?:each\s+(?:film[- ]coated|uncoated|tablet|capsule|5\s*ml|ml)\s+contains|composition|excipients|colour|color|dosage\s*:|directions\s*:)\b/i,
  /\b(?:www\.|http|@|tel\b|phone\b|toll\s*free|customer\s*care|email)\b/i,
  /^[\d\s./\-:,#*+]+$/,
];

const DOSAGE_FORM_WORDS =
  /\b(?:tablets?|capsules?|syrup|suspension|injection|cream|ointment|gel|drops|solution|spray|powder|sachet|lotion|inhaler|respules|rotacaps|lozenges|ip|bp|usp)\b/i;

const BRAND_MODIFIER_WORDS =
  /\b(?:duo|plus|extra|advance|forte|cv|sr|xr|er|cr|mr|md|dt|ds|kid|junior|cold|relief|lc|gp)\b/i;

const COMMON_INGREDIENT_SUFFIXES =
  /\b[A-Za-z]{4,}(?:mol|cillin|mycin|floxacin|prazole|statin|sartan|pril|olol|dipine|pine|zole|mine|fen|zine|dine|lone|sone|vir|mab)\b/i;

const PHARMACOPEIA_WORD_BOUNDARY =
  /\b(I\.?\s*P\.?|U\.?\s*S\.?\s*P\.?|B\.?\s*P\.?)\b/gi;

/**
 * Cleans unrelated OCR symbols/artifacts from a medicine-name candidate line while
 * preserving dosage-form context (e.g. "Paracetamol Tablets IP") and genuine
 * pharmacopeia suffixes (IP, USP, BP) when actually present.
 * Never fabricates missing characters or replaces stray noise words with "IP".
 */
export function cleanCandidateMedicineLine(line: string): string {
  // 1. Remove unrelated OCR symbols and strength tokens (strength has its own field)
  let cleaned = line
    .replace(/[|~=©®™°•*§<>[\]{}\\_]/g, ' ')
    .replace(STRENGTH_REGEX, '')
    .replace(/\s{2,}/g, ' ')
    .replace(/^[\s\-:.,;!?/]+|[\s\-:.,;!?/]+$/g, '')
    .trim();

  // 2. Normalize genuinely present pharmacopeia suffixes (I.P. -> IP, U.S.P. -> USP, B.P. -> BP)
  cleaned = cleaned.replace(PHARMACOPEIA_WORD_BOUNDARY, (match) => {
    const letters = match.replace(/[^A-Za-z]/g, '').toUpperCase();
    return letters;
  });

  // 3. Remove stray isolated single-character OCR artifacts at start or end
  //    (e.g. "Paracetamol Tablets a" -> "Paracetamol Tablets"),
  //    preserving valid single-letter vitamin/compound suffixes like "Vitamin C".
  const tokens = cleaned.split(/\s+/).filter(Boolean);
  while (tokens.length > 1) {
    const first = tokens[0];
    if (/^[^A-Za-z0-9]$/.test(first) || (/^[a-z0-9]$/.test(first) && !/^\d+$/.test(tokens[1] ?? ''))) {
      tokens.shift();
    } else {
      break;
    }
  }

  while (tokens.length > 1) {
    const last = tokens[tokens.length - 1];
    const prev = tokens[tokens.length - 2];
    const isPharmacopeia = /^(?:IP|USP|BP)$/i.test(last);
    if (isPharmacopeia) {
      break;
    }
    const isVitaminLetter =
      /^vitamins?$/i.test(prev) && /^[A-EK]$/i.test(last);
    const isStraySingleLowerOrDigit =
      /^[a-z0-9]$/.test(last) || /^[^A-Za-z0-9]+$/.test(last);
    const isStraySingleUpperAfterForm =
      /^[A-Z]$/.test(last) && DOSAGE_FORM_WORDS.test(prev);

    if (!isVitaminLetter && (isStraySingleLowerOrDigit || isStraySingleUpperAfterForm)) {
      tokens.pop();
    } else {
      break;
    }
  }

  return tokens.join(' ').trim();
}

function scoreMedicineNameLine(line: string, lineIndex: number): number {
  const trimmed = line.trim();
  if (trimmed.length < 3 || trimmed.length > 75) {
    return -100;
  }

  for (const pattern of NON_NAME_LINE_PATTERNS) {
    if (pattern.test(trimmed)) {
      return -100;
    }
  }

  const letters = (trimmed.match(/[A-Za-z]/g) ?? []).length;
  if (letters < 3 || letters / trimmed.length < 0.45) {
    return -100;
  }

  const words = trimmed.split(/\s+/).filter(Boolean);
  if (words.length > 6) {
    return -50;
  }

  let score = 10;

  if (COMMON_INGREDIENT_SUFFIXES.test(trimmed)) {
    score += 35;
  }
  if (DOSAGE_FORM_WORDS.test(trimmed)) {
    score += 20;
  }
  if (BRAND_MODIFIER_WORDS.test(trimmed)) {
    score += 12;
  }
  if (STRENGTH_REGEX.test(trimmed)) {
    score += 18;
  }
  if (lineIndex <= 2) {
    score += 8;
  }

  // Prefer concise 1-4 word title/uppercase product headers
  if (words.length >= 1 && words.length <= 4) {
    score += 12;
  }

  // Penalize sentences with punctuation typical of instructions
  if (/[;,!?]/.test(trimmed)) {
    score -= 25;
  }

  return score;
}

/**
 * Deterministic rule-based parser for medicine packaging OCR text.
 * Never invents values; returns empty string when a field cannot be reliably read.
 */
export function parseLabelFieldsFromOcrText(
  rawText: string
): ParsedLabelResult {
  const normalizedText = rawText.replace(/\r\n/g, '\n').trim();
  if (!normalizedText) {
    return {
      data: {
        medicineName: '',
        medicineStrength: '',
        manufacturingDate: '',
        expiryDate: '',
        batchNumber: '',
        rawOcrText: '',
      },
      medicineNameSource: 'none',
      expiryDateAmbiguous: false,
      expiryDateNote: null,
      fieldBasis: {
        medicineName: 'No OCR text extracted',
        medicineStrength: 'No OCR text extracted',
        manufacturingDate: 'No OCR text extracted',
        expiryDate: 'No OCR text extracted',
        batchNumber: 'No OCR text extracted',
      },
    };
  }

  const dates = extractDatesFromOcrText(normalizedText);

  const strengthMatch = STRENGTH_REGEX.exec(normalizedText);
  const medicineStrength = strengthMatch
    ? normalizeStrengthString(strengthMatch[1])
    : '';

  const batchNumber = extractBatchNumber(normalizedText);

  const lines = normalizedText
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l.length > 0);

  let bestLine = '';
  let bestRawLine = '';
  let bestScore = 0;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const score = scoreMedicineNameLine(line, i);
    if (score > bestScore) {
      const candidate = cleanCandidateMedicineLine(line);
      if (candidate.length >= 3 && /[A-Za-z]{3,}/.test(candidate)) {
        bestScore = score;
        bestLine = candidate;
        bestRawLine = line;
      }
    }
  }

  // Require positive confidence threshold (>= 20) to avoid guessing random noise
  const medicineName = bestScore >= 20 ? bestLine : '';

  let medicineNameBasis = 'No medicine header matched extraction rules';
  if (medicineName) {
    const hadNoiseStripped =
      bestRawLine.replace(/\s+/g, ' ').trim().toLowerCase() !==
      medicineName.toLowerCase();
    medicineNameBasis = hadNoiseStripped
      ? 'Matched medicine line; stray OCR characters/strength cleaned'
      : 'Matched medicine line directly from OCR output';
  }

  return {
    data: {
      medicineName,
      medicineStrength,
      manufacturingDate: dates.manufacturingDate,
      expiryDate: dates.expiryDate,
      batchNumber,
      rawOcrText: normalizedText,
    },
    medicineNameSource: medicineName ? 'ocr' : 'none',
    expiryDateAmbiguous: dates.expiryDateAmbiguous,
    expiryDateNote: dates.expiryDateNote,
    fieldBasis: {
      medicineName: medicineNameBasis,
      medicineStrength: medicineStrength
        ? 'Matched dosage unit pattern (mg/mcg/g/ml/IU/%)'
        : 'No dosage strength unit matched',
      manufacturingDate: dates.mfgBasis,
      expiryDate: dates.expBasis,
      batchNumber: batchNumber
        ? 'Matched Batch/Lot label prefix'
        : 'No Batch/Lot label matched',
    },
  };
}

