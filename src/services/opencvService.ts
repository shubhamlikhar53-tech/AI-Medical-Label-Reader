import type {
  WorkerPreprocessRequest,
  WorkerPreprocessResponse,
} from '../workers/preprocessWorker';

export interface PreprocessingOptions {
  resize: boolean;
  grayscale: boolean;
  contrastImprovement: boolean;
  noiseReduction: boolean;
  sharpen: boolean;
  applyThreshold: boolean;
  autoOrient: boolean;
  rotateDegrees?: 0 | 90 | 180 | 270;
  useOpenCv?: boolean;
}

export interface PreprocessingResult {
  processedImage: Blob | string;
  engine: 'opencv' | 'worker-canvas' | 'original';
  width: number | null;
  height: number | null;
  orientationApplied: number;
  warning: string | null;
  note: string;
}

export const DEFAULT_PREPROCESSING_OPTIONS: PreprocessingOptions = {
  resize: true,
  grayscale: true,
  contrastImprovement: true,
  noiseReduction: true,
  sharpen: false,
  applyThreshold: false,
  autoOrient: true,
  rotateDegrees: 0,
  useOpenCv: true,
};

const OPENCV_LOCAL_PATH = '/opencv/opencv.js';
const OPENCV_INIT_TIMEOUT_MS = 10000;
const OPENCV_JOB_TIMEOUT_MS = 5000;
const PIXEL_WORKER_TIMEOUT_MS = 8000;
const MAX_OCR_DIMENSION = 1400;
const MIN_TARGET_DIMENSION = 1200;

let openCvDisabledForSession = false;
let openCvWorkerInstance: Worker | null = null;
let openCvWorkerBlobUrl: string | null = null;
let openCvJobCounter = 0;
let openCvInitializedInWorker = false;
let pixelWorkerInstance: Worker | null = null;
let pixelJobCounter = 0;

/**
 * Resets cached OpenCV session flag (primarily useful for testing or explicit retry).
 */
export function resetOpenCvSessionState(): void {
  openCvDisabledForSession = false;
}

export function terminateOpenCvWorker(): void {
  if (openCvWorkerInstance) {
    openCvWorkerInstance.terminate();
    openCvWorkerInstance = null;
  }
  if (openCvWorkerBlobUrl) {
    URL.revokeObjectURL(openCvWorkerBlobUrl);
    openCvWorkerBlobUrl = null;
  }
  openCvInitializedInWorker = false;
}

export function terminatePreprocessingWorker(): void {
  terminateOpenCvWorker();
  if (pixelWorkerInstance) {
    pixelWorkerInstance.terminate();
    pixelWorkerInstance = null;
  }
}

function yieldToMainThread(): Promise<void> {
  return new Promise((resolve) => {
    if (typeof requestAnimationFrame === 'function') {
      requestAnimationFrame(() => resolve());
    } else {
      setTimeout(resolve, 0);
    }
  });
}

/**
 * Reads JPEG EXIF Orientation tag (1-8) from leading bytes if present.
 */
export function parseJpegExifOrientation(dataUrl: string): number {
  try {
    if (
      !dataUrl.startsWith('data:image/jpeg') &&
      !dataUrl.startsWith('data:image/jpg')
    ) {
      return 1;
    }
    const commaIdx = dataUrl.indexOf(',');
    if (commaIdx === -1) return 1;

    const base64 = dataUrl.slice(commaIdx + 1, commaIdx + 16384);
    const binary = atob(base64);
    const len = binary.length;
    if (
      len < 12 ||
      binary.charCodeAt(0) !== 0xff ||
      binary.charCodeAt(1) !== 0xd8
    ) {
      return 1;
    }

    let offset = 2;
    while (offset + 4 < len) {
      const marker =
        (binary.charCodeAt(offset) << 8) | binary.charCodeAt(offset + 1);
      offset += 2;

      if (marker === 0xffe1) {
        if (offset + 8 >= len) return 1;
        const exifHeader = binary.slice(offset + 2, offset + 8);
        if (exifHeader !== 'Exif\0\0') return 1;

        const tiffStart = offset + 8;
        const endianStr = binary.slice(tiffStart, tiffStart + 2);
        const little = endianStr === 'II';

        const readU16 = (pos: number) =>
          little
            ? binary.charCodeAt(pos) | (binary.charCodeAt(pos + 1) << 8)
            : (binary.charCodeAt(pos) << 8) | binary.charCodeAt(pos + 1);

        const readU32 = (pos: number) =>
          little
            ? (binary.charCodeAt(pos) |
                (binary.charCodeAt(pos + 1) << 8) |
                (binary.charCodeAt(pos + 2) << 16) |
                (binary.charCodeAt(pos + 3) << 24)) >>>
              0
            : ((binary.charCodeAt(pos) << 24) |
                (binary.charCodeAt(pos + 1) << 16) |
                (binary.charCodeAt(pos + 2) << 8) |
                binary.charCodeAt(pos + 3)) >>>
              0;

        const firstIfdOffset = readU32(tiffStart + 4);
        const ifdPos = tiffStart + firstIfdOffset;
        if (ifdPos + 2 >= len) return 1;

        const entries = readU16(ifdPos);
        for (let i = 0; i < entries; i++) {
          const entryPos = ifdPos + 2 + i * 12;
          if (entryPos + 12 > len) break;
          const tag = readU16(entryPos);
          if (tag === 0x0112) {
            const orientation = readU16(entryPos + 8);
            return orientation >= 1 && orientation <= 8 ? orientation : 1;
          }
        }
        return 1;
      }

      if ((marker & 0xff00) !== 0xff00) break;
      const segmentLength =
        (binary.charCodeAt(offset) << 8) | binary.charCodeAt(offset + 1);
      if (segmentLength < 2) break;
      offset += segmentLength;
    }
  } catch {
    return 1;
  }

  return 1;
}

export function computeTargetDimensions(
  width: number,
  height: number,
  resize: boolean
): { width: number; height: number } {
  if (!resize || width <= 0 || height <= 0) {
    return { width, height };
  }

  const maxSide = Math.max(width, height);
  if (maxSide < 900) {
    const scale = Math.min(2.0, MIN_TARGET_DIMENSION / maxSide);
    return {
      width: Math.round(width * scale),
      height: Math.round(height * scale),
    };
  }
  if (maxSide > MAX_OCR_DIMENSION) {
    const scale = MAX_OCR_DIMENSION / maxSide;
    return {
      width: Math.round(width * scale),
      height: Math.round(height * scale),
    };
  }

  return { width, height };
}

async function dataUrlToBlob(dataUrl: string): Promise<Blob> {
  const response = await fetch(dataUrl);
  return await response.blob();
}

function loadImageElement(dataUrl: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () =>
      reject(new Error('Failed to decode image for preprocessing.'));
    img.src = dataUrl;
  });
}

function applyOrientationTransform(
  ctx: CanvasRenderingContext2D,
  canvasWidth: number,
  canvasHeight: number,
  orientation: number
): void {
  switch (orientation) {
    case 2:
      ctx.translate(canvasWidth, 0);
      ctx.scale(-1, 1);
      break;
    case 3:
      ctx.translate(canvasWidth, canvasHeight);
      ctx.rotate(Math.PI);
      break;
    case 4:
      ctx.translate(0, canvasHeight);
      ctx.scale(1, -1);
      break;
    case 5:
      ctx.rotate(0.5 * Math.PI);
      ctx.scale(1, -1);
      break;
    case 6:
      ctx.rotate(0.5 * Math.PI);
      ctx.translate(0, -canvasWidth);
      break;
    case 7:
      ctx.rotate(0.5 * Math.PI);
      ctx.translate(canvasHeight, -canvasWidth);
      ctx.scale(-1, 1);
      break;
    case 8:
      ctx.rotate(-0.5 * Math.PI);
      ctx.translate(-canvasHeight, 0);
      break;
    case 1:
    default:
      break;
  }
}

function canvasToPngBlob(canvas: HTMLCanvasElement): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob(
      (blob) => {
        if (blob) {
          resolve(blob);
        } else {
          reject(new Error('Failed to encode preprocessed canvas to PNG blob.'));
        }
      },
      'image/png'
    );
  });
}

export interface OpenCvLikeRuntime {
  CV_8UC4: number;
  COLOR_RGBA2GRAY: number;
  COLOR_GRAY2RGBA: number;
  ADAPTIVE_THRESH_GAUSSIAN_C: number;
  THRESH_BINARY: number;
  NORM_MINMAX?: number;
  Mat: new (rows?: number, cols?: number, type?: number) => OpenCvMatLike;
  Size: new (width: number, height: number) => unknown;
  CLAHE?: new (clipLimit: number, tileGridSize: unknown) => OpenCvClaheLike;
  createCLAHE?: (clipLimit: number, tileGridSize: unknown) => OpenCvClaheLike;
  matFromArray: (
    rows: number,
    cols: number,
    type: number,
    array: Uint8ClampedArray | Uint8Array
  ) => OpenCvMatLike;
  cvtColor: (src: OpenCvMatLike, dst: OpenCvMatLike, code: number) => void;
  GaussianBlur: (
    src: OpenCvMatLike,
    dst: OpenCvMatLike,
    ksize: unknown,
    sigmaX: number
  ) => void;
  normalize?: (
    src: OpenCvMatLike,
    dst: OpenCvMatLike,
    alpha: number,
    beta: number,
    normType: number
  ) => void;
  addWeighted?: (
    src1: OpenCvMatLike,
    alpha: number,
    src2: OpenCvMatLike,
    beta: number,
    gamma: number,
    dst: OpenCvMatLike
  ) => void;
  adaptiveThreshold: (
    src: OpenCvMatLike,
    dst: OpenCvMatLike,
    maxValue: number,
    adaptiveMethod: number,
    thresholdType: number,
    blockSize: number,
    c: number
  ) => void;
}

export interface OpenCvMatLike {
  data: Uint8Array;
  delete: () => void;
}

export interface OpenCvClaheLike {
  apply: (src: OpenCvMatLike, dst: OpenCvMatLike) => void;
  delete: () => void;
}

/**
 * Executes deterministic OpenCV.js preprocessing on an RGBA buffer using an
 * initialized OpenCV runtime instance and cleans up all native WASM Mat objects.
 */
export function preprocessRgbaWithOpenCv(
  cv: OpenCvLikeRuntime,
  rgbaPixels: Uint8ClampedArray,
  width: number,
  height: number,
  options: PreprocessingOptions
): Uint8ClampedArray {
  let src: OpenCvMatLike | null = null;
  let working: OpenCvMatLike | null = null;
  let blurMat: OpenCvMatLike | null = null;
  let tmp: OpenCvMatLike | null = null;
  let rgbaOut: OpenCvMatLike | null = null;
  let clahe: OpenCvClaheLike | null = null;

  try {
    src = cv.matFromArray(height, width, cv.CV_8UC4, rgbaPixels);
    working = new cv.Mat();
    cv.cvtColor(src, working, cv.COLOR_RGBA2GRAY);

    if (options.noiseReduction) {
      tmp = new cv.Mat();
      cv.GaussianBlur(
        working,
        tmp,
        options.applyThreshold ? new cv.Size(5, 5) : new cv.Size(3, 3),
        0
      );
      working.delete();
      working = tmp;
      tmp = null;
    }

    if (options.contrastImprovement && !options.applyThreshold) {
      tmp = new cv.Mat();
      if (typeof cv.CLAHE === 'function') {
        clahe = new cv.CLAHE(1.6, new cv.Size(8, 8));
        clahe.apply(working, tmp);
      } else if (typeof cv.createCLAHE === 'function') {
        clahe = cv.createCLAHE(1.6, new cv.Size(8, 8));
        clahe.apply(working, tmp);
      } else if (
        typeof cv.normalize === 'function' &&
        typeof cv.NORM_MINMAX === 'number'
      ) {
        cv.normalize(working, tmp, 0, 255, cv.NORM_MINMAX);
      } else {
        tmp.delete();
        tmp = null;
      }
      if (tmp) {
        working.delete();
        working = tmp;
        tmp = null;
      }
    }

    if (options.sharpen && typeof cv.addWeighted === 'function') {
      blurMat = new cv.Mat();
      tmp = new cv.Mat();
      cv.GaussianBlur(working, blurMat, new cv.Size(3, 3), 0.8);
      cv.addWeighted(working, 1.25, blurMat, -0.25, 0, tmp);
      blurMat.delete();
      blurMat = null;
      working.delete();
      working = tmp;
      tmp = null;
    }

    if (options.applyThreshold) {
      tmp = new cv.Mat();
      cv.adaptiveThreshold(
        working,
        tmp,
        255,
        cv.ADAPTIVE_THRESH_GAUSSIAN_C,
        cv.THRESH_BINARY,
        41,
        14
      );
      working.delete();
      working = tmp;
      tmp = null;
    }

    rgbaOut = new cv.Mat();
    cv.cvtColor(working, rgbaOut, cv.COLOR_GRAY2RGBA);
    return new Uint8ClampedArray(rgbaOut.data);
  } finally {
    if (clahe) clahe.delete();
    if (rgbaOut) rgbaOut.delete();
    if (blurMat) blurMat.delete();
    if (tmp) tmp.delete();
    if (working) working.delete();
    if (src) src.delete();
  }
}

function resolveOpenCvScriptUrl(): string {
  if (typeof window !== 'undefined' && window.location?.href) {
    return new URL(OPENCV_LOCAL_PATH, window.location.href).href;
  }
  return OPENCV_LOCAL_PATH;
}

function getOrCreateOpenCvWorker(
  scriptUrl: string,
  initTimeoutMs: number
): Worker {
  if (openCvWorkerInstance) {
    return openCvWorkerInstance;
  }

  const workerScript = `
    let cvWrapperPromise = null;

    function isCvReady(obj) {
      return Boolean(obj && typeof obj.Mat === 'function' && typeof obj.cvtColor === 'function');
    }

    function resolveCvRuntime() {
      if (cvWrapperPromise) return cvWrapperPromise;
      cvWrapperPromise = new Promise((resolve, reject) => {
        let settled = false;
        const finishResolve = (runtime) => {
          if (settled) return;
          settled = true;
          resolve({ cv: runtime });
        };
        const finishReject = (err) => {
          if (settled) return;
          settled = true;
          reject(err instanceof Error ? err : new Error(String(err)));
        };

        try {
          self.Module = {
            onRuntimeInitialized: function() {
              const candidate = self.cv;
              if (isCvReady(candidate)) {
                finishResolve(candidate);
              }
            }
          };

          self.importScripts(${JSON.stringify(scriptUrl)});
          let cvObj = self.cv;

          if (typeof cvObj === 'function') {
            cvObj = cvObj(self.Module);
          }

          if (isCvReady(cvObj)) {
            finishResolve(cvObj);
            return;
          }

          if (cvObj && typeof cvObj === 'object') {
            const prevHook = cvObj.onRuntimeInitialized;
            cvObj.onRuntimeInitialized = function() {
              if (typeof prevHook === 'function') {
                try { prevHook(); } catch (_) {}
              }
              if (isCvReady(cvObj)) {
                finishResolve(cvObj);
              } else if (isCvReady(self.cv)) {
                finishResolve(self.cv);
              }
            };
          }

          const start = Date.now();
          const check = () => {
            if (settled) return;
            const cur = isCvReady(cvObj) ? cvObj : self.cv;
            if (isCvReady(cur)) {
              finishResolve(cur);
              return;
            }
            if (Date.now() - start > ${initTimeoutMs}) {
              finishReject(new Error('OpenCV.js runtime failed to become ready within timeout.'));
              return;
            }
            setTimeout(check, 25);
          };
          check();
        } catch (err) {
          finishReject(err);
        }
      }).catch((err) => {
        cvWrapperPromise = null;
        throw err;
      });
      return cvWrapperPromise;
    }

    self.onmessage = async (event) => {
      const { id, buf, w, h, opts } = event.data;
      let src = null;
      let working = null;
      let blurMat = null;
      let tmp = null;
      let rgbaOut = null;
      let clahe = null;
      try {
        const { cv } = await resolveCvRuntime();
        const pixels = new Uint8ClampedArray(buf);
        src = cv.matFromArray(h, w, cv.CV_8UC4, pixels);
        working = new cv.Mat();
        cv.cvtColor(src, working, cv.COLOR_RGBA2GRAY);

        if (opts.noiseReduction) {
          tmp = new cv.Mat();
          cv.GaussianBlur(
            working,
            tmp,
            opts.applyThreshold ? new cv.Size(5, 5) : new cv.Size(3, 3),
            0
          );
          working.delete();
          working = tmp;
          tmp = null;
        }

        if (opts.contrastImprovement && !opts.applyThreshold) {
          tmp = new cv.Mat();
          if (typeof cv.CLAHE === 'function') {
            clahe = new cv.CLAHE(1.6, new cv.Size(8, 8));
            clahe.apply(working, tmp);
          } else if (typeof cv.createCLAHE === 'function') {
            clahe = cv.createCLAHE(1.6, new cv.Size(8, 8));
            clahe.apply(working, tmp);
          } else if (typeof cv.normalize === 'function' && typeof cv.NORM_MINMAX === 'number') {
            cv.normalize(working, tmp, 0, 255, cv.NORM_MINMAX);
          } else {
            tmp.delete();
            tmp = null;
          }
          if (tmp) {
            working.delete();
            working = tmp;
            tmp = null;
          }
        }

        if (opts.sharpen && typeof cv.addWeighted === 'function') {
          blurMat = new cv.Mat();
          tmp = new cv.Mat();
          cv.GaussianBlur(working, blurMat, new cv.Size(3, 3), 0.8);
          cv.addWeighted(working, 1.25, blurMat, -0.25, 0, tmp);
          blurMat.delete();
          blurMat = null;
          working.delete();
          working = tmp;
          tmp = null;
        }

        if (opts.applyThreshold) {
          tmp = new cv.Mat();
          cv.adaptiveThreshold(
            working,
            tmp,
            255,
            cv.ADAPTIVE_THRESH_GAUSSIAN_C,
            cv.THRESH_BINARY,
            41,
            14
          );
          working.delete();
          working = tmp;
          tmp = null;
        }

        rgbaOut = new cv.Mat();
        cv.cvtColor(working, rgbaOut, cv.COLOR_GRAY2RGBA);
        const outBytes = new Uint8ClampedArray(rgbaOut.data);
        const outBuffer = outBytes.buffer;
        self.postMessage({ id, ok: true, buffer: outBuffer }, [outBuffer]);
      } catch (err) {
        self.postMessage({
          id,
          ok: false,
          error: err && err.message ? err.message : 'OpenCV processing error'
        });
      } finally {
        if (clahe) clahe.delete();
        if (rgbaOut) rgbaOut.delete();
        if (blurMat) blurMat.delete();
        if (tmp) tmp.delete();
        if (working) working.delete();
        if (src) src.delete();
      }
    };
  `;

  openCvWorkerBlobUrl = URL.createObjectURL(
    new Blob([workerScript], { type: 'application/javascript' })
  );
  openCvWorkerInstance = new Worker(openCvWorkerBlobUrl);
  return openCvWorkerInstance;
}

/**
 * Runs OpenCV.js WASM preprocessing inside a reusable Web Worker served from
 * same-origin /opencv/opencv.js with strict timeout & automatic fallback safety.
 */
async function tryOpenCvWorkerPreprocessing(
  buffer: ArrayBuffer,
  width: number,
  height: number,
  options: PreprocessingOptions,
  timeoutMs?: number
): Promise<ArrayBuffer> {
  if (typeof Worker === 'undefined' || typeof Blob === 'undefined') {
    throw new Error('Web Workers unavailable.');
  }

  const effectiveTimeout =
    timeoutMs ??
    (openCvInitializedInWorker ? OPENCV_JOB_TIMEOUT_MS : OPENCV_INIT_TIMEOUT_MS);
  const scriptUrl = resolveOpenCvScriptUrl();
  const worker = getOrCreateOpenCvWorker(scriptUrl, effectiveTimeout);
  const jobId = ++openCvJobCounter;

  // Copy buffer for OpenCV attempt so original buffer remains intact if OpenCV fails/times out
  const clonedBuffer = buffer.slice(0);

  return await new Promise<ArrayBuffer>((resolve, reject) => {
    let finished = false;

    const cleanupListeners = () => {
      worker.removeEventListener('message', onMessage);
      worker.removeEventListener('error', onError);
    };

    const timer = setTimeout(() => {
      if (!finished) {
        finished = true;
        cleanupListeners();
        terminateOpenCvWorker();
        reject(new Error('OpenCV.js initialization timed out.'));
      }
    }, effectiveTimeout);

    const onMessage = (
      event: MessageEvent<{
        id?: number;
        ok: boolean;
        buffer?: ArrayBuffer;
        error?: string;
      }>
    ) => {
      if (finished || event.data.id !== jobId) return;
      finished = true;
      clearTimeout(timer);
      cleanupListeners();
      if (event.data.ok && event.data.buffer) {
        openCvInitializedInWorker = true;
        resolve(event.data.buffer);
      } else {
        terminateOpenCvWorker();
        reject(new Error(event.data.error || 'OpenCV.js processing failed.'));
      }
    };

    const onError = (err: ErrorEvent) => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      cleanupListeners();
      terminateOpenCvWorker();
      reject(new Error(err.message || 'OpenCV.js worker failed to load.'));
    };

    worker.addEventListener('message', onMessage);
    worker.addEventListener('error', onError);

    worker.postMessage(
      { id: jobId, buf: clonedBuffer, w: width, h: height, opts: options },
      [clonedBuffer]
    );
  });
}

function getPixelWorker(): Worker {
  if (!pixelWorkerInstance) {
    pixelWorkerInstance = new Worker(
      new URL('../workers/preprocessWorker.ts', import.meta.url),
      { type: 'module' }
    );
  }
  return pixelWorkerInstance;
}

async function runPixelWorkerPreprocessing(
  buffer: ArrayBuffer,
  width: number,
  height: number,
  options: PreprocessingOptions
): Promise<ArrayBuffer> {
  const worker = getPixelWorker();
  const jobId = ++pixelJobCounter;

  return await new Promise<ArrayBuffer>((resolve, reject) => {
    let settled = false;

    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        worker.removeEventListener('message', onMessage);
        worker.removeEventListener('error', onError);
        terminatePreprocessingWorker();
        reject(new Error('Off-thread preprocessing timed out.'));
      }
    }, PIXEL_WORKER_TIMEOUT_MS);

    const onMessage = (event: MessageEvent<WorkerPreprocessResponse>) => {
      if (event.data.id !== jobId || settled) return;
      settled = true;
      clearTimeout(timer);
      worker.removeEventListener('message', onMessage);
      worker.removeEventListener('error', onError);

      if (event.data.error) {
        reject(new Error(event.data.error));
      } else {
        resolve(event.data.buffer);
      }
    };

    const onError = (err: ErrorEvent) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      worker.removeEventListener('message', onMessage);
      worker.removeEventListener('error', onError);
      terminatePreprocessingWorker();
      reject(new Error(err.message || 'Preprocessing worker error.'));
    };

    worker.addEventListener('message', onMessage);
    worker.addEventListener('error', onError);

    const payload: WorkerPreprocessRequest = {
      id: jobId,
      buffer,
      width,
      height,
      options: {
        grayscale: options.grayscale,
        contrastImprovement: options.contrastImprovement,
        noiseReduction: options.noiseReduction,
        sharpen: options.sharpen,
        applyThreshold: options.applyThreshold,
      },
    };

    worker.postMessage(payload, [buffer]);
  });
}

export interface PreprocessDependencies {
  openCvRunner?: (
    buffer: ArrayBuffer,
    width: number,
    height: number,
    options: PreprocessingOptions
  ) => Promise<ArrayBuffer>;
  onStage?: (stage: 'initializing_preprocessing' | 'preprocessing') => void;
}

/**
 * Prepares an uploaded or captured image for OCR without blocking the main UI thread:
 * 1. Decodes & scales to optimal OCR resolution off-thread (createImageBitmap).
 * 2. Applies EXIF orientation correction.
 * 3. Attempts OpenCV.js in a dedicated timed-out Web Worker; if unavailable or timed out,
 *    falls back seamlessly to off-thread Worker pixel preprocessing or the original image.
 */
export async function preprocessLabelImage(
  imageDataUrl: string,
  options: PreprocessingOptions = DEFAULT_PREPROCESSING_OPTIONS,
  deps: PreprocessDependencies = {}
): Promise<PreprocessingResult> {
  if (
    typeof document === 'undefined' ||
    typeof window === 'undefined' ||
    !imageDataUrl
  ) {
    return {
      processedImage: imageDataUrl,
      engine: 'original',
      width: null,
      height: null,
      orientationApplied: 1,
      warning: null,
      note: 'Running OCR on original image.',
    };
  }

  let bitmap: ImageBitmap | null = null;
  let canvas: HTMLCanvasElement | null = null;

  try {
    deps.onStage?.('initializing_preprocessing');
    await yieldToMainThread();

    const orientation = options.autoOrient
      ? parseJpegExifOrientation(imageDataUrl)
      : 1;

    let srcWidth = 0;
    let srcHeight = 0;
    let imgEl: HTMLImageElement | null = null;

    if (typeof createImageBitmap === 'function') {
      const blob = await dataUrlToBlob(imageDataUrl);
      bitmap = await createImageBitmap(blob);
      srcWidth = bitmap.width;
      srcHeight = bitmap.height;
    } else {
      imgEl = await loadImageElement(imageDataUrl);
      srcWidth = imgEl.naturalWidth;
      srcHeight = imgEl.naturalHeight;
    }

    const { width, height } = computeTargetDimensions(
      srcWidth,
      srcHeight,
      options.resize
    );

    canvas = document.createElement('canvas');
    const swapAxes = orientation >= 5 && orientation <= 8;
    canvas.width = swapAxes ? height : width;
    canvas.height = swapAxes ? width : height;

    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) {
      throw new Error('Unable to acquire 2D canvas context.');
    }

    ctx.save();
    applyOrientationTransform(ctx, canvas.width, canvas.height, orientation);
    if (bitmap) {
      ctx.drawImage(bitmap, 0, 0, width, height);
      bitmap.close();
      bitmap = null;
    } else if (imgEl) {
      ctx.drawImage(imgEl, 0, 0, width, height);
      imgEl = null;
    }
    ctx.restore();

    const extraRotate = options.rotateDegrees ?? 0;
    if (extraRotate === 90 || extraRotate === 180 || extraRotate === 270) {
      const rotCanvas = document.createElement('canvas');
      const swapRot = extraRotate === 90 || extraRotate === 270;
      rotCanvas.width = swapRot ? canvas.height : canvas.width;
      rotCanvas.height = swapRot ? canvas.width : canvas.height;
      const rotCtx = rotCanvas.getContext('2d', { willReadFrequently: true });
      if (rotCtx) {
        rotCtx.save();
        rotCtx.translate(rotCanvas.width / 2, rotCanvas.height / 2);
        rotCtx.rotate((extraRotate * Math.PI) / 180);
        rotCtx.drawImage(canvas, -canvas.width / 2, -canvas.height / 2);
        rotCtx.restore();
        canvas.width = rotCanvas.width;
        canvas.height = rotCanvas.height;
        ctx.clearRect(0, 0, canvas.width, canvas.height);
        ctx.drawImage(rotCanvas, 0, 0);
      }
      rotCanvas.width = 0;
      rotCanvas.height = 0;
    }

    deps.onStage?.('preprocessing');
    await yieldToMainThread();

    const imageData = ctx.getImageData(0, 0, canvas.width, canvas.height);
    const outWidth = canvas.width;
    const outHeight = canvas.height;
    let warning: string | null = null;

    // 1. Try OpenCV.js in dedicated Web Worker (with strict timeout) if enabled
    const shouldTryOpenCv =
      options.useOpenCv !== false && !openCvDisabledForSession;

    if (shouldTryOpenCv) {
      try {
        const runner = deps.openCvRunner ?? tryOpenCvWorkerPreprocessing;
        const bufferForOpenCv = deps.openCvRunner
          ? imageData.data.buffer.slice(0)
          : imageData.data.buffer;
        const cvBuffer = await runner(
          bufferForOpenCv,
          outWidth,
          outHeight,
          options
        );
        const processedData = new ImageData(
          new Uint8ClampedArray(cvBuffer),
          outWidth,
          outHeight
        );
        ctx.putImageData(processedData, 0, 0);
        const pngBlob = await canvasToPngBlob(canvas);

        return {
          processedImage: pngBlob,
          engine: 'opencv',
          width: outWidth,
          height: outHeight,
          orientationApplied: orientation,
          warning: null,
          note: 'Preprocessed off-thread with OpenCV.js.',
        };
      } catch (cvErr) {
        openCvDisabledForSession = true;
        const reason =
          cvErr instanceof Error ? cvErr.message : 'OpenCV initialization failed';
        warning = `OpenCV.js unavailable (${reason}); continued with off-thread preprocessing fallback.`;
      }
    } else if (openCvDisabledForSession && options.useOpenCv !== false) {
      warning =
        'OpenCV.js unavailable in this session; continued with off-thread preprocessing fallback.';
    }

    // 2. Fallback: fast off-thread pixel processing in dedicated module Web Worker
    if (typeof Worker !== 'undefined') {
      const workerBuffer = await runPixelWorkerPreprocessing(
        imageData.data.buffer,
        outWidth,
        outHeight,
        options
      );
      const processedData = new ImageData(
        new Uint8ClampedArray(workerBuffer),
        outWidth,
        outHeight
      );
      ctx.putImageData(processedData, 0, 0);
      const pngBlob = await canvasToPngBlob(canvas);

      return {
        processedImage: pngBlob,
        engine: 'worker-canvas',
        width: outWidth,
        height: outHeight,
        orientationApplied: orientation,
        warning,
        note: 'Preprocessed off-thread in Web Worker (resize, grayscale, contrast, noise reduction).',
      };
    }

    // 3. No Web Worker support: use resized/oriented image blob without synchronous pixel loops
    const directBlob = await canvasToPngBlob(canvas);
    return {
      processedImage: directBlob,
      engine: 'original',
      width: outWidth,
      height: outHeight,
      orientationApplied: orientation,
      warning:
        warning ||
        'Web Worker unavailable; running OCR on oriented original image.',
      note: 'Running OCR on original image.',
    };
  } catch (err) {
    const reason = err instanceof Error ? err.message : 'Preprocessing error';
    return {
      processedImage: imageDataUrl,
      engine: 'original',
      width: null,
      height: null,
      orientationApplied: 1,
      warning: `Preprocessing skipped (${reason}); running OCR directly on original image.`,
      note: 'Fallback to original image OCR.',
    };
  } finally {
    if (bitmap) {
      bitmap.close();
    }
    if (canvas) {
      canvas.width = 0;
      canvas.height = 0;
    }
  }
}
