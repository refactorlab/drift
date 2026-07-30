// §3's CHROME → COPY rule, applied to a recorded frame.
//
// Shared rather than inlined in one test because the rule has to hold at two
// different altitudes and they must not disagree about what it MEANS: the unit
// guard (slideRender.chromeGap.test.ts) drives synthetic slides through every
// layout at every density, and the pipeline e2e (presentationRender.e2e) drives
// real documents through the real sectioner, picker and styles. One definition,
// two corpora.

import { ASCENT_EM, chromeToCopyGap } from '../core/slideDesignSystem';
import { isBody, xExtent, type ImageDraw, type TextDraw } from './measuringCanvas';

/** The visual TOP of a drawn line — its cap height, which is what the eye
 *  measures a gap to, and what a baseline is not. */
export function capTop(d: TextDraw): number {
  return d.y - d.px * ASCENT_EM;
}

/**
 * The copy an icon labels: the nearest run of real text BELOW it that shares
 * horizontal space with it.
 *
 * Sharing space is what makes a line the icon's caption rather than the next
 * column's — without that gate, a card grid's icon would be measured against
 * whatever happens to sit lowest on the slide.
 */
export function captionUnder(icon: ImageDraw, draws: TextDraw[]): TextDraw | null {
  const bottom = icon.y + icon.h;
  const below = draws
    .filter(isBody)
    .filter((d) => capTop(d) >= bottom - 1)
    .filter((d) => {
      const [l, r] = xExtent(d);
      return Math.min(r, icon.x + icon.w) - Math.max(l, icon.x) > 4;
    });
  if (!below.length) return null;
  return below.reduce((best, d) => (capTop(d) < capTop(best) ? d : best));
}

export interface ChromeGapProblem {
  icon: ImageDraw;
  caption: TextDraw;
  gap: number;
  required: number;
  message: string;
}

/**
 * Every icon on a recorded frame that sits too close to the copy under it.
 *
 * `tol` is 1px by default: the rule is applied to rounded pixel positions, so a
 * compliant layout can land half a pixel under its own minimum. A real crowding
 * defect is 20px, not one.
 */
export function chromeGapProblems(draws: TextDraw[], images: ImageDraw[], tol = 1): ChromeGapProblem[] {
  const out: ChromeGapProblem[] = [];
  for (const icon of images) {
    const caption = captionUnder(icon, draws);
    if (!caption) continue; // an icon with nothing under it has no gap to get wrong
    const gap = capTop(caption) - (icon.y + icon.h);
    const required = chromeToCopyGap(icon.h, caption.px);
    if (gap >= required - tol) continue;
    out.push({
      icon,
      caption,
      gap,
      required,
      message:
        `${icon.h}px icon sits ${gap.toFixed(1)}px above "${caption.text.slice(0, 32)}" ` +
        `(${caption.px}px copy) — §3 needs ${required}px`,
    });
  }
  return out;
}
