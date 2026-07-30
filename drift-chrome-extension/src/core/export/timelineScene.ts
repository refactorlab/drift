// One extra artboard: the deck's audio timeline, drawn as vector artwork.
//
// This is the honest answer to "can Illustrator have the audio and its timings".
// It cannot play a sound and it has no timeline — but the SHAPE of the timing is
// information a designer genuinely needs, and information can be drawn. So the
// export ends with a gantt of the deck: one bar per slide, proportional to its
// real narration duration, labelled with in/out timecodes.
//
// Everything on it is live text and plain rectangles, so it can be restyled,
// relabelled, or pulled into a storyboard — which is far more use than a number
// buried in a metadata field nobody opens.

import { STAGE_HEIGHT, STAGE_WIDTH, type TimedSlide } from '../slideRender';
import type { DeckTheme } from '../slideTheme';
import { formatTimecode } from '../slideTiming';
import { parseColor, type Rgba } from './color';
import type { TextMeasurer } from './recordingSurface';
import { collectSwatches, type SceneNode, type SceneText, type VectorScene } from './vectorScene';

export const TIMELINE_TITLE = 'Audio Timeline';

const MARGIN = 72;
const TITLE_SIZE = 30;
const LABEL_SIZE = 12;
const ROW_HEIGHT = 30;
const ROW_GAP = 8;
const TRACK_TOP = 168;
const FONT = 'Helvetica, Arial, sans-serif';

export interface TimelineSceneOptions {
  slides: TimedSlide[];
  theme: DeckTheme;
  measurer: TextMeasurer;
  /** Total narration length, seconds. Falls back to the last slide's end. */
  durationSeconds?: number;
  /** The already-recorded slide scenes, mined for the deck's real palette. */
  slideScenes?: VectorScene[];
}

/**
 * Build the timeline artboard, or null when there is nothing to plot.
 *
 * Rows are capped: past roughly a screenful the bars become unreadable slivers,
 * and a deck of eighty slides is better served by the manifest. The cap is
 * reported on the artboard itself rather than silently applied.
 */
export function buildTimelineScene(options: TimelineSceneOptions): VectorScene | null {
  const { slides, theme, measurer } = options;
  if (!slides.length) return null;

  const total = options.durationSeconds || slides[slides.length - 1].end || 0;
  if (total <= 0) return null;

  const ink = parseColor(theme.foreground) ?? { r: 0.1, g: 0.1, b: 0.1, a: 1 };
  const accent = parseColor(theme.accent) ?? { r: 0.2, g: 0.4, b: 0.9, a: 1 };
  const background = parseColor(theme.background) ?? { r: 1, g: 1, b: 1, a: 1 };

  const trackLeft = MARGIN;
  const trackWidth = STAGE_WIDTH - MARGIN * 2;
  const available = STAGE_HEIGHT - TRACK_TOP - MARGIN;
  const maxRows = Math.max(1, Math.floor(available / (ROW_HEIGHT + ROW_GAP)));
  const shown = slides.slice(0, maxRows);
  const truncated = slides.length - shown.length;

  const backdrop: SceneNode[] = [
    { kind: 'rect', x: 0, y: 0, width: STAGE_WIDTH, height: STAGE_HEIGHT, color: background },
  ];

  const chrome: SceneNode[] = [
    label('AUDIO TIMELINE', MARGIN, MARGIN + 24, TITLE_SIZE, 700, ink, measurer),
    label(
      `${slides.length} slide${slides.length === 1 ? '' : 's'}  ·  ${formatTimecode(total)} total narration`,
      MARGIN,
      MARGIN + 54,
      LABEL_SIZE + 2,
      400,
      { ...ink, a: 0.6 },
      measurer,
    ),
    // The track's full extent, so a bar's share of the whole is readable at a glance.
    { kind: 'rect', x: trackLeft, y: TRACK_TOP - 18, width: trackWidth, height: 1, color: { ...ink, a: 0.25 } },
  ];

  const bars: SceneNode[] = [];
  shown.forEach((slide, index) => {
    const y = TRACK_TOP + index * (ROW_HEIGHT + ROW_GAP);
    const start = clamp01(slide.start / total);
    const end = clamp01(slide.end / total);
    const x = trackLeft + start * trackWidth;
    // A hairline minimum so a very short slide is still visible and selectable.
    const width = Math.max(2, (end - start) * trackWidth);

    bars.push({ kind: 'rect', x: trackLeft, y, width: trackWidth, height: ROW_HEIGHT, color: { ...ink, a: 0.06 } });
    bars.push({ kind: 'rect', x, y, width, height: ROW_HEIGHT, color: { ...accent, a: 0.75 } });

    const number = String(index + 1).padStart(2, '0');
    const name = (slide.title || slide.headline || 'Slide').trim().slice(0, 44);
    bars.push(label(`${number}  ${name}`, trackLeft + 10, y + 20, LABEL_SIZE, 700, ink, measurer));

    const timing = `${formatTimecode(slide.start)} → ${formatTimecode(slide.end)}`;
    const timingWidth = measurer.widthOf(timing, LABEL_SIZE, 400, FONT);
    bars.push(
      label(timing, trackLeft + trackWidth - timingWidth - 10, y + 20, LABEL_SIZE, 400, { ...ink, a: 0.65 }, measurer),
    );
  });

  if (truncated > 0) {
    bars.push(
      label(
        `+ ${truncated} more slide${truncated === 1 ? '' : 's'} — see the attached manifest.json for the full timing table`,
        trackLeft,
        STAGE_HEIGHT - MARGIN + 14,
        LABEL_SIZE,
        400,
        { ...ink, a: 0.55 },
        measurer,
      ),
    );
  }

  const palette = buildPalette(options.slideScenes ?? [], ink, measurer);

  return {
    width: STAGE_WIDTH,
    height: STAGE_HEIGHT,
    title: TIMELINE_TITLE,
    layers: [
      { name: 'Background', nodes: backdrop },
      { name: 'Timeline', nodes: [...chrome, ...bars] },
      ...(palette.length ? [{ name: 'Palette', nodes: palette }] : []),
    ],
  };
}

/**
 * A strip of the deck's actual colours, as selectable swatch chips.
 *
 * PDF has no structure that becomes an Illustrator swatch library on import, so
 * the colours a deck uses would otherwise only exist scattered across the
 * artwork. Drawing them once as real objects means "Add Used Colors" — or an
 * eyedropper — turns the deck's palette into swatches in one step.
 */
function buildPalette(slideScenes: VectorScene[], ink: Rgba, measurer: TextMeasurer): SceneNode[] {
  const swatches = [...collectSwatches(slideScenes).entries()];
  if (!swatches.length) return [];

  const CHIP = 26;
  const GAP = 6;
  const y = MARGIN + 78;
  const maxChips = Math.floor((STAGE_WIDTH - MARGIN * 2) / (CHIP + GAP));
  const shown = swatches.slice(0, Math.max(0, maxChips));
  if (!shown.length) return [];

  const nodes: SceneNode[] = [
    label('PALETTE', STAGE_WIDTH - MARGIN - measurer.widthOf('PALETTE', LABEL_SIZE, 700, FONT), MARGIN + 24, LABEL_SIZE, 700, { ...ink, a: 0.55 }, measurer),
  ];
  shown.forEach(([, color], index) => {
    nodes.push({
      kind: 'rect',
      x: STAGE_WIDTH - MARGIN - (shown.length - index) * (CHIP + GAP) + GAP,
      y: y - CHIP,
      width: CHIP,
      height: CHIP,
      color: { ...color, a: 1 },
    });
  });
  return nodes;
}

function label(
  content: string,
  x: number,
  y: number,
  size: number,
  weight: number,
  color: Rgba,
  measurer: TextMeasurer,
): SceneText {
  return {
    kind: 'text',
    text: content,
    x,
    y,
    size,
    weight,
    fontStack: FONT,
    color,
    width: measurer.widthOf(content, size, weight, FONT),
  };
}

function clamp01(n: number): number {
  return n < 0 ? 0 : n > 1 ? 1 : n;
}
