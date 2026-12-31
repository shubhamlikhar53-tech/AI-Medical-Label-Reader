import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  detectImageFormatFromBytes,
  MAX_IMAGE_FILE_SIZE_BYTES,
  validateImageFileMetadata,
} from '../src/services/imageValidation.ts';

describe('Image Upload Validation', () => {
  it('1. accepts a valid JPG metadata and JPEG magic bytes', () => {
    const meta = validateImageFileMetadata({
      name: 'label.jpg',
      type: 'image/jpeg',
      size: 2048,
    });
    assert.equal(meta.valid, true);

    const jpegHeader = new Uint8Array([
      0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01,
    ]);
    assert.equal(detectImageFormatFromBytes(jpegHeader), 'jpeg');
  });

  it('2. accepts a valid PNG metadata and PNG magic bytes', () => {
    const meta = validateImageFileMetadata({
      name: 'label.png',
      type: 'image/png',
      size: 4096,
    });
    assert.equal(meta.valid, true);

    const pngHeader = new Uint8Array([
      0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d,
    ]);
    assert.equal(detectImageFormatFromBytes(pngHeader), 'png');
  });

  it('3. rejects unsupported file formats (PDF / text / SVG)', () => {
    const pdfMeta = validateImageFileMetadata({
      name: 'prescription.pdf',
      type: 'application/pdf',
      size: 1024,
    });
    assert.equal(pdfMeta.valid, false);
    assert.match(pdfMeta.error ?? '', /unsupported/i);

    const svgMeta = validateImageFileMetadata({
      name: 'vector.svg',
      type: 'image/svg+xml',
      size: 512,
    });
    assert.equal(svgMeta.valid, false);
  });

  it('4. rejects an empty (0-byte) file', () => {
    const emptyMeta = validateImageFileMetadata({
      name: 'empty.png',
      type: 'image/png',
      size: 0,
    });
    assert.equal(emptyMeta.valid, false);
    assert.match(emptyMeta.error ?? '', /empty/i);
  });

  it('5. rejects corrupted or spoofed image bytes', () => {
    const spoofedBytes = new Uint8Array([
      0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x37, 0x0a, 0x00, 0x00, 0x00,
    ]); // "%PDF-1.7"
    assert.equal(detectImageFormatFromBytes(spoofedBytes), null);

    const randomGarbage = new Uint8Array([0x01, 0x02, 0x03, 0x04]);
    assert.equal(detectImageFormatFromBytes(randomGarbage), null);
  });

  it('6. rejects images larger than 15 MB', () => {
    const oversized = validateImageFileMetadata({
      name: 'huge.jpg',
      type: 'image/jpeg',
      size: MAX_IMAGE_FILE_SIZE_BYTES + 1,
    });
    assert.equal(oversized.valid, false);
    assert.match(oversized.error ?? '', /15 MB/i);
  });
});
