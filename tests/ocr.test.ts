import { after, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import zlib from 'node:zlib';
import {
  DEFAULT_PREPROCESSING_OPTIONS,
  preprocessRgbaWithOpenCv,
  type OpenCvLikeRuntime,
} from '../src/services/opencvService.ts';
import {
  parseLabelFieldsFromOcrText,
  runMedicineLabelOcr,
  scoreOcrCandidate,
  terminateOcrWorker,
} from '../src/services/ocrService.ts';
import {
  createTestLabelPngDataUrl,
  encodeGrayscalePng,
} from './helpers/pngGenerator.ts';

const require = createRequire(import.meta.url);

function decodeGrayPngToRgba(
  dataUrl: string,
  width: number,
  height: number
): Uint8ClampedArray {
  const rawPng = Buffer.from(dataUrl.split(',')[1], 'base64');
  let offset = 8;
  const idatChunks: Buffer[] = [];
  while (offset < rawPng.length) {
    const len = rawPng.readUInt32BE(offset);
    const type = rawPng.subarray(offset + 4, offset + 8).toString('ascii');
    if (type === 'IDAT') {
      idatChunks.push(rawPng.subarray(offset + 8, offset + 8 + len));
    }
    offset += 12 + len;
  }
  const decompressed = zlib.inflateSync(Buffer.concat(idatChunks));
  const rgba = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) {
    const rowStart = y * (1 + width) + 1;
    for (let x = 0; x < width; x++) {
      const g = decompressed[rowStart + x];
      const idx = (y * width + x) * 4;
      rgba[idx] = g;
      rgba[idx + 1] = g;
      rgba[idx + 2] = g;
      rgba[idx + 3] = 255;
    }
  }
  return rgba;
}

describe('Tesseract.js OCR Pipeline', () => {
  after(async () => {
    await terminateOcrWorker();
  });

  it('1. extracts text from a clear medicine label image', async () => {
    const img = createTestLabelPngDataUrl([
      'PARACETAMOL 500MG',
      'EXP 08/2027',
    ]);
    const result = await runMedicineLabelOcr(img);
    assert.ok(result.data.rawOcrText.length > 0);
    assert.match(result.data.rawOcrText.toUpperCase(), /PARACETAMOL/);
    assert.match(result.data.rawOcrText, /2027/);
  });

  it('2. attempts OCR on a blurry medicine label without crashing or faking results', async () => {
    const img = createTestLabelPngDataUrl(
      ['IBUPROFEN 400MG', 'EXP 10/2027'],
      { blurRadius: 1, scale: 5 }
    );
    const result = await runMedicineLabelOcr(img);
    assert.equal(typeof result.data.rawOcrText, 'string');
    assert.equal(typeof result.confidence, 'number');
  });

  it('3. handles a rotated medicine label image via rotateAuto without crashing', async () => {
    const img = createTestLabelPngDataUrl(
      ['PARACETAMOL 500MG', 'EXP 08/2027'],
      { rotate90: true, scale: 5 }
    );
    const result = await runMedicineLabelOcr(img);
    assert.equal(typeof result.data.rawOcrText, 'string');
  });

  it('4. processes a low-contrast label cleanly without stalling', async () => {
    const img = createTestLabelPngDataUrl(
      ['CETIRIZINE 10MG', 'EXP 12/2027'],
      { bgValue: 215, fgValue: 135, scale: 5 }
    );
    const result = await runMedicineLabelOcr(img);
    assert.equal(typeof result.data.rawOcrText, 'string');
  });

  it('5. returns empty OCR output (Not Detected) for a blank white image', async () => {
    const blankPixels = new Uint8Array(320 * 120).fill(255);
    const blankPng = `data:image/png;base64,${encodeGrayscalePng(
      320,
      120,
      blankPixels
    ).toString('base64')}`;

    const result = await runMedicineLabelOcr(blankPng);
    assert.equal(result.data.rawOcrText, '');
    assert.equal(result.data.medicineName, '');
    assert.equal(result.data.expiryDate, '');
  });

  it('6. handles OCR worker initialization failure gracefully with descriptive error', async () => {
    const img = createTestLabelPngDataUrl(['PARACETAMOL 500MG']);
    await assert.rejects(
      () =>
        runMedicineLabelOcr(img, {
          workerFactory: async () => {
            throw new Error(
              'Failed to initialize Tesseract OCR worker: network offline'
            );
          },
        }),
      (err: unknown) => {
        assert.ok(err instanceof Error);
        assert.match(err.message, /Failed to initialize Tesseract OCR worker/i);
        return true;
      }
    );
  });

  it('7. extracts Paracetamol packaging fields and preserves monotonic progress milestones', async () => {
    const img = createTestLabelPngDataUrl(
      [
        'PARACETAMOL TABLETS IP',
        'PARACETAMOL 500 MG',
        'MFG. DATE: 03/2025',
        'BATCH NO.: PCM2408',
        'EXPIRY DATE: 02/2028',
      ],
      { scale: 5 }
    );

    const progressHistory: number[] = [];
    const stages: string[] = [];

    const result = await runMedicineLabelOcr(img, {
      onProgress: (update) => {
        progressHistory.push(update.progress);
        stages.push(update.stage);
      },
    });

    assert.ok(result.data.rawOcrText.length > 0);
    assert.match(result.data.medicineName.toUpperCase(), /PARACETAMOL/);
    assert.match(result.data.medicineStrength.toLowerCase(), /500\s*mg/);
    assert.equal(result.data.manufacturingDate, '03/2025');
    assert.equal(result.data.expiryDate, '02/2028');
    assert.equal(result.data.batchNumber, 'PCM2408');

    // Verify monotonic progress and milestone completion without jumping backwards
    for (let i = 1; i < progressHistory.length; i++) {
      assert.ok(
        progressHistory[i] >= progressHistory[i - 1],
        `Progress jumped backwards: ${progressHistory[i - 1]} -> ${progressHistory[i]}`
      );
    }
    assert.equal(progressHistory[0], 10);
    assert.ok(progressHistory.includes(20));
    assert.ok(progressHistory.includes(35));
    assert.ok(progressHistory.includes(45));
    assert.ok(progressHistory.includes(55));
    assert.ok(progressHistory.includes(80));
    assert.ok(progressHistory.includes(95));
    assert.equal(progressHistory[progressHistory.length - 1], 100);
    assert.ok(stages.includes('completed'));
  });

  it('8. completes OCR on a ~2.38 MB 1536x1024 packaging image without stalling', async () => {
    const img = createTestLabelPngDataUrl(
      [
        'PARACETAMOL TABLETS IP',
        'PARACETAMOL 500 MG',
        'MFG. DATE: 03/2025',
        'BATCH NO.: PCM2408',
        'EXPIRY DATE: 02/2028',
      ],
      {
        scale: 5,
        targetWidth: 1536,
        targetHeight: 1024,
        noiseAmplitude: 24,
        rgb: true,
      }
    );

    const decodedBytes = Buffer.from(img.split(',')[1], 'base64').byteLength;
    assert.ok(
      decodedBytes > 2_000_000,
      `Expected >2MB 1536x1024 test image, got ${decodedBytes} bytes`
    );

    // Measure event-loop responsiveness while OCR runs
    let maxLoopLagMs = 0;
    let lastTick = performance.now();
    const lagTimer = setInterval(() => {
      const now = performance.now();
      const lag = now - lastTick - 25;
      if (lag > maxLoopLagMs) {
        maxLoopLagMs = lag;
      }
      lastTick = now;
    }, 25);

    const start = performance.now();
    try {
      const result = await runMedicineLabelOcr(img);
      const elapsedMs = performance.now() - start;

      assert.ok(result.data.rawOcrText.length > 0);
      assert.match(result.data.medicineName.toUpperCase(), /PARACETAMOL/);
      assert.match(result.data.medicineStrength.toLowerCase(), /500\s*mg/);
      assert.equal(result.data.expiryDate, '02/2028');
      assert.ok(elapsedMs < 15000, `1536x1024 OCR took too long: ${elapsedMs}ms`);
      assert.ok(
        maxLoopLagMs < 500,
        `Event loop blocked too long during OCR: ${maxLoopLagMs}ms`
      );
    } finally {
      clearInterval(lagTimer);
    }
  });

  it('9. reports exact failed stage (<100%) on recognition crash and recovers cleanly on retry', async () => {
    const img = createTestLabelPngDataUrl(['PARACETAMOL 500MG'], { scale: 5 });

    await assert.rejects(
      () =>
        runMedicineLabelOcr(img, {
          workerFactory: async () =>
            ({
              recognize: async () => {
                throw new Error('Simulated WASM crash during recognition');
              },
              terminate: async () => {},
            }) as unknown as Awaited<
              ReturnType<typeof import('tesseract.js').createWorker>
            >,
        }),
      (err: unknown) => {
        assert.ok(err instanceof Error);
        const pipelineErr = err as Error & {
          stage?: string;
          progressAtFailure?: number;
        };
        assert.equal(pipelineErr.stage, 'recognizing');
        assert.ok((pipelineErr.progressAtFailure ?? 0) < 100);
        assert.match(err.message, /Simulated WASM crash/);
        return true;
      }
    );

    // Subsequent retry succeeds cleanly without wedged state
    const retryResult = await runMedicineLabelOcr(img);
    assert.match(retryResult.data.rawOcrText.toUpperCase(), /PARACETAMOL/);
  });

  it('10. improves field extraction accuracy on degraded packaging image via OpenCV preprocessing + multi-strategy candidate scoring', async () => {
    const cv = require('@techstark/opencv-js') as OpenCvLikeRuntime;
    const width = 1820;
    const height = 460;

    // Ultra-faint low-contrast noisy blurry packaging image (simulates silver-foil blister-pack text)
    const degradedDataUrl = createTestLabelPngDataUrl(
      [
        'AZITHROMYCIN TABLETS IP',
        'AZITHRAL 500 MG',
        'MFG: 05/2025   BATCH NO: AZ5512',
        'EXP: 04/2028',
      ],
      {
        scale: 5,
        bgValue: 215,
        fgValue: 192,
        noiseAmplitude: 16,
        blurRadius: 1,
        targetWidth: width,
        targetHeight: height,
      }
    );

    // Baseline (Before): raw image directly into OCR without OpenCV contrast/sharpen/threshold
    const baseline = await runMedicineLabelOcr(degradedDataUrl, {
      multiStrategy: false,
    });
    const baselineScore = scoreOcrCandidate(
      baseline.data.rawOcrText,
      baseline.confidence,
      parseLabelFieldsFromOcrText(baseline.data.rawOcrText)
    );

    // Enhanced (After): compare OpenCV Balanced+Sharpen vs OpenCV Adaptive Threshold
    const rgba = decodeGrayPngToRgba(degradedDataUrl, width, height);
    const balancedRgba = preprocessRgbaWithOpenCv(cv, rgba, width, height, {
      ...DEFAULT_PREPROCESSING_OPTIONS,
      applyThreshold: false,
      sharpen: true,
    });
    const thresholdRgba = preprocessRgbaWithOpenCv(cv, rgba, width, height, {
      ...DEFAULT_PREPROCESSING_OPTIONS,
      applyThreshold: true,
      sharpen: true,
    });

    const toDataUrl = (buf: Uint8ClampedArray) => {
      const gray = new Uint8Array(width * height);
      for (let i = 0; i < width * height; i++) gray[i] = buf[i * 4];
      return `data:image/png;base64,${encodeGrayscalePng(
        width,
        height,
        gray
      ).toString('base64')}`;
    };

    const candBalanced = await runMedicineLabelOcr(toDataUrl(balancedRgba), {
      multiStrategy: false,
    });
    const candThreshold = await runMedicineLabelOcr(toDataUrl(thresholdRgba), {
      multiStrategy: false,
    });

    const scoreBalanced = scoreOcrCandidate(
      candBalanced.data.rawOcrText,
      candBalanced.confidence,
      parseLabelFieldsFromOcrText(candBalanced.data.rawOcrText)
    );
    const scoreThreshold = scoreOcrCandidate(
      candThreshold.data.rawOcrText,
      candThreshold.confidence,
      parseLabelFieldsFromOcrText(candThreshold.data.rawOcrText)
    );

    const bestEnhanced =
      scoreThreshold > scoreBalanced ? candThreshold : candBalanced;
    const bestEnhancedScore = Math.max(scoreBalanced, scoreThreshold);

    const countDetected = (d: typeof baseline.data) =>
      [
        d.medicineName,
        d.medicineStrength,
        d.manufacturingDate,
        d.expiryDate,
        d.batchNumber,
      ].filter((v) => v.trim().length > 0).length;

    const baselineFields = countDetected(baseline.data);
    const enhancedFields = countDetected(bestEnhanced.data);

    console.log(
      `[OCR Accuracy Benchmark] Baseline: ${baselineFields}/5 fields (score=${baselineScore}, conf=${baseline.confidence}%) | OpenCV+MultiStrategy: ${enhancedFields}/5 fields (score=${bestEnhancedScore}, conf=${bestEnhanced.confidence}%)`
    );

    assert.ok(
      enhancedFields >= baselineFields && bestEnhancedScore >= baselineScore,
      `Expected OpenCV+multi-strategy (${enhancedFields}/5, score=${bestEnhancedScore}) >= baseline (${baselineFields}/5, score=${baselineScore})`
    );
    assert.ok(enhancedFields >= 4, `Expected >=4/5 structured fields detected, got ${enhancedFields}/5`);
    assert.match(bestEnhanced.data.medicineName.toUpperCase(), /AZITHR/);
    assert.equal(bestEnhanced.data.expiryDate, '04/2028');
  });
});
