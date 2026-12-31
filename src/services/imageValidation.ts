export const ALLOWED_IMAGE_MIME_TYPES = new Set([
  'image/jpeg',
  'image/jpg',
  'image/png',
  'image/webp',
  'image/bmp',
]);

export const ALLOWED_IMAGE_EXTENSIONS = /\.(jpe?g|png|webp|bmp)$/i;
export const MAX_IMAGE_FILE_SIZE_BYTES = 15 * 1024 * 1024; // 15 MB

export type DetectedImageFormat = 'jpeg' | 'png' | 'webp' | 'bmp';

/**
 * Inspects leading file magic bytes to verify actual image format
 * independently of filename extension or browser-reported MIME type.
 */
export function detectImageFormatFromBytes(
  bytes: Uint8Array
): DetectedImageFormat | null {
  if (bytes.length < 12) {
    // BMP minimum header is 14 bytes, PNG is 8+ bytes, JPEG is 3+ bytes
    if (
      bytes.length >= 3 &&
      bytes[0] === 0xff &&
      bytes[1] === 0xd8 &&
      bytes[2] === 0xff
    ) {
      return 'jpeg';
    }
    if (
      bytes.length >= 8 &&
      bytes[0] === 0x89 &&
      bytes[1] === 0x50 &&
      bytes[2] === 0x4e &&
      bytes[3] === 0x47 &&
      bytes[4] === 0x0d &&
      bytes[5] === 0x0a &&
      bytes[6] === 0x1a &&
      bytes[7] === 0x0a
    ) {
      return 'png';
    }
    return null;
  }

  // JPEG: FF D8 FF
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return 'jpeg';
  }

  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a
  ) {
    return 'png';
  }

  // WebP: "RIFF" .... "WEBP"
  if (
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  ) {
    return 'webp';
  }

  // BMP: "BM"
  if (bytes[0] === 0x42 && bytes[1] === 0x4d) {
    return 'bmp';
  }

  return null;
}

export interface FilePreValidationResult {
  valid: boolean;
  error?: string;
}

export function validateImageFileMetadata(file: {
  name: string;
  type: string;
  size: number;
}): FilePreValidationResult {
  if (file.size <= 0) {
    return {
      valid: false,
      error: 'The selected file is empty (0 bytes). Please choose a valid image.',
    };
  }

  if (file.size > MAX_IMAGE_FILE_SIZE_BYTES) {
    return {
      valid: false,
      error:
        'Image file exceeds the 15 MB limit. Please upload a smaller image.',
    };
  }

  const normalizedType = file.type.trim().toLowerCase();
  // Reject explicit non-image MIME types even if file extension was spoofed
  if (normalizedType && !ALLOWED_IMAGE_MIME_TYPES.has(normalizedType)) {
    return {
      valid: false,
      error:
        'Unsupported file format. Please upload a JPG, PNG, WebP, or BMP image.',
    };
  }

  if (!normalizedType && !ALLOWED_IMAGE_EXTENSIONS.test(file.name)) {
    return {
      valid: false,
      error:
        'Unsupported file extension. Please upload a JPG, PNG, WebP, or BMP image.',
    };
  }

  return { valid: true };
}
