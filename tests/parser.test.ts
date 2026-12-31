import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  extractDatesFromOcrText,
  parseLabelFieldsFromOcrText,
  validateCalendarDateParts,
} from '../src/services/labelParser.ts';

describe('Medicine Name Detection', () => {
  it('1. extracts clearly printed medicine name with preserved dosage context and strength', () => {
    const raw = [
      'Paracetamol Tablets IP 500 mg',
      'Batch No: AB1234',
      'EXP 08/2027',
    ].join('\n');

    const parsed = parseLabelFieldsFromOcrText(raw);
    assert.equal(parsed.data.medicineName, 'Paracetamol Tablets IP');
    assert.equal(parsed.data.medicineStrength, '500 mg');
    assert.equal(parsed.medicineNameSource, 'ocr');
    assert.ok(parsed.fieldBasis.medicineName.length > 0);
  });

  it('2. skips packaging warnings and boilerplate across multiple text lines', () => {
    const raw = [
      'Rx',
      'SCHEDULE H PRESCRIPTION DRUG',
      'Keep out of reach of children',
      'Batch No: ZX9081',
      'Amoxicillin Capsules IP 250 mg',
      'Store in a cool, dry place',
      'MFG 01/2025 EXP 01/2027',
    ].join('\n');

    const parsed = parseLabelFieldsFromOcrText(raw);
    assert.equal(parsed.data.medicineName, 'Amoxicillin Capsules IP');
    assert.equal(parsed.data.medicineStrength, '250 mg');
    assert.equal(parsed.data.batchNumber, 'ZX9081');
  });

  it('3. parses Paracetamol Tablets IP with dotted Mfg. Date and Batch No. labels', () => {
    const raw = [
      'Paracetamol Tablets IP',
      'Paracetamol 500 mg',
      'Mfg. Date.: 03/2025',
      'Batch No.: PCM2408',
      'Expiry Date: 02/2028',
    ].join('\n');

    const parsed = parseLabelFieldsFromOcrText(raw);
    assert.equal(parsed.data.medicineName, 'Paracetamol Tablets IP');
    assert.equal(parsed.data.medicineStrength, '500 mg');
    assert.equal(parsed.data.manufacturingDate, '03/2025');
    assert.equal(parsed.data.batchNumber, 'PCM2408');
    assert.equal(parsed.data.expiryDate, '02/2028');
    assert.equal(parsed.medicineNameSource, 'ocr');
  });

  it('4. cleans trailing stray OCR artifact ("Paracetamol Tablets a") without inventing IP', () => {
    const raw = [
      'Paracetamol Tablets a',
      '500 mg',
      'EXP 08/2027',
    ].join('\n');

    const parsed = parseLabelFieldsFromOcrText(raw);
    assert.equal(parsed.data.medicineName, 'Paracetamol Tablets');
    assert.equal(parsed.data.medicineStrength, '500 mg');
    assert.equal(parsed.data.expiryDate, '08/2027');
  });

  it('5. recognizes IP, USP, BP suffixes only when actually present and preserves Vitamin C', () => {
    const usp = parseLabelFieldsFromOcrText('Ibuprofen Tablets U.S.P. 400 mg\nEXP 11/2027');
    assert.equal(usp.data.medicineName, 'Ibuprofen Tablets USP');

    const bp = parseLabelFieldsFromOcrText('Metformin Tablets B.P. 500 mg\nEXP 11/2027');
    assert.equal(bp.data.medicineName, 'Metformin Tablets BP');

    const vitC = parseLabelFieldsFromOcrText('Vitamin C Tablets 500 mg\nEXP 11/2027');
    assert.equal(vitC.data.medicineName, 'Vitamin C Tablets');
  });

  it('6. returns empty string (Not Detected) when no identifiable medicine name is present', () => {
    const raw = [
      'Keep out of reach of children',
      'Store below 25C',
      'Batch No: 99881',
      'EXP 08/2027',
    ].join('\n');

    const parsed = parseLabelFieldsFromOcrText(raw);
    assert.equal(parsed.data.medicineName, '');
    assert.equal(parsed.medicineNameSource, 'none');
  });
});

describe('Expiry Date Extraction', () => {
  it('1. extracts EXP 08/2027 and EXP 08/27 (MM/YYYY and MM/YY)', () => {
    const res = extractDatesFromOcrText('EXP 08/2027');
    assert.equal(res.expiryDate, '08/2027');
    assert.equal(res.expiryDateAmbiguous, false);

    const shortYearClear = extractDatesFromOcrText('EXP DATE: 08/27');
    assert.equal(shortYearClear.expiryDate, '08/2027');
    assert.equal(shortYearClear.expiryDateAmbiguous, false);
  });

  it('2. extracts EXP 15/08/2027 and EXPIRY DATE 15-08-2027', () => {
    const res1 = extractDatesFromOcrText('EXP 15/08/2027');
    assert.equal(res1.expiryDate, '15/08/2027');
    assert.equal(res1.expiryDateAmbiguous, false);

    const res2 = extractDatesFromOcrText('EXPIRY DATE: 15-08-2027');
    assert.equal(res2.expiryDate, '15-08-2027');
    assert.equal(res2.expiryDateAmbiguous, false);
  });

  it('3. distinguishes MFG 01/2025 and EXP 01/2027 on the same or separate lines', () => {
    const res = extractDatesFromOcrText('MFG 01/2025   EXP 01/2027');
    assert.equal(res.manufacturingDate, '01/2025');
    assert.equal(res.expiryDate, '01/2027');
  });

  it('4. rejects invalid calendar dates such as 31/02/2027 and 13/2027', () => {
    assert.equal(validateCalendarDateParts(2, 2027, 31), false);
    assert.equal(validateCalendarDateParts(13, 2027), false);

    const res1 = extractDatesFromOcrText('EXP 31/02/2027');
    assert.equal(res1.expiryDate, '');
    assert.ok(res1.expiryDateNote);

    const res2 = extractDatesFromOcrText('EXPIRY 13/2027');
    assert.equal(res2.expiryDate, '');
  });

  it('5. returns empty string when EXP/EXPIRY/EXP DATE label is missing', () => {
    const mfgOnly = extractDatesFromOcrText('MFG DATE: 04/2025\nBATCH: K102');
    assert.equal(mfgOnly.manufacturingDate, '04/2025');
    assert.equal(mfgOnly.expiryDate, '');

    const useByOnly = extractDatesFromOcrText('USE BY 08/2027\nPARACETAMOL 500MG');
    assert.equal(useByOnly.expiryDate, '');
    assert.equal(useByOnly.expiryDateAmbiguous, true);
  });

  it('6. flags ambiguous dates for manual verification', () => {
    // Unlabeled date without EXP prefix
    const unlabeled = extractDatesFromOcrText('PARACETAMOL 500MG\n09/2027');
    assert.equal(unlabeled.expiryDate, '');
    assert.equal(unlabeled.expiryDateAmbiguous, true);
    assert.match(unlabeled.expiryDateNote ?? '', /verify manually/i);

    // Ambiguous MM/YY where YY <= 12
    const shortYear = extractDatesFromOcrText('EXP 05/06');
    assert.equal(shortYear.expiryDateAmbiguous, true);
    assert.match(shortYear.expiryDateNote ?? '', /verify manually/i);

    // Ambiguous DD/MM/YYYY where both day and month <= 12
    const dmyAmbiguous = extractDatesFromOcrText('EXP DATE: 04/05/2027');
    assert.equal(dmyAmbiguous.expiryDate, '04/05/2027');
    assert.equal(dmyAmbiguous.expiryDateAmbiguous, true);
    assert.match(dmyAmbiguous.expiryDateNote ?? '', /verify printed order manually/i);
  });

  it('7. flags EXP earlier than MFG for manual verification', () => {
    const inverted = extractDatesFromOcrText('MFG: 08/2026\nEXP: 02/2025');
    assert.equal(inverted.manufacturingDate, '08/2026');
    assert.equal(inverted.expiryDate, '02/2025');
    assert.equal(inverted.expiryDateAmbiguous, true);
    assert.match(inverted.expiryDateNote ?? '', /precedes MFG/i);
  });
});

describe('Batch Isolation, Combination Strengths & Brand Detection', () => {
  it('1. never crosses newlines from empty BATCH NO label into EXP token', () => {
    const raw = [
      'PARACETAMOL TABLETS IP',
      '500 MG',
      'BATCH NO:',
      'EXP: 02/2028',
    ].join('\n');

    const parsed = parseLabelFieldsFromOcrText(raw);
    assert.equal(parsed.data.batchNumber, '');
    assert.equal(parsed.data.expiryDate, '02/2028');
  });

  it('2. parses combination strengths, mcg/w/v units, and Indian brand headers accurately', () => {
    const combo = parseLabelFieldsFromOcrText(
      'Augmentin 625 Duo Tablets\n500 mg + 125 mg\nB.No: AUG902A\nMFG 04/2025\nEXP 03/2027'
    );
    assert.equal(combo.data.medicineName, 'Augmentin 625 Duo Tablets');
    assert.equal(combo.data.medicineStrength, '500 mg + 125 mg');
    assert.equal(combo.data.batchNumber, 'AUG902A');
    assert.equal(combo.data.manufacturingDate, '04/2025');
    assert.equal(combo.data.expiryDate, '03/2027');

    const drops = parseLabelFieldsFromOcrText(
      'Moxifloxacin Eye Drops IP\n0.5% w/v\nLOT NO: ED2411\nEXP 09/2027'
    );
    assert.equal(drops.data.medicineName, 'Moxifloxacin Eye Drops IP');
    assert.equal(drops.data.medicineStrength, '0.5% w/v');
    assert.equal(drops.data.batchNumber, 'ED2411');
  });
});
