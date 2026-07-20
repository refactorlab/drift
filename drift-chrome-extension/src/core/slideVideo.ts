// Deck + narration MP3 → ONE narrated video file, entirely in-tab.
//
// THE CLOCK IS THE AUDIO. Every frame is drawn for `audioEl.currentTime`, and
// recording runs at 1× real time. The tempting alternative — step frames on a
// fast timer and encode as quickly as the CPU allows — does not work here, for
// two reasons that only show up at the end of a long render:
//   1. MediaRecorder timestamps frames by WALL CLOCK, not by how many frames you
//      pushed. Drawing 30 frames in 300ms yields 300ms of video, not 1s, so a
//      "fast" export silently produces a wrong-speed clip.
//   2. The audio track has to come from somewhere. Muxing narration in after the
//      fact would need a full MP4 remuxer; taking it from a live
//      MediaStreamAudioDestinationNode is free and perfectly in sync — because
//      the same element that feeds the muxer is the one driving the frames.
// So an N-minute deck takes N minutes to export. That is the honest cost of
// getting sync right without shipping ffmpeg.wasm, and the progress bar reports
// it truthfully.
//
// Nothing here is unit-tested (it needs a real canvas, MediaRecorder, and
// WebAudio); the parts worth testing — timing, layout, icon resolution — are
// pure and live in their own modules. `pickVideoMime` is the exception.

import { renderFrame, STAGE_WIDTH, STAGE_HEIGHT, FPS, type TimedSlide, type RenderAssets } from './slideRender';

export interface VideoProgress {
  /** 0..1 of the deck rendered so far. */
  fraction: number;
  /** Human-readable status line. */
  message: string;
  /** Seconds of video produced so far. */
  seconds: number;
}

export interface ExportVideoOptions {
  /** The 1280×720 canvas to draw into. May be offscreen (never attached).  */
  canvas: HTMLCanvasElement;
  slides: TimedSlide[];
  assets: RenderAssets;
  /** The narration produced by ttsBatch.synthesizeToMp3. */
  audio: Blob;
  /** Play the narration aloud while exporting. Default false — a silent,
   *  background-friendly export is what you want for a 20-minute deck. */
  monitor?: boolean;
  onProgress?: (p: VideoProgress) => void;
  signal?: AbortSignal;
}

export interface VideoResult {
  blob: Blob;
  /** 'mp4' or 'webm' — whatever the browser could actually encode. */
  extension: string;
  mimeType: string;
  bytes: number;
  durationSeconds: number;
}

/** Candidate containers, best first. Chrome encodes H.264 in MP4 directly;
 *  everything else falls back to WebM, which every Chromium build supports. */
const MIME_CANDIDATES = [
  'video/mp4;codecs=h264,mp4a.40.2',
  'video/mp4;codecs=avc1.42E01E,mp4a.40.2',
  'video/mp4',
  'video/webm;codecs=h264,opus',
  'video/webm;codecs=vp9,opus',
  'video/webm;codecs=vp8,opus',
  'video/webm',
];

/**
 * First container this browser can actually encode. `isSupported` is injected so
 * the choice is testable without a MediaRecorder.
 */
export function pickVideoMime(
  isSupported: (m: string) => boolean = (m) => typeof MediaRecorder !== 'undefined' && MediaRecorder.isTypeSupported(m),
  candidates: string[] = MIME_CANDIDATES,
): string | null {
  return candidates.find((m) => {
    try {
      return isSupported(m);
    } catch {
      return false;
    }
  }) ?? null;
}

/** Container mime → the file extension a user expects. */
export function extensionFor(mime: string): string {
  return mime.includes('mp4') ? 'mp4' : 'webm';
}

/** Total run length of the deck — the last slide's end. */
export function deckDuration(slides: Pick<TimedSlide, 'end'>[]): number {
  return slides.length ? slides[slides.length - 1].end : 0;
}

function fail(message: string): never {
  throw new Error(message);
}

/**
 * Record the deck to a video file with the narration muxed in.
 *
 * Resolves with the finished blob. Rejects with an AbortError if `signal` fires,
 * after tearing down the recorder, the audio element and the WebAudio graph — a
 * cancelled export must not leave a decoder running in the background.
 */
export async function exportDeckVideo(opts: ExportVideoOptions): Promise<VideoResult> {
  const { canvas, slides, assets, audio, onProgress, signal } = opts;
  if (!slides.length) fail('Nothing to export — the deck is empty.');
  if (typeof MediaRecorder === 'undefined') fail('This browser has no MediaRecorder, so video export is unavailable.');

  const mimeType = pickVideoMime();
  if (!mimeType) fail('This browser cannot encode video (no supported MediaRecorder format).');

  canvas.width = STAGE_WIDTH;
  canvas.height = STAGE_HEIGHT;
  const ctx = canvas.getContext('2d', { alpha: false });
  if (!ctx) fail('Could not get a 2D drawing context.');

  const total = deckDuration(slides);
  onProgress?.({ fraction: 0, message: 'Preparing the encoder…', seconds: 0 });

  // ── Wire the audio graph ───────────────────────────────────────────────
  const audioUrl = URL.createObjectURL(audio);
  const audioEl = new Audio(audioUrl);
  audioEl.preload = 'auto';

  const AudioCtor: typeof AudioContext =
    window.AudioContext ?? (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
  const audioCtx = new AudioCtor();
  const sourceNode = audioCtx.createMediaElementSource(audioEl);
  const destNode = audioCtx.createMediaStreamDestination();
  sourceNode.connect(destNode);
  // Only route to the speakers when monitoring; otherwise the export is silent
  // but the element still plays (and currentTime still advances), which is all
  // the frame clock needs.
  if (opts.monitor) sourceNode.connect(audioCtx.destination);

  const videoStream = canvas.captureStream(FPS);
  const stream = new MediaStream([...videoStream.getVideoTracks(), ...destNode.stream.getAudioTracks()]);

  const recorder = new MediaRecorder(stream, { mimeType, videoBitsPerSecond: 6_000_000 });
  const chunks: Blob[] = [];
  recorder.ondataavailable = (e) => {
    if (e.data.size > 0) chunks.push(e.data);
  };

  let rafId = 0;
  const cleanup = () => {
    cancelAnimationFrame(rafId);
    audioEl.pause();
    audioEl.src = '';
    URL.revokeObjectURL(audioUrl);
    stream.getTracks().forEach((t) => t.stop());
    videoStream.getTracks().forEach((t) => t.stop());
    void audioCtx.close().catch(() => {});
  };

  try {
    // Draw frame 0 BEFORE recording starts so the video never opens on a blank
    // canvas (captureStream emits whatever is there the instant it is asked).
    renderFrame(ctx, slides, 0, assets);

    await new Promise<void>((resolve, reject) => {
      audioEl.onloadedmetadata = () => resolve();
      audioEl.onerror = () => reject(new Error('Could not decode the narration audio.'));
      // A blob that is already buffered may never fire the event.
      if (audioEl.readyState >= 1) resolve();
    });

    if (audioCtx.state === 'suspended') await audioCtx.resume();

    const finished = new Promise<Blob>((resolve, reject) => {
      recorder.onstop = () => resolve(new Blob(chunks, { type: mimeType }));
      recorder.onerror = () => reject(new Error('The video encoder failed mid-render.'));
    });

    recorder.start(1000); // flush a chunk per second, so memory stays flat
    await audioEl.play();

    const onAbort = () => {
      if (recorder.state !== 'inactive') recorder.stop();
      audioEl.pause();
    };
    signal?.addEventListener('abort', onAbort, { once: true });

    // ── The frame loop ───────────────────────────────────────────────────
    // rAF is throttled when the tab is hidden, which would starve the canvas
    // stream — so the loop also nudges the stream via requestFrame() when the
    // track supports it, keeping a backgrounded export alive.
    const track = videoStream.getVideoTracks()[0] as CanvasCaptureMediaStreamTrack | undefined;
    let lastReport = -1;

    const tick = () => {
      if (signal?.aborted) return;
      const t = audioEl.currentTime;
      renderFrame(ctx, slides, t, assets);
      track?.requestFrame?.();

      if (t - lastReport >= 0.25) {
        lastReport = t;
        onProgress?.({
          fraction: total > 0 ? Math.min(1, t / total) : 0,
          message: `Recording ${Math.floor(t)}s of ${Math.round(total)}s…`,
          seconds: t,
        });
      }

      // Stop on the audio ending OR on running past the deck, whichever first.
      if (audioEl.ended || t >= total) {
        if (recorder.state !== 'inactive') recorder.stop();
        return;
      }
      rafId = requestAnimationFrame(tick);
    };
    rafId = requestAnimationFrame(tick);

    const blob = await finished;
    signal?.removeEventListener('abort', onAbort);

    if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');

    onProgress?.({ fraction: 1, message: 'Finalising the video…', seconds: total });
    return {
      blob,
      extension: extensionFor(mimeType),
      mimeType,
      bytes: blob.size,
      durationSeconds: total,
    };
  } finally {
    cleanup();
  }
}
