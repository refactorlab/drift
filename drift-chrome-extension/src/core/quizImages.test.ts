import { describe, expect, it } from 'vitest';
import { MAX_IMAGE_BYTES, dataUriBytes, formatBytes, imageFromClipboard, readImageFile, validateImage } from './quizImages';

const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUg==';

describe('the verdict is per ROLE, because the roles have different problems', () => {
  it('accepts a well-sized logo', () => {
    expect(validateImage('logo', 256, 256, 20_000)).toMatchObject({ ok: true, level: 'good' });
  });

  it('warns on a soft logo without rejecting it', () => {
    const v = validateImage('logo', 40, 40, 2_000);
    expect(v.ok).toBe(true);
    expect(v.level).toBe('warn');
    expect(v.message).toContain('soft');
  });

  it('is far stricter about a logo’s WEIGHT than a background’s, and says why', () => {
    // A logo is drawn at ~40px on every screen of every unit; its bytes are paid over
    // and over, in the payload, the draft and every export.
    const heavyLogo = validateImage('logo', 512, 512, 900 * 1024);
    expect(heavyLogo.level).toBe('warn');
    expect(heavyLogo.message).toContain('every screen');
    // The same weight is unremarkable for a full-page backdrop.
    expect(validateImage('background', 1920, 1080, 900 * 1024).level).toBe('good');
  });

  it('does NOT judge a background on aspect ratio', () => {
    // The deck's validator asks "will this be cropped on a 16:9 stage?". A quiz page has
    // no fixed aspect, so asking would be answering a question nobody has.
    const portrait = validateImage('background', 1200, 1600, 500_000);
    const landscape = validateImage('background', 1600, 1200, 500_000);
    expect(portrait.level).toBe('good');
    expect(landscape.level).toBe('good');
  });

  it('warns on a background that will look soft full-screen', () => {
    expect(validateImage('background', 600, 400, 40_000).level).toBe('warn');
  });

  it('rejects an unreadable image', () => {
    expect(validateImage('question', 0, 0, 100)).toMatchObject({ ok: false, level: 'bad' });
    expect(validateImage('question', NaN, 10, 100).ok).toBe(false);
  });

  it('rejects something enormous outright', () => {
    const v = validateImage('background', 8000, 8000, MAX_IMAGE_BYTES + 1);
    expect(v.ok).toBe(false);
    expect(v.message).toContain('too large');
  });

  it('reports the size and weight verbatim, so the author can act on it', () => {
    expect(validateImage('question', 1024, 768, 51_200).message).toBe('1024×768 · 50 KB');
  });
});

describe('reading a file', () => {
  const deps = (width: number, height: number) => ({
    readAsDataUrl: async () => PNG,
    measure: async () => ({ width, height }),
  });

  it('returns the data URI, the measured size and the verdict together', async () => {
    const file = new Blob(['x'.repeat(30_000)], { type: 'image/png' });
    const result = await readImageFile(file, 'question', deps(1024, 768));
    expect('error' in result).toBe(false);
    if ('error' in result) return;
    expect(result.dataUri).toBe(PNG);
    expect(result.width).toBe(1024);
    expect(result.verdict.ok).toBe(true);
  });

  it('MEASURES rather than trusting, so every entry point gets the same answer', async () => {
    // Drop, paste and browse all come through here — a rule added for one is a rule for
    // all three, which is why "it validates on browse but not on drop" cannot happen.
    const file = new Blob(['x'.repeat(1000)], { type: 'image/png' });
    const result = await readImageFile(file, 'background', deps(300, 200));
    if ('error' in result) throw new Error('unexpected error');
    expect(result.verdict.level).toBe('warn');
  });

  it('returns an error object rather than throwing, for a non-image', async () => {
    const result = await readImageFile(new Blob(['x'], { type: 'application/pdf' }), 'logo');
    expect('error' in result && result.error).toContain('pdf');
  });

  it('refuses an oversized file before reading a byte of it', async () => {
    const huge = { type: 'image/png', size: MAX_IMAGE_BYTES + 1 } as Blob;
    const result = await readImageFile(huge, 'background', { readAsDataUrl: async () => { throw new Error('should not read'); } });
    expect('error' in result && result.error).toContain('too large');
  });

  it('reports an undecodable file as an error', async () => {
    const result = await readImageFile(new Blob(['x'], { type: 'image/png' }), 'logo', {
      readAsDataUrl: async () => PNG,
      measure: async () => {
        throw new Error('decode failed');
      },
    });
    expect('error' in result && result.error).toContain('could not be read as an image');
  });

  it('accepts a Blob with no type — a clipboard paste often has none', async () => {
    const result = await readImageFile(new Blob(['x']), 'logo', deps(200, 200));
    expect('error' in result).toBe(false);
  });
});

describe('clipboard', () => {
  function transfer(items: Array<{ kind: string; type: string; file?: File }>): DataTransfer {
    return {
      items: items.map((i) => ({ kind: i.kind, type: i.type, getAsFile: () => i.file ?? null })),
      files: [],
    } as unknown as DataTransfer;
  }

  it('finds the first image on the clipboard', () => {
    const png = new File(['x'], 'a.png', { type: 'image/png' });
    const found = imageFromClipboard(transfer([{ kind: 'string', type: 'text/plain' }, { kind: 'file', type: 'image/png', file: png }]));
    expect(found).toBe(png);
  });

  it('returns null when there is no image, so a text paste is not swallowed', () => {
    expect(imageFromClipboard(transfer([{ kind: 'string', type: 'text/plain' }]))).toBeNull();
    expect(imageFromClipboard(null)).toBeNull();
  });

  it('falls back to `files` for a drop', () => {
    const png = new File(['x'], 'a.png', { type: 'image/png' });
    const dt = { items: [], files: [png] } as unknown as DataTransfer;
    expect(imageFromClipboard(dt)).toBe(png);
  });
});

describe('dataUriBytes', () => {
  it('estimates the payload from the base64 body, not the whole string', () => {
    // base64 carries 3 bytes per 4 characters, so the header must not be counted.
    const body = 'A'.repeat(400);
    expect(dataUriBytes(`data:image/png;base64,${body}`)).toBe(300);
  });

  it('is zero for nothing', () => {
    expect(dataUriBytes(null)).toBe(0);
    expect(dataUriBytes(undefined)).toBe(0);
    expect(dataUriBytes('not-a-data-uri')).toBe(0);
  });
});

describe('formatBytes', () => {
  it('switches to MB where a person would', () => {
    expect(formatBytes(500)).toBe('1 KB');
    expect(formatBytes(51_200)).toBe('50 KB');
    expect(formatBytes(2 * 1024 * 1024)).toBe('2.0 MB');
  });
});
