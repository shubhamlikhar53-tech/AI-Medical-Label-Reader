import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { createApiApp } from '../server.ts';
import {
  DEFAULT_PREPROCESSING_OPTIONS,
  preprocessRgbaWithOpenCv,
  type OpenCvClaheLike,
  type OpenCvLikeRuntime,
  type OpenCvMatLike,
} from '../src/services/opencvService.ts';
import { runMedicineLabelOcr, terminateOcrWorker } from '../src/services/ocrService.ts';
import { createTestLabelPngDataUrl, encodeGrayscalePng } from './helpers/pngGenerator.ts';

const require = createRequire(import.meta.url);

async function loadNodeOpenCv(): Promise<{ cv: OpenCvLikeRuntime }> {
  const cv = require('@techstark/opencv-js');
  if (cv && typeof cv.Mat === 'function' && typeof cv.cvtColor === 'function') {
    return { cv: cv as OpenCvLikeRuntime };
  }
  return await new Promise<{ cv: OpenCvLikeRuntime }>((resolve, reject) => {
    const timeout = setTimeout(() => {
      reject(new Error('OpenCV.js Node WASM initialization timed out.'));
    }, 8000);
    if (cv && typeof cv === 'object') {
      const prev = cv.onRuntimeInitialized;
      cv.onRuntimeInitialized = () => {
        if (typeof prev === 'function') {
          try {
            prev();
          } catch {
            // ignore
          }
        }
        clearTimeout(timeout);
        resolve({ cv: cv as OpenCvLikeRuntime });
      };
    } else {
      clearTimeout(timeout);
      reject(new Error('Unexpected @techstark/opencv-js module export.'));
    }
  });
}

describe('OpenCV.js WASM Runtime, Preprocessing & Mat Memory Cleanup', () => {
  it('1. serves same-origin /opencv/opencv.js asset cleanly from Express static route', async () => {
    const app = createApiApp();
    let baseUrl = '';
    const server = await new Promise<ReturnType<typeof app.listen>>((resolve) => {
      const s = app.listen(0, '127.0.0.1', () => {
        const addr = s.address();
        if (addr && typeof addr === 'object') {
          baseUrl = `http://127.0.0.1:${addr.port}`;
        }
        resolve(s);
      });
    });

    try {
      const res = await fetch(`${baseUrl}/opencv/opencv.js`);
      assert.equal(res.status, 200);
      const text = await res.text();
      assert.ok(text.length > 1_000_000, 'Expected full OpenCV.js bundle (>1 MB)');
      assert.match(text, /OpenCV|Module/);
    } finally {
      server.closeAllConnections();
      await new Promise<void>((resolve, reject) =>
        server.close((err) => (err ? reject(err) : resolve()))
      );
    }
  });

  it('2. initializes @techstark/opencv-js, runs grayscale/blur/CLAHE/threshold, and deletes every Mat & CLAHE instance', async () => {
    const { cv } = await loadNodeOpenCv();

    let createdMats = 0;
    let deletedMats = 0;
    let createdClahe = 0;
    let deletedClahe = 0;

    const wrapMat = (mat: OpenCvMatLike): OpenCvMatLike => {
      createdMats++;
      let freed = false;
      const proxy = {
        get data() {
          return mat.data;
        },
        delete() {
          if (!freed) {
            freed = true;
            deletedMats++;
          }
          mat.delete();
        },
        __raw: mat,
      };
      return proxy;
    };

    const unwrap = (m: OpenCvMatLike): OpenCvMatLike =>
      (m as OpenCvMatLike & { __raw?: OpenCvMatLike }).__raw ?? m;

    const trackedCv: OpenCvLikeRuntime = {
      CV_8UC4: cv.CV_8UC4,
      COLOR_RGBA2GRAY: cv.COLOR_RGBA2GRAY,
      COLOR_GRAY2RGBA: cv.COLOR_GRAY2RGBA,
      ADAPTIVE_THRESH_GAUSSIAN_C: cv.ADAPTIVE_THRESH_GAUSSIAN_C,
      THRESH_BINARY: cv.THRESH_BINARY,
      NORM_MINMAX: cv.NORM_MINMAX,
      Mat: function TrackedMat(rows?: number, cols?: number, type?: number) {
        const inst =
          rows !== undefined && cols !== undefined && type !== undefined
            ? new cv.Mat(rows, cols, type)
            : new cv.Mat();
        return wrapMat(inst);
      } as unknown as OpenCvLikeRuntime['Mat'],
      Size: cv.Size,
      CLAHE: cv.CLAHE
        ? (function TrackedClahe(clipLimit: number, tileGridSize: unknown): OpenCvClaheLike {
            createdClahe++;
            const inst = new cv.CLAHE!(clipLimit, tileGridSize);
            let freed = false;
            return {
              apply: (src, dst) => inst.apply(unwrap(src), unwrap(dst)),
              delete: () => {
                if (!freed) {
                  freed = true;
                  deletedClahe++;
                }
                inst.delete();
              },
            };
          } as unknown as OpenCvLikeRuntime['CLAHE'])
        : undefined,
      matFromArray: (r, c, t, arr) => wrapMat(cv.matFromArray(r, c, t, arr)),
      cvtColor: (s, d, code) => cv.cvtColor(unwrap(s), unwrap(d), code),
      GaussianBlur: (s, d, k, sx) => cv.GaussianBlur(unwrap(s), unwrap(d), k, sx),
      addWeighted: cv.addWeighted
        ? (s1, a, s2, b, g, d) =>
            cv.addWeighted!(unwrap(s1), a, unwrap(s2), b, g, unwrap(d))
        : undefined,
      adaptiveThreshold: (s, d, mv, am, tt, bs, c) =>
        cv.adaptiveThreshold(unwrap(s), unwrap(d), mv, am, tt, bs, c),
    };

    const w = 120;
    const h = 40;
    const rgba = new Uint8ClampedArray(w * h * 4);
    for (let i = 0; i < w * h; i++) {
      const val = i % 10 < 3 ? 35 : 225;
      rgba[i * 4] = val;
      rgba[i * 4 + 1] = val;
      rgba[i * 4 + 2] = val;
      rgba[i * 4 + 3] = 255;
    }

    const out = preprocessRgbaWithOpenCv(trackedCv, rgba, w, h, {
      ...DEFAULT_PREPROCESSING_OPTIONS,
      sharpen: true,
      applyThreshold: true,
    });

    assert.equal(out.length, w * h * 4);
    assert.ok(createdMats >= 4);
    assert.equal(deletedMats, createdMats, 'Every OpenCV Mat must be deleted');
    assert.equal(deletedClahe, createdClahe, 'Every OpenCV CLAHE instance must be deleted');
  });

  it('3. feeds real OpenCV-preprocessed medicine packaging pixels into Tesseract OCR and parses fields cleanly', async () => {
    const { cv } = await loadNodeOpenCv();

    const width = 1820;
    const height = 460;
    const dataUrl = createTestLabelPngDataUrl(
      [
        'PARACETAMOL TABLETS IP',
        'PARACETAMOL 500 MG',
        'MFG: 03/2025  BATCH NO: PCM2408',
        'EXP: 02/2028',
      ],
      {
        scale: 5,
        bgValue: 220,
        fgValue: 40,
        targetWidth: width,
        targetHeight: height,
        noiseAmplitude: 12,
      }
    );

    const rawPng = Buffer.from(dataUrl.split(',')[1], 'base64');
    const zlib = await import('node:zlib');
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

    const processedRgba = preprocessRgbaWithOpenCv(cv, rgba, width, height, {
      ...DEFAULT_PREPROCESSING_OPTIONS,
      applyThreshold: true,
    });

    const grayOut = new Uint8Array(width * height);
    for (let i = 0; i < width * height; i++) {
      grayOut[i] = processedRgba[i * 4];
    }
    const cvPngUrl = `data:image/png;base64,${encodeGrayscalePng(
      width,
      height,
      grayOut
    ).toString('base64')}`;

    try {
      const result = await runMedicineLabelOcr(cvPngUrl);
      assert.ok(result.data.rawOcrText.length > 0);
      assert.match(result.data.medicineName.toUpperCase(), /PARACETAMOL/);
      assert.match(result.data.medicineStrength.toLowerCase(), /500\s*mg/);
      assert.equal(result.data.manufacturingDate, '03/2025');
      assert.equal(result.data.expiryDate, '02/2028');
      assert.equal(result.data.batchNumber, 'PCM2408');
      assert.ok(result.fieldBasis.expiryDate.includes('Matched EXP'));
    } finally {
      await terminateOcrWorker();
    }
  });
});
