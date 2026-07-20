// FAST video export: WebCodecs + a pure-TS muxer, encoding as fast as the
// hardware allows instead of in real time.
//
// WHY THE OLD PATH WAS SLOW, AND WHY "JUST STEP THE FRAMES FASTER" DOESN'T WORK:
// MediaRecorder records a live MediaStream, and it timestamps frames by WALL
// CLOCK. If you draw 3,600 frames in 36 seconds it does not produce a 2-minute
// video — it produces a 36-second one running at 100fps, i.e. everything at 3×
// speed with the audio out of sync. That is why the reference implementation's
// `setTimeout(renderFrameStep, 10)` loop cannot work: there is no way to tell
// MediaRecorder "this frame belongs at t=41.3s".
//
// WebCodecs fixes exactly that: `VideoEncoder` takes an EXPLICIT timestamp per
// frame, so encoding speed and playback speed are completely decoupled. We hand
// mediabunny (zero-dependency TS muxer, ~5kB tree-shaken) the encoded frames plus
// the decoded narration and it writes a real MP4. Typical speed-up is 10×+.
//
// TWO OPTIMISATIONS THAT MATTER MORE THAN THE CODEC:
//
// 1. VARIABLE FRAME DURATION. A slide is only ANIMATED for its entrance — after
//    the spring settles and the staggered bullets land, the image is byte-identical
//    for the rest of its time on screen. MP4 stores a per-sample duration, so a
//    10-second slide costs ~90 animated frames plus ONE held frame, not 300. On a
//    long deck this is the difference between minutes and tens of minutes, and it
//    is lossless: the held frame is exactly what those 210 frames would have been.
//
// 2. NO CANVAS READBACK. `CanvasSource.add()` snapshots the canvas we already
//    render into, so there is no getImageData/toDataURL round-trip per frame.
//
// Falls back to the real-time MediaRecorder path (slideVideo.ts) when WebCodecs
// or a usable codec pair is missing — see `canExportFast`.

import {
  Output,
  BufferTarget,
  Mp4OutputFormat,
  WebMOutputFormat,
  CanvasSource,
  AudioBufferSource,
  getFirstEncodableVideoCodec,
  getFirstEncodableAudioCodec,
  QUALITY_HIGH,
  QUALITY_MEDIUM,
  type VideoCodec,
  type AudioCodec,
} from 'mediabunny';
import { renderFrame, STAGE_WIDTH, STAGE_HEIGHT, FPS, type TimedSlide, type RenderAssets } from './slideRender';
import type { VideoProgress, VideoResult } from './slideVideo';

/** Frames of entrance animation to render at full rate before holding a slide.
 *  Covers the spring settling plus the staggered elements landing; anything past
 *  this is a static image. Computed per deck from the theme's stagger. */
const SPRING_SETTLE_FRAMES = 75;
/** Most elements any layout staggers (bullets/cards). */
const MAX_STAGGERED_ELEMENTS = 4;

/** Keep the audio track this far ahead of the video, so the muxer interleaves
 *  without buffering the entire encoded audio stream in memory. */
const AUDIO_LEAD_SECONDS = 10;

export interface FastExportOptions {
  canvas: HTMLCanvasElement;
  slides: TimedSlide[];
  assets: RenderAssets;
  audio: Blob;
  /** Render EVERY frame at 30fps instead of holding static stretches. Larger
   *  file, much slower, visually identical — offered as an escape hatch. */
  smooth?: boolean;
  onProgress?: (p: VideoProgress) => void;
  signal?: AbortSignal;
}

/** How many frames of entrance animation a slide needs at full rate. */
export function animatedFrameCount(staggerFrames: number): number {
  return SPRING_SETTLE_FRAMES + Math.max(0, staggerFrames) * MAX_STAGGERED_ELEMENTS;
}

/**
 * The exact frame timeline for a deck: `[timestamp, duration]` pairs in seconds.
 *
 * Each slide gets full-rate frames while it animates and a single held frame for
 * its static remainder. The result tiles [0, deckEnd) with no gaps or overlaps —
 * which is what makes the MP4's sample table valid.
 *
 * Pure, so the frame-count maths is unit-tested rather than inferred from a
 * finished file.
 */
export function planFrames(
  slides: Pick<TimedSlide, 'start' | 'end'>[],
  staggerFrames: number,
  smooth = false,
): [number, number][] {
  const plan: [number, number][] = [];
  const step = 1 / FPS;
  const animFrames = smooth ? Infinity : animatedFrameCount(staggerFrames);

  for (const slide of slides) {
    const span = slide.end - slide.start;
    if (span <= 0) continue;
    const totalFrames = Math.max(1, Math.round(span * FPS));
    const animated = Math.min(totalFrames, animFrames);

    for (let f = 0; f < animated; f++) {
      const t = slide.start + f * step;
      // The last animated frame stretches to the slide's end when nothing is held.
      const isLast = f === totalFrames - 1;
      plan.push([t, isLast ? Math.max(step, slide.end - t) : step]);
    }
    // One held frame covering the static remainder.
    if (animated < totalFrames) {
      const t = slide.start + animated * step;
      plan.push([t, Math.max(step, slide.end - t)]);
    }
  }
  return plan;
}

/** Is the fast path usable in this browser? */
export async function canExportFast(): Promise<boolean> {
  if (typeof VideoEncoder === 'undefined' || typeof AudioEncoder === 'undefined') return false;
  try {
    const video = await getFirstEncodableVideoCodec(['avc', 'vp9', 'vp8', 'av1'], {
      width: STAGE_WIDTH,
      height: STAGE_HEIGHT,
    });
    return video != null;
  } catch {
    return false;
  }
}

/** Decode the narration MP3 into raw samples the muxer can re-encode. */
async function decodeAudio(blob: Blob): Promise<AudioBuffer> {
  const bytes = await blob.arrayBuffer();
  const AudioCtor: typeof AudioContext =
    window.AudioContext ?? (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
  const ctx = new AudioCtor();
  try {
    return await ctx.decodeAudioData(bytes);
  } finally {
    void ctx.close().catch(() => {});
  }
}

/** Copy a time range out of an AudioBuffer as a standalone buffer. Used to feed
 *  the muxer in chunks so encoded audio doesn't pile up while video encodes. */
function sliceAudio(source: AudioBuffer, from: number, to: number): AudioBuffer | null {
  const start = Math.max(0, Math.floor(from * source.sampleRate));
  const end = Math.min(source.length, Math.ceil(to * source.sampleRate));
  const length = end - start;
  if (length <= 0) return null;

  const out = new AudioBuffer({
    length,
    numberOfChannels: source.numberOfChannels,
    sampleRate: source.sampleRate,
  });
  for (let ch = 0; ch < source.numberOfChannels; ch++) {
    out.copyToChannel(source.getChannelData(ch).subarray(start, end), ch);
  }
  return out;
}

function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
}

/**
 * Encode the deck to a video file as fast as the machine allows, narration muxed
 * in. Rejects with an AbortError on cancel (after releasing the encoders), or a
 * plain Error when this browser can't encode — the caller should then fall back
 * to the real-time recorder.
 */
export async function exportDeckVideoFast(opts: FastExportOptions): Promise<VideoResult> {
  const { canvas, slides, assets, audio, onProgress, signal } = opts;
  if (!slides.length) throw new Error('Nothing to export — the deck is empty.');
  if (typeof VideoEncoder === 'undefined') throw new Error('This browser has no WebCodecs support.');

  canvas.width = STAGE_WIDTH;
  canvas.height = STAGE_HEIGHT;
  const ctx = canvas.getContext('2d', { alpha: false });
  if (!ctx) throw new Error('Could not get a 2D drawing context.');

  onProgress?.({ fraction: 0, message: 'Decoding the narration…', seconds: 0 });
  throwIfAborted(signal);
  const audioBuffer = await decodeAudio(audio);

  onProgress?.({ fraction: 0, message: 'Selecting a hardware encoder…', seconds: 0 });
  // Prefer H.264-in-MP4 (plays everywhere); fall back to VP9/VP8-in-WebM.
  const videoCodec: VideoCodec | null = await getFirstEncodableVideoCodec(['avc', 'vp9', 'vp8', 'av1'], {
    width: STAGE_WIDTH,
    height: STAGE_HEIGHT,
  });
  if (!videoCodec) throw new Error('No encodable video codec available.');

  const wantsMp4 = videoCodec === 'avc';
  const audioCodec: AudioCodec | null = await getFirstEncodableAudioCodec(wantsMp4 ? ['aac', 'opus'] : ['opus', 'aac'], {
    numberOfChannels: audioBuffer.numberOfChannels,
    sampleRate: audioBuffer.sampleRate,
  });

  // The container must accept BOTH codecs; MP4 only when we got H.264.
  const useMp4 = wantsMp4 && (audioCodec === 'aac' || audioCodec === 'opus');
  const format = useMp4 ? new Mp4OutputFormat({ fastStart: 'in-memory' }) : new WebMOutputFormat();
  const extension = useMp4 ? 'mp4' : 'webm';

  const output = new Output({ format, target: new BufferTarget() });
  const videoSource = new CanvasSource(canvas, {
    codec: videoCodec,
    bitrate: QUALITY_HIGH,
    keyFrameInterval: 2,
  });
  // No `frameRate` metadata on purpose: that snaps timestamps to a fixed grid,
  // which would defeat the variable-duration held frames.
  output.addVideoTrack(videoSource);

  const audioSource = audioCodec ? new AudioBufferSource({ codec: audioCodec, bitrate: QUALITY_MEDIUM }) : null;
  if (audioSource) output.addAudioTrack(audioSource);

  const plan = planFrames(slides, assets.theme.staggerFrames, opts.smooth);
  const total = slides[slides.length - 1].end;

  try {
    await output.start();

    let audioAdded = 0; // seconds of narration handed to the muxer so far
    const pumpAudio = async (upTo: number) => {
      if (!audioSource) return;
      const target = Math.min(audioBuffer.duration, upTo);
      while (audioAdded < target) {
        throwIfAborted(signal);
        const next = Math.min(target, audioAdded + AUDIO_LEAD_SECONDS);
        const chunk = sliceAudio(audioBuffer, audioAdded, next);
        if (!chunk) break;
        await audioSource.add(chunk);
        audioAdded = next;
      }
    };

    for (let i = 0; i < plan.length; i++) {
      throwIfAborted(signal);
      const [timestamp, duration] = plan[i];

      renderFrame(ctx, slides, timestamp, assets);
      // Awaiting applies the encoder's backpressure — without it a long deck
      // queues every frame at once and blows up memory.
      await videoSource.add(timestamp, duration);

      // Keep audio a little ahead of the video cursor so the muxer can interleave.
      await pumpAudio(timestamp + AUDIO_LEAD_SECONDS);

      if (i % 15 === 0 || i === plan.length - 1) {
        onProgress?.({
          fraction: plan.length ? (i + 1) / plan.length : 1,
          message: `Encoding frame ${i + 1} of ${plan.length}…`,
          seconds: timestamp,
        });
      }
    }

    await pumpAudio(audioBuffer.duration);

    onProgress?.({ fraction: 1, message: 'Writing the file…', seconds: total });
    await output.finalize();

    const buffer = output.target.buffer;
    if (!buffer) throw new Error('The muxer produced no output.');
    const blob = new Blob([buffer], { type: useMp4 ? 'video/mp4' : 'video/webm' });

    return {
      blob,
      extension,
      mimeType: blob.type,
      bytes: blob.size,
      durationSeconds: total,
    };
  } catch (e) {
    // Release encoders/workers; a cancelled export must not leave them running.
    await output.cancel().catch(() => {});
    throw e;
  }
}
