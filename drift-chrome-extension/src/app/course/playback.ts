// The two things a unit can play, and the seam that keeps them apart.
//
// quizRuntime declares `PlaybackAdapter` and never imports either of these. That is
// not tidiness — it is the constraint that makes the whole design work:
//
//   • The runtime is the file that gets INLINED into an exported HTML course. It has
//     a hard size budget and may not link anything host-specific.
//   • Drawing a presentation needs slideRender, which is thousands of lines plus a
//     font/icon/asset pipeline. Linking that into the runtime would blow the budget
//     several times over.
//   • So the HOST builds the adapter and hands it in. In the extension that host can
//     afford slideRender; in an exported file there is no deck adapter at all, which
//     is exactly why a deck-backed unit must be rendered to MP4 before it can be
//     exported (quizCourse.isSelfContainedVideo).
//
// One interface, two implementations, and the runtime cannot tell which it has.

import { renderFrame, type TimedSlide } from '../../core/slideRender';
import type { RenderAssets } from '../../core/slideRender';
import type { PlaybackAdapter, PlaybackEvent } from '../../core/quizRuntime';
import type { VideoRef } from '../../core/quizCourse';
import { getMedia } from '../../state/courseStore';
import { hydrateDeck } from '../../state/presentationSerialize';
import { openDeck } from '../../state/presentationStore';

/** Tiny event fan-out shared by both adapters. Keeps `on()` returning a real
 *  unsubscribe so the runtime can tear one unit's listeners down wholesale. */
class Emitter {
  private handlers = new Map<PlaybackEvent, Set<() => void>>();

  on(event: PlaybackEvent, fn: () => void): () => void {
    const set = this.handlers.get(event) ?? new Set();
    set.add(fn);
    this.handlers.set(event, set);
    return () => set.delete(fn);
  }

  emit(event: PlaybackEvent): void {
    for (const fn of this.handlers.get(event) ?? []) fn();
  }

  clear(): void {
    this.handlers.clear();
  }
}

// ── 1 · a plain video file ───────────────────────────────────────────────────

/**
 * `<video controls>` over a Blob URL or a plain URL.
 *
 * Two details that are easy to get wrong and expensive to debug:
 *
 *  • `clip` is enforced by SEEKING to `start` on load and letting the runtime watch
 *    for `end` on timeupdate. A clipped unit therefore has no native `ended` at its
 *    boundary — the runtime synthesises one. That asymmetry lives in the runtime
 *    (which knows about clips) rather than here (which knows about elements).
 *  • The Blob URL is revoked on `destroy`. Five units of a chaptered 2 GB video mean
 *    five object URLs over one course, and a leaked one pins the whole Blob in
 *    memory for the life of the tab.
 */
export function createVideoAdapter(): PlaybackAdapter {
  const emitter = new Emitter();
  let video: HTMLVideoElement | null = null;
  let objectUrl: string | null = null;

  return {
    hasNativeControls: true,

    async attach(container, ref, clip) {
      const el = document.createElement('video');
      el.controls = true;
      el.preload = 'auto';
      el.playsInline = true;
      // No `autoplay` attribute: the runtime calls play() itself and handles the
      // rejection, which is the only way to distinguish "the browser blocked it"
      // from "the file is broken".
      video = el;

      const src = await resolveSrc(ref);
      if (!src) {
        container.append(el);
        emitter.emit('error');
        return;
      }
      if (src.revoke) objectUrl = src.url;
      el.src = src.url;

      el.addEventListener('ended', () => emitter.emit('ended'));
      el.addEventListener('timeupdate', () => emitter.emit('timeupdate'));
      el.addEventListener('seeking', () => emitter.emit('seeking'));
      el.addEventListener('error', () => emitter.emit('error'));
      el.addEventListener('play', () => emitter.emit('play'));
      el.addEventListener('pause', () => emitter.emit('pause'));

      container.append(el);

      await new Promise<void>((resolve) => {
        const done = () => resolve();
        if (el.readyState >= 1) return done();
        el.addEventListener('loadedmetadata', done, { once: true });
        el.addEventListener('error', done, { once: true });
      });
      if (clip && clip.start > 0) el.currentTime = clip.start;
    },

    play() {
      return video?.play() ?? Promise.resolve();
    },
    pause() {
      video?.pause();
    },
    seek(seconds) {
      if (video) video.currentTime = seconds;
    },
    currentTime() {
      return video?.currentTime ?? 0;
    },
    duration() {
      return Number.isFinite(video?.duration ?? NaN) ? (video as HTMLVideoElement).duration : 0;
    },
    on: (event, fn) => emitter.on(event, fn),
    destroy() {
      emitter.clear();
      if (video) {
        video.pause();
        video.removeAttribute('src');
        video.load();
        video.remove();
        video = null;
      }
      if (objectUrl) {
        URL.revokeObjectURL(objectUrl);
        objectUrl = null;
      }
    },
  };
}

async function resolveSrc(ref: VideoRef): Promise<{ url: string; revoke: boolean } | null> {
  if (ref.kind === 'url') return { url: ref.src, revoke: false };
  if (ref.kind === 'stored') {
    const media = await getMedia(ref.mediaId);
    return media ? { url: URL.createObjectURL(media.blob), revoke: true } : null;
  }
  // A deck that HAS been rendered plays as a file like any other — which is what
  // makes an exported course possible.
  if (ref.kind === 'deck' && ref.renderedMediaId) {
    const media = await getMedia(ref.renderedMediaId);
    return media ? { url: URL.createObjectURL(media.blob), revoke: true } : null;
  }
  return null;
}

// ── 2 · a presentation from the library, drawn live ─────────────────────────

/**
 * A saved deck, played as this unit's video.
 *
 * WHY LIVE-RENDER RATHER THAN PRE-EXPORT: exporting a deck to MP4 runs through
 * MediaRecorder in real time — a 6-minute deck takes 6 minutes. Making that a
 * prerequisite for *previewing* a course would mean an author waits ten minutes to
 * check whether question 3 lands in the right place. Drawing it live costs nothing,
 * starts instantly, and stays in sync when they go and edit the deck.
 *
 * The mechanism is the one DeckStage already proved: the deck's own MP3 is the clock,
 * a rAF loop reads `audio.currentTime` and calls the SAME `renderFrame` the video
 * exporter calls. So what a learner sees here is frame-identical to what an export
 * would produce — the deck's preview-must-not-lie rule, inherited for free.
 *
 * Assets (icon bitmaps, logo, background images) are the one wrinkle: renderFrame
 * needs them decoded. `hydrateDeck` gives us the theme and the raw icon SVGs, and we
 * rasterise them once per attach, since a unit is watched once.
 */
export function createDeckAdapter(): PlaybackAdapter {
  const emitter = new Emitter();
  let audio: HTMLAudioElement | null = null;
  let canvas: HTMLCanvasElement | null = null;
  let raf = 0;
  let slides: TimedSlide[] = [];
  let assets: RenderAssets | null = null;
  let objectUrl: string | null = null;
  let total = 0;
  let ended = false;

  return {
    hasNativeControls: false,

    async attach(container, ref) {
      if (ref.kind !== 'deck') {
        emitter.emit('error');
        return;
      }
      const opened = await openDeck(ref.deckId);
      if (!opened) {
        // The deck was deleted from the library after the course referenced it. The
        // runtime shows its "cannot play" path with a skip, so one broken link does
        // not brick the course.
        emitter.emit('error');
        return;
      }

      const hydrated = hydrateDeck(opened);
      slides = hydrated.slides;
      // The deck's own timeline is authoritative, not the audio's duration: a deck
      // may legitimately end on a silent title card that outlives its narration.
      total = slides.reduce((n, s) => Math.max(n, s.end), 0);

      const el = document.createElement('canvas');
      // The stage is 1280×720 in deck space; CSS scales it to the frame, so the
      // backing store stays at the deck's native resolution and text is never
      // resampled twice.
      el.width = 1280;
      el.height = 720;
      canvas = el;
      container.append(el);

      const ctx = el.getContext('2d');
      assets = await buildAssets(hydrated.theme, hydrated.build.icons);

      if (hydrated.build.audio) {
        const a = document.createElement('audio');
        objectUrl = URL.createObjectURL(hydrated.build.audio);
        a.src = objectUrl;
        a.preload = 'auto';
        audio = a;
        a.addEventListener('ended', () => {
          ended = true;
          emitter.emit('ended');
        });
        a.addEventListener('play', () => emitter.emit('play'));
        a.addEventListener('pause', () => emitter.emit('pause'));
        a.addEventListener('seeking', () => emitter.emit('seeking'));
        await new Promise<void>((resolve) => {
          if (a.readyState >= 1) return resolve();
          a.addEventListener('loadedmetadata', () => resolve(), { once: true });
          a.addEventListener('error', () => resolve(), { once: true });
        });
      }

      // The draw loop. It ticks even while paused so a seek repaints, and it is the
      // only thing that advances a silent deck's clock.
      let silentClock = 0;
      let lastTick = performance.now();
      const tick = () => {
        const nowMs = performance.now();
        const dt = (nowMs - lastTick) / 1000;
        lastTick = nowMs;
        if (!audio && !ended) {
          silentClock = Math.min(total, silentClock + dt);
          if (silentClock >= total - 0.02) {
            ended = true;
            emitter.emit('ended');
          }
        }
        const time = audio ? audio.currentTime : silentClock;
        if (ctx && assets) renderFrame(ctx, slides, time, assets, nowMs);
        emitter.emit('timeupdate');
        raf = requestAnimationFrame(tick);
      };
      raf = requestAnimationFrame(tick);
    },

    play() {
      ended = false;
      return audio?.play() ?? Promise.resolve();
    },
    pause() {
      audio?.pause();
    },
    seek(seconds) {
      if (audio) audio.currentTime = Math.max(0, Math.min(seconds, total));
    },
    currentTime() {
      return audio?.currentTime ?? 0;
    },
    duration() {
      return total;
    },
    on: (event, fn) => emitter.on(event, fn),
    destroy() {
      emitter.clear();
      cancelAnimationFrame(raf);
      audio?.pause();
      audio?.remove();
      audio = null;
      canvas?.remove();
      canvas = null;
      if (objectUrl) {
        URL.revokeObjectURL(objectUrl);
        objectUrl = null;
      }
    },
  };
}

/**
 * Decode what renderFrame needs.
 *
 * Icons arrive from the deck payload as SVG markup, so each becomes an `Image` via a
 * data URI. Failures are swallowed per-icon: a deck that loses one pictogram must
 * still play, because a missing icon is cosmetic and a black screen is not.
 */
async function buildAssets(theme: RenderAssets['theme'], icons: Map<string, { svg: string } | null>): Promise<RenderAssets> {
  const images = new Map<string, HTMLImageElement>();
  await Promise.all(
    [...icons.entries()].map(async ([keyword, icon]) => {
      if (!icon?.svg) return;
      try {
        const img = await loadImage(`data:image/svg+xml;charset=utf-8,${encodeURIComponent(icon.svg)}`);
        images.set(keyword, img);
      } catch {
        /* one icon short is a cosmetic loss, never a failed unit */
      }
    }),
  );
  const logo = theme.logoImage ? await loadImage(theme.logoImage).catch(() => null) : null;
  const background = theme.backgroundImage ? await loadImage(theme.backgroundImage).catch(() => null) : null;
  return { theme, icons: images, logo, background } as RenderAssets;
}

function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('image failed to load'));
    img.src = src;
  });
}

// ── the factory the host hands to the runtime ───────────────────────────────

/**
 * Pick an adapter for a reference.
 *
 * The one place the two implementations meet, and the reason `createAdapter` is a
 * function rather than a map: a deck WITH a rendered MP4 should play as a file (it is
 * cheaper and it seeks properly), and only fall back to live rendering when there is
 * no render yet.
 */
export function createExtensionAdapter(ref: VideoRef): PlaybackAdapter | null {
  if (ref.kind === 'stored' || ref.kind === 'url') return createVideoAdapter();
  if (ref.kind === 'deck') return ref.renderedMediaId ? createVideoAdapter() : createDeckAdapter();
  // 'embed' deliberately unimplemented — a gate that cannot prove the video finished
  // is not a gate. Returning null makes the runtime show its honest "cannot play
  // here" path instead of pretending.
  return null;
}
