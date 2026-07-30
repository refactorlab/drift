// One slide → one artboard-worth of vector nodes.
//
// The slide artwork itself costs almost nothing here: point `renderFrame` at a
// recording surface at a settled timestamp and it paints the real layout for us.
// That is the whole reason the DrawingSurface seam exists — there is no second
// layout engine to keep in step.
//
// What this module adds on top is the part the renderer never draws: the
// narration and its timing, as ARTWORK. Illustrator has no timeline and no sound,
// so the only way timing can survive into it is as something you can see and
// select. A designer opening the export gets the spoken script and the slide's
// in/out times as live text on a layer of their own — switched off by default so
// the artboard still reads as the slide.

import { stripMarkdown } from '../presentation';
import { renderFrame, STAGE_HEIGHT, STAGE_WIDTH, type RenderAssets, type TimedSlide } from '../slideRender';
import { settledSlideFrame } from '../slideSettled';
import { formatTimecode } from '../slideTiming';
import type { TranscriptSegment } from '../ttsBatch';
import { parseColor, type Rgba } from './color';
import { RecordingSurface, type TextMeasurer } from './recordingSurface';
import type { SceneLayer, SceneText, VectorScene } from './vectorScene';

/** The narration layer's type sizes, in stage points. */
const NOTES_LABEL_SIZE = 13;
const NOTES_BODY_SIZE = 15;
const NOTES_LINE_HEIGHT = 21;
const NOTES_MARGIN = 56;
const NOTES_FONT = 'Helvetica, Arial, sans-serif';

export const NARRATION_LAYER = 'Narration & Timing';

export interface SlideSceneOptions {
  slide: TimedSlide;
  index: number;
  total: number;
  assets: RenderAssets;
  measurer: TextMeasurer;
  /** Deck transcript, used to recover what is spoken over this slide. */
  transcript?: TranscriptSegment[];
  /** Adds the narration/timing layer. */
  includeNarration?: boolean;
}

/**
 * Record one slide as a scene.
 *
 * The slide is sampled SETTLED (past its entrance) — a vector artboard frozen
 * mid-animation, with half its text at partial opacity, would be worse than
 * useless to edit.
 */
export function buildSlideScene(options: SlideSceneOptions): VectorScene {
  const { slide, index, total, assets, measurer, transcript, includeNarration } = options;

  const surface = new RecordingSurface({
    width: STAGE_WIDTH,
    height: STAGE_HEIGHT,
    title: artboardTitle(slide, index, total),
    measurer,
  });

  const { solo, sampleAt } = settledSlideFrame(slide);
  renderFrame(surface, [solo], sampleAt, assets);

  const scene = surface.scene();
  if (!includeNarration) return scene;

  const narration = buildNarrationLayer(slide, index, total, transcript, measurer, assets);
  return narration ? { ...scene, layers: [...scene.layers, narration] } : scene;
}

/**
 * The spoken text that falls inside a slide's span, joined back together.
 *
 * `text` before `raw`: a segment's `raw` is the VERBATIM source slice, which for a
 * markdown deck still carries `##`, `**` and backticks. Printing that on an
 * artboard shows the user their source rather than their script. `text` is what
 * the voice actually said, and `stripMarkdown` (shared with the slide writer, not
 * reimplemented) cleans anything that survives either path.
 */
export function narrationFor(slide: TimedSlide, transcript: TranscriptSegment[] | undefined): string {
  if (!transcript?.length) return '';
  // A segment counts as this slide's when its MIDPOINT lands inside the slide.
  // Segment and slide boundaries do not coincide, and midpoint attribution is what
  // stops a sentence straddling a cut from being printed on both artboards.
  return transcript
    .filter((segment) => {
      const middle = (segment.start + segment.end) / 2;
      return middle >= slide.start && middle < slide.end;
    })
    .map((segment) => cleanNarration(segment.text || segment.raw))
    .filter(Boolean)
    .join(' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Markdown is stripped LINE BY LINE because heading and list markers only bind at
 *  the start of a line — flattening first would leave a `##` stranded mid-string. */
function cleanNarration(text: string): string {
  return text
    .split(/\r?\n/)
    .map((line) => stripMarkdown(line))
    .filter(Boolean)
    .join(' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function artboardTitle(slide: TimedSlide, index: number, total: number): string {
  const number = String(index + 1).padStart(2, '0');
  const name = (slide.title || slide.headline || 'Slide').trim().slice(0, 40);
  return `${number}_${total} ${name}`.trim();
}

function buildNarrationLayer(
  slide: TimedSlide,
  index: number,
  total: number,
  transcript: TranscriptSegment[] | undefined,
  measurer: TextMeasurer,
  assets: RenderAssets,
): SceneLayer | null {
  const spoken = narrationFor(slide, transcript);
  const ink = parseColor(assets.theme.foreground) ?? { r: 0, g: 0, b: 0, a: 1 };
  const nodes: SceneText[] = [];

  const heading =
    `SLIDE ${index + 1} OF ${total}   ·   ${formatTimecode(slide.start)} → ${formatTimecode(slide.end)}` +
    `   ·   ${slide.duration ? slide.duration.toFixed(2) : (slide.end - slide.start).toFixed(2)}s`;

  let y = NOTES_MARGIN;
  nodes.push(text(heading, NOTES_MARGIN, y, NOTES_LABEL_SIZE, 700, { ...ink, a: 0.85 }, measurer));
  y += NOTES_LINE_HEIGHT + 6;

  if (spoken) {
    const usable = STAGE_WIDTH - NOTES_MARGIN * 2;
    for (const line of wrapToWidth(spoken, usable, NOTES_BODY_SIZE, 400, measurer)) {
      nodes.push(text(line, NOTES_MARGIN, y, NOTES_BODY_SIZE, 400, { ...ink, a: 0.7 }, measurer));
      y += NOTES_LINE_HEIGHT;
      // The narration is a note, not the artboard's subject; past the halfway mark
      // it would start colliding with the slide it annotates.
      if (y > STAGE_HEIGHT - NOTES_MARGIN) break;
    }
  } else {
    nodes.push(text('(no narration on this slide)', NOTES_MARGIN, y, NOTES_BODY_SIZE, 400, { ...ink, a: 0.45 }, measurer));
  }

  return nodes.length ? { name: NARRATION_LAYER, nodes, hiddenByDefault: true } : null;
}

function text(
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
    fontStack: NOTES_FONT,
    color,
    width: measurer.widthOf(content, size, weight, NOTES_FONT),
  };
}

/** Greedy wrap against the very font the PDF will set the text in. */
export function wrapToWidth(
  content: string,
  maxWidth: number,
  size: number,
  weight: number,
  measurer: TextMeasurer,
  fontStack = NOTES_FONT,
): string[] {
  const words = content.split(/\s+/).filter(Boolean);
  const lines: string[] = [];
  let line = '';
  for (const word of words) {
    const candidate = line ? `${line} ${word}` : word;
    if (line && measurer.widthOf(candidate, size, weight, fontStack) > maxWidth) {
      lines.push(line);
      line = word;
    } else {
      line = candidate;
    }
  }
  if (line) lines.push(line);
  return lines;
}
