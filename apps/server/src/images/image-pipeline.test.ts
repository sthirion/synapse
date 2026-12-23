import { ACCEPTED_IMAGE_TYPES } from '@synapse/shared';
import sharp from 'sharp';
import { describe, expect, it, vi } from 'vitest';
import { UnsupportedImageError } from '../errors.js';
import {
  FORMAT_MIME_TYPES,
  MAX_INPUT_PIXELS,
  createSharpPipeline,
  detectSignature,
} from './image-pipeline.js';

const solid = (width: number, height: number, channels: 3 | 4 = 3) =>
  sharp({ create: { width, height, channels, background: { r: 200, g: 40, b: 40, alpha: 0.5 } } });

async function jpegWithGps(width: number, height: number, orientation: number): Promise<Buffer> {
  return solid(width, height)
    .jpeg()
    .withMetadata({ orientation })
    .withExifMerge({ IFD3: { GPSLatitudeRef: 'N' } })
    .toBuffer();
}

/** The factory the pipeline gets, recording its calls; `metadata` replaces the header read. */
function fakeFactory(metadata: Record<string, unknown>) {
  const calls: unknown[][] = [];
  const factory = ((...args: unknown[]) => {
    calls.push(args);
    return { metadata: () => Promise.resolve(metadata) };
  }) as unknown as typeof sharp;
  return { factory, calls };
}

const jpegHeader = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0, 0, 0]);

describe('detectSignature', () => {
  it('knows a JPEG, a PNG and a WebP by their first bytes', () => {
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0]);
    const webp = Buffer.from('RIFF\0\0\0\0WEBPVP8 ', 'latin1');

    expect([detectSignature(jpegHeader), detectSignature(png), detectSignature(webp)]).toEqual([
      'jpeg',
      'png',
      'webp',
    ]);
  });

  it.each([
    ['GIF', Buffer.from('GIF89a......')],
    ['SVG', Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"></svg>')],
    ['TIFF', Buffer.from([0x49, 0x49, 0x2a, 0x00, 0, 0, 0, 0])],
    ['HEIF', Buffer.from('\0\0\0\x18ftypheic', 'latin1')],
    ['AVIF', Buffer.from('\0\0\0\x1cftypavif', 'latin1')],
    ['RIFF that is a WAV', Buffer.from('RIFF\0\0\0\0WAVEfmt ', 'latin1')],
    ['empty', Buffer.alloc(0)],
    ['two JPEG bytes', Buffer.from([0xff, 0xd8])],
    ['text', Buffer.from('hello world')],
  ])('refuses %s', (_name, bytes) => {
    expect(detectSignature(bytes)).toBeUndefined();
  });
});

describe('FORMAT_MIME_TYPES', () => {
  it('maps each decoder format to the shared accepted MIME string', () => {
    expect(FORMAT_MIME_TYPES).toEqual({
      jpeg: ACCEPTED_IMAGE_TYPES[0],
      png: ACCEPTED_IMAGE_TYPES[1],
      webp: ACCEPTED_IMAGE_TYPES[2],
    });
  });
});

describe('createSharpPipeline: format gates', () => {
  it.each([
    ['a GIF', Buffer.from('GIF89a......')],
    ['an SVG', Buffer.from('<svg></svg>')],
    ['a text file', Buffer.from('not an image')],
    ['an empty file', Buffer.alloc(0)],
  ])('refuses %s without calling sharp', async (_name, bytes) => {
    const { factory, calls } = fakeFactory({});

    await expect(createSharpPipeline(factory).process(bytes)).rejects.toBeInstanceOf(
      UnsupportedImageError,
    );
    expect(calls).toEqual([]);
  });

  it('refuses a header whose format differs from the signature', async () => {
    const { factory } = fakeFactory({ format: 'png', width: 10, height: 10 });

    await expect(createSharpPipeline(factory).process(jpegHeader)).rejects.toBeInstanceOf(
      UnsupportedImageError,
    );
  });

  it('refuses a header of an animated image (two pages)', async () => {
    const { factory } = fakeFactory({ format: 'jpeg', width: 10, height: 10, pages: 2 });

    await expect(createSharpPipeline(factory).process(jpegHeader)).rejects.toBeInstanceOf(
      UnsupportedImageError,
    );
  });

  it('accepts a header of a single page and goes on to decode', async () => {
    const instance = {
      metadata: () => Promise.resolve({ format: 'jpeg', width: 10, height: 10, pages: 1 }),
    };
    const factory = vi.fn(() => instance) as unknown as typeof sharp;

    // The second call has no pipeline methods on the fake, so it fails there, not at the header.
    await createSharpPipeline(factory)
      .process(jpegHeader)
      .catch(() => undefined);

    expect(factory).toHaveBeenCalledTimes(2);
  });

  it('refuses more than 40,000,000 input pixels by the header, before decoding', async () => {
    const { factory, calls } = fakeFactory({ format: 'jpeg', width: 8000, height: 5001 });

    await expect(createSharpPipeline(factory).process(jpegHeader)).rejects.toBeInstanceOf(
      UnsupportedImageError,
    );
    expect(calls).toHaveLength(1);
  });

  it('reads the header with the decoder limits', async () => {
    const { factory, calls } = fakeFactory({ format: 'png', width: 10, height: 10 });

    await createSharpPipeline(factory)
      .process(jpegHeader)
      .catch(() => undefined);

    expect(calls[0]?.[1]).toEqual({
      failOn: 'warning',
      limitInputPixels: MAX_INPUT_PIXELS,
      autoOrient: true,
    });
  });

  it('accepts exactly 40,000,000 pixels at the header step', async () => {
    const instance = {
      metadata: () => Promise.resolve({ format: 'jpeg', width: 8000, height: 5000 }),
    };
    const factory = vi.fn(() => instance) as unknown as typeof sharp;

    // The second call has no pipeline methods on the fake, so it fails there, not at the header.
    await createSharpPipeline(factory)
      .process(jpegHeader)
      .catch(() => undefined);

    expect(factory).toHaveBeenCalledTimes(2);
  });
});

describe('createSharpPipeline: processing', () => {
  it('rotates a JPEG upright, strips EXIF and GPS, and stores WebP', async () => {
    const input = await jpegWithGps(300, 200, 6);

    const result = await createSharpPipeline().process(input);
    const stored = await sharp(result.bytes).metadata();

    expect({ width: result.width, height: result.height }).toEqual({ width: 200, height: 300 });
    expect(stored.format).toBe('webp');
    expect([stored.exif, stored.xmp, stored.orientation]).toEqual([
      undefined,
      undefined,
      undefined,
    ]);
  });

  it('keeps a small PNG at its own size with its transparency', async () => {
    const input = await solid(400, 300, 4).png().toBuffer();

    const result = await createSharpPipeline().process(input);
    const stored = await sharp(result.bytes).metadata();

    expect([result.width, result.height, stored.hasAlpha]).toEqual([400, 300, true]);
  });

  it('resizes a large image to fit inside 1,920 x 1,920 keeping the aspect ratio', async () => {
    const input = await solid(4000, 2000).png().toBuffer();

    const result = await createSharpPipeline().process(input);
    const stored = await sharp(result.bytes).metadata();

    expect([result.width, result.height, stored.width, stored.height]).toEqual([
      1920, 960, 1920, 960,
    ]);
  });

  it('stores a single-frame WebP at its own size', async () => {
    const input = await solid(120, 80).webp().toBuffer();

    const result = await createSharpPipeline().process(input);

    expect([result.width, result.height]).toEqual([120, 80]);
  });

  it('refuses a truncated JPEG', async () => {
    const input = await jpegWithGps(600, 400, 1);

    await expect(
      createSharpPipeline().process(input.subarray(0, Math.floor(input.length / 2))),
    ).rejects.toBeInstanceOf(UnsupportedImageError);
  });

  it('refuses a file with a JPEG signature that is no image', async () => {
    const bytes = Buffer.concat([jpegHeader, Buffer.from('not really an image')]);

    await expect(createSharpPipeline().process(bytes)).rejects.toBeInstanceOf(
      UnsupportedImageError,
    );
  });

  it('refuses an animated WebP', async () => {
    const red = await solid(20, 20).raw().toBuffer();
    const blue = await sharp({
      create: { width: 20, height: 20, channels: 3, background: 'blue' },
    })
      .raw()
      .toBuffer();
    const gif = await sharp(Buffer.concat([red, blue]), {
      raw: { width: 20, height: 40, channels: 3, pageHeight: 20 },
    })
      .gif({ delay: [100, 100], loop: 0 })
      .toBuffer();
    const animated = await sharp(gif, { animated: true }).webp().toBuffer();

    await expect(createSharpPipeline().process(animated)).rejects.toBeInstanceOf(
      UnsupportedImageError,
    );
  });

  it('calls sharp with the fixed options: timeout, resize, WebP quality', async () => {
    const input = await solid(50, 50).png().toBuffer();
    const spies: Record<string, ReturnType<typeof vi.spyOn>[]> = {
      timeout: [],
      resize: [],
      webp: [],
    };
    const factory = ((source: Buffer, options: sharp.SharpOptions) => {
      const instance = sharp(source, options);
      for (const name of ['timeout', 'resize', 'webp'] as const) {
        spies[name]?.push(vi.spyOn(instance, name));
      }
      return instance;
    }) as unknown as typeof sharp;

    await createSharpPipeline(factory).process(input);

    const argsOf = (name: string) => spies[name]?.flatMap((spy) => spy.mock.calls);
    expect(argsOf('timeout')).toEqual([[{ seconds: 10 }]]);
    expect(argsOf('resize')).toEqual([[1920, 1920, { fit: 'inside', withoutEnlargement: true }]]);
    expect(argsOf('webp')).toEqual([[{ quality: 82 }]]);
  });

  it('maps a decoder failure to the fixed unsupported error without its message', async () => {
    const factory = (() => ({
      metadata: () => Promise.reject(new Error('secret decoder detail')),
    })) as unknown as typeof sharp;

    const error = await createSharpPipeline(factory)
      .process(jpegHeader)
      .catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(UnsupportedImageError);
    expect((error as Error).message).not.toContain('secret');
  });
});
