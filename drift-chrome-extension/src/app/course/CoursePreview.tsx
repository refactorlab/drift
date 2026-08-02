// The INLINE PREVIEW: the real runtime, mounted in the studio, at studio scale.
//
// THE RULE THIS COMPONENT EXISTS TO KEEP: the preview is not a mock. It mounts
// `mountCourse` — the same function the player tab mounts and the same one an
// exported file will run. If this were a second React rendering of the same design
// it would drift within a week, and a preview that drifts is worse than no preview,
// because the author trusts it.
//
// WHAT IT IS FOR, and what it is deliberately not:
//   • FOR: "does my styling look right", "did that layout change do what I meant",
//     "is this question readable at 3 options" — answered in a glance, no tab switch.
//   • NOT FOR: proving the course works. Real video, real gating and a real screen
//     reader need the full tab, which is why "Start quiz with the videos" sits right
//     beside it and says what it does.
//
// Three implementation notes that are each a bug avoided:
//
//  1. WIDTH, NOT SCALE. The obvious move is `transform: scale()` on a 1280px stage.
//     Do not: it makes text blurry, breaks hit-testing for the author who wants to
//     click an option, and — worst — hides real layout problems, because the CSS
//     never actually renders at the narrow width a phone will use. Instead the
//     preview renders at a REAL width inside a container query, so what you see is
//     what a 380px viewport gets.
//  2. REMOUNT ON CONTENT, RESTYLE ON THEME. Tearing the runtime down on every colour
//     drag would restart the question and lose the author's place. So a theme change
//     rewrites the custom properties (cheap, no remount) while a structural change
//     remounts.
//  3. CLASSES ARE `cq-*`, NOT `pv-*`. The presentation studio owns the `pv-` prefix
//     and already has a `.cq-preview-stage` fixed at 280px wide; borrowing the prefix
//     silently shrank this preview to a third of the panel.
//  4. PREVIEW MODE IS PASSED THROUGH. The runtime draws its own PREVIEW badge and
//     writes no progress — the studio does not have to remember to suppress
//     anything, which is precisely why that decision lives in the runtime.

import { memo, useEffect, useMemo, useRef, useState } from 'react';
import { mountCourse, type CourseHandle, type ScreenRef } from '../../core/quizRuntime';
import type { QuizCourse } from '../../core/quizCourse';
import { createExtensionAdapter } from './playback';
import { Segmented } from '../../ui/controls';
import { MaximizeIcon, ResetIcon } from '../../ui/icons';

/** The three widths the preview offers.
 *
 *  Widths, NOT device names. We control these breakpoints; we do not control what a
 *  Galaxy S24 does with them, and claiming "iPhone" would be a promise we cannot
 *  keep. The export's README says the same thing: real-device testing is the only
 *  real testing. */
const WIDTHS = [
  { id: 'narrow', label: '380', hint: 'Phone-width — the tightest layout' },
  { id: 'medium', label: '768', hint: 'Tablet width' },
  { id: 'wide', label: 'Fill', hint: 'As wide as the panel allows' },
] as const;
type WidthId = (typeof WIDTHS)[number]['id'];

const WIDTH_PX: Record<WidthId, number | null> = { narrow: 380, medium: 768, wide: null };

/**
 * How long after the last edit the preview redraws.
 *
 * Long enough that a burst of typing produces ONE redraw instead of one per character;
 * short enough to read as "live". Around 140ms is where a reflection stops feeling
 * attached to the keyboard and starts feeling attached to the thought.
 */
const PREVIEW_DEBOUNCE_MS = 140;

export interface CoursePreviewProps {
  course: QuizCourse;
  /** Which screen to show. The studio points this at whatever the author is editing,
   *  so opening question 6 previews question 6 — not question 1 six clicks away. */
  startAt?: ScreenRef;
  /** Opens the full-tab learner run. Rendered here, next to the preview, because
   *  this is exactly where an author realises they need it. */
  onOpenFullRun?: () => void;
  height?: number;
  /** Strip the width switcher and the full-run button. For the preview embedded in the
   *  question editor, where the author is looking at ONE question and the chrome would
   *  outweigh the thing it frames. */
  compact?: boolean;
}

function CoursePreviewInner({ course, startAt, onOpenFullRun, height = 420, compact = false }: CoursePreviewProps) {
  const hostRef = useRef<HTMLDivElement>(null);
  const handleRef = useRef<CourseHandle | null>(null);
  const [width, setWidth] = useState<WidthId>('wide');
  const [nonce, setNonce] = useState(0);

  /**
   * What forces a REMOUNT — and it is a deliberately SHORT list.
   *
   * Only the things the runtime's own state machine is built around: which units exist,
   * in what order, and what kind of thing each plays. Everything else — every word of
   * every prompt, every colour, every layout choice — is a re-render the mounted runtime
   * does for itself via `update()`.
   *
   * This used to include `q.prompt`, which meant every keystroke destroyed and rebuilt
   * the runtime: a stylesheet re-parse, a DOM rebuild, and for a presentation-backed
   * section an IndexedDB read plus re-rasterising its icons. Typing stepped and stalled.
   * The signature is the whole fix.
   */
  const remountKey = useMemo(
    () =>
      JSON.stringify([
        course.id,
        course.units.map((u) => [u.id, u.video?.kind ?? null, u.quiz.questions.map((q) => q.id)]),
      ]),
    [course.id, course.units],
  );

  const startKey = startAt ? `${startAt.unitIndex}:${startAt.screen}:${startAt.questionIndex ?? 0}` : '';

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    host.replaceChildren();
    const handle = mountCourse(host, {
      course,
      createAdapter: createExtensionAdapter,
      mode: 'preview',
      startAt,
      // THE ONE THAT MATTERED. An embedded preview may not move focus: every redraw would
      // otherwise pull the caret out of the field the author is typing in — which is what
      // made typing "stall after a few characters". It was never slow; the keystrokes were
      // landing in the preview's heading.
      manageFocus: false,
      // No `progress` store at all: the inline preview is the most casual surface in
      // the tool and must never leave a trace an author has to reason about.
    });
    handleRef.current = handle;
    return () => {
      handle.destroy();
      handleRef.current = null;
    };
    // `course` is intentionally absent: it is a new object on every keystroke, and this
    // effect is the expensive one. The update effect below carries the content.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [remountKey, startKey, nonce]);

  /**
   * EVERY OTHER CHANGE goes through here — at two speeds, because they cost two very
   * different amounts.
   *
   * COLOURS AND IMAGES APPLY IMMEDIATELY. They are custom-property writes: no DOM
   * structure changes, so a colour-picker drag stays frame-accurate.
   *
   * THE STRUCTURAL REDRAW IS DEBOUNCED. One screen is ~40 elements, and in a real browser
   * they land inside a blurred panel and force a reflow that `AutoTextarea`'s own
   * height measurement then reads back — a layout thrash, per character. A preview is a
   * REFLECTION of the editor, not part of it; catching up ~140ms after the last keystroke
   * is imperceptible and removes the per-character rebuild completely.
   *
   * The trailing edge is the right edge to fire on: mid-word states are not worth drawing.
   */
  const latest = useRef(course);
  latest.current = course;
  useEffect(() => {
    handleRef.current?.applyTheme(course.theme);
  }, [course.theme]);

  useEffect(() => {
    const timer = window.setTimeout(() => handleRef.current?.update(latest.current), PREVIEW_DEBOUNCE_MS);
    return () => window.clearTimeout(timer);
  }, [course]);

  const px = WIDTH_PX[width];

  return (
    <div className="cq-preview">
      <div className="cq-preview-bar">
        <Segmented label="Preview width" options={WIDTHS} value={width} onChange={setWidth} />
        <div className="cq-preview-actions">
          <button
            className="iconbtn"
            title="Restart the preview from the beginning"
            aria-label="Restart preview"
            onClick={() => setNonce((n) => n + 1)}
          >
            <ResetIcon size={15} />
          </button>
          {onOpenFullRun && !compact && (
            <button className="btn ghost cq-fullrun" onClick={onOpenFullRun} title="Open the real course in a new tab with the videos">
              <MaximizeIcon size={14} /> Start quiz with the videos
            </button>
          )}
        </div>
      </div>

      {/* The stage. `overflow: auto` on the OUTER box and a real pixel width on the
          inner one is what makes the narrow preview honest: the course lays out at
          380px for real, and if that produces a horizontal scrollbar then a phone
          would have one too — which is a finding, not a rendering artefact. */}
      <div className="cq-preview-stage" style={{ height }}>
        <div className="cq-preview-page" style={px ? { width: px, margin: '0 auto' } : undefined}>
          <div ref={hostRef} className="cq-preview-host" />
        </div>
      </div>

      {!compact && (
        <p className="pv-note">
          This is the real course runtime. What it cannot show you: how it performs on a real device, and how your LMS behaves — press{' '}
          <strong>Start quiz with the videos</strong> for a full run with the actual video.
        </p>
      )}
    </div>
  );
}

/**
 * Memoised, so a re-render of the studio caused by something else — a unit renamed, a
 * step collapsed — does not walk this component at all. It is the most expensive child
 * in the tool by an order of magnitude.
 */
export const CoursePreview = memo(CoursePreviewInner);
