import { createWorker } from 'tesseract.js';
import type Tesseract from 'tesseract.js';
import {
  DEFAULT_PREPROCESSING_OPTIONS,
  preprocessLabelImage,
} from './opencvService';
import { parseLabelFieldsFromOcrText } from './labelParser';
import type {
  PreprocessDependencies,
  PreprocessingOptions,
} from './opencvService';
import type { FieldExtractionBasis, MedicineScanData } from '../types/scan';

export {
  parseLabelFieldsFromOcrText,
  extractDatesFromOcrText,
  validateCalendarDateParts,
} from './labelParser';

export type OcrPipelineStage =
  | 'validating'
  | 'initializing_preprocessing'
  | 'preprocessing'
  | 'initializing_ocr'
  | 'recognizing'
  | 'extracting'
  | 'preparing'
  | 'completed';

export interface OcrProgressUpdate {
  stage: OcrPipelineStage;
  stageLabel: string;
  progress: number; // 0 to 100
  message: string;
}

export interface OcrExecutionResult {
  data: MedicineScanData;
  medicineNameSource: 'ocr' | 'none';
  expiryDateAmbiguous: boolean;
  expiryDateNote: string | null;
  confidence: number;
  preprocessingEngine: 'opencv' | 'worker-canvas' | 'original';
  preprocessingNote: string;
  preprocessingWarning: string | null;
  strategySummary: string;
  strategiesEvaluated: number;
  fieldBasis: FieldExtractionBasis;
}

export interface OcrCandidateEvaluation {
  strategyName: string;
  rawText: string;
  confidence: number;
  parsed: ReturnType<typeof parseLabelFieldsFromOcrText>;
  score: number;
}

/**
 * Deterministically scores an OCR candidate by combining extracted structured
 * packaging fields, text legibility, and Tesseract character confidence.
 */
export function scoreOcrCandidate(
  rawText: string,
  confidence: number,
  parsed: ReturnType<typeof parseLabelFieldsFromOcrText>
): number {
  const trimmed = rawText.trim();
  if (!trimmed) return 0;

  let score = 0;
  if (parsed.data.medicineName) score += 32;
  if (parsed.data.expiryDate) score += 30;
  if (parsed.data.medicineStrength) score += 16;
  if (parsed.data.batchNumber) score += 14;
  if (parsed.data.manufacturingDate) score += 12;
  if (!parsed.expiryDateAmbiguous && parsed.data.expiryDate) score += 4;

  const words = trimmed.match(/[A-Za-z0-9]{2,}/g) ?? [];
  score += Math.min(18, words.length * 1.5);

  const safeConfidence = Number.isFinite(confidence)
    ? Math.max(0, Math.min(100, confidence))
    : 0;
  score += safeConfidence * 0.25;

  const symbolChars = (trimmed.match(/[^A-Za-z0-9\s./:\-+%]/g) ?? []).length;
  const symbolRatio = symbolChars / Math.max(1, trimmed.length);
  if (symbolRatio > 0.25) {
    score -= Math.round((symbolRatio - 0.25) * 40);
  }

  return Math.round(score * 10) / 10;
}

export class OcrPipelineError extends Error {
  readonly stage: OcrPipelineStage;
  readonly stageLabel: string;
  readonly progressAtFailure: number;

  constructor(
    message: string,
    stage: OcrPipelineStage,
    stageLabel: string,
    progressAtFailure: number
  ) {
    super(message);
    this.name = 'OcrPipelineError';
    this.stage = stage;
    this.stageLabel = stageLabel;
    this.progressAtFailure = progressAtFailure;
  }
}

const DEFAULT_WORKER_INIT_TIMEOUT_MS = 25000;
const DEFAULT_RECOGNIZE_TIMEOUT_MS = 45000;

let activeWorker: Tesseract.Worker | null = null;
let activeWorkerConfigKey: string | null = null;
let workerInitPromise: Promise<Tesseract.Worker> | null = null;
let workerEpoch = 0;
let progressSubscriber: ((update: OcrProgressUpdate) => void) | null = null;
let activeErrorRejector: ((error: Error) => void) | null = null;
let isPipelineRunning = false;

function yieldToEventLoop(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

function normalizeWorkerError(err: unknown): string {
  if (err instanceof Error && err.message) {
    return err.message;
  }
  if (typeof err === 'string' && err.trim()) {
    return err.trim();
  }
  if (err && typeof err === 'object') {
    const maybeMessage = (err as { message?: unknown }).message;
    if (typeof maybeMessage === 'string' && maybeMessage.trim()) {
      return maybeMessage.trim();
    }
    try {
      return JSON.stringify(err);
    } catch {
      return 'Worker execution failed';
    }
  }
  return 'Unknown Tesseract worker error';
}

function mapTesseractInitMessage(status: string): string {
  switch (status) {
    case 'loading tesseract core':
      return 'Initializing OCR (loading WASM core)...';
    case 'initializing tesseract':
      return 'Initializing OCR (starting Tesseract engine)...';
    case 'loading language traineddata':
      return 'Initializing OCR (loading English language data)...';
    case 'initializing api':
      return 'Initializing OCR (preparing recognition API)...';
    default:
      return status ? `Initializing OCR (${status})...` : 'Initializing OCR...';
  }
}

function mapTesseractInitProgress(status: string, ratio: number): number {
  switch (status) {
    case 'loading tesseract core':
      return 45 + Math.round(ratio * 2); // 45..47
    case 'initializing tesseract':
      return 48 + Math.round(ratio * 1); // 48..49
    case 'loading language traineddata':
      return 50 + Math.round(ratio * 2); // 50..52
    case 'initializing api':
      return 53 + Math.round(ratio * 1); // 53..54
    default:
      return Math.min(54, 45 + Math.round(ratio * 9));
  }
}

function buildWorkerOptions(customLangPath?: string): {
  configKey: string;
  options: Partial<Tesseract.WorkerOptions>;
} {
  const isBrowser =
    typeof window !== 'undefined' && typeof document !== 'undefined';

  if (isBrowser) {
    const langPath = customLangPath ?? '/tessdata';
    const workerOptions: Partial<Tesseract.WorkerOptions> & {
      workerBlobURL?: boolean;
    } = {
      workerPath: '/tesseract/worker.min.js',
      corePath: '/tesseract-core',
      langPath,
      gzip: true,
      cacheMethod: 'write',
      workerBlobURL: false,
    };
    return {
      configKey: `browser:${langPath}`,
      options: workerOptions,
    };
  }

  const nodeLangPath =
    customLangPath ??
    (typeof process !== 'undefined' && typeof process.cwd === 'function'
      ? `${process.cwd()}/server/tessdata`
      : 'server/tessdata');

  return {
    configKey: `node:${nodeLangPath}`,
    options: {
      langPath: nodeLangPath,
      gzip: true,
    },
  };
}

async function getOrCreateWorker(
  initTimeoutMs: number,
  customLangPath?: string
): Promise<Tesseract.Worker> {
  const { configKey, options: baseWorkerOptions } =
    buildWorkerOptions(customLangPath);

  if (activeWorker && activeWorkerConfigKey === configKey) {
    return activeWorker;
  }

  if (activeWorker && activeWorkerConfigKey !== configKey) {
    await terminateOcrWorker();
  }

  if (workerInitPromise) {
    return workerInitPromise;
  }

  const initEpoch = workerEpoch;

  workerInitPromise = (async () => {
    let initRejector: ((err: Error) => void) | null = null;
    let initTimer: ReturnType<typeof setTimeout> | null = null;
    let rawWorkerPromise: Promise<Tesseract.Worker> | null = null;

    // Tesseract.js v7 createWorker() swallows rejections from loadLanguage/initialize
    // unless errorHandler captures them, which can hang forever without a race + timeout.
    const errorOrTimeoutPromise = new Promise<never>((_, reject) => {
      initRejector = reject;
      initTimer = setTimeout(() => {
        reject(
          new Error(
            `Tesseract OCR initialization timed out after ${Math.round(initTimeoutMs / 1000)}s.`
          )
        );
      }, initTimeoutMs);
    });

    try {
      rawWorkerPromise = createWorker('eng', 1, {
        ...baseWorkerOptions,
        logger: (msg) => {
          if (!progressSubscriber) return;
          const rawRatio =
            typeof msg.progress === 'number' && Number.isFinite(msg.progress)
              ? Math.min(1, Math.max(0, msg.progress))
              : 0;

          if (msg.status === 'recognizing text') {
            // Map recognition phase cleanly into 55%..79%
            const pct = Math.min(79, 55 + Math.round(rawRatio * 24));
            progressSubscriber({
              stage: 'recognizing',
              stageLabel: 'Recognizing text',
              progress: pct,
              message: 'Recognizing text...',
            });
          } else {
            // Map initialization messages sequentially into 45%..54%
            const pct = mapTesseractInitProgress(msg.status, rawRatio);
            progressSubscriber({
              stage: 'initializing_ocr',
              stageLabel: 'Initializing OCR',
              progress: pct,
              message: mapTesseractInitMessage(msg.status),
            });
          }
        },
        errorHandler: (err) => {
          const reason = normalizeWorkerError(err);
          const wrapped = new Error(`Tesseract worker error: ${reason}`);
          initRejector?.(wrapped);
          activeErrorRejector?.(wrapped);
        },
      });

      const worker = await Promise.race([
        rawWorkerPromise,
        errorOrTimeoutPromise,
      ]);

      if (initEpoch !== workerEpoch) {
        await worker.terminate().catch(() => {});
        throw new Error('OCR worker initialization was cancelled.');
      }

      activeWorker = worker;
      activeWorkerConfigKey = configKey;
      return worker;
    } catch (error) {
      // Clean up partially spawned worker if initialization failed or timed out
      if (rawWorkerPromise) {
        void rawWorkerPromise
          .then((partialWorker) => partialWorker.terminate().catch(() => {}))
          .catch(() => {});
      }
      activeWorker = null;
      activeWorkerConfigKey = null;
      const reason =
        error instanceof Error ? error.message : normalizeWorkerError(error);
      throw new Error(`Failed to initialize Tesseract OCR worker: ${reason}`);
    } finally {
      if (initTimer) {
        clearTimeout(initTimer);
      }
      initRejector = null;
    }
  })();

  try {
    return await workerInitPromise;
  } finally {
    workerInitPromise = null;
  }
}

/**
 * Terminates the active Tesseract worker and releases WASM resources.
 */
export async function terminateOcrWorker(): Promise<void> {
  workerEpoch += 1;
  progressSubscriber = null;
  activeErrorRejector = null;
  activeWorkerConfigKey = null;
  if (activeWorker) {
    const workerToTerminate = activeWorker;
    activeWorker = null;
    try {
      await workerToTerminate.terminate();
    } catch {
      // Ignore cleanup errors during teardown
    }
  }
}

export interface RunOcrPipelineOptions {
  preprocessing?: Partial<PreprocessingOptions>;
  preprocessDeps?: PreprocessDependencies;
  onProgress?: (update: OcrProgressUpdate) => void;
  workerFactory?: () => Promise<Tesseract.Worker>;
  terminateAfterRun?: boolean;
  initTimeoutMs?: number;
  recognizeTimeoutMs?: number;
  langPath?: string;
  multiStrategy?: boolean;
  forceMultiStrategy?: boolean;
}

/**
 * Executes the complete 10-stage preprocessing + Tesseract.js OCR + deterministic parsing pipeline.
 * Never stalls indefinitely, never fakes results, and throws OcrPipelineError with exact failed stage.
 */
export async function runMedicineLabelOcr(
  imageInput: string,
  options: RunOcrPipelineOptions = {}
): Promise<OcrExecutionResult> {
  if (isPipelineRunning) {
    throw new OcrPipelineError(
      'An OCR scan is already in progress. Please wait for it to finish.',
      'validating',
      'Validating image',
      10
    );
  }

  isPipelineRunning = true;

  const notify = options.onProgress;
  let currentStage: OcrPipelineStage = 'validating';
  let currentStageLabel = 'Validating image';
  let currentProgress = 10;

  const reportStage = (
    stage: OcrPipelineStage,
    stageLabel: string,
    progress: number,
    message: string
  ) => {
    const monotonicProgress = Math.max(currentProgress, progress);
    currentStage = stage;
    currentStageLabel = stageLabel;
    currentProgress = monotonicProgress;
    notify?.({ stage, stageLabel, progress: monotonicProgress, message });
  };

  let customWorker: Tesseract.Worker | null = null;
  let recognizeTimer: ReturnType<typeof setTimeout> | null = null;

  try {
    // Stage 1 (10%): Validating image
    reportStage('validating', 'Validating image', 10, 'Validating image...');
    if (!imageInput || !imageInput.trim()) {
      throw new Error('No image provided for OCR processing.');
    }
    if (
      !imageInput.startsWith('data:image/') &&
      !imageInput.startsWith('blob:')
    ) {
      throw new Error(
        'Unsupported image format. Please select a valid JPG, PNG, WebP, or BMP image.'
      );
    }

    await yieldToEventLoop();

    // Stages 2 & 3 (20% & 35%): Preprocessing initialization and execution
    reportStage(
      'initializing_preprocessing',
      'Initializing image processing',
      20,
      'Initializing image processing...'
    );

    const preprocessed = await preprocessLabelImage(
      imageInput,
      {
        ...DEFAULT_PREPROCESSING_OPTIONS,
        ...options.preprocessing,
      },
      {
        ...options.preprocessDeps,
        onStage: (subStage) => {
          options.preprocessDeps?.onStage?.(subStage);
          if (subStage === 'initializing_preprocessing') {
            reportStage(
              'initializing_preprocessing',
              'Initializing image processing',
              20,
              'Initializing image processing...'
            );
          } else if (subStage === 'preprocessing') {
            reportStage(
              'preprocessing',
              'Preprocessing image',
              35,
              'Preprocessing image...'
            );
          }
        },
      }
    );

    // Ensure 35% preprocessing milestone was emitted even in non-DOM/test fallback
    if (currentProgress < 35) {
      reportStage(
        'preprocessing',
        'Preprocessing image',
        35,
        'Preprocessing image...'
      );
    }

    // Stage 4 (45%): Initializing OCR
    reportStage(
      'initializing_ocr',
      'Initializing OCR',
      45,
      'Initializing OCR...'
    );
    await yieldToEventLoop();

    progressSubscriber = (update) => {
      const monotonicProgress = Math.max(currentProgress, update.progress);
      currentStage = update.stage;
      currentStageLabel = update.stageLabel;
      currentProgress = monotonicProgress;
      notify?.({
        ...update,
        progress: monotonicProgress,
      });
    };

    const initTimeoutMs =
      options.initTimeoutMs ?? DEFAULT_WORKER_INIT_TIMEOUT_MS;
    const recognizeTimeoutMs =
      options.recognizeTimeoutMs ?? DEFAULT_RECOGNIZE_TIMEOUT_MS;

    const worker = options.workerFactory
      ? (customWorker = await options.workerFactory())
      : await getOrCreateWorker(initTimeoutMs, options.langPath);

    // Stage 5 (55% - 79%): Recognizing text (Primary + Intelligent Multi-Strategy Comparison)
    reportStage(
      'recognizing',
      'Recognizing text',
      55,
      'Recognizing text...'
    );

    const recognizeWithTimeout = async (
      inputImage: Blob | string
    ): Promise<{ rawText: string; confidence: number }> => {
      const workerFailureOrTimeout = new Promise<never>((_, reject) => {
        activeErrorRejector = reject;
        recognizeTimer = setTimeout(() => {
          reject(
            new Error(
              `OCR text recognition timed out after ${Math.round(recognizeTimeoutMs / 1000)}s.`
            )
          );
        }, recognizeTimeoutMs);
      });

      const recognizePromise = worker.recognize(inputImage, {
        rotateAuto: true,
      });
      recognizePromise.catch(() => {});

      const res = await Promise.race([recognizePromise, workerFailureOrTimeout]);
      if (recognizeTimer) {
        clearTimeout(recognizeTimer);
        recognizeTimer = null;
      }
      activeErrorRejector = null;

      return {
        rawText: res?.data?.text ?? '',
        confidence:
          typeof res?.data?.confidence === 'number'
            ? Math.round(res.data.confidence)
            : 0,
      };
    };

    const primaryRecognition = await recognizeWithTimeout(
      preprocessed.processedImage
    );
    progressSubscriber = null;

    const primaryParsed = parseLabelFieldsFromOcrText(primaryRecognition.rawText);
    const primaryScore = scoreOcrCandidate(
      primaryRecognition.rawText,
      primaryRecognition.confidence,
      primaryParsed
    );

    let bestCandidate: OcrCandidateEvaluation & {
      engine: 'opencv' | 'worker-canvas' | 'original';
      note: string;
      warning: string | null;
    } = {
      strategyName: options.preprocessing?.applyThreshold
        ? 'Adaptive Threshold'
        : 'Balanced Contrast + Sharpen',
      rawText: primaryRecognition.rawText,
      confidence: primaryRecognition.confidence,
      parsed: primaryParsed,
      score: primaryScore,
      engine: preprocessed.engine,
      note: preprocessed.note,
      warning: preprocessed.warning,
    };

    let strategiesEvaluated = 1;
    const hasDomCanvas =
      typeof document !== 'undefined' && typeof window !== 'undefined';
    const shouldCompareStrategies =
      options.multiStrategy !== false &&
      !options.workerFactory &&
      hasDomCanvas &&
      (options.forceMultiStrategy === true ||
        !bestCandidate.parsed.data.medicineName ||
        !bestCandidate.parsed.data.expiryDate ||
        bestCandidate.confidence < 72);

    if (shouldCompareStrategies) {
      const secondaryVariants: Array<{
        label: string;
        opts: PreprocessingOptions;
      }> = [
        {
          label: options.preprocessing?.applyThreshold
            ? 'Balanced Contrast + Sharpen'
            : 'Adaptive Threshold',
          opts: {
            ...DEFAULT_PREPROCESSING_OPTIONS,
            ...options.preprocessing,
            applyThreshold: !options.preprocessing?.applyThreshold,
            sharpen: true,
          },
        },
      ];

      if (
        !bestCandidate.parsed.data.medicineName ||
        !bestCandidate.parsed.data.expiryDate
      ) {
        secondaryVariants.push({
          label: 'High-Contrast Normalized',
          opts: {
            ...DEFAULT_PREPROCESSING_OPTIONS,
            ...options.preprocessing,
            noiseReduction: false,
            contrastImprovement: true,
            sharpen: true,
            applyThreshold: false,
          },
        });
      }

      if (bestCandidate.rawText.trim().length < 18) {
        secondaryVariants.push({
          label: '90° Orientation Check',
          opts: {
            ...DEFAULT_PREPROCESSING_OPTIONS,
            ...options.preprocessing,
            rotateDegrees: 90,
            applyThreshold: false,
          },
        });
      }

      for (let i = 0; i < secondaryVariants.length; i++) {
        const variant = secondaryVariants[i];
        try {
          reportStage(
            'recognizing',
            'Evaluating OCR strategies',
            Math.min(78, 70 + i * 3),
            `Comparing OCR strategy: ${variant.label}...`
          );

          const altPrep = await preprocessLabelImage(
            imageInput,
            variant.opts,
            options.preprocessDeps
          );
          const altRec = await recognizeWithTimeout(altPrep.processedImage);
          strategiesEvaluated += 1;

          const altParsed = parseLabelFieldsFromOcrText(altRec.rawText);
          const altScore = scoreOcrCandidate(
            altRec.rawText,
            altRec.confidence,
            altParsed
          );

          if (altScore > bestCandidate.score) {
            bestCandidate = {
              strategyName: variant.label,
              rawText: altRec.rawText,
              confidence: altRec.confidence,
              parsed: altParsed,
              score: altScore,
              engine: altPrep.engine,
              note: altPrep.note,
              warning: altPrep.warning ?? bestCandidate.warning,
            };
          }

          if (
            bestCandidate.parsed.data.medicineName &&
            bestCandidate.parsed.data.expiryDate &&
            bestCandidate.parsed.data.medicineStrength &&
            bestCandidate.confidence >= 78
          ) {
            break;
          }
        } catch {
          // Ignore secondary comparison errors; primary result stays intact
        }
      }
    }

    // Stage 6 (80%): Extracting medicine name and expiry date
    reportStage(
      'extracting',
      'Extracting medicine name and expiry date',
      80,
      'Extracting medicine name and expiry date...'
    );
    await yieldToEventLoop();

    const parsed = bestCandidate.parsed;

    // Stage 7 (95%): Preparing results
    reportStage(
      'preparing',
      'Preparing results',
      95,
      'Preparing results...'
    );
    await yieldToEventLoop();

    // Stage 8 (100%): Processing completed
    reportStage(
      'completed',
      'Processing completed',
      100,
      'Processing completed'
    );

    const strategySummary =
      strategiesEvaluated > 1
        ? `Selected "${bestCandidate.strategyName}" after comparing ${strategiesEvaluated} preprocessing strategies.`
        : `Selected "${bestCandidate.strategyName}" (primary pass).`;

    return {
      data: parsed.data,
      medicineNameSource: parsed.medicineNameSource,
      expiryDateAmbiguous: parsed.expiryDateAmbiguous,
      expiryDateNote: parsed.expiryDateNote,
      confidence: bestCandidate.confidence,
      preprocessingEngine: bestCandidate.engine,
      preprocessingNote: bestCandidate.note,
      preprocessingWarning: bestCandidate.warning,
      strategySummary,
      strategiesEvaluated,
      fieldBasis: parsed.fieldBasis,
    };
  } catch (error) {
    if (recognizeTimer) {
      clearTimeout(recognizeTimer);
      recognizeTimer = null;
    }
    activeErrorRejector = null;
    progressSubscriber = null;

    // Terminate potentially wedged or crashed worker so Retry starts cleanly
    if (!options.workerFactory) {
      await terminateOcrWorker();
    }

    if (error instanceof OcrPipelineError) {
      throw error;
    }

    const reason =
      error instanceof Error ? error.message : normalizeWorkerError(error);
    throw new OcrPipelineError(
      reason,
      currentStage,
      currentStageLabel,
      currentProgress
    );
  } finally {
    isPipelineRunning = false;
    progressSubscriber = null;
    activeErrorRejector = null;
    if (recognizeTimer) {
      clearTimeout(recognizeTimer);
    }
    if (customWorker || options.terminateAfterRun) {
      if (customWorker) {
        await customWorker.terminate().catch(() => {});
      } else {
        await terminateOcrWorker();
      }
    }
  }
}
