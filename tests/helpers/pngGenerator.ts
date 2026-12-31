import zlib from 'node:zlib';

// 9x13 crisp sans-serif glyph templates for realistic Tesseract LSTM test label PNGs
const FONT_9X13: Record<string, string[]> = {
  A: [
    '000111000',
    '001101100',
    '011000110',
    '011000110',
    '110000011',
    '110000011',
    '111111111',
    '111111111',
    '110000011',
    '110000011',
    '110000011',
    '110000011',
    '110000011',
  ],
  B: [
    '111111100',
    '111111110',
    '110000011',
    '110000011',
    '110000110',
    '111111100',
    '111111110',
    '110000011',
    '110000011',
    '110000011',
    '110000011',
    '111111110',
    '111111100',
  ],
  C: [
    '001111110',
    '011111111',
    '111000011',
    '110000000',
    '110000000',
    '110000000',
    '110000000',
    '110000000',
    '110000000',
    '110000000',
    '111000011',
    '011111111',
    '001111110',
  ],
  D: [
    '111111000',
    '111111100',
    '110001110',
    '110000111',
    '110000011',
    '110000011',
    '110000011',
    '110000011',
    '110000011',
    '110000111',
    '110001110',
    '111111100',
    '111111000',
  ],
  E: [
    '111111111',
    '111111111',
    '110000000',
    '110000000',
    '110000000',
    '111111100',
    '111111100',
    '110000000',
    '110000000',
    '110000000',
    '110000000',
    '111111111',
    '111111111',
  ],
  F: [
    '111111111',
    '111111111',
    '110000000',
    '110000000',
    '110000000',
    '111111100',
    '111111100',
    '110000000',
    '110000000',
    '110000000',
    '110000000',
    '110000000',
    '110000000',
  ],
  G: [
    '001111110',
    '011111111',
    '111000011',
    '110000000',
    '110000000',
    '110000000',
    '110011111',
    '110011111',
    '110000011',
    '110000011',
    '111000111',
    '011111111',
    '001111110',
  ],
  H: [
    '110000011',
    '110000011',
    '110000011',
    '110000011',
    '110000011',
    '111111111',
    '111111111',
    '110000011',
    '110000011',
    '110000011',
    '110000011',
    '110000011',
    '110000011',
  ],
  I: [
    '011111110',
    '011111110',
    '000111000',
    '000111000',
    '000111000',
    '000111000',
    '000111000',
    '000111000',
    '000111000',
    '000111000',
    '000111000',
    '011111110',
    '011111110',
  ],
  J: [
    '000011111',
    '000011111',
    '000000110',
    '000000110',
    '000000110',
    '000000110',
    '000000110',
    '000000110',
    '000000110',
    '110000110',
    '110000110',
    '011111100',
    '001111000',
  ],
  K: [
    '110000011',
    '110000110',
    '110001100',
    '110011000',
    '110110000',
    '111100000',
    '111100000',
    '110110000',
    '110011000',
    '110001100',
    '110000110',
    '110000011',
    '110000011',
  ],
  L: [
    '110000000',
    '110000000',
    '110000000',
    '110000000',
    '110000000',
    '110000000',
    '110000000',
    '110000000',
    '110000000',
    '110000000',
    '110000000',
    '111111111',
    '111111111',
  ],
  M: [
    '110000011',
    '111000111',
    '111101111',
    '111111111',
    '110111011',
    '110010011',
    '110000011',
    '110000011',
    '110000011',
    '110000011',
    '110000011',
    '110000011',
    '110000011',
  ],
  N: [
    '110000011',
    '111000011',
    '111100011',
    '111110011',
    '110111011',
    '110011111',
    '110001111',
    '110000111',
    '110000011',
    '110000011',
    '110000011',
    '110000011',
    '110000011',
  ],
  O: [
    '001111100',
    '011111110',
    '111000111',
    '110000011',
    '110000011',
    '110000011',
    '110000011',
    '110000011',
    '110000011',
    '110000011',
    '111000111',
    '011111110',
    '001111100',
  ],
  P: [
    '111111100',
    '111111110',
    '110000111',
    '110000011',
    '110000011',
    '110000111',
    '111111110',
    '111111100',
    '110000000',
    '110000000',
    '110000000',
    '110000000',
    '110000000',
  ],
  Q: [
    '001111100',
    '011111110',
    '111000111',
    '110000011',
    '110000011',
    '110000011',
    '110000011',
    '110000011',
    '110011011',
    '110001111',
    '111000111',
    '011111110',
    '001111011',
  ],
  R: [
    '111111100',
    '111111110',
    '110000111',
    '110000011',
    '110000011',
    '110000111',
    '111111110',
    '111111000',
    '110011100',
    '110001110',
    '110000111',
    '110000011',
    '110000011',
  ],
  S: [
    '001111110',
    '011111111',
    '111000011',
    '110000000',
    '111000000',
    '011111100',
    '001111110',
    '000000111',
    '000000011',
    '000000011',
    '110000111',
    '011111110',
    '001111100',
  ],
  T: [
    '111111111',
    '111111111',
    '000111000',
    '000111000',
    '000111000',
    '000111000',
    '000111000',
    '000111000',
    '000111000',
    '000111000',
    '000111000',
    '000111000',
    '000111000',
  ],
  U: [
    '110000011',
    '110000011',
    '110000011',
    '110000011',
    '110000011',
    '110000011',
    '110000011',
    '110000011',
    '110000011',
    '110000011',
    '111000111',
    '011111110',
    '001111100',
  ],
  V: [
    '110000011',
    '110000011',
    '110000011',
    '110000011',
    '110000011',
    '011000110',
    '011000110',
    '011000110',
    '001101100',
    '001101100',
    '000111000',
    '000111000',
    '000111000',
  ],
  W: [
    '110000011',
    '110000011',
    '110000011',
    '110000011',
    '110010011',
    '110010011',
    '110111011',
    '110111011',
    '111101111',
    '111101111',
    '011000110',
    '011000110',
    '011000110',
  ],
  X: [
    '110000011',
    '110000011',
    '011000110',
    '011101110',
    '001111100',
    '000111000',
    '000111000',
    '001111100',
    '011101110',
    '011000110',
    '110000011',
    '110000011',
    '110000011',
  ],
  Y: [
    '110000011',
    '110000011',
    '011000110',
    '011000110',
    '001101100',
    '000111000',
    '000111000',
    '000111000',
    '000111000',
    '000111000',
    '000111000',
    '000111000',
    '000111000',
  ],
  Z: [
    '111111111',
    '111111111',
    '000000111',
    '000001110',
    '000011100',
    '000111000',
    '001110000',
    '011100000',
    '111000000',
    '110000000',
    '110000000',
    '111111111',
    '111111111',
  ],
  '0': [
    '001111100',
    '011111110',
    '111000111',
    '110000011',
    '110000011',
    '110000011',
    '110000011',
    '110000011',
    '110000011',
    '110000011',
    '111000111',
    '011111110',
    '001111100',
  ],
  '1': [
    '000111000',
    '001111000',
    '011111000',
    '110111000',
    '000111000',
    '000111000',
    '000111000',
    '000111000',
    '000111000',
    '000111000',
    '000111000',
    '111111111',
    '111111111',
  ],
  '2': [
    '011111100',
    '111111110',
    '110000111',
    '000000011',
    '000000111',
    '000001110',
    '000111100',
    '001111000',
    '011110000',
    '111000000',
    '110000000',
    '111111111',
    '111111111',
  ],
  '3': [
    '011111100',
    '111111110',
    '110000111',
    '000000011',
    '000000110',
    '001111100',
    '001111110',
    '000000111',
    '000000011',
    '000000011',
    '110000111',
    '011111110',
    '001111100',
  ],
  '4': [
    '000001110',
    '000011110',
    '000111110',
    '001110110',
    '011100110',
    '111000110',
    '110000110',
    '111111111',
    '111111111',
    '000000110',
    '000000110',
    '000000110',
    '000000110',
  ],
  '5': [
    '111111111',
    '111111111',
    '110000000',
    '110000000',
    '110000000',
    '111111100',
    '111111110',
    '000000011',
    '000000011',
    '000000011',
    '110000011',
    '111111110',
    '011111100',
  ],
  '6': [
    '001111100',
    '011111110',
    '110000110',
    '110000000',
    '110000000',
    '111111100',
    '111111110',
    '110000111',
    '110000011',
    '110000011',
    '111000111',
    '011111110',
    '001111100',
  ],
  '7': [
    '111111111',
    '111111111',
    '000000111',
    '000001110',
    '000011100',
    '000011100',
    '000111000',
    '000111000',
    '001110000',
    '001110000',
    '001110000',
    '001110000',
    '001110000',
  ],
  '8': [
    '001111100',
    '011111110',
    '110000011',
    '110000011',
    '110000011',
    '011111110',
    '011111110',
    '110000011',
    '110000011',
    '110000011',
    '110000011',
    '011111110',
    '001111100',
  ],
  '9': [
    '001111100',
    '011111110',
    '111000111',
    '110000011',
    '110000011',
    '111000111',
    '011111111',
    '001111111',
    '000000011',
    '000000011',
    '011000111',
    '011111110',
    '001111100',
  ],
  '.': [
    '000000000',
    '000000000',
    '000000000',
    '000000000',
    '000000000',
    '000000000',
    '000000000',
    '000000000',
    '000000000',
    '000000000',
    '000111000',
    '000111000',
    '000111000',
  ],
  ':': [
    '000000000',
    '000000000',
    '000111000',
    '000111000',
    '000111000',
    '000000000',
    '000000000',
    '000000000',
    '000111000',
    '000111000',
    '000111000',
    '000000000',
    '000000000',
  ],
  '-': [
    '000000000',
    '000000000',
    '000000000',
    '000000000',
    '000000000',
    '000000000',
    '011111110',
    '011111110',
    '000000000',
    '000000000',
    '000000000',
    '000000000',
    '000000000',
  ],
  '/': [
    '000000011',
    '000000110',
    '000000110',
    '000001100',
    '000001100',
    '000011000',
    '000110000',
    '000110000',
    '001100000',
    '001100000',
    '011000000',
    '011000000',
    '110000000',
  ],
  ' ': [
    '000000000',
    '000000000',
    '000000000',
    '000000000',
    '000000000',
    '000000000',
    '000000000',
    '000000000',
    '000000000',
    '000000000',
    '000000000',
    '000000000',
    '000000000',
  ],
};

function crc32(buf: Buffer): number {
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    crc ^= buf[i];
    for (let j = 0; j < 8; j++) {
      crc = crc & 1 ? (crc >>> 1) ^ 0xedb88320 : crc >>> 1;
    }
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function makePngChunk(type: string, data: Buffer): Buffer {
  const typeBuf = Buffer.from(type, 'ascii');
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32BE(data.length, 0);
  const crcInput = Buffer.concat([typeBuf, data]);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(crcInput), 0);
  return Buffer.concat([lenBuf, typeBuf, data, crcBuf]);
}

export function encodeGrayscalePng(
  width: number,
  height: number,
  pixels: Uint8Array
): Buffer {
  const raw = Buffer.alloc((width + 1) * height);
  for (let y = 0; y < height; y++) {
    const rowStart = y * (width + 1);
    raw[rowStart] = 0;
    for (let x = 0; x < width; x++) {
      raw[rowStart + 1 + x] = pixels[y * width + x];
    }
  }

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 0;
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const compressed = zlib.deflateSync(raw);
  const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

  return Buffer.concat([
    signature,
    makePngChunk('IHDR', ihdr),
    makePngChunk('IDAT', compressed),
    makePngChunk('IEND', Buffer.alloc(0)),
  ]);
}

export function encodeRgbPng(
  width: number,
  height: number,
  grayPixels: Uint8Array
): Buffer {
  const rowBytes = 1 + width * 3;
  const raw = Buffer.alloc(rowBytes * height);
  for (let y = 0; y < height; y++) {
    const rowStart = y * rowBytes;
    raw[rowStart] = 0;
    for (let x = 0; x < width; x++) {
      const val = grayPixels[y * width + x];
      const pxOut = rowStart + 1 + x * 3;
      if (val > 220) {
        const h1 = ((x * 73856093) ^ (y * 19349663)) >>> 0;
        const h2 = ((x * 83492791) ^ (y * 2971215073)) >>> 0;
        raw[pxOut] = Math.min(255, Math.max(225, val - (h1 & 15)));
        raw[pxOut + 1] = Math.min(255, Math.max(225, val - ((h1 >> 4) & 15)));
        raw[pxOut + 2] = Math.min(255, Math.max(225, val - (h2 & 15)));
      } else {
        raw[pxOut] = val;
        raw[pxOut + 1] = val;
        raw[pxOut + 2] = val;
      }
    }
  }

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // RGB color type
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const compressed = zlib.deflateSync(raw, { level: 1 });
  const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

  return Buffer.concat([
    signature,
    makePngChunk('IHDR', ihdr),
    makePngChunk('IDAT', compressed),
    makePngChunk('IEND', Buffer.alloc(0)),
  ]);
}

export interface LabelImageOptions {
  bgValue?: number;
  fgValue?: number;
  scale?: number;
  blurRadius?: number;
  rotate90?: boolean;
  targetWidth?: number;
  targetHeight?: number;
  noiseAmplitude?: number;
  rgb?: boolean;
}

function applyBoxBlur(
  pixels: Uint8Array,
  width: number,
  height: number,
  radius: number
): Uint8Array {
  const blurred = new Uint8Array(width * height);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      let sum = 0;
      let count = 0;
      for (let dy = -radius; dy <= radius; dy++) {
        for (let dx = -radius; dx <= radius; dx++) {
          const nx = Math.min(width - 1, Math.max(0, x + dx));
          const ny = Math.min(height - 1, Math.max(0, y + dy));
          sum += pixels[ny * width + nx];
          count++;
        }
      }
      blurred[y * width + x] = Math.round(sum / count);
    }
  }
  return blurred;
}

export function createTestLabelPngDataUrl(
  lines: string[],
  options: LabelImageOptions = {}
): string {
  const bg = options.bgValue ?? 255;
  const fg = options.fgValue ?? 10;
  const scale = options.scale ?? 4;
  const padX = 48;
  const padY = 48;
  const charAdvance = 11 * scale;
  const lineAdvance = 18 * scale;

  const maxChars = Math.max(1, ...lines.map((l) => l.length));
  const width = options.targetWidth ?? padX * 2 + maxChars * charAdvance;
  const height =
    options.targetHeight ?? padY * 2 + Math.max(1, lines.length) * lineAdvance;

  let finalPixels: Uint8Array = new Uint8Array(width * height);
  if (options.noiseAmplitude && options.noiseAmplitude > 0) {
    // Deterministic PRNG background grain for realistic compressed photo file sizes
    let seed = 0x9e3779b9;
    const amp = options.noiseAmplitude;
    for (let i = 0; i < finalPixels.length; i++) {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      const delta = (seed % (amp * 2 + 1)) - amp;
      finalPixels[i] = Math.min(255, Math.max(0, bg + delta));
    }
  } else {
    finalPixels.fill(bg);
  }

  lines.forEach((rawLine, lineIdx) => {
    const line = rawLine.toUpperCase();
    const baseY = padY + lineIdx * lineAdvance;
    for (let cIdx = 0; cIdx < line.length; cIdx++) {
      const glyph = FONT_9X13[line[cIdx]] ?? FONT_9X13[' '];
      const baseX = padX + cIdx * charAdvance;
      for (let gy = 0; gy < 13; gy++) {
        for (let gx = 0; gx < 9; gx++) {
          if (glyph[gy][gx] === '1') {
            for (let sy = 0; sy < scale; sy++) {
              for (let sx = 0; sx < scale; sx++) {
                const px = baseX + gx * scale + sx;
                const py = baseY + gy * scale + sy;
                if (px < width && py < height) {
                  finalPixels[py * width + px] = fg;
                }
              }
            }
          }
        }
      }
    }
  });

  if (options.blurRadius && options.blurRadius > 0) {
    finalPixels = applyBoxBlur(finalPixels, width, height, options.blurRadius);
  }

  let finalWidth = width;
  let finalHeight = height;

  if (options.rotate90) {
    const rotW = finalHeight;
    const rotH = finalWidth;
    const rotated = new Uint8Array(rotW * rotH);
    for (let y = 0; y < finalHeight; y++) {
      for (let x = 0; x < finalWidth; x++) {
        const nx = finalHeight - 1 - y;
        const ny = x;
        rotated[ny * rotW + nx] = finalPixels[y * finalWidth + x];
      }
    }
    finalWidth = rotW;
    finalHeight = rotH;
    finalPixels = rotated;
  }

  const pngBuf = options.rgb
    ? encodeRgbPng(finalWidth, finalHeight, finalPixels)
    : encodeGrayscalePng(finalWidth, finalHeight, finalPixels);
  return `data:image/png;base64,${pngBuf.toString('base64')}`;
}
