// The live preview: a 1280×720 canvas driven by the narration's own clock.
//
// This is the SAME `renderFrame` the video exporter calls, ticked from the same
// kind of audio clock — so what plays here is what lands in the MP4, frame for
// frame. Nothing about the deck's appearance is implemented twice.
//
// While playing we follow `audio.currentTime` on requestAnimationFrame. While
// paused (or scrubbing, or when the user edits a slide) we render the current
// timestamp once. Both paths call the same function with a number of seconds.

import { useCallback, useEffect, useRef, useState } from 'react';
import { renderFrame, STAGE_WIDTH, STAGE_HEIGHT, activeSlideAt, type TimedSlide, type RenderAssets } from '../../core/slideRender';
import { formatTimecode } from '../../core/slideTiming';

export interface DeckStageProps {
  slides: TimedSlide[];
  assets: RenderAssets;
  /** Object URL for the narration MP3. */
  audioUrl: string;
  /** Slide the editor has selected; seeking follows it. */
  activeIndex: number;
  onActiveIndexChange: (index: number) => void;
}

export function DeckStage({ slides, assets, audioUrl, activeIndex, onActiveIndexChange }: DeckStageProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const audioRef = useRef<HTMLAudioElement>(null);
  const rafRef = useRef(0);
  const [time, setTime] = useState(0);
  const [playing, setPlaying] = useState(false);

  const total = slides.length ? slides[slides.length - 1].end : 0;

  /** Draw one frame at `t`. The single entry point — every path goes through it. */
  const draw = useCallback(
    (t: number) => {
      const ctx = canvasRef.current?.getContext('2d', { alpha: false });
      if (ctx) renderFrame(ctx, slides, t, assets);
    },
    [slides, assets],
  );

  // Repaint whenever anything visual changes while paused — theme edits, slide
  // text edits, a newly rasterised icon. Without this the preview would only
  // update during playback.
  useEffect(() => {
    if (!playing) draw(time);
  }, [draw, time, playing]);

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

  const toggle = () => {
    const el = audioRef.current;
    if (!el) return;
    if (playing) {
      el.pause();
      setPlaying(false);
    } else {
      // Restart from the top once the deck has run out.
      if (el.currentTime >= total - 0.05) seekTo(0);
      void el.play().then(() => setPlaying(true));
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
        <button className="iconbtn" onClick={() => step(-1)} disabled={activeIndex <= 0} title="Previous slide">
          ⏮
        </button>
        <button className="btn pv-play" onClick={toggle} title={playing ? 'Pause' : 'Play with narration'}>
          {playing ? '❚❚ Pause' : '▶ Play'}
        </button>
        <button
          className="iconbtn"
          onClick={() => step(1)}
          disabled={activeIndex >= slides.length - 1}
          title="Next slide"
        >
          ⏭
        </button>

        <input
          className="pv-scrub"
          type="range"
          min={0}
          max={Math.max(0.01, total)}
          step={0.05}
          value={Math.min(time, total)}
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
      </div>

      {/* Slide strip — click to jump. Width tracks each slide's real duration, so
          the strip doubles as a timeline of how long each slide is on screen. */}
      <div className="pv-strip" role="tablist" aria-label="Slides">
        {slides.map((s, i) => (
          <button
            key={i}
            role="tab"
            aria-selected={i === activeIndex}
            className={`pv-chip ${i === activeIndex ? 'active' : ''} ${s.narrated ? '' : 'silent'}`}
            style={{ flexGrow: Math.max(0.35, s.duration) }}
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
  );
}
