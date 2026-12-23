import { ACCEPTED_IMAGE_TYPES, IMAGE_MAX_DIMENSION } from '@synapse/shared';
import sharp from 'sharp';
import { UnsupportedImageError } from '../errors.js';

export const MAX_INPUT_PIXELS = 40_000_000;
export const WEBP_QUALITY = 82;
export const PROCESSING_TIMEOUT_SECONDS = 10;

export type DetectedFormat = 'jpeg' | 'png' | 'webp';

type AcceptedType = (typeof ACCEPTED_IMAGE_TYPES)[number];

/** Which `ACCEPTED_IMAGE_TYPES` entry each decoder format stands for. */
export const FORMAT_MIME_TYPES: Record<DetectedFormat, AcceptedType> = {
  jpeg: 'image/jpeg',
  png: 'image/png',
  webp: 'image/webp',
};

const JPEG_SIGNATURE = [0xff, 0xd8, 0xff];
const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const RIFF = [0x52, 0x49, 0x46, 0x46];
const WEBP = [0x57, 0x45, 0x42, 0x50];
const WEBP_TAG_OFFSET = 8;

const startsWith = (bytes: Uint8Array, signature: number[], offset = 0): boolean =>
  bytes.length >= offset + signature.length &&
  signature.every((value, index) => bytes[offset + index] === value);

/** Step 1 of the format check: the first bytes alone, before any decoder runs. */
export function detectSignature(bytes: Uint8Array): DetectedFormat | undefined {
  if (startsWith(bytes, JPEG_SIGNATURE)) return 'jpeg';
  if (startsWith(bytes, PNG_SIGNATURE)) return 'png';
  if (startsWith(bytes, RIFF) && startsWith(bytes, WEBP, WEBP_TAG_OFFSET)) return 'webp';
  return undefined;
}

export interface ProcessedImage {
  /** The stored WebP bytes. */
  bytes: Buffer;
  width: number;
  height: number;
}

export interface ImagePipeline {
  /** Throws `UnsupportedImageError` for any file that is not an acceptable image. */
  process(input: Buffer): Promise<ProcessedImage>;
}

/** Called once at startup: one libvips thread per image, with the app's own two-at-once limit. */
export function configureSharp(): void {
  sharp.concurrency(1);
}

const acceptedTypes: readonly string[] = ACCEPTED_IMAGE_TYPES;

/**
 * The real pipeline. The sharp factory is a parameter so a test can spy on it. Every decoder
 * message is dropped: it may echo file content and is neither returned nor logged.
 */
export function createSharpPipeline(factory: typeof sharp = sharp): ImagePipeline {
  const options = {
    failOn: 'warning',
    limitInputPixels: MAX_INPUT_PIXELS,
    autoOrient: true,
  } as const;

  return {
    async process(input) {
      const signature = detectSignature(input);
      if (!signature) throw new UnsupportedImageError();
      try {
        const metadata = await factory(input, options).metadata();
        const mime = Object.entries(FORMAT_MIME_TYPES).find(
          ([format]) => format === metadata.format,
        )?.[1];
        const headerOk =
          metadata.format === signature &&
          mime !== undefined &&
          acceptedTypes.includes(mime) &&
          (metadata.pages === undefined || metadata.pages === 1) &&
          metadata.width * metadata.height <= MAX_INPUT_PIXELS;
        if (!headerOk) throw new UnsupportedImageError();

        const { data, info } = await factory(input, options)
          .timeout({ seconds: PROCESSING_TIMEOUT_SECONDS })
          .resize(IMAGE_MAX_DIMENSION, IMAGE_MAX_DIMENSION, {
            fit: 'inside',
            withoutEnlargement: true,
          })
          .webp({ quality: WEBP_QUALITY })
          .toBuffer({ resolveWithObject: true });
        return { bytes: data, width: info.width, height: info.height };
      } catch (error) {
        throw error instanceof UnsupportedImageError ? error : new UnsupportedImageError();
      }
    },
  };
}
