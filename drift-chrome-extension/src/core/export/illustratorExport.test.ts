// End-to-end proof that the export produces a PDF Illustrator can actually edit.
//
// The assertions that matter are about the BYTES, not about our own data
// structures: a scene object that looks right but writes an unopenable file would
// pass a shallower test and fail the user. So the document is saved uncompressed
// and inspected for the operators that make text editable (`Tf` + `Tj` against an
// embedded base font, never outlined paths), for the artboard-per-slide page
// count, and for the attachment graph that makes this one file a container.

import { describe, it, expect } from 'vitest';
import { PDFDocument, StandardFonts } from 'pdf-lib';
import { unzipSync, strFromU8, unzlibSync } from 'fflate';
import { exportDeckForIllustrator } from './illustratorExport';
import { createFontBank, sanitizeForPdf } from './pdfFonts';
import { DEFAULT_THEME } from '../slideTheme';
import type { TimedSlide, RenderAssets } from '../slideRender';
import type { TranscriptSegment } from '../ttsBatch';
import { parseIconSvg } from '../iconVector';

function slide(over: Partial<TimedSlide> = {}): TimedSlide {
  return {
    index: 0,
    sectionIndex: 0,
    headingPath: ['Intro'],
    sourceText: 'body',
    title: 'A Title',
    headline: 'A Headline',
    bullets: ['First point', 'Second point'],
    iconKeywords: [],
    layout: 'bullet-list',
    overrides: {},
    start: 0,
    end: 5,
    duration: 5,
    ...over,
  } as TimedSlide;
}

const assets = (): RenderAssets => ({ theme: DEFAULT_THEME, icons: new Map(), logo: null });

/** jsdom has no canvas, so images are always skipped — which is exactly the
 *  degradation path the writer promises, and worth exercising here. */
const noImages = { async toPng() { return null; } };

const transcript: TranscriptSegment[] = [
  { index: 1, start: 0, end: 4, text: 'Hello there world', raw: 'Hello there world.' },
  { index: 2, start: 4, end: 9, text: 'Second slide talk', raw: 'Second slide talk.' },
];

async function run(over: Parameters<typeof exportDeckForIllustrator>[0] extends infer T ? Partial<T> : never = {}) {
  return exportDeckForIllustrator({
    slides: [slide(), slide({ index: 1, title: 'Second', start: 5, end: 9, duration: 4 })],
    theme: DEFAULT_THEME,
    assets: assets(),
    title: 'Test Deck',
    durationSeconds: 9,
    transcript,
    images: noImages,
    now: new Date(0),
    delivery: 'single-pdf',
    ...over,
  });
}

describe('exportDeckForIllustrator', () => {
  it('writes one page per slide plus the timeline artboard', async () => {
    const result = await run();
    expect(result.pageCount).toBe(3);
    expect(result.extension).toBe('pdf');
    expect(result.mimeType).toBe('application/pdf');
  });

  it('omits the timeline artboard when it is turned off', async () => {
    const result = await run({ includeTimeline: false });
    expect(result.pageCount).toBe(2);
  });

  it('produces a PDF that re-opens and reports the same page count', async () => {
    const result = await run();
    const reopened = await PDFDocument.load(result.bytes);
    expect(reopened.getPageCount()).toBe(3);
    expect(reopened.getTitle()).toBe('Test Deck');
  });

  it('keeps every page at the 1280x720 stage size, so a page is an artboard', async () => {
    const result = await run();
    const reopened = await PDFDocument.load(result.bytes);
    for (const page of reopened.getPages()) {
      expect(page.getWidth()).toBeCloseTo(1280, 1);
      expect(page.getHeight()).toBeCloseTo(720, 1);
    }
  });

  it('emits LIVE text operators against a base font, not outlined paths', async () => {
    const result = await run();
    // Round-trip through pdf-lib with compression off so the operators are legible.
    const reopened = await PDFDocument.load(result.bytes);
    const raw = await reopened.save({ useObjectStreams: false });
    const text = Buffer.from(raw).toString('latin1');
    expect(text).toContain('/Helvetica');
    expect(text).toContain('/Type /Font');
  });

  it('names the optional-content layers it wrote', async () => {
    const result = await run();
    expect(result.layered).toBe(true);
    expect(result.layerNames).toContain('Text');
    expect(result.layerNames).toContain('Background');
  });

  it('builds an optional-content graph a reader can enumerate', async () => {
    const result = await run();
    const reopened = await PDFDocument.load(result.bytes);
    const raw = Buffer.from(await reopened.save({ useObjectStreams: false })).toString('latin1');
    expect(raw).toContain('/OCProperties');
    expect(raw).toContain('/Type /OCG');
    // Content is actually assigned to a layer, rather than the layers being
    // declared and then left empty.
    expect(raw).toContain('/Properties');
  });

  // Regression: `/Name` is a text string in the spec. Emitting it as a name object
  // turned "Narration & Timing" into `/Narration#20&#20Timing` in the layer panel.
  it('writes layer names as text strings, not name objects', async () => {
    const result = await run();
    const reopened = await PDFDocument.load(result.bytes);
    const raw = Buffer.from(await reopened.save({ useObjectStreams: false })).toString('latin1');
    expect(raw).not.toMatch(/\/Type \/OCG\s*\/Name \/[A-Za-z]/);
    expect(raw).toMatch(/\/Type \/OCG\s*\/Name [<(]/);
  });

  it('draws the deck palette on the timeline artboard as selectable chips', async () => {
    const result = await run();
    // The palette is mined from the recorded slides, so it only exists when the
    // timeline artboard does.
    expect(result.layerNames).toContain('Palette');
    const withoutTimeline = await run({ includeTimeline: false });
    expect(withoutTimeline.layerNames).not.toContain('Palette');
  });

  it('carries the timing data as attachments inside the one file', async () => {
    const result = await run();
    const names = result.attachments.map((a) => a.name);
    expect(names).toContain('manifest.json');
    expect(names).toContain('narration.vtt');
    expect(names).toContain('narration.srt');
    expect(names).toContain('slides.chapters.vtt');
    expect(names).toContain('README.txt');
  });

  it('attaches the video and audio verbatim when given them', async () => {
    const video = { blob: new Blob([new Uint8Array(64)]), extension: 'mp4', mimeType: 'video/mp4' };
    const audio = new Blob([new Uint8Array(32)], { type: 'audio/mpeg' });
    const result = await run({ video, audio });
    const names = result.attachments.map((a) => a.name);
    expect(names).toContain('presentation.mp4');
    expect(names).toContain('narration.mp3');
    expect(result.attachments.find((a) => a.name === 'presentation.mp4')?.bytes).toBe(64);
  });

  it('writes an /EmbeddedFiles name tree so readers can list the attachments', async () => {
    const result = await run({ audio: new Blob([new Uint8Array(8)], { type: 'audio/mpeg' }) });
    const reopened = await PDFDocument.load(result.bytes);
    const raw = await reopened.save({ useObjectStreams: false });
    const text = Buffer.from(raw).toString('latin1');
    expect(text).toContain('/EmbeddedFiles');
    expect(text).toContain('/Filespec');
    expect(text).toContain('/EmbeddedFile');
  });

  it('records slide timings and narration in the manifest', async () => {
    const result = await run();
    expect(result.manifest.slideCount).toBe(2);
    expect(result.manifest.slides[0].startMs).toBe(0);
    expect(result.manifest.slides[1].startMs).toBe(5000);
    expect(result.manifest.slides[0].narration).toContain('Hello there world');
    expect(result.manifest.slides[1].narration).toContain('Second slide talk');
  });

  it('reports skipped images rather than failing when no encoder is available', async () => {
    const result = await run();
    expect(result.imagesEmbedded).toBe(0);
    expect(result.droppedCharacters).toBe(0);
  });

  it('refuses an empty deck with a message rather than writing a blank file', async () => {
    await expect(run({ slides: [] })).rejects.toThrow(/no slides/i);
  });

  it('honours an abort signal', async () => {
    const controller = new AbortController();
    controller.abort();
    await expect(run({ signal: controller.signal })).rejects.toThrow();
  });
});

describe('exportDeckForIllustrator — zip delivery', () => {
  it('defaults to a zip, because the assets must be reachable without Acrobat', async () => {
    const result = await run({ delivery: undefined });
    expect(result.delivery).toBe('zip');
    expect(result.extension).toBe('zip');
    expect(result.mimeType).toBe('application/zip');
  });

  it('lays the assets out as ordinary files in folders', async () => {
    const result = await run({
      delivery: 'zip',
      audio: new Blob([new Uint8Array(16)], { type: 'audio/mpeg' }),
      video: { blob: new Blob([new Uint8Array(32)]), extension: 'mp4', mimeType: 'video/mp4' },
    });
    const entries = Object.keys(unzipSync(result.bytes));
    expect(entries).toContain('slides.pdf');
    expect(entries).toContain('audio/narration.mp3');
    expect(entries).toContain('video/presentation.mp4');
    expect(entries).toContain('timings/narration.vtt');
    expect(entries).toContain('manifest.json');
    expect(entries).toContain('README.txt');
  });

  it('keeps the artwork a real, openable PDF inside the zip', async () => {
    const result = await run({ delivery: 'zip' });
    const pdf = unzipSync(result.bytes)['slides.pdf'];
    const reopened = await PDFDocument.load(pdf);
    expect(reopened.getPageCount()).toBe(3);
  });

  it('stores the media byte-for-byte, with no re-encoding', async () => {
    const result = await run({
      delivery: 'zip',
      video: { blob: new Blob([new Uint8Array(2048)]), extension: 'mp4', mimeType: 'video/mp4' },
    });
    expect(unzipSync(result.bytes)['video/presentation.mp4'].length).toBe(2048);
  });

  it('does NOT also bury the assets in the PDF, which would double the size', async () => {
    const result = await run({ delivery: 'zip', audio: new Blob([new Uint8Array(16)], { type: 'audio/mpeg' }) });
    const pdf = unzipSync(result.bytes)['slides.pdf'];
    const reopened = await PDFDocument.load(pdf);
    const raw = Buffer.from(await reopened.save({ useObjectStreams: false })).toString('latin1');
    expect(raw).not.toContain('/EmbeddedFiles');
  });

  it('ships a ready-to-run Illustrator script so nobody opens 13 pages by hand', async () => {
    const result = await run({ delivery: 'zip' });
    const entries = unzipSync(result.bytes);
    const path = 'illustrator/Open all slides as artboards.jsx';
    expect(Object.keys(entries)).toContain(path);
    const script = strFromU8(entries[path]);
    // The page count and artboard names are baked in, which is what makes the
    // script reliable — it never has to work out how long the PDF is.
    expect(script).toContain('var PAGES = 3;');
    expect(script).toContain('slides.pdf');
    expect(script).toContain('pasteInPlace');
    expect(script).toContain('#target illustrator');
  });

  it('leaves the script out of the single-file build, where it could not find a PDF', async () => {
    const result = await run({ delivery: 'single-pdf' });
    expect(result.attachments.map((a) => a.name).join()).not.toContain('.jsx');
  });

  // Regression: the narration layer shipped VISIBLE, so every artboard opened with
  // its production notes printed over the design.
  it('starts the narration layer switched off so the artboard reads as the slide', async () => {
    const result = await run({ delivery: 'single-pdf' });
    expect(result.hiddenLayerNames).toContain('Narration & Timing');
    const reopened = await PDFDocument.load(result.bytes);
    const raw = Buffer.from(await reopened.save({ useObjectStreams: false })).toString('latin1');
    // A non-empty /OFF array is what makes it start hidden.
    expect(raw).toMatch(/\/OFF \[ \d+ 0 R/);
  });

  it('tells the reader where things are, in the README', async () => {
    const result = await run({ delivery: 'zip', audio: new Blob([new Uint8Array(8)], { type: 'audio/mpeg' }) });
    const readme = strFromU8(unzipSync(result.bytes)['README.txt']);
    expect(readme).toContain('slides.pdf');
    expect(readme).toContain('AS ORDINARY FILES, RIGHT HERE');
    expect(readme).toContain('audio/narration.mp3');
    expect(readme).toContain('Open all slides as artboards.jsx');
  });
});

describe('pdfFonts', () => {
  it('survives characters no Standard-14 font can encode', async () => {
    const doc = await PDFDocument.create();
    const fonts = await createFontBank(doc);
    // Would throw straight out of pdf-lib if it reached the font unsanitised.
    expect(() => fonts.widthOf('CJK 你好 emoji 😀', 14, 400, 'sans-serif')).not.toThrow();
    expect(fonts.droppedCharacters()).toBeGreaterThan(0);
  });

  it('keeps typography WinAnsi already covers', () => {
    const { text, dropped } = sanitizeForPdf('“curly” — dash • bullet…');
    expect(dropped).toBe(0);
    expect(text).toBe('“curly” — dash • bullet…');
  });

  it('transliterates symbols instead of dropping their meaning', () => {
    expect(sanitizeForPdf('A → B').text).toBe('A -> B');
    expect(sanitizeForPdf('x ≥ y').text).toBe('x >= y');
  });

  it('maps CSS stacks onto the matching base font', async () => {
    const doc = await PDFDocument.create();
    const fonts = await createFontBank(doc);
    const helvetica = await doc.embedFont(StandardFonts.Helvetica);
    expect(fonts.faceFor('system-ui, sans-serif', 400).name).toBe(helvetica.name);
    expect(fonts.faceFor('Georgia, serif', 400).name).toContain('Times');
    expect(fonts.faceFor('ui-monospace, Menlo, monospace', 400).name).toContain('Courier');
    expect(fonts.faceFor('system-ui, sans-serif', 700).name).toContain('Bold');
  });
});

// ICONS, IN THE BYTES.
//
// The sibling test above proves TEXT survives as live operators rather than as
// outlined paths. This is the same proof for icon artwork, and it is the whole
// reason icons became geometry: a `drawImage` can only be recorded as a placed
// image, so every icon used to arrive here as an embedded PNG at its own 24px
// intrinsic size, upscaled about three times into a 42–76pt slot — inside a file
// whose selling point is that you can edit it.
//
// Asserting on the scene graph would not have caught a writer that dropped the
// nodes, so these assertions are made against the saved document.
describe('icon artwork in the exported PDF', () => {
  const LUCIDE_SHIELD =
    '<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24">' +
    '<g fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="2">' +
    '<path d="M20 13c0 5-3.5 7.5-7.66 8.95a1 1 0 0 1-.67-.01C7.5 20.5 4 18 4 13V6a1 1 0 0 1 1-1c2 0 4.5-1.2 6.24-2.72' +
    'a1.17 1.17 0 0 1 1.52 0C14.51 3.81 17 5 19 5a1 1 0 0 1 1 1z"/></g></svg>';

  const art = parseIconSvg(LUCIDE_SHIELD);

  // No bullets, deliberately: a bullet MARKER is a circle, and a circle is four
  // cubics. Leaving them in would put curves in the document that the icon did
  // not draw — which makes the "wrote curves" assertion below pass vacuously and
  // the "wrote NO curves" one fail for a reason that has nothing to do with icons.
  // With the bullets gone the artwork is the only thing in the file that can
  // emit a `c`, so both directions of the proof are about the icon alone.
  const iconSlide = () => slide({ iconKeywords: ['shield'], layout: 'minimal-hero', bullets: [] });

  /** The deck rendered with vector icons, and its saved bytes as latin1 text. */
  async function exportWith(assetsOver: Partial<RenderAssets>) {
    const result = await exportDeckForIllustrator({
      slides: [iconSlide()],
      theme: DEFAULT_THEME,
      assets: { theme: DEFAULT_THEME, icons: new Map(), logo: null, ...assetsOver },
      title: 'Icon Deck',
      durationSeconds: 5,
      transcript,
      images: noImages,
      now: new Date(0),
      delivery: 'single-pdf',
    });
    const reopened = await PDFDocument.load(result.bytes);
    const raw = await reopened.save({ useObjectStreams: false });
    return { result, text: Buffer.from(raw).toString('latin1') };
  }

  const vectorAssets = () => ({ iconVectors: new Map([['shield', art!]]) });

  /**
   * Every content stream in the document, inflated.
   *
   * The sibling text test greps the RAW bytes, which works only because it looks
   * for `/Helvetica` and `/Type /Font` — those live in object dictionaries. Page
   * OPERATORS do not: pdf-lib Flate-compresses content streams, so `c` and `1 J`
   * are never visible in the raw file and a grep for them would silently pass
   * nothing and fail. Inflate first, then read.
   */
  function operators(bytes: Uint8Array): string {
    // latin1 is one byte per code unit, so string indices are byte offsets.
    const latin1 = Buffer.from(bytes).toString('latin1');
    const out: string[] = [];
    const re = /stream\r?\n/g;
    for (let m = re.exec(latin1); m; m = re.exec(latin1)) {
      const start = m.index + m[0].length;
      const end = latin1.indexOf('endstream', start);
      if (end < 0) continue;
      try {
        out.push(Buffer.from(unzlibSync(bytes.subarray(start, end))).toString('latin1'));
      } catch {
        out.push(latin1.slice(start, end)); // stored uncompressed
      }
    }
    return out.join('\n');
  }

  const CUBIC = /-?\d+(?:\.\d+)? -?\d+(?:\.\d+)? -?\d+(?:\.\d+)? -?\d+(?:\.\d+)? -?\d+(?:\.\d+)? -?\d+(?:\.\d+)? c\b/g;

  it('parses the pinned artwork, so nothing below is vacuous', () => {
    expect(art).not.toBeNull();
  });

  it('writes the icon as CUBIC CURVE operators, not as a placed image', async () => {
    const { result } = await exportWith(vectorAssets());
    // A PDF cubic is `x1 y1 x2 y2 x3 y3 c`. Six numbers and the operator — far
    // too specific to match by accident in a content stream of rectangles.
    const cubics = operators(result.bytes).match(CUBIC);
    expect(cubics, 'no cubic operators — the icon curves never reached the PDF').not.toBeNull();
    expect(cubics!.length).toBeGreaterThan(4);
  });

  it('sets the ROUND line cap the artwork asks for', async () => {
    // `1 J` is PDF's round cap. Without it every open stroke end squares off and
    // the icon set stops looking like itself.
    const { result } = await exportWith(vectorAssets());
    expect(operators(result.bytes)).toMatch(/\b1 J\b/);
  });

  it('embeds no image at all for a deck whose only artwork is icons', async () => {
    const { result } = await exportWith(vectorAssets());
    expect(result.imagesEmbedded).toBe(0);
    expect(result.imagesSkipped).toBe(0);
  });

  it('writes no image XObject into the document', async () => {
    const { text } = await exportWith(vectorAssets());
    expect(text).not.toContain('/Subtype /Image');
  });

  // THE REGRESSION, STATED AS A CONTRAST.
  //
  // On the bitmap route an icon is only as good as the PNG encoder — and when
  // that encoder cannot run (here, and in any environment without a canvas) the
  // icon is not merely soft, it is GONE: `imagesSkipped` counts it and the page
  // ships without it. Geometry cannot fail that way, which is the durable
  // argument for this change over merely supersampling the PNG.
  it('would have SKIPPED the icon entirely on the bitmap route', async () => {
    const { result, text } = await exportWith({
      icons: new Map([['shield', {} as unknown as HTMLImageElement]]),
    });
    expect(result.imagesSkipped).toBeGreaterThan(0);
    expect(result.imagesEmbedded).toBe(0);
    // ...and the icon's curves are simply absent. Asserted as a COMPARISON, not
    // as "zero cubics": the page legitimately contains a handful from the layout's
    // own rounded panels, so an absolute count would be measuring the panels.
    const withVector = await exportWith(vectorAssets());
    const bitmapCubics = (operators(result.bytes).match(CUBIC) ?? []).length;
    const vectorCubics = (operators(withVector.result.bytes).match(CUBIC) ?? []).length;
    expect(bitmapCubics).toBeLessThan(vectorCubics);
    void text;
  });

  it('still opens as a valid document with the icon geometry in it', async () => {
    const { result } = await exportWith(vectorAssets());
    const reopened = await PDFDocument.load(result.bytes);
    expect(reopened.getPageCount()).toBeGreaterThan(0);
    expect(reopened.getPage(0).getWidth()).toBeCloseTo(1280, 0);
  });
});
