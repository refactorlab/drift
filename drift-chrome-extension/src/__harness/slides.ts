// The SLIDE RENDERER in a real browser — the twin of main.ts, for the deck instead
// of the course.
//
// WHY IT EXISTS. The vitest suites measure the renderer through
// `src/test/measuringCanvas`, a fake 2D context whose `measureText` is a flat 0.52em
// per character. That is the right tool for geometry — it makes every gap countable
// by hand — and it is structurally unable to answer two questions:
//
//   • what the REAL font metrics do to the wrap, and therefore to the fit; and
//   • what is actually PAINTED, which is the only evidence for "is the mark glued to
//     the title" or "did that centred line stay on its axis".
//
// So this page draws real slides onto a real canvas and exposes the handful of
// primitives `e2e/*.spec.ts` needs to read the pixels back. Nothing here is part of
// the extension: no CRX plugin, never referenced by the manifest, `__harness` is
// excluded from the coverage inventory, and the specs that use it are excluded from
// CI (see e2e/playwright.config.ts for why).
//
//   npm run harness      → http://localhost:8901/slides.html
//   npm run test:browser → the specs, against the same page
import { renderFrame, STAGE_WIDTH, STAGE_HEIGHT, type TimedSlide } from '../core/slideRender';
import { DEFAULT_THEME, type DeckTheme } from '../core/slideTheme';
import { mountCourse, type CourseHandle } from '../core/quizRuntime';
import { newCourse, newUnit, type CoverSpec, type QuizCourse, type VideoRef } from '../core/quizCourse';

const stack = document.getElementById('stack') as HTMLElement;
const courseHost = document.getElementById('course') as HTMLElement;

/** A round mark with a transparent ground, in ONE saturated colour a pixel scan can
 *  pick out of the backdrop unambiguously. */
export const MARK =
  'data:image/svg+xml;utf8,' +
  encodeURIComponent(
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100">
       <circle cx="50" cy="50" r="46" fill="#D6006E"/>
       <path d="M52 74 C34 60 30 34 50 24 C58 20 66 26 66 34" fill="none" stroke="#fff" stroke-width="9" stroke-linecap="round"/>
       <circle cx="66" cy="34" r="7" fill="#fff"/>
     </svg>`,
  );

/** A WIDE mark on a transparent ground, in a colour that is NOT the brand — so a
 *  plate painted behind it, or a crop taken off its sides, is unmissable. */
export const WIDE_MARK =
  'data:image/svg+xml;utf8,' +
  encodeURIComponent(
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 240 60">
       <rect x="0" y="14" width="32" height="32" rx="6" fill="#111827"/>
       <text x="44" y="40" font-family="Helvetica" font-weight="700" font-size="24" fill="#111827">NORTHWIND</text>
     </svg>`,
  );

interface SlideSpec {
  layout: string;
  title?: string;
  headline?: string;
  subhead?: string;
  bullets?: string[];
  overrides?: Record<string, unknown>;
}

interface DrawSpec {
  slide: SlideSpec;
  theme?: Partial<DeckTheme>;
  /** Draw the deck's mark from the built-in artwork. */
  logo?: 'round' | 'wide' | null;
}

const decoded = new Map<string, HTMLImageElement>();
async function art(which: 'round' | 'wide'): Promise<HTMLImageElement> {
  const src = which === 'wide' ? WIDE_MARK : MARK;
  const hit = decoded.get(src);
  if (hit) return hit;
  const img = new Image();
  img.src = src;
  await img.decode();
  decoded.set(src, img);
  return img;
}

function timed(spec: SlideSpec): TimedSlide {
  return {
    index: 0,
    sectionIndex: 0,
    title: spec.title ?? 'Welcome to Flamingo Plus',
    headline: spec.headline ?? 'When Flamingo Plus was created, our goal was simple.',
    subhead: spec.subhead ?? '',
    bullets: spec.bullets ?? [],
    iconKeywords: [],
    layout: spec.layout,
    headingPath: ['Section'],
    sourceText: '## Section\n',
    fromBrain: true,
    overrides: spec.overrides ?? {},
    start: 0,
    end: 30,
    duration: 30,
    segmentIndices: [0],
    narrated: true,
  } as unknown as TimedSlide;
}

/**
 * Draw one slide and return the index of its canvas in `#stack`.
 *
 * Drawn at t=29 — a SETTLED frame. Every layout animates its entrance, so sampling
 * early measures the choreography rather than the composition.
 */
async function renderSlide(spec: DrawSpec, caption = ''): Promise<number> {
  const fig = document.createElement('figure');
  const cap = document.createElement('figcaption');
  cap.textContent = caption || spec.slide.layout;
  const canvas = document.createElement('canvas');
  canvas.width = STAGE_WIDTH;
  canvas.height = STAGE_HEIGHT;
  fig.append(cap, canvas);
  stack.append(fig);

  const logo = spec.logo ? await art(spec.logo) : null;
  const ctx = canvas.getContext('2d')!;
  renderFrame(ctx, [timed(spec.slide)], 29, {
    theme: { ...DEFAULT_THEME, ...spec.theme } as DeckTheme,
    icons: new Map(),
    logo,
  });
  return stack.querySelectorAll('canvas').length - 1;
}

function reset(): void {
  stack.replaceChildren();
}

// ── Pixel readers, so a spec asserts on PAINT rather than on arithmetic ───────

function data(i: number): { d: Uint8ClampedArray; w: number; h: number } {
  const c = stack.querySelectorAll('canvas')[i] as HTMLCanvasElement;
  const ctx = c.getContext('2d')!;
  return { d: ctx.getImageData(0, 0, c.width, c.height).data, w: c.width, h: c.height };
}

/** Rows of ink grouped into LINES, each as its full horizontal extent.
 *
 *  Grouped rather than per-row because a single scanline can cut through only the
 *  ascenders of a line, whose extent is lopsided and says nothing about where the
 *  line is centred. */
function inkLines(i: number, threshold = 420, fromY = 0): Array<{ top: number; bottom: number; left: number; right: number; centre: number }> {
  const { d, w, h } = data(i);
  const out: Array<{ top: number; bottom: number; left: number; right: number; centre: number }> = [];
  let cur: { top: number; bottom: number; left: number; right: number } | null = null;
  for (let y = fromY; y < h; y++) {
    let lo = -1;
    let hi = -1;
    for (let x = 0; x < w; x++) {
      const p = (y * w + x) * 4;
      if (d[p] + d[p + 1] + d[p + 2] > threshold) {
        if (lo < 0) lo = x;
        hi = x;
      }
    }
    if (lo >= 0) {
      cur = cur
        ? { top: cur.top, bottom: y, left: Math.min(cur.left, lo), right: Math.max(cur.right, hi) }
        : { top: y, bottom: y, left: lo, right: hi };
    } else if (cur) {
      out.push({ ...cur, centre: (cur.left + cur.right) / 2 });
      cur = null;
    }
  }
  if (cur) out.push({ ...cur, centre: (cur.left + cur.right) / 2 });
  return out;
}

/** The lowest row carrying the mark's own colour — its painted bottom edge. */
function markBottom(i: number): number {
  const { d, w, h } = data(i);
  let bottom = -1;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const p = (y * w + x) * 4;
      if (d[p] > 150 && d[p + 1] < 80 && d[p + 2] > 70 && d[p + 2] < 170) {
        bottom = y;
        break;
      }
    }
  }
  return bottom;
}

/** The first row of near-white TEXT strictly below `y` — the copy's cap height.
 *  Strictly below, because the mark's own artwork is white inside its disc. */
function textTopBelow(i: number, y: number): number {
  const { d, w, h } = data(i);
  for (let row = y + 1; row < h; row++) {
    for (let x = 0; x < w; x++) {
      const p = (row * w + x) * 4;
      if (d[p] > 215 && d[p + 1] > 215 && d[p + 2] > 215) return row;
    }
  }
  return -1;
}

/** How much bright ink sits below `fromY` — a size-independent proxy for "how big is
 *  the type down there", which is what a size dial is supposed to change. */
function inkBelow(i: number, fromY: number, threshold = 430): number {
  const { d, w, h } = data(i);
  let n = 0;
  for (let y = fromY; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const p = (y * w + x) * 4;
      if (d[p] + d[p + 1] + d[p + 2] > threshold) n++;
    }
  }
  return n;
}

// ── The course runtime, for the header/rail checks ───────────────────────────

let courseHandle: CourseHandle | null = null;

function mount(units: number, image: string | null, wordmark = 'Flamingo+'): boolean {
  courseHandle?.destroy();
  courseHost.replaceChildren();
  const base = newCourse('Flamingo Plus — Onboarding', 0);
  const video: VideoRef = { kind: 'stored', mediaId: 'm', name: 'a.mp4', mime: 'video/mp4', bytes: 1, duration: 60, width: 1280, height: 720, hasAudio: true };
  const course: QuizCourse = {
    ...base,
    theme: { ...base.theme, logo: { ...base.theme.logo, image, text: wordmark } },
    units: Array.from({ length: units }, (_, i) => {
      const u = newUnit(`Welcome section ${i + 1}`, video);
      u.id = `u${i}`;
      u.quiz.questions = [{
        id: `q${i}`,
        kind: 'single',
        correct: 1,
        prompt: 'How does Flamingo Plus measure success?',
        options: ['By transactions per hour', 'By customer satisfaction and long term relationships', 'By premium inventory'],
      }];
      return u;
    }),
  };
  courseHandle = mountCourse(courseHost, {
    course,
    createAdapter: () =>
      ({
        hasNativeControls: true,
        attach: () => Promise.resolve(),
        play: () => Promise.resolve(),
        pause: () => {},
        seek: () => {},
        currentTime: () => 0,
        duration: () => 60,
        on: () => () => {},
        destroy: () => {},
      }) as never,
    startAt: { unitIndex: 0, screen: 'quiz', questionIndex: 0 },
  });
  return true;
}

/**
 * Mount at the COVER — the screen before the first video — with the author's copy
 * patched in, so a spec can assert that what the editor writes is what a learner
 * reads. Separate from `mount` rather than another parameter on it: the cover is a
 * different screen with a different question ("does my wording render?"), and one
 * mounter growing a flag per screen is how a harness becomes unreadable.
 */
function mountCover(cover: Partial<CoverSpec>, units = 1): boolean {
  courseHandle?.destroy();
  courseHost.replaceChildren();
  const base = newCourse('Somthing cool', 0);
  const video: VideoRef = { kind: 'stored', mediaId: 'm', name: 'a.mp4', mime: 'video/mp4', bytes: 1, duration: 300, width: 1280, height: 720, hasAudio: true };
  courseHandle = mountCourse(courseHost, {
    course: {
      ...base,
      cover: { ...base.cover, ...cover },
      units: Array.from({ length: units }, (_, i) => {
        const u = newUnit(`Welcome section ${i + 1}`, video);
        u.id = `u${i}`;
        u.quiz.questions = [{ id: `q${i}`, kind: 'single', correct: 1, prompt: 'How does it work?', options: ['a', 'b'] }];
        return u;
      }),
    },
    createAdapter: () =>
      ({
        hasNativeControls: true,
        attach: () => Promise.resolve(),
        play: () => Promise.resolve(),
        pause: () => {},
        seek: () => {},
        currentTime: () => 0,
        duration: () => 60,
        on: () => () => {},
        destroy: () => {},
      }) as never,
    startAt: { unitIndex: 0, screen: 'cover' },
  });
  return true;
}

const api = { renderSlide, reset, inkLines, markBottom, textTopBelow, inkBelow, mount, mountCover, STAGE_WIDTH, STAGE_HEIGHT, MARK, WIDE_MARK };
Object.assign(window as unknown as Record<string, unknown>, { __slides: api });
(window as unknown as Record<string, unknown>).__slidesReady = true;

export type SlidesApi = typeof api;
