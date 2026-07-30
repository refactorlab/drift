// The whole export, assembled: ONE .pdf that Illustrator opens as fully editable
// artwork and that physically carries the video, the audio and the timing data
// inside it.
//
// Why one file and not a zip. The two are the same bytes either way, but a zip is
// a folder you have to unpack and reason about, whereas this is a document you can
// double-click: Illustrator opens the artwork and ignores the attachments; Acrobat
// shows the attachments and previews the artwork. Nothing has to be explained.
//
// What is genuinely impossible, stated once so nobody hunts for it later:
// Illustrator has no timeline and no sound engine, so it cannot play or edit the
// MP4 or the MP3 no matter how they are packaged. The design does the next best
// thing — puts the timing on the page as editable artwork, and ships the media
// with sync data the tools that DO have timelines can read.

import { PDFDocument, AFRelationship } from 'pdf-lib';
import { STAGE_HEIGHT, STAGE_WIDTH, type RenderAssets, type TimedSlide } from '../slideRender';
import type { DeckTheme } from '../slideTheme';
import type { SectionAudio, TranscriptSegment } from '../ttsBatch';
import { buildAudioStems, stemName, type AudioStem } from './audioStems';
import { blobBytes, pdfBytes } from './bytes';
import { packageAsZip, zipPathFor, SLIDES_PDF_NAME, type DeliveryFormat, type ExportFile } from './deliveryPackage';
import { buildIllustratorScript, illustratorScriptName } from './illustratorScript';
import { buildDeckManifest, type DeckManifest } from './deckManifest';
import { createFontBank } from './pdfFonts';
import { writeScenes, type ImageEncoder } from './pdfSceneWriter';
import { buildSlideScene } from './slideSceneBuilder';
import { toChapterVtt, toSrt, toWebVtt } from './subtitles';
import { buildTimelineScene } from './timelineScene';
import type { VectorScene } from './vectorScene';

export interface ExportProgress {
  /** 0..1, or null while indeterminate. */
  fraction: number;
  message: string;
}

export interface IllustratorExportOptions {
  slides: TimedSlide[];
  theme: DeckTheme;
  assets: RenderAssets;
  title: string;
  durationSeconds: number;
  transcript?: TranscriptSegment[];
  /** The narration MP3. Attached whole, and the source of the stems' timing. */
  audio?: Blob | null;
  /** Retained PCM, when the library still has it — enables per-slide stems. */
  pcm?: SectionAudio[] | null;
  /** The rendered MP4/WebM. Attached as-is; never re-encoded. */
  video?: { blob: Blob; extension: string; mimeType: string } | null;
  /** Adds the narration/timing layer to every artboard. */
  includeNarration?: boolean;
  /** Adds the audio-timeline artboard. */
  includeTimeline?: boolean;
  /** Adds per-slide MP3 stems (requires `pcm`). */
  includeStems?: boolean;
  /** How the artwork and its assets are wrapped. Defaults to `'zip'`, because a
   *  zip is one download AND leaves the audio a drag away, where a PDF
   *  attachment needs Acrobat to get at. */
  delivery?: DeliveryFormat;
  images: ImageEncoder;
  onProgress?: (progress: ExportProgress) => void;
  signal?: AbortSignal;
  /** Injected for deterministic tests. */
  now?: Date;
}

export interface IllustratorExportResult {
  /** Explicitly ArrayBuffer-backed: `Uint8Array` became generic over its buffer in
   *  TypeScript 5.7, and the un-parameterised form is not assignable to the
   *  `BufferSource` that the file-save API takes. */
  bytes: Uint8Array<ArrayBuffer>;
  mimeType: string;
  extension: string;
  pageCount: number;
  layerNames: string[];
  /** Of those, the ones that open switched off — the annotation layers. */
  hiddenLayerNames: string[];
  layered: boolean;
  /** What ended up in the package, whether as zip entries or PDF attachments. */
  attachments: { name: string; bytes: number }[];
  delivery: DeliveryFormat;
  manifest: DeckManifest;
  /** Characters no Standard-14 font could encode; surfaced so the UI can warn. */
  droppedCharacters: number;
  imagesEmbedded: number;
  imagesSkipped: number;
}

const MANIFEST_NAME = 'manifest.json';
const NARRATION_NAME = 'narration.mp3';
const CAPTIONS_VTT = 'narration.vtt';
const CAPTIONS_SRT = 'narration.srt';
const CHAPTERS_NAME = 'slides.chapters.vtt';
const README_NAME = 'README.txt';

/**
 * Build the single-file export.
 *
 * Order matters in one place: the fonts must be embedded before any slide is
 * recorded, because the recorder measures text with them. Everything else is
 * assembled in whatever order reads best.
 */
export async function exportDeckForIllustrator(
  options: IllustratorExportOptions,
): Promise<IllustratorExportResult> {
  const { slides, theme, assets, signal, onProgress } = options;
  if (!slides.length) throw new Error('Nothing to export — this deck has no slides.');
  const delivery: DeliveryFormat = options.delivery ?? 'zip';

  const report = (fraction: number, message: string): void => onProgress?.({ fraction, message });

  report(0.02, 'Preparing document…');
  const doc = await PDFDocument.create();
  doc.setTitle(options.title);
  doc.setProducer('Drift');
  doc.setCreator('Drift presentation export');

  // The measurer the layouts will use. Embedded first for the reason above.
  const fonts = await createFontBank(doc);
  signal?.throwIfAborted();

  // ── Artboards ──────────────────────────────────────────────────────────────
  report(0.06, 'Laying out artboards…');
  const scenes: VectorScene[] = [];
  for (const [index, slide] of slides.entries()) {
    signal?.throwIfAborted();
    scenes.push(
      buildSlideScene({
        slide,
        index,
        total: slides.length,
        assets,
        measurer: fonts,
        transcript: options.transcript,
        includeNarration: options.includeNarration ?? true,
      }),
    );
    report(0.06 + 0.24 * ((index + 1) / slides.length), `Laying out slide ${index + 1} of ${slides.length}…`);
  }

  if (options.includeTimeline ?? true) {
    const timeline = buildTimelineScene({
      slides,
      theme,
      measurer: fonts,
      durationSeconds: options.durationSeconds,
      // Passed AFTER every slide is recorded, so the palette strip shows the
      // colours the deck actually painted rather than the theme's declared ones.
      slideScenes: scenes,
    });
    if (timeline) scenes.push(timeline);
  }

  // ── Pages ──────────────────────────────────────────────────────────────────
  report(0.32, 'Writing vector pages…');
  const written = await writeScenes({
    doc,
    fonts,
    scenes,
    images: options.images,
    signal,
    onPage: (done, total) => report(0.32 + 0.33 * (done / total), `Writing page ${done} of ${total}…`),
  });

  // ── Assets ─────────────────────────────────────────────────────────────────
  // Collected as plain files first, independent of how they will be delivered.
  // The zip writes them as a folder; the single-PDF path attaches the same bytes.
  const files: ExportFile[] = [];
  const add = (name: string, bytes: Uint8Array, mimeType: string, description: string): void => {
    files.push({ path: zipPathFor(name), bytes, mimeType, description });
  };

  let stems: AudioStem[] = [];
  if ((options.includeStems ?? true) && options.pcm?.length) {
    report(0.68, 'Cutting per-slide narration…');
    stems = await buildAudioStems({
      perSection: options.pcm,
      slides,
      // Required: the transcript carries the deck clock the slides are timed on.
      transcript: options.transcript,
      signal,
    });
  }

  report(0.72, 'Collecting video and audio…');
  if (options.video) {
    // Carried verbatim. Re-encoding here would throw away the encoder's work and
    // is exactly the kind of "helpful" step that loses quality silently.
    add(
      `presentation.${options.video.extension}`,
      await blobBytes(options.video.blob),
      options.video.mimeType,
      'The finished presentation video, with narration.',
    );
  }
  if (options.audio) {
    add(NARRATION_NAME, await blobBytes(options.audio), 'audio/mpeg', 'The complete narration track.');
  }
  for (const stem of stems) {
    add(stem.name, stem.bytes, 'audio/mpeg', `Narration for slide ${stem.slideIndex + 1}.`);
  }

  report(0.84, 'Collecting timings…');
  const encoder = new TextEncoder();
  if (options.transcript?.length) {
    add(CAPTIONS_VTT, encoder.encode(toWebVtt(options.transcript)), 'text/vtt', 'Narration captions (WebVTT).');
    add(CAPTIONS_SRT, encoder.encode(toSrt(options.transcript)), 'application/x-subrip', 'Narration captions (SubRip).');
  }
  add(CHAPTERS_NAME, encoder.encode(toChapterVtt(slides)), 'text/vtt', 'Slide boundaries as chapter markers.');

  const manifest = buildDeckManifest({
    slides,
    theme,
    title: options.title,
    durationSeconds: options.durationSeconds,
    transcript: options.transcript,
    stage: { width: STAGE_WIDTH, height: STAGE_HEIGHT },
    createdAt: options.now ?? new Date(),
    attachments: files.map((f) => ({ name: f.path, kind: kindOf(f.path), description: f.description })),
    stemNameFor: (index) =>
      stems.some((stem) => stem.slideIndex === index) ? stemName(index, slides.length) : undefined,
  });
  add(MANIFEST_NAME, encoder.encode(JSON.stringify(manifest, null, 2)), 'application/json', 'Slide order, timings, transitions and palette.');

  // The artboard-import script only makes sense beside the PDF it opens, so it
  // ships with the folder and is left out of the single-file build.
  if (delivery === 'zip') {
    files.push({
      path: `illustrator/${illustratorScriptName()}`,
      bytes: encoder.encode(
        buildIllustratorScript({
          pdfName: SLIDES_PDF_NAME,
          artboardNames: scenes.map((scene) => scene.title),
          width: STAGE_WIDTH,
          height: STAGE_HEIGHT,
        }),
      ),
      mimeType: 'application/javascript',
      description: 'Drag onto Illustrator to open every slide as an artboard in one document.',
    });
  }
  add(
    README_NAME,
    encoder.encode(readme(options, written.layerNames, written.hiddenLayerNames, slides.length, delivery, files)),
    'text/plain',
    'How to use this export.',
  );

  report(0.92, delivery === 'zip' ? 'Building the package…' : 'Attaching assets…');
  signal?.throwIfAborted();

  if (delivery === 'single-pdf') {
    for (const file of files) {
      signal?.throwIfAborted();
      // Flat names inside a PDF: the attachments panel is a list, not a tree, so a
      // folder prefix would just show up as part of the filename.
      await doc.attach(pdfBytes(file.bytes), basename(file.path), {
        mimeType: file.mimeType,
        description: file.description,
        creationDate: options.now ?? new Date(),
        modificationDate: options.now ?? new Date(),
        afRelationship: file.path === zipPathFor(MANIFEST_NAME) ? AFRelationship.Data : AFRelationship.Supplement,
      });
    }
  }

  // pdf-lib allocates a plain ArrayBuffer; the annotation only tells TypeScript
  // what is already true at runtime.
  const pdf = (await doc.save()) as Uint8Array<ArrayBuffer>;
  const bytes = delivery === 'zip' ? packageAsZip(pdf, files) : pdf;

  report(1, 'Done.');
  return {
    bytes,
    mimeType: delivery === 'zip' ? 'application/zip' : 'application/pdf',
    extension: delivery === 'zip' ? 'zip' : 'pdf',
    delivery,
    pageCount: written.pages,
    layerNames: written.layerNames,
    hiddenLayerNames: written.hiddenLayerNames,
    layered: written.layered,
    attachments: files.map((f) => ({
      // As the user will see it: a folder path in the zip, a flat name in Acrobat's
      // attachments list.
      name: delivery === 'zip' ? f.path : basename(f.path),
      bytes: f.bytes.length,
    })),
    manifest,
    droppedCharacters: fonts.droppedCharacters(),
    imagesEmbedded: written.imagesEmbedded,
    imagesSkipped: written.imagesSkipped,
  };
}

/** Last path segment — PDF attachment names are a flat list, not a tree. */
function basename(path: string): string {
  const cut = path.lastIndexOf('/');
  return cut === -1 ? path : path.slice(cut + 1);
}

/** Coarse asset class, for the manifest's own inventory. */
function kindOf(path: string): string {
  if (path.startsWith('audio/')) return 'audio';
  if (path.startsWith('video/')) return 'video';
  if (path.startsWith('timings/')) return path.endsWith('.srt') ? 'captions' : 'timings';
  if (path.endsWith('.json')) return 'data';
  return 'doc';
}

/**
 * The instructions that ride inside the file.
 *
 * Written as steps someone can follow rather than as a description of what we
 * built, because the two questions a recipient actually has are "how do I open
 * this" and "where did the audio go" — and the second has a caveat that is much
 * better read up front than discovered.
 */
function readme(
  options: IllustratorExportOptions,
  layerNames: string[],
  hiddenNames: string[],
  slideCount: number,
  delivery: DeliveryFormat,
  files: ExportFile[],
): string {
  const zipped = delivery === 'zip';
  const lastPage = slideCount + ((options.includeTimeline ?? true) ? 1 : 0);

  return [
    options.title,
    '='.repeat(Math.max(8, Math.min(72, options.title.length))),
    '',
    ...(zipped
      ? [
          'This folder holds the editable artwork plus every asset as its own file,',
          'so the audio and video are a drag away rather than locked inside a document.',
          '',
          '  slides.pdf      the artwork — open this in Illustrator',
          '  audio/          narration, and one MP3 per slide',
          '  video/          the finished video (if you asked for it)',
          '  timings/        captions and chapter markers',
          '  manifest.json   every slide with its exact timings',
        ]
      : [
          'ONE FILE. It is a PDF you can edit in Adobe Illustrator, and it also carries',
          'the video, the narration and the timing data inside it as attachments.',
        ]),
    '',
    '───────────────────────────────────────────────────────────────────────────',
    'OPEN IT IN ADOBE ILLUSTRATOR',
    '───────────────────────────────────────────────────────────────────────────',
    '',
    ...(zipped
      ? [
          '  EASIEST — all slides at once:',
          `     Drag  illustrator/${illustratorScriptName()}  onto the Illustrator`,
          '     application icon (or File > Scripts > Other Script…). It builds ONE',
          '     document with one named artboard per slide. Keep the script in this',
          '     folder so it can find slides.pdf beside it.',
          '',
          '  OR one slide at a time:',
          '  1. File > Open, and pick slides.pdf from this folder.',
        ]
      : ['  1. File > Open, and pick this PDF.']),
    '  2. Illustrator shows an import dialog. Choose the page you want to work on.',
    `     Pages 1-${slideCount} are the slides, in order.`,
    ...((options.includeTimeline ?? true)
      ? [`     Page ${lastPage} is the audio timeline (see "Timing" below).`]
      : []),
    '  3. Open the Layers panel (Window > Layers) to see the artwork grouped as:',
    ...(layerNames.length
      ? layerNames.map((name) => `       - ${name}${hiddenNames.includes(name) ? '   (starts hidden)' : ''}`)
      : ['       (this file was written without layers)']),
    '',
    '  WHAT YOU CAN EDIT',
    '    - Text is LIVE. Click it with the Type tool and retype it; it is not',
    '      outlines. Change the font, size, weight, tracking and colour freely.',
    '    - Backgrounds, panels, rules and badges are real vector shapes.',
    '    - Images are placed and can be moved, scaled or replaced.',
    '    - Colours are editable fills. To turn the deck palette into swatches,',
    '      select all and use the Swatches panel menu > "Add Used Colors".',
    '',
    '  GETTING EVERY SLIDE AS AN ARTBOARD IN ONE DOCUMENT',
    '    Illustrator opens a multi-page PDF one page at a time — that is its',
    '    behaviour, not a limit of this file. Options:',
    '      - Open just the pages you need (fastest for editing one slide).',
    '      - Use a "multi-page PDF to artboards" script to import them all at once.',
    '      - Or place pages into one document with File > Place, one per artboard.',
    '',
    '  FONTS: the artwork is set in the PDF base fonts (Helvetica / Times /',
    '  Courier), so it opens everywhere with no missing-font dialog. Restyle to',
    '  your brand face once and it applies to live text.',
    '',
    '───────────────────────────────────────────────────────────────────────────',
    'THE AUDIO AND THE VIDEO — READ THIS',
    '───────────────────────────────────────────────────────────────────────────',
    '',
    '  Illustrator has no timeline and no sound engine. It CANNOT play or edit the',
    '  narration or the video, whatever format they are shipped in. That is a',
    '  property of Illustrator, not of this file.',
    '',
    '  So the timing is provided three ways instead:',
    '',
    '  1. AS ARTWORK YOU CAN EDIT (inside Illustrator)',
    '     - Each slide artboard has a "Narration & Timing" layer holding that',
    '       slide\'s spoken script and its in/out times. It starts SWITCHED OFF so',
    '       the artboard reads as the slide — turn it on in the Layers panel.',
    ...((options.includeTimeline ?? true)
      ? [
          `     - Page ${lastPage} plots every slide against the narration as a bar chart,`,
          '       with timecodes — a storyboard you can restyle and present.',
        ]
      : []),
    '',
    ...(zipped
      ? [
          '  2. AS ORDINARY FILES, RIGHT HERE',
          '     No extraction step and no Acrobat: open the folder and drag what you',
          '     need straight onto a timeline.',
          ...files.map((f) => `       ${f.path}  — ${f.description}`),
        ]
      : [
          '  2. AS ATTACHMENTS INSIDE THIS PDF',
          '     Open it in Acrobat and show the Attachments panel',
          '     (View > Show/Hide > Navigation Panes > Attachments), then save each out.',
          '     Illustrator cannot extract them — if that is a nuisance, re-export',
          '     choosing the folder (.zip) format, where these are ordinary files.',
          ...files.map((f) => `       ${basename(f.path)}  — ${f.description}`),
        ]),
    '',
    '  3. FOR THE TOOLS THAT DO HAVE TIMELINES',
    '',
    '     AFTER EFFECTS (to animate the slides)',
    '       a. File > Import > File, pick this PDF, and set',
    '          Import As: "Composition - Retain Layer Sizes".',
    '          Each layer arrives as its own animatable timeline layer.',
    `       b. Import ${NARRATION_NAME} and drop it on the composition.`,
    `       c. Line the artboards up using the times in ${MANIFEST_NAME}`,
    `          (or drop ${CHAPTERS_NAME} in as markers).`,
    '       Note: After Effects reads one artboard per imported file, so import',
    '       the page you want to animate rather than the whole deck at once.',
    '',
    '     PREMIERE / RESOLVE / AUDITION (to re-cut the audio)',
    `       - ${NARRATION_NAME} is the full track; the per-slide stems are already`,
    '         trimmed to each slide, so you can replace one slide without re-cutting.',
    `       - Import ${CAPTIONS_SRT} for subtitles, or ${CHAPTERS_NAME} for markers.`,
    '',
    '───────────────────────────────────────────────────────────────────────────',
    'TIMING REFERENCE',
    '───────────────────────────────────────────────────────────────────────────',
    '',
    '  All times are seconds from the start of the narration track. The narration,',
    '  the video and the manifest all share that one clock, so a time taken from',
    '  any of them is valid in the others.',
    `  ${MANIFEST_NAME} gives every slide as start/end seconds AND startMs/endMs`,
    '  for tools that prefer integers.',
    '',
  ]
    .filter((line): line is string => line !== null)
    .join('\n');
}
