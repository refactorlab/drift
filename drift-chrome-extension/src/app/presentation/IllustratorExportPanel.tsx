// The Illustrator export, as a self-contained panel.
//
// It lives in its own component rather than as another branch inside the export
// tab because it owns real state — four options, its own progress, and a result
// summary that persists after the run — and folding that into PresentationTool
// would have added a fifth concern to a component that already has four.
//
// The one piece of UX worth defending: the panel says out loud that Illustrator
// cannot play the audio or video. Users ask for "everything editable in
// Illustrator", and the honest answer has a caveat in it. Putting that caveat in
// front of the button, next to what we DO provide instead, is much kinder than
// letting someone discover it after a two-minute export.

import { useState } from 'react';
// TYPE-only: pulling the exporter in eagerly would drag pdf-lib (~465 KB) into the
// main bundle for every user, including the ones who never open this tab. The
// implementation is imported dynamically inside `run`, which puts it in its own
// chunk fetched on first use — the same pattern the TTS worker uses for its models.
import type { IllustratorExportResult } from '../../core/export/illustratorExport';
import type { DeliveryFormat } from '../../core/export/deliveryPackage';
import { createCanvasImageEncoder } from '../../core/export/canvasImageEncoder';
import { saveTextFile } from '../../core/saveFile';
import type { RenderAssets, TimedSlide } from '../../core/slideRender';
import type { DeckTheme } from '../../core/slideTheme';
import type { SectionAudio, TranscriptSegment } from '../../core/ttsBatch';
import { ProgressBar, Segmented, Toggle } from '../../ui/controls';
import { CheckCircleIcon, ChevronDownIcon, ChevronRightIcon, DownloadIcon } from '../../ui/icons';

export interface IllustratorExportPanelProps {
  slides: TimedSlide[];
  theme: DeckTheme;
  assets: RenderAssets;
  transcript: TranscriptSegment[];
  audio: Blob | null;
  /** Retained PCM — absent for older decks, which disables stems. */
  pcm: SectionAudio[] | null;
  durationSeconds: number;
  baseName: string;
  title: string;
  /** The detached 1280×720 canvas the encoders draw into, shared with the video
   *  export so a run here does not allocate a second one. */
  getExportCanvas: () => HTMLCanvasElement;
  /** True while another export owns the panel. */
  busy: boolean;
  onBusyChange: (busy: boolean) => void;
}

interface Options {
  narration: boolean;
  timeline: boolean;
  stems: boolean;
  video: boolean;
  delivery: DeliveryFormat;
}

/** The video is OFF by default. Encoding the deck is by far the slowest thing
 *  this panel can do — minutes against seconds — and someone exporting artwork to
 *  redesign in Illustrator usually does not want to wait for a render they are
 *  about to replace. Opting in is one click. */
const DEFAULT_OPTIONS: Options = {
  narration: true,
  timeline: true,
  stems: true,
  video: false,
  // Folder by default: both formats are one download, but only this one leaves the
  // MP3s a drag away. Pulling audio out of a PDF needs Acrobat and a panel most
  // people never find, and Illustrator cannot do it at all.
  delivery: 'zip',
};

export function IllustratorExportPanel({
  slides,
  theme,
  assets,
  transcript,
  audio,
  pcm,
  durationSeconds,
  baseName,
  title,
  getExportCanvas,
  busy,
  onBusyChange,
}: IllustratorExportPanelProps) {
  const [options, setOptions] = useState<Options>(DEFAULT_OPTIONS);
  const [progress, setProgress] = useState<{ fraction: number; message: string } | null>(null);
  const [result, setResult] = useState<IllustratorExportResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [warning, setWarning] = useState<string | null>(null);
  const [abort, setAbort] = useState<AbortController | null>(null);
  // Options stay FOLDED. The defaults are right for almost everyone, and a panel
  // that opens with four checkboxes and four hint lines reads as a configuration
  // chore rather than a one-click export.
  const [optionsOpen, setOptionsOpen] = useState(false);

  const running = progress !== null;
  const stemsAvailable = !!pcm?.length;

  /**
   * Render the deck to a video for attaching.
   *
   * Same two-path strategy as the standalone video export — WebCodecs when the
   * browser has it, real-time MediaRecorder otherwise — because a deck that can
   * only be encoded the slow way should still end up in the container.
   */
  async function encodeVideo(
    signal: AbortSignal,
  ): Promise<{ blob: Blob; extension: string; mimeType: string } | null> {
    if (!audio) return null;
    const [{ exportDeckVideo }, { exportDeckVideoFast, canExportFast }] = await Promise.all([
      import('../../core/slideVideo'),
      import('../../core/slideVideoFast'),
    ]);
    const args = {
      canvas: getExportCanvas(),
      slides,
      assets,
      audio,
      signal,
      onProgress: (p: { fraction: number; message: string }) =>
        // Folded into the first third of this panel's bar: the encode genuinely
        // is most of the wait, and a bar that restarts reads as a hang.
        setProgress({ fraction: p.fraction * 0.3, message: `Encoding video — ${p.message}` }),
    };
    try {
      if (await canExportFast()) {
        try {
          return await exportDeckVideoFast(args);
        } catch (e) {
          if (e instanceof DOMException && e.name === 'AbortError') throw e;
          return await exportDeckVideo(args);
        }
      }
      return await exportDeckVideo(args);
    } catch (e) {
      if (e instanceof DOMException && e.name === 'AbortError') throw e;
      // A failed encode must not lose the artwork: carry on and export without it.
      setWarning('The video could not be encoded, so it was left out. Everything else was exported.');
      return null;
    }
  }

  async function run(): Promise<void> {
    if (running || !slides.length) return;
    const controller = new AbortController();
    setAbort(controller);
    setError(null);
    setWarning(null);
    setResult(null);
    setProgress({ fraction: 0, message: 'Starting…' });
    onBusyChange(true);
    try {
      const { exportDeckForIllustrator } = await import('../../core/export/illustratorExport');

      // Encoded FIRST, because it is the long pole: doing it here keeps the one
      // progress bar honest instead of appearing to stall at the attachment step.
      const video = options.video ? await encodeVideo(controller.signal) : null;

      const exported = await exportDeckForIllustrator({
        slides,
        theme,
        assets,
        title,
        durationSeconds,
        transcript,
        audio,
        pcm,
        video,
        includeNarration: options.narration,
        includeTimeline: options.timeline,
        includeStems: options.stems && stemsAvailable,
        delivery: options.delivery,
        images: createCanvasImageEncoder(),
        signal: controller.signal,
        onProgress: setProgress,
      });
      await saveTextFile({
        suggestedName: `${baseName}.${exported.extension}`,
        data: exported.bytes,
        mime: exported.mimeType,
        description: exported.delivery === 'zip' ? 'Illustrator package' : 'Illustrator-editable PDF',
        extensions: [`.${exported.extension}`],
      });
      setResult(exported);
    } catch (e) {
      // A cancel is a choice, not a failure — it leaves no error behind.
      if (!(e instanceof DOMException && e.name === 'AbortError')) {
        setError(e instanceof Error ? e.message : String(e));
      }
    } finally {
      setProgress(null);
      setAbort(null);
      onBusyChange(false);
    }
  }

  if (running) {
    return (
      <ProgressBar
        fraction={progress.fraction}
        message={progress.message}
        detail="Building vector artboards — keep this panel open."
        action={
          <button className="btn ghost pv-reset" onClick={() => abort?.abort()}>
            Cancel
          </button>
        }
      />
    );
  }

  const formatLabel = options.delivery === 'zip' ? 'Folder (.zip)' : 'Single file (.pdf)';
  const extras = [options.narration && 'notes', options.timeline && 'timeline', options.stems && stemsAvailable && 'stems', options.video && audio && 'video'].filter(Boolean);

  return (
    <div className="pv-ai-export">
      {/* SECONDARY, not a second primary. "Export narrated video" above it is the
          deck's main output; this is a specialist hand-off. Two full-width orange
          buttons stacked give the eye no order to read them in. */}
      <button
        className="btn ghost block pv-ai-export-go"
        onClick={() => void run()}
        disabled={busy || !slides.length}
      >
        <DownloadIcon size={16} /> Export for Illustrator
      </button>

      {/* Two lines, not three paragraphs: what you get, and the one caveat that
          changes what someone does next. */}
      <p className="pv-ai-export-note">
        One artboard per slide, with live editable text, colours and images.
      </p>
      <p className="pv-ai-export-detail">
        Audio, video and timings travel alongside — Illustrator can’t play media, so they’re there for After Effects,
        Premiere and Resolve.
      </p>

      <button className="pv-disclosure" aria-expanded={optionsOpen} onClick={() => setOptionsOpen((v) => !v)}>
        <span className="pv-disclosure-caret">
          {optionsOpen ? <ChevronDownIcon size={13} /> : <ChevronRightIcon size={13} />}
        </span>
        Export options
        {/* Collapsed, the control still has to say what it is set to — otherwise
            folding the options away just hides state. */}
        {!optionsOpen && (
          <span className="pv-disclosure-value">
            {formatLabel}
            {extras.length ? ` · ${extras.join(', ')}` : ''}
          </span>
        )}
      </button>

      {optionsOpen && (
        <div className="pv-ai-export-options">
          <Segmented<DeliveryFormat>
            label="Export format"
            value={options.delivery}
            onChange={(delivery) => setOptions((o) => ({ ...o, delivery }))}
            options={[
              { id: 'zip', label: 'Folder (.zip)' },
              { id: 'single-pdf', label: 'Single file (.pdf)' },
            ]}
          />
          <p className="pv-ai-export-detail">
            {options.delivery === 'zip'
              ? 'slides.pdf plus audio/, video/ and timings/ as ordinary files — drag them straight into Premiere or After Effects.'
              : 'Everything inside one PDF. Tidier, but the audio and video need Acrobat’s Attachments panel to get back out.'}
          </p>

          <Toggle checked={options.narration} onChange={(narration) => setOptions((o) => ({ ...o, narration }))}>
            Narration &amp; timing layer
            <small>Each slide’s script and in/out times, on their own layer. Starts hidden.</small>
          </Toggle>
          <Toggle checked={options.timeline} onChange={(timeline) => setOptions((o) => ({ ...o, timeline }))}>
            Audio timeline artboard
            <small>A final artboard plotting every slide against the narration.</small>
          </Toggle>
          <Toggle
            checked={options.stems && stemsAvailable}
            onChange={(stems) => setOptions((o) => ({ ...o, stems }))}
            disabled={!stemsAvailable}
          >
            Per-slide audio stems
            <small>
              {stemsAvailable
                ? 'One MP3 per slide, cut sample-exact for re-editing.'
                : 'Unavailable — this deck’s raw audio is no longer in the library.'}
            </small>
          </Toggle>
          <Toggle
            checked={options.video && !!audio}
            onChange={(video) => setOptions((o) => ({ ...o, video }))}
            disabled={!audio}
          >
            Include the rendered video
            <small>
              {audio
                ? 'Encodes the deck and includes the MP4. Much slower — minutes, not seconds.'
                : 'Unavailable — this deck has no narration audio to render against.'}
            </small>
          </Toggle>
        </div>
      )}

      {warning && <p className="pv-ai-export-detail">{warning}</p>}
      {error && <p className="pv-ai-export-error">Export failed: {error}</p>}
      {result && <ExportSummary result={result} />}
    </div>
  );
}

/**
 * What just happened, and the single next step.
 *
 * The filename sits on its OWN line rather than inline. As an inline chip it broke
 * the sentence across it — "Next: unzip, then drag [Open all] onto Illustrator to
 * get every slide as an / artboards.jsx] artboard in one document" — which is
 * unreadable, and it is the one string here someone has to actually recognise.
 */
function ExportSummary({ result }: { result: IllustratorExportResult }) {
  const assetBytes = result.attachments.reduce((sum, a) => sum + a.bytes, 0);
  const zipped = result.delivery === 'zip';
  const noun = zipped ? 'file' : 'attachment';
  const script = result.attachments.find((a) => a.name.endsWith('.jsx'));

  return (
    <div className="pv-ai-export-summary">
      <p>
        <CheckCircleIcon size={14} /> {result.pageCount} artboard{result.pageCount === 1 ? '' : 's'} ·{' '}
        {result.attachments.length} {noun}
        {result.attachments.length === 1 ? '' : 's'} · {formatBytes(assetBytes)}
      </p>
      {script && (
        <p className="pv-ai-export-detail">
          Unzip, then drag this onto Illustrator to open every slide as an artboard:
          <code className="pv-ai-export-path">{script.name}</code>
        </p>
      )}
      {result.imagesSkipped > 0 && (
        <p className="pv-ai-export-detail">
          {result.imagesSkipped} image{result.imagesSkipped === 1 ? '' : 's'} could not be embedded.
        </p>
      )}
      {result.droppedCharacters > 0 && (
        <p className="pv-ai-export-detail">
          {result.droppedCharacters} character{result.droppedCharacters === 1 ? '' : 's'} (emoji or non-Latin) are not
          in the PDF base fonts and were left out.
        </p>
      )}
    </div>
  );
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}
