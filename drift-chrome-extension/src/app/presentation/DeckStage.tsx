// The live preview: a 1280×720 canvas driven by the narration's own clock.
//
// This is the SAME `renderFrame` the video exporter calls, ticked from the same
// kind of audio clock — so what plays here is what lands in the MP4, frame for
// frame. Nothing about the deck's appearance is implemented twice.
//
// While playing we follow `audio.currentTime` on requestAnimationFrame. While
// paused (or scrubbing, or when the user edits a slide) we render the current
// timestamp once. Both paths call the same function with a number of seconds.

import { useCallback, useEffect, useRef, useState, type CSSProperties } from 'react';
import {
  renderFrame,
  STAGE_WIDTH,
  STAGE_HEIGHT,
  SAFE_X,
  SAFE_Y,
  activeSlideAt,
  type TimedSlide,
  type RenderAssets,
} from '../../core/slideRender';
import { formatTimecode } from '../../core/slideTiming';
import { SlideGifOverlay } from './SlideGifOverlay';
import { PlayIcon, PauseIcon, SkipBackIcon, SkipForwardIcon, SafeAreaIcon } from '../../ui/icons';

export interface DeckStageProps {
  slides: TimedSlide[];
  assets: RenderAssets;
  /** Object URL for the narration MP3. */
  audioUrl: string;
  /** Slide the editor has selected; seeking follows it. */
  activeIndex: number;
  onActiveIndexChange: (index: number) => void;
  /** Report the playhead (seconds) on EVERY change — play tick, seek, scrub — so a
   *  sibling panel (the narration editor's karaoke rows) can highlight the line
   *  currently being spoken. Optional: the tool works without a listener. */
  onTimeChange?: (seconds: number) => void;
  /** A request to seek to an EXACT time, finer than a slide boundary (a karaoke
   *  sentence, an outline entry). The `nonce` is what makes a repeat seek to the
   *  same second fire again — clicking the same row twice must re-seek. */
  seekRequest?: { seconds: number; nonce: number } | null;
  /** Bump this to start playback from the top — the library's "Play a saved
   *  deck" action. A nonce (not a boolean) so re-playing the same deck fires
   *  again, and so a restore that reuses this instance still triggers. */
  autoplayNonce?: number;
}

export function DeckStage({ slides, assets, audioUrl, activeIndex, onActiveIndexChange, onTimeChange, seekRequest, autoplayNonce }: DeckStageProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const audioRef = useRef<HTMLAudioElement>(null);
  const rafRef = useRef(0);
  const [time, setTime] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [showSafeArea, setShowSafeArea] = useState(false);

  const total = slides.length ? slides[slides.length - 1].end : 0;

  /** Draw one frame at `t`. The single entry point — every path goes through it.
   *  `performance.now()` is handed in as the GIF loop clock, so any animated
   *  image advances on the wall clock (it keeps looping even while paused) rather
   *  than freezing on the deck's own, possibly-stopped, timeline. */
  const draw = useCallback(
    (t: number) => {
      const ctx = canvasRef.current?.getContext('2d', { alpha: false });
      if (ctx) renderFrame(ctx, slides, t, assets, performance.now());
    },
    [slides, assets],
  );

  /** Does the slide under the playhead hold an animated (GIF) image? Drives the
   *  keep-looping-while-paused rAF below — a still slide never needs it. */
  const activeHasAnimatedImage = useCallback(
    (t: number) => {
      const s = slides[activeSlideAt(slides, t)];
      return !!s?.images?.some((im) => assets.slideImages?.get(im.id)?.animated);
    },
    [slides, assets],
  );

  // Repaint whenever anything visual changes while paused — theme edits, slide
  // text edits, a newly rasterised icon. Without this the preview would only
  // update during playback.
  //
  // If the paused slide holds a GIF, keep a rAF running so it LOOPS in place: the
  // wall clock draw() passes advances the GIF frame while the deck time (and so
  // the layout, text, playhead) stays put. A still slide draws once and stops.
  useEffect(() => {
    if (playing) return;
    if (!activeHasAnimatedImage(time)) {
      draw(time);
      return;
    }
    let raf = 0;
    const tick = () => {
      draw(time);
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [draw, time, playing, activeHasAnimatedImage]);

  // Follow the audio clock while playing.
  useEffect(() => {
    if (!playing) return;
    const tick = () => {
      const el = audioRef.current;
      if (el) {
        setTime(el.currentTime);
        draw(el.currentTime);
      }
      rafRef.current = requestAnimationFrame(tick);
    };
    rafRef.current = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(rafRef.current);
  }, [playing, draw]);

  // The slide the user last asked to jump to. Kept in sync with playback too —
  // otherwise pausing would look like a user-initiated slide change and the
  // seek effect below would snap the playhead back to that slide's start,
  // rewinding the viewer every time they hit pause.
  const lastRequested = useRef(activeIndex);

  // Report the slide under the playhead so the editor's selection follows along.
  useEffect(() => {
    if (!playing) return;
    const idx = activeSlideAt(slides, time);
    if (idx >= 0 && idx !== activeIndex) {
      lastRequested.current = idx;
      onActiveIndexChange(idx);
    }
  }, [time, playing, slides, activeIndex, onActiveIndexChange]);

  /** Seek so a given slide is on screen (used by the strip and the editor). */
  const seekTo = useCallback((seconds: number) => {
    const el = audioRef.current;
    if (el) el.currentTime = seconds;
    setTime(seconds);
  }, []);

  // When the user picks a slide while paused, jump the playhead to it.
  useEffect(() => {
    if (playing || activeIndex === lastRequested.current) return;
    lastRequested.current = activeIndex;
    const slide = slides[activeIndex];
    if (slide) seekTo(slide.start);
  }, [activeIndex, playing, slides, seekTo]);

  // Report the playhead outward so a sibling can karaoke-follow. Fired from an
  // effect (not inside the RAF tick) so it stays a pure consequence of `time`,
  // whether that changed from playback, a scrub, or a seek.
  useEffect(() => {
    onTimeChange?.(time);
  }, [time, onTimeChange]);

  // Honour an external fine-seek (a karaoke sentence / outline click), even mid-
  // playback. Keyed on the nonce so seeking to the same second twice still fires.
  const lastSeekNonce = useRef(seekRequest?.nonce ?? -1);
  useEffect(() => {
    if (!seekRequest || seekRequest.nonce === lastSeekNonce.current) return;
    lastSeekNonce.current = seekRequest.nonce;
    seekTo(seekRequest.seconds);
    const idx = activeSlideAt(slides, seekRequest.seconds);
    if (idx >= 0) {
      lastRequested.current = idx;
      onActiveIndexChange(idx);
    }
  }, [seekRequest, seekTo, slides, onActiveIndexChange]);

  // Play-from-the-top on request (a "Play" click in the library). The audio src
  // may still be loading right after a deck opens, so start on `loadedmetadata`
  // if the element isn't ready yet. A rejected play() (autoplay policy) just
  // leaves the deck paused rather than throwing.
  const lastAutoplay = useRef(autoplayNonce ?? -1);
  useEffect(() => {
    if (autoplayNonce == null || autoplayNonce === lastAutoplay.current) return;
    lastAutoplay.current = autoplayNonce;
    const el = audioRef.current;
    if (!el) return;
    const start = () => {
      seekTo(0);
      void el
        .play()
        .then(() => setPlaying(true))
        .catch(() => setPlaying(false));
    };
    if (el.readyState >= 1) start();
    else el.addEventListener('loadedmetadata', start, { once: true });
  }, [autoplayNonce, seekTo]);

  const toggle = () => {
    const el = audioRef.current;
    if (!el) return;
    if (playing) {
      el.pause();
      setPlaying(false);
    } else {
      // Restart from the top once the deck has run out.
      if (el.currentTime >= total - 0.05) seekTo(0);
      // A re-render mid-request — e.g. right after splitting/editing the deck,
      // which swaps the slides array — can reject play() with an interrupt. With
      // no catch the promise rejects unhandled and the button silently sticks on
      // "Play". Reset the state so the next click retries instead of doing nothing.
      void el
        .play()
        .then(() => setPlaying(true))
        .catch(() => setPlaying(false));
    }
  };

  const step = (delta: number) => {
    const next = Math.max(0, Math.min(slides.length - 1, activeIndex + delta));
    onActiveIndexChange(next);
    seekTo(slides[next]?.start ?? 0);
  };

  const current = slides[activeSlideAt(slides, time)] ?? slides[0];

  return (
    <div className="pv-stage">
      <div className="pv-canvas-wrap">
        <canvas
          ref={canvasRef}
          className="pv-canvas"
          width={STAGE_WIDTH}
          height={STAGE_HEIGHT}
          aria-label={`Slide ${(current?.index ?? 0) + 1}: ${current?.title ?? ''}`}
        />
        {/* GIFs on the current slide loop natively as DOM <img> over the canvas
            (canvas2d can't loop one); positioned on the same normalised boxes. */}
        <SlideGifOverlay images={current?.images} className="pv-gif-fill" />

        {/* The frame guide. DOM chrome rather than a canvas draw, on purpose:
            painting it into the canvas would put it one screen-capture away from
            an exported frame, and it would have to be re-drawn on every tick.
            Insets are computed FROM the renderer's own constants, so the guide
            can never claim a margin the layouts aren't actually keeping. */}
        {showSafeArea && (
          <div
            className="pv-safe-guide"
            style={{ inset: `${(SAFE_Y / STAGE_HEIGHT) * 100}% ${(SAFE_X / STAGE_WIDTH) * 100}%` }}
            aria-hidden="true"
          />
        )}
      </div>

      <audio
        ref={audioRef}
        src={audioUrl}
        preload="auto"
        onEnded={() => setPlaying(false)}
        onSeeked={(e) => setTime(e.currentTarget.currentTime)}
        hidden
      />

      <div className="pv-transport">
        <button className="iconbtn" onClick={() => step(-1)} disabled={activeIndex <= 0} title="Previous slide" aria-label="Previous slide">
          <SkipBackIcon size={16} />
        </button>
        <button className="btn pv-play" onClick={toggle} title={playing ? 'Pause' : 'Play with narration'}>
          {playing ? (
            <>
              <PauseIcon size={16} /> Pause
            </>
          ) : (
            <>
              <PlayIcon size={16} /> Play
            </>
          )}
        </button>
        <button
          className="iconbtn"
          onClick={() => step(1)}
          disabled={activeIndex >= slides.length - 1}
          title="Next slide"
          aria-label="Next slide"
        >
          <SkipForwardIcon size={16} />
        </button>

        <input
          className="pv-scrub"
          type="range"
          min={0}
          max={Math.max(0.01, total)}
          step={0.05}
          value={Math.min(time, total)}
          // Drives the filled portion of the track (CSS reads --pv-fill), so the
          // scrubber shows elapsed vs remaining without a second element.
          style={{ '--pv-fill': `${total > 0 ? (Math.min(time, total) / total) * 100 : 0}%` } as CSSProperties}
          onChange={(e) => {
            const t = Number(e.target.value);
            seekTo(t);
            const idx = activeSlideAt(slides, t);
            if (idx >= 0) {
              lastRequested.current = idx;
              onActiveIndexChange(idx);
            }
          }}
          aria-label="Scrub the deck"
        />

        <span className="pv-time">
          {formatTimecode(time).slice(3, 8)} / {formatTimecode(total).slice(3, 8)}
        </span>

        {/* A designer's guide, not a playback control — hence the far end of the
            row, past the timecode, and a pressed state rather than a label. */}
        <button
          className={`iconbtn ${showSafeArea ? 'on' : ''}`}
          onClick={() => setShowSafeArea((v) => !v)}
          aria-pressed={showSafeArea}
          title={showSafeArea ? 'Hide the safe area' : 'Show the safe area — the margin every layout keeps'}
          aria-label="Show the safe area"
        >
          <SafeAreaIcon size={16} />
        </button>
      </div>

      {/* Slide dots — a compact, centred page indicator (a "pager pod") that hugs
          its pips rather than stretching a full-width rail; click to jump. The
          active slide's pip grows into a pill showing its number. Duration lives
          in the scrubber above, so this stays a clean wayfinding control at any
          slide count and any panel width. The outer .pv-strip is a full-width
          centring track; the inner .pv-pager (inline-flex) is the hugging pod. */}
      <div className="pv-strip">
        <div className="pv-pager" role="tablist" aria-label="Slides">
          {slides.map((s, i) => (
            <button
              key={i}
              role="tab"
              aria-selected={i === activeIndex}
              aria-label={`Slide ${i + 1}${s.narrated ? '' : ' · no narration'}`}
              className={`pv-chip ${i === activeIndex ? 'active' : ''} ${s.narrated ? '' : 'silent'}`}
              title={`${s.title} · ${formatTimecode(s.start)} → ${formatTimecode(s.end)}${s.narrated ? '' : ' · no narration'}`}
              onClick={() => {
                lastRequested.current = i;
                onActiveIndexChange(i);
                seekTo(s.start);
              }}
            >
              <span className="pv-chip-n">{i + 1}</span>
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}
