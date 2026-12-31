/// <reference lib="webworker" />

export interface WorkerPreprocessRequest {
  id: number;
  buffer: ArrayBuffer;
  width: number;
  height: number;
  options: {
    grayscale: boolean;
    contrastImprovement: boolean;
    noiseReduction: boolean;
    sharpen: boolean;
    applyThreshold: boolean;
  };
}

export interface WorkerPreprocessResponse {
  id: number;
  buffer: ArrayBuffer;
  width: number;
  height: number;
  error?: string;
}

interface WorkerScopeLike {
  onmessage: ((event: MessageEvent<WorkerPreprocessRequest>) => void) | null;
  postMessage: (message: WorkerPreprocessResponse, transfer?: Transferable[]) => void;
}

const workerScope = self as unknown as WorkerScopeLike;

workerScope.onmessage = (event: MessageEvent<WorkerPreprocessRequest>) => {
  const { id, buffer, width, height, options } = event.data;

  try {
    const data = new Uint8ClampedArray(buffer);
    const pixelCount = width * height;
    const gray = new Uint8ClampedArray(pixelCount);

    let minLum = 255;
    let maxLum = 0;

    // Luminance grayscale conversion
    for (let i = 0; i < pixelCount; i++) {
      const offset = i * 4;
      const lum = options.grayscale
        ? (data[offset] * 77 + data[offset + 1] * 150 + data[offset + 2] * 29) >> 8
        : ((data[offset] + data[offset + 1] + data[offset + 2]) / 3) | 0;
      gray[i] = lum;
      if (lum < minLum) minLum = lum;
      if (lum > maxLum) maxLum = lum;
    }

    // Contrast improvement via linear stretch
    if (options.contrastImprovement && maxLum - minLum > 12) {
      const scale = 255 / (maxLum - minLum);
      for (let i = 0; i < pixelCount; i++) {
        const stretched = ((gray[i] - minLum) * scale + 0.5) | 0;
        gray[i] = stretched < 0 ? 0 : stretched > 255 ? 255 : stretched;
      }
    }

    // 3x3 Gaussian-weighted noise reduction off the main thread
    let processed = gray;
    if (options.noiseReduction && width > 2 && height > 2) {
      const smoothed = new Uint8ClampedArray(pixelCount);
      smoothed.set(gray);
      for (let y = 1; y < height - 1; y++) {
        const rowOffset = y * width;
        for (let x = 1; x < width - 1; x++) {
          const idx = rowOffset + x;
          const sum =
            gray[idx - width - 1] +
            (gray[idx - width] << 1) +
            gray[idx - width + 1] +
            (gray[idx - 1] << 1) +
            (gray[idx] << 2) +
            (gray[idx + 1] << 1) +
            gray[idx + width - 1] +
            (gray[idx + width] << 1) +
            gray[idx + width + 1];
          smoothed[idx] = sum >> 4;
        }
      }
      processed = smoothed;
    }

    // Unsharp-mask edge sharpening to clarify small printed digits/letters
    if (options.sharpen && width > 2 && height > 2) {
      const sharpened = new Uint8ClampedArray(pixelCount);
      sharpened.set(processed);
      for (let y = 1; y < height - 1; y++) {
        const rowOffset = y * width;
        for (let x = 1; x < width - 1; x++) {
          const idx = rowOffset + x;
          const blurVal =
            (processed[idx - width - 1] +
              (processed[idx - width] << 1) +
              processed[idx - width + 1] +
              (processed[idx - 1] << 1) +
              (processed[idx] << 2) +
              (processed[idx + 1] << 1) +
              processed[idx + width - 1] +
              (processed[idx + width] << 1) +
              processed[idx + width + 1]) >>
            4;
          const detail = processed[idx] - blurVal;
          const out = (processed[idx] + (detail >> 1)) | 0;
          sharpened[idx] = out < 0 ? 0 : out > 255 ? 255 : out;
        }
      }
      processed = sharpened;
    }

    // Optional Otsu adaptive binarization for faint / low-contrast packaging
    if (options.applyThreshold) {
      const histogram = new Uint32Array(256);
      for (let i = 0; i < pixelCount; i++) {
        histogram[processed[i]]++;
      }

      let sumAll = 0;
      for (let t = 0; t < 256; t++) {
        sumAll += t * histogram[t];
      }

      let sumB = 0;
      let wB = 0;
      let maxBetween = 0;
      let threshold = 128;

      for (let t = 0; t < 256; t++) {
        wB += histogram[t];
        if (wB === 0) continue;
        const wF = pixelCount - wB;
        if (wF === 0) break;

        sumB += t * histogram[t];
        const mB = sumB / wB;
        const mF = (sumAll - sumB) / wF;
        const diff = mB - mF;
        const between = wB * wF * diff * diff;
        if (between > maxBetween) {
          maxBetween = between;
          threshold = t;
        }
      }

      for (let i = 0; i < pixelCount; i++) {
        processed[i] = processed[i] > threshold ? 255 : 0;
      }
    }

    if (
      options.grayscale ||
      options.contrastImprovement ||
      options.noiseReduction ||
      options.sharpen ||
      options.applyThreshold
    ) {
      for (let i = 0; i < pixelCount; i++) {
        const offset = i * 4;
        const val = processed[i];
        data[offset] = val;
        data[offset + 1] = val;
        data[offset + 2] = val;
        data[offset + 3] = 255;
      }
    }

    const response: WorkerPreprocessResponse = {
      id,
      buffer: data.buffer,
      width,
      height,
    };
    workerScope.postMessage(response, [data.buffer]);
  } catch (error) {
    const response: WorkerPreprocessResponse = {
      id,
      buffer,
      width,
      height,
      error: error instanceof Error ? error.message : 'Worker preprocessing failed',
    };
    workerScope.postMessage(response);
  }
};
