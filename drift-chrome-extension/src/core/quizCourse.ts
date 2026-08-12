// The TRAINING COURSE model: a chain of video⇄quiz UNITS, and the rules that keep
// that chain honest.
//
// THE ONE IDEA THIS MODULE ENFORCES — a course is one repeating pair, iterated:
//
//     cover → [ unit.video → unit.quiz ] × N → results
//
// One video has one question set. Both halves are REQUIRED (`CourseUnit.video`
// and `.quiz` are not optional), because the earlier draft of this feature let a
// section exist without a quiz and the whole product then had two shapes to
// support: "gated course" and "video playlist that sometimes asks something".
// Every screen, every record and every export got more complicated to serve a
// mode nobody asked for. So the pairing is in the TYPE, and `readiness()` is what
// stops a half-built pair reaching a learner.
//
// WHY `clip` STILL EXISTS alongside one-file-per-unit: the rule is one video per
// UNIT, not one FILE per unit. A 40-minute recording marked into five chapters is
// five units sharing one `mediaId` with five different clips — the learner cannot
// tell, the record cannot tell, and the author gets to work the way their source
// material actually arrived. (Same discipline as slideTimeline: one partition,
// several ways to edit it.)
//
// NOTHING HERE GENERATES ANYTHING. There is no model, no LLM, no speech synthesis
// and no speech recognition anywhere in this tool — see docs/quiz-studio-spec.md
// §2.4/§11. Questions are imported or typed; transcripts are imported captions.
// That is what makes this module pure, instant, offline and testable.
//
// Pure + framework-free (no React, no DOM, no chrome.*) → unit-tested directly.

// Type-only imports: ERASED at compile time, so this module (and the runtime that
// consumes it) has NO runtime edge into the deck's module graph. We borrow the
// deck's motion vocabulary because a user who has learned "spring / stagger /
// slide-up" in the Design Studio should not have to learn a second dialect — but
// the quiz runtime has to stay small enough to inline into an exported HTML file,
// so it cannot pull slideTheme's presets and style tables in with it.
import type { RevealMode, SpringConfig } from './slideTheme';
import type { TransitionSetting } from './slideTransitions';
import type { TranscriptSegment } from './ttsBatch';
// Type-only in BOTH directions (quizLayout imports `Question` from here), so the
// quizCourse ↔ quizLayout relationship is a pure compile-time cycle with no
// runtime edge — the same arrangement presentation.ts has with slideTheme.
import type { OptionStyle, RenderQuestionLayout } from './quizLayout';
import { dataUriBytes } from './quizImages';

/** Bumped when the payload shape changes so an old record can be spotted. */
export const COURSE_PAYLOAD_VERSION = 1;

/** Ceiling on options per question. THREE is the default, not four — see
 *  `DEFAULT_OPTION_COUNT`. Six is where a card stops being scannable. */
export const MAX_OPTIONS = 6;
export const MIN_OPTIONS = 2;

/**
 * How many options a NEW question gets.
 *
 * Three, not four. Most four-option items have only two functioning distractors,
 * and three-option items perform comparably on difficulty and discrimination
 * while being quicker to answer and much quicker to write well. Four is available
 * — it is just not the thing we pre-fill, because a padded fourth option is how
 * you get a distractor nobody ever picks.
 */
export const DEFAULT_OPTION_COUNT = 3;

/** Letters used to LABEL option positions in the UI and in the human-readable
 *  import/export format. Positions, never identity — see `SingleChoice.correct`. */
export const OPTION_LETTERS = ['A', 'B', 'C', 'D', 'E', 'F'] as const;

// ── media ────────────────────────────────────────────────────────────────────

/**
 * A unit's playable half, by REFERENCE, never by bytes.
 *
 * `stored` keeps the Blob in IndexedDB (courseStore's `media` store) so the
 * course payload stays a few KB and draft-autosave stays cheap. Several units may
 * share one `mediaId` (the chaptered case above), which is why media is
 * ref-counted rather than deleted with its unit.
 *
 * `deck` points at a PRESENTATION FROM THE LIBRARY — a project the user already
 * built in the Generate Presentation tool. This is the highest-value source we
 * have: those decks are already narrated, already timed, already on-brand, and
 * they are the most likely thing an author actually wants to teach from. It is a
 * reference (a `deckId`), not a copy, for the same reason `stored` is: the deck
 * may be megabytes of audio, and duplicating it into the course payload would
 * mean two copies drifting apart the moment somebody edits the deck.
 *
 * A deck is NOT pre-rendered to video for in-app playback. It is drawn live from
 * the deck's own slides + MP3, which is what the studio preview already does — so
 * choosing a deck costs nothing and stays in sync with edits. The EXPORT is where
 * that changes: a standalone HTML file cannot carry the deck renderer, so a
 * deck-backed unit must be rendered to MP4 at export time (see `readiness`).
 *
 * `embed` is DECLARED BUT NOT IMPLEMENTED. Gating a YouTube iframe cannot
 * guarantee "the video finished", and shipping a gate that can be skipped is
 * worse than shipping no gate. The type exists so adding it later is an addition
 * rather than surgery on every consumer.
 */
export type VideoRef =
  | {
      kind: 'stored';
      mediaId: string;
      name: string;
      mime: string;
      bytes: number;
      duration: number;
      width: number;
      height: number;
      codec?: string;
      hasAudio: boolean;
    }
  | { kind: 'url'; src: string; name?: string; duration?: number }
  | {
      kind: 'deck';
      /** DeckIndexEntry.id in the presentation library. */
      deckId: string;
      /** Snapshotted for display + duration maths so the unit list can render
       *  without opening the (heavy) deck payload. Refreshed when the deck is
       *  re-picked; a stale title is cosmetic, a stale duration is not, which is
       *  why `relinkDeck` exists in courseStore. */
      title: string;
      duration: number;
      slideCount: number;
      /** Optional MP4 rendered from this deck, once, for export. Absent = the
       *  course can be played in-app but not exported until it is rendered. */
      renderedMediaId?: string;
    }
  | { kind: 'embed'; provider: 'youtube' | 'vimeo'; id: string };

/** True when this unit's video can be played by a plain `<video>` element — i.e.
 *  everything an exported, dependency-free HTML file can handle on its own. */
export function isSelfContainedVideo(v: VideoRef | null): boolean {
  if (!v) return false;
  if (v.kind === 'stored' || v.kind === 'url') return true;
  if (v.kind === 'deck') return Boolean(v.renderedMediaId);
  return false;
}

/** An imported caption track. `kind` distinguishes the WCAG-required captions
 *  from a chapters track (which we consume into units and never render). */
export interface CaptionTrack {
  /** BCP-47. Drives `<track srclang>`. */
  lang: string;
  label: string;
  /** The cues, as the same TranscriptSegment shape the rest of the codebase uses
   *  — so the caption list is also the surface an author clicks to set a
   *  question's `cue`. `raw` holds the verbatim cue text so a re-serialise
   *  round-trips settings/positioning we don't model. */
  cues: TranscriptSegment[];
  /** False for machine-generated text. Auto captions do not meet WCAG's accuracy
   *  bar, so anything unreviewed must be visibly marked, never silently shipped.
   *  (Nothing in this tool generates captions — this flag exists for tracks
   *  imported from a platform's auto-caption export.) */
  reviewed: boolean;
}

// ── questions ────────────────────────────────────────────────────────────────

export interface QuestionBase {
  id: string;
  prompt: string;
  /**
   * Where in THIS unit's video the answer is given.
   *
   * Powers "Rewatch 04:12 →" after a wrong answer (H5P's
   * `adaptivity.wrong.seekTo`), which is the single most valuable idea the
   * interactive-video field has that the reference prototype lacks. Authored by
   * clicking a caption line, never by typing a timestamp — a timestamp field
   * stays empty forever.
   */
  cue?: { start: number; end: number };
  /** Shown once the question closes. The teaching moment, not decoration. */
  explanation?: string;
  points?: number;
  overrides?: QuestionOverrides;
  /**
   * A QUESTION IS A SLIDE, so it gets an arrangement.
   *
   * Absent means "auto" — derived from the question's own content shape by
   * `quizLayout.autoLayout`, which measures rather than guesses. Setting it PINS
   * the arrangement for this question the way a slide's `overrides.layout` pins a
   * slide's. Note there is no diversifier: unlike the deck, identical shapes
   * deliberately get identical layouts (see quizLayout's header).
   */
  layout?: RenderQuestionLayout;
  /** How the options are dressed — a second, orthogonal axis to `layout`, so any
   *  style works in any arrangement. Absent = the course default. */
  optionStyle?: OptionStyle;
  /** A picture in the prompt. Its presence is what makes the 'aside' layout the
   *  auto choice, since no other arrangement has anywhere to put it. */
  media?: QuestionMedia;
  /**
   * The option KEYS this question was imported with, when they were not the
   * canonical A,B,C… — e.g. a bank keyed "1,2,3" or "a,c,d".
   *
   * Exists purely so `toQuizBank` can hand somebody's file back the way it came.
   * Relabelling another team's question bank on a round trip is a silent edit to
   * their document, and the diff would be blamed on us. Never rendered: the UI
   * always shows canonical letters, because a learner should not see "option 1,
   * option 3, option 4".
   */
  sourceLetters?: string[];
}

/** An image in a question's prompt. Data URI or a packaged relative path — the
 *  same two options the theme's logo has, for the same offline-export reason. */
export interface QuestionMedia {
  kind: 'image';
  src: string;
  /** Required by the type, because an image that carries meaning in an assessment
   *  and has no alt text is an unanswerable question for a screen-reader user.
   *  Empty string is legal and means "decorative", which is a claim the author
   *  makes deliberately rather than by omission. */
  alt: string;
  fit?: 'contain' | 'cover';
}

export interface SingleChoice extends QuestionBase {
  kind: 'single';
  /** 2–6 entries. NEVER padded to four. */
  options: string[];
  /**
   * INDEX of the correct option, not its letter.
   *
   * The author-facing format keys options by letter (`"answer": "C"`), and a
   * letter is a POSITION — the moment options shuffle, the letter is a lie. So
   * letter↔index conversion happens exactly once, at the import boundary
   * (quizImport), and everything downstream reasons about indices.
   */
  correct: number;
  shuffle?: boolean;
}

export interface TrueFalse extends QuestionBase {
  kind: 'true-false';
  /** Kept as its own kind rather than a two-option SingleChoice so the editor can
   *  offer True/False directly and the exporters can emit `type=true-false` for
   *  SCORM 2004 interactions. */
  correct: boolean;
}

export interface MultiSelect extends QuestionBase {
  kind: 'multi';
  options: string[];
  /** Sorted indices. Scored all-or-nothing in v1: partial credit needs a policy
   *  decision (and a mastery gate makes partial credit meaningless anyway). */
  correct: number[];
  shuffle?: boolean;
}

export type Question = SingleChoice | TrueFalse | MultiSelect;

/** Per-question departures from the unit/course look. Mirrors Slide.overrides,
 *  including that every field is optional so "Follow course" is a delete. */
export interface QuestionOverrides {
  brand?: string;
  ink?: string;
  surface?: string;
  screenTransition?: TransitionSetting;
  reveal?: RevealMode;
  staggerMs?: number;
  spring?: SpringConfig;
  feedback?: FeedbackFx;
}

// ── the unit: one video, one question set ────────────────────────────────────

export interface Quiz {
  id: string;
  /** Usually mirrors the unit title; kept separate because the imported bank
   *  carries its own topic string and round-tripping it matters. */
  topic: string;
  /**
   * The `id` the imported bank carried, if any.
   *
   * Same discipline as `Question.sourceLetters`: a file that arrived WITHOUT quiz ids
   * must come back without them. Emitting a helpful `id: 1` we invented would show up
   * as a diff in somebody else's document and be blamed on us.
   */
  sourceId?: number | string;
  /** ≥1 to export. May be empty while authoring — see `readiness`. */
  questions: Question[];
  gating?: Partial<GatingPolicy>;
  /** The prototype's "Before you continue — test what you learned" copy. */
  intro?: { eyebrow?: string; body?: string };
}

export interface CourseUnit {
  id: string;
  title: string;
  /** "Section 2". Absent = derived from position, so renumbering is free. */
  eyebrow?: string;
  /** REQUIRED half one. `null` only ever exists mid-authoring, and `readiness`
   *  is what refuses to publish it — the TYPE says a unit has a video. */
  video: VideoRef | null;
  /** Where this unit sits inside the video. Absent = the whole file. */
  clip?: { start: number; end: number };
  /** REQUIRED half two. */
  quiz: Quiz;
  captions?: CaptionTrack;
  /** Derived from `captions` at import; kept separately so a course can carry a
   *  transcript for cue-picking even when the author does not ship captions. */
  transcript?: TranscriptSegment[];
  poster?: string;
  /** Fraction of the clip that counts as watched. Feeds the xAPI Video Profile's
   *  `completion-threshold`, and decides when `video.ended` is honest. */
  completionThreshold?: number;
  /** Unit-level look overrides — the tier between question and course, so "the
   *  compliance section looks different" is one edit and not eight. */
  overrides?: QuestionOverrides;
}

// ── gating ───────────────────────────────────────────────────────────────────

export type VideoSeekPolicy = 'free' | 'watched-only' | 'locked';

export interface GatingPolicy {
  /** Must every question be answered correctly before moving on? The brief: yes. */
  requireCorrect: boolean;
  /** Disable a wrong option once picked (the prototype's behaviour). */
  lockWrongOptions: boolean;
  /** After N wrong attempts, reveal the answer and allow progress. 0 = never. */
  revealAfterAttempts: number;
  /** Offer "rewatch the moment that answers this" after a wrong answer. */
  rewatchOnWrong: boolean;
  shuffleOptions: boolean;
  shuffleQuestions: boolean;
  /**
   * 'watched-only' — rewind freely, never fast-forward past your high-water mark
   * — is the honest middle. 'locked' provokes rage-quitting; 'free' makes the
   * gate theatre.
   */
  videoSeek: VideoSeekPolicy;
  /** Pass mark applied to FIRST-ATTEMPT score. See `scoreQuiz`. */
  passMark: number;
  /** 0 = unlimited. */
  maxAttemptsPerQuestion: number;
  /** May a learner revisit a completed unit? Replay is read-only and never
   *  re-scored, so this is a convenience, not a scoring policy. */
  allowReplay: boolean;
}

export const DEFAULT_GATING: GatingPolicy = {
  requireCorrect: true,
  lockWrongOptions: true,
  revealAfterAttempts: 0,
  rewatchOnWrong: true,
  shuffleOptions: false,
  shuffleQuestions: false,
  videoSeek: 'watched-only',
  passMark: 80,
  maxAttemptsPerQuestion: 0,
  allowReplay: true,
};

// ── look & motion ────────────────────────────────────────────────────────────

export type FeedbackFx = 'flash' | 'ring' | 'flash+ring' | 'shake' | 'none';

export interface CourseMotion {
  screenTransition: TransitionSetting;
  /** The deck's 'narration' mode lands each bullet on its spoken cue. There is no
   *  narration here (no TTS anywhere in this tool), so it RESOLVES to 'stagger'
   *  rather than being offered and silently doing nothing. */
  reveal: RevealMode;
  staggerMs: number;
  spring: SpringConfig;
  feedback: FeedbackFx;
  celebration: 'trophy-pop' | 'confetti' | 'none';
  /** Author-side reduce. The prefers-reduced-motion media query ALWAYS wins on
   *  top of this; there is deliberately no setting that can re-enable motion for
   *  a user who asked for less. */
  reduceMotion: boolean;
}

export interface BackdropSpec {
  /** 2–3 gradient stops, painted at 135°, as in the reference prototype. */
  stops: string[];
  /** Optional white radial highlight (the prototype's top-right bloom). */
  highlight: boolean;
}

export interface CourseTheme {
  presetId: string;
  brand: string;
  /** Hover/press shade. Derived from `brand` when absent (see quizStyles). */
  brandStrong?: string;
  ink: string;
  inkSoft: string;
  surface: string;
  success: string;
  danger: string;
  /**
   * The THIRD state — "you got there, but it took a few goes". The results screen's
   * two-tries chip, and anything else that is neither right nor wrong.
   *
   * Optional because it postdates the courses already saved; `quizStyles` derives an
   * amber from the palette when it is absent. It exists at all because the chip used to
   * be a hardcoded `#F59E0B` / `#B45309` pair, which is invisible on a dark palette —
   * the sort of thing that only surfaces the moment somebody ships a dark theme.
   */
  warning?: string;
  backdrop: BackdropSpec;
  /** System-safe stacks only: an exported course usually runs from file:// or an
   *  offline LMS, where a remote font either fails or hangs. */
  fontStack: string;
  radius: number;
  radiusSm: number;
  logo: { image: string | null; text: string; scale: number };
  /**
   * A full-page background image, cover-fit behind every screen, under a scrim.
   *
   * Cover-fit and NOT aspect-checked, unlike the deck's: a quiz page is 380px wide in
   * a side panel and 3:4 on an upright phone, so there is no single shape to match.
   * `backgroundScrim` is what keeps text legible over it — see quizStyles.
   */
  backgroundImage: string | null;
  /** 0–1: how heavily the scrim veils the image so the type stays readable. Higher =
   *  more veil. The default is not 0: an unveiled photograph behind body copy is the
   *  single most reliable way to fail a contrast check. */
  backgroundScrim: number;
  motion: CourseMotion;
  /** Course-wide answer dressing. A question may override it. */
  optionStyle: OptionStyle;
  /**
   * 'auto' keeps each question's own (shape-derived) arrangement; anything else
   * pins the WHOLE course to one. Mirrors the deck's `layoutMode`, and it earns
   * its place here for a reason the deck does not have: some organisations want
   * every question in a compliance course to look identical, and "pin it once"
   * beats pinning it 78 times.
   */
  layoutMode: 'auto' | RenderQuestionLayout;
  /** One global type nudge, 0.7–1.3. See quizLayout.tierPx for why this is one
   *  knob and not five. */
  typeScale: number;
}

/**
 * How the ITERATION is shown. Display-only by construction: nothing in here may
 * change gating, scoring or the record, which is asserted by a test. An author
 * reaching for "hide the counter" must not be able to turn the gate off by
 * accident.
 */
export interface DisplaySpec {
  rail: 'dots' | 'numbers' | 'titles' | 'none';
  showUnitCounter: boolean;
  showQuestionCounter: boolean;
  showQuizProgressBar: boolean;
  /** The short "Section 3 complete — up next…" beat between units. */
  unitCompleteBeat: boolean;
  contentsMenu: boolean;
  /** Wording only: "Section" / "Chapter" / "Module" / "Lesson". */
  videoLabel: 'section' | 'chapter' | 'module' | 'lesson';
  showTimeRemaining: boolean;
}

export const DEFAULT_DISPLAY: DisplaySpec = {
  rail: 'dots',
  showUnitCounter: true,
  showQuestionCounter: true,
  showQuizProgressBar: true,
  unitCompleteBeat: true,
  contentsMenu: true,
  videoLabel: 'section',
  showTimeRemaining: false,
};

/**
 * The reference prototype's palette, promoted to data. Its token names are kept so the
 * exported CSS stays legible to whoever inherits it.
 *
 * It is also the `flamingo` entry of {@link QUIZ_THEME_PRESETS}, and a test asserts the
 * two agree — kept as a literal here rather than imported from the catalogue because the
 * catalogue's types come from this file, and a value import back would close the cycle.
 *
 * `success` and `danger` are a step darker than the prototype's (#16A34A / #E11D48). Those
 * are drawn as TEXT on a 14% wash of themselves in the results chips, where they measured
 * 3.8:1 — under AA for 13px bold. Nothing about the tick or the ring changes perceptibly.
 */
export const DEFAULT_THEME: CourseTheme = {
  presetId: 'flamingo',
  brand: '#D6006E',
  brandStrong: '#AE0059',
  ink: '#141414',
  inkSoft: '#55505A',
  surface: '#FFFFFF',
  success: '#166534',
  danger: '#BE123C',
  warning: '#92400E',
  backdrop: { stops: ['#F8D8E7', '#F5E3EE', '#F2ECF1'], highlight: true },
  fontStack: '"Helvetica Neue", "HelveticaNeue", Helvetica, Arial, "Segoe UI", Roboto, sans-serif',
  radius: 18,
  radiusSm: 14,
  logo: { image: null, text: 'Flamingo+', scale: 1 },
  backgroundImage: null,
  backgroundScrim: 0.55,
  motion: {
    screenTransition: 'auto',
    reveal: 'stagger',
    staggerMs: 90,
    spring: { stiffness: 100, damping: 14, mass: 0.6 },
    feedback: 'flash+ring',
    celebration: 'trophy-pop',
    reduceMotion: false,
  },
  optionStyle: 'card',
  layoutMode: 'auto',
  typeScale: 1,
};

// ── course ───────────────────────────────────────────────────────────────────

export interface CoverSpec {
  eyebrow: string;
  body: string;
  ctaLabel: string;
  /** The three "8 questions / one correct answer / answer all to advance" cards. */
  bullets: Array<{ title: string; detail: string }>;
  /**
   * Show the derived "3 sections · 12 questions · ~14 min" line under the button.
   *
   * OPTIONAL, and absent means SHOWN — every course saved before this field existed
   * had the line, and a course that loads differently after an upgrade is a course
   * the author has to re-check. `showMeta === false` is the only value that hides it,
   * which is what {@link coverMeta} returning null encodes.
   *
   * Worth a switch at all because the line is an ESTIMATE the author cannot correct:
   * it is counted from the videos and the question bank. On a two-question course
   * "~7 min" is noise, and on a compliance course it is a promise somebody will hold
   * you to. The honest options are to show it or not to.
   */
  showMeta?: boolean;
}

/**
 * Rough runtime of one unit, for the cover's "~34 min".
 *
 * In the MODEL rather than the runtime because two surfaces need the same number
 * and neither may be allowed to guess differently: the player renders it and the
 * studio's cover editor previews it. A second estimate in the editor is a number
 * that disagrees with the one the learner sees.
 */
export function estimateUnitSeconds(unit: CourseUnit): number {
  const video = unit.clip ? unit.clip.end - unit.clip.start : unit.video && unit.video.kind !== 'embed' ? (unit.video.duration ?? 0) : 0;
  // ~12s a question is what the reference prototype's "8 questions · ~4 min"
  // implies, and it has proved about right.
  return Math.max(0, video) + unit.quiz.questions.length * 12;
}

/**
 * The cover's summary line, or null when it is switched off.
 *
 * ── WHY THIS IS A FUNCTION AND NOT A TEMPLATE STRING ────────────────────────
 *
 * It used to be built in the renderer by concatenation:
 *
 *     `${units.length} ${display.videoLabel}s · ${qCount} questions · ~${mins} min`
 *
 * which is wrong twice. It pluralises by gluing an "s" on, so a one-section course
 * announced itself as "1 sections · 1 questions" — the defect is right there in the
 * first screen of every small course. And it is the one string the runtime renders
 * that never went through {@link t}, in a file whose whole claim is that it has no
 * English baked into it: a translator could reach every other word on the screen and
 * not this one.
 *
 * Both follow from the same mistake — treating a sentence as concatenation — so both
 * are fixed in the same place. Singular and plural are separate keys, which is the
 * pattern the l10n map already uses for `oneTry` / `nTries`, and it is the only one
 * that survives a language where the plural is not a suffix.
 */
export function coverMeta(course: Pick<QuizCourse, 'units' | 'cover' | 'display' | 'l10n'>): string | null {
  if (course.cover.showMeta === false) return null;
  const units = course.units.length;
  const questions = course.units.reduce((n, u) => n + u.quiz.questions.length, 0);
  const minutes = Math.max(1, Math.round(course.units.reduce((n, u) => n + estimateUnitSeconds(u), 0) / 60));
  const label = course.display.videoLabel;
  return t(course, 'coverMeta', {
    units: t(course, units === 1 ? 'oneUnit' : 'nUnits', { n: units, label }),
    questions: t(course, questions === 1 ? 'oneQuestion' : 'nQuestions', { n: questions }),
    minutes,
  });
}

export interface ResultsSpec {
  showAttemptBreakdown: boolean;
  showReview: boolean;
  /** The prototype's "continue to the next training video" handoff. */
  handoff: { label: string; sublabel: string; ctaLabel: string } | null;
  allowRecordDownload: boolean;
}

export interface QuizCourse {
  id: string;
  version: number;
  /**
   * Hash of the ASSESSED substance — see `computeContentVersion` for exactly what
   * is and is not included, and why. Stamped into every record so an auditor can
   * answer "which version of the training did this person complete?", which is
   * the question regulators actually ask.
   */
  contentVersion: string;
  title: string;
  subtitle?: string;
  /** THE SPINE. Ordered; each entry is one video paired with one question set. */
  units: CourseUnit[];
  theme: CourseTheme;
  gating: GatingPolicy;
  cover: CoverSpec;
  results: ResultsSpec;
  display: DisplaySpec;
  attestation?: { required: boolean; text: string };
  /** Every string the runtime renders, so the copy is editable and the runtime
   *  has no English baked into it. */
  l10n: Record<string, string>;
  locale: string;
  createdAt: number;
  updatedAt: number;
}

/** Default copy. Reproduces the reference prototype's wording verbatim so the
 *  known-good output is unchanged until somebody deliberately edits it. */
export const DEFAULT_L10N: Record<string, string> = {
  start: 'Start training',
  next: 'Next question',
  nextVideo: 'Next video',
  seeResults: 'See results',
  check: 'Check answer',
  correctFirst: 'Correct — first try!',
  correctAfter: 'Correct after {n} tries.',
  wrong: 'Not quite — try another answer.',
  revealed: 'The correct answer is shown above.',
  rewatch: 'Rewatch {time}',
  backToQuestion: 'Back to question {n}',
  questionCounter: 'Question {n} of {total}',
  unitCounter: '{label} {n} of {total}',
  chooseOne: 'Choose one answer',
  chooseAll: 'Select all that apply',
  watchToEnd: 'Watch to the end — {n} questions follow.',
  quizIntro: 'Before you continue — test what you learned in this section:',
  unitComplete: '{label} {n} complete',
  unitFirstTry: '{correct} of {total} first try',
  upNext: 'Up next',
  resultsTitle: 'Training complete',
  resultsPerfect: 'Flawless run — you answered every question correctly on the first try.',
  resultsGood: 'You answered all {total} questions correctly. Here is how it went.',
  // The two lines the screen had no way to say, so it said `resultsGood` instead —
  // claiming a perfect score over a report of zeros. See `summaryLine`.
  resultsPartial: 'You answered {correct} of {total} questions correctly. Here is how it went.',
  resultsNone: 'No answers recorded yet — none of the {total} questions has been answered.',
  statCorrect: 'Correct',
  statFirstTry: 'First try',
  statAttempts: 'Total attempts',
  ofTotal: '{n} of {total}',
  attemptsTitle: 'Attempts per question',
  reviewTitle: 'Review — questions you found tricky',
  reviewPerfect: 'Perfect run — nothing to review.',
  notAttempted: 'Not attempted',
  chipRevealed: 'Answer shown',
  chipWrong: 'Not answered correctly',
  noteRetried: 'You got this one on try {n}.',
  noteRevealed: 'The answer was shown to you after your attempts ran out.',
  noteWrong: 'Your last answer to this one was not correct.',
  noteUnattempted: 'This question was not answered.',
  reportChanged: 'The quiz was edited while this run was in progress, so earlier answers no longer match the questions below.',
  correctAnswerIs: 'Correct answer',
  downloadRecord: 'Download my record',
  attestLabel: 'I confirm I watched the training and answered the questions myself.',
  contents: 'Contents',
  // The cover's summary line. Three keys rather than one sentence because the plural
  // of "section" is not "section" + "s" in most languages — see coverMeta.
  coverMeta: '{units} · {questions} · ~{minutes} min',
  oneUnit: '1 {label}',
  nUnits: '{n} {label}s',
  oneQuestion: '1 question',
  nQuestions: '{n} questions',
  locked: 'Locked',
  done: 'Done',
  current: 'Current',
  previewBadge: 'PREVIEW',
  previewNote: 'Nothing is recorded in preview.',
  oneTry: '1 try',
  nTries: '{n} tries',
  true: 'True',
  false: 'False',
  startAgain: 'Start again',
  handoffBusy: 'Loading…',
};

export const DEFAULT_COVER: CoverSpec = {
  eyebrow: 'Before you start',
  body:
    'Each section has a short quiz. Every question must be answered correctly before the next video unlocks, so take your time.',
  ctaLabel: 'Start training',
  bullets: [
    { title: 'Video + quiz', detail: 'One quiz per section' },
    { title: 'One correct answer', detail: 'Multiple choice' },
    { title: 'Answer all to advance', detail: 'Then continue to the next video' },
  ],
};

export const DEFAULT_RESULTS: ResultsSpec = {
  showAttemptBreakdown: true,
  showReview: true,
  handoff: null,
  allowRecordDownload: true,
};

// ── ids ──────────────────────────────────────────────────────────────────────

/**
 * Short, collision-resistant-enough id.
 *
 * `crypto.randomUUID` when available, else a counter+random fallback — because
 * this module is unit-tested in environments where `crypto` may be stubbed, and a
 * model helper that throws in a test harness is a helper nobody uses.
 */
let idCounter = 0;
export function newId(prefix = 'id'): string {
  const rand =
    typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID().slice(0, 8)
      : `${(idCounter++).toString(36)}${Math.floor(Math.random() * 1e6).toString(36)}`;
  return `${prefix}_${rand}`;
}

// ── constructors ─────────────────────────────────────────────────────────────

export function emptyQuiz(topic = ''): Quiz {
  return { id: newId('qz'), topic, questions: [] };
}

export function newQuestion(prompt = '', optionCount = DEFAULT_OPTION_COUNT): SingleChoice {
  const n = clamp(optionCount, MIN_OPTIONS, MAX_OPTIONS);
  return { id: newId('q'), kind: 'single', prompt, options: Array.from({ length: n }, () => ''), correct: 0 };
}

export function newUnit(title = '', video: VideoRef | null = null): CourseUnit {
  return { id: newId('u'), title, video, quiz: emptyQuiz(title) };
}

export function newCourse(title = 'Untitled training', now = 0): QuizCourse {
  const course: QuizCourse = {
    id: newId('course'),
    version: COURSE_PAYLOAD_VERSION,
    contentVersion: '',
    title,
    units: [],
    theme: cloneTheme(DEFAULT_THEME),
    gating: { ...DEFAULT_GATING },
    cover: { ...DEFAULT_COVER, bullets: DEFAULT_COVER.bullets.map((b) => ({ ...b })) },
    results: { ...DEFAULT_RESULTS },
    display: { ...DEFAULT_DISPLAY },
    l10n: { ...DEFAULT_L10N },
    locale: 'en',
    createdAt: now,
    updatedAt: now,
  };
  course.contentVersion = computeContentVersion(course);
  return course;
}

export function cloneTheme(t: CourseTheme): CourseTheme {
  return {
    ...t,
    backdrop: { ...t.backdrop, stops: [...t.backdrop.stops] },
    logo: { ...t.logo },
    motion: { ...t.motion, spring: { ...t.motion.spring } },
  };
}

/**
 * Bytes the course's inline images weigh.
 *
 * Every one of them is a data URI living in the payload, so this is what a
 * single-file export pays and what the draft writes on every autosave. Surfaced so the
 * studio can say "your logo is 4 MB" before an author discovers it at export time.
 */
export function themeImageBytes(theme: CourseTheme): number {
  return dataUriBytes(theme.logo.image) + dataUriBytes(theme.backgroundImage);
}

export function courseImageBytes(course: Pick<QuizCourse, 'theme' | 'units'>): number {
  return (
    themeImageBytes(course.theme) +
    course.units.reduce((n, u) => n + u.quiz.questions.reduce((m, q) => m + dataUriBytes(q.media?.src), 0) + dataUriBytes(u.poster), 0)
  );
}

// ── resolution: question → unit → course ─────────────────────────────────────

/** The three colours + motion actually used to draw one question. THE single
 *  merge point, so a per-question value cannot diverge between the studio
 *  preview and the exported page. */
export interface ResolvedLook {
  brand: string;
  ink: string;
  surface: string;
  screenTransition: TransitionSetting;
  reveal: RevealMode;
  staggerMs: number;
  spring: SpringConfig;
  feedback: FeedbackFx;
}

export function resolveLook(
  question: Pick<Question, 'overrides'> | null,
  unit: Pick<CourseUnit, 'overrides'> | null,
  theme: CourseTheme,
): ResolvedLook {
  const q = question?.overrides ?? {};
  const u = unit?.overrides ?? {};
  const m = theme.motion;
  // Precedence, narrowest first — question beats unit beats course. `??` (not `||`)
  // so a deliberate 0 (staggerMs: 0 = "all at once") survives the merge.
  return {
    brand: q.brand ?? u.brand ?? theme.brand,
    ink: q.ink ?? u.ink ?? theme.ink,
    surface: q.surface ?? u.surface ?? theme.surface,
    screenTransition: q.screenTransition ?? u.screenTransition ?? m.screenTransition,
    // 'narration' has no meaning without spoken audio; collapse it here rather
    // than teaching every consumer to special-case it.
    reveal: normaliseReveal(q.reveal ?? u.reveal ?? m.reveal),
    staggerMs: q.staggerMs ?? u.staggerMs ?? m.staggerMs,
    spring: q.spring ?? u.spring ?? m.spring,
    feedback: q.feedback ?? u.feedback ?? m.feedback,
  };
}

export function normaliseReveal(mode: RevealMode): Exclude<RevealMode, 'narration'> {
  return mode === 'narration' ? 'stagger' : mode;
}

/** Course gating with a unit's quiz-level overrides applied. */
export function resolveGating(course: Pick<QuizCourse, 'gating'>, unit?: Pick<CourseUnit, 'quiz'> | null): GatingPolicy {
  return { ...course.gating, ...(unit?.quiz.gating ?? {}) };
}

// ── validation & readiness ───────────────────────────────────────────────────

export type ProblemLevel = 'blocker' | 'warning';

export interface Problem {
  level: ProblemLevel;
  /** Machine-readable so tests and the UI can key off it rather than the prose. */
  code: string;
  message: string;
  unitId?: string;
  questionId?: string;
}

export interface Readiness {
  ok: boolean;
  /** Units with zero blockers. Drives the "4 of 6 ready" counter. */
  readyUnits: number;
  totalUnits: number;
  problems: Problem[];
  /** Playable in the extension right now (the studio preview / the course tab).
   *  A deck-backed unit is playable here even before it is rendered to MP4. */
  playable: boolean;
  /** Exportable as a standalone file. Stricter than `playable`: every unit's
   *  video must be something a bare `<video>` can open. */
  exportable: boolean;
}

/**
 * Is this course publishable, and if not, exactly why?
 *
 * Two deliberate design rules:
 *
 *  1. NOTHING HERE THROWS, and nothing blocks AUTHORING. You must be allowed to
 *     be half-finished — that is what authoring is. Blockers stop EXPORT only.
 *  2. Every problem names its unit (and question), because "your course is
 *     incomplete" is useless and "Section 4 has no questions" is actionable.
 *
 * The pairing rule from the header is enforced here: a unit needs a video AND at
 * least one answerable question, or it cannot ship.
 */
export function readiness(course: QuizCourse): Readiness {
  const problems: Problem[] = [];
  const unitOk: boolean[] = [];

  if (course.units.length === 0) {
    problems.push({ level: 'blocker', code: 'no-units', message: 'Add a section — a course needs at least one video and its questions.' });
  }
  if (!course.title.trim()) {
    problems.push({ level: 'warning', code: 'no-title', message: 'The course has no title.' });
  }

  course.units.forEach((unit, i) => {
    const before = problems.length;
    const label = unit.title.trim() || `Section ${i + 1}`;

    if (!unit.video) {
      problems.push({ level: 'blocker', code: 'unit-no-video', message: `${label} has no video or presentation.`, unitId: unit.id });
    } else if (unit.video.kind === 'embed') {
      problems.push({
        level: 'blocker',
        code: 'unit-embed-video',
        message: `${label} uses an embedded video, which cannot be gated reliably yet.`,
        unitId: unit.id,
      });
    } else if (unit.video.kind === 'deck' && !unit.video.renderedMediaId) {
      // NOT a blocker: this course plays perfectly inside the extension, which is
      // where most of them will be watched. It only blocks the standalone export,
      // which `exportable` reports separately — conflating the two would stop an
      // author previewing a deck-backed course at all.
      problems.push({
        level: 'warning',
        code: 'unit-deck-not-rendered',
        message: `${label} plays the "${unit.video.title}" presentation live. Render it to video before exporting a standalone file.`,
        unitId: unit.id,
      });
    }

    if (unit.quiz.questions.length === 0) {
      problems.push({ level: 'blocker', code: 'unit-no-questions', message: `${label} has no questions.`, unitId: unit.id });
    }

    if (!unit.captions || unit.captions.cues.length === 0) {
      // A WARNING, not a blocker: captions are a WCAG requirement for this
      // content, but it is the author's risk to own — refusing to export would
      // just push them to a tool that does not mention accessibility at all.
      problems.push({
        level: 'warning',
        code: 'unit-no-captions',
        message: `${label} has no captions. Prerecorded training video needs them (WCAG 1.2.2).`,
        unitId: unit.id,
      });
    } else if (!unit.captions.reviewed) {
      problems.push({
        level: 'warning',
        code: 'unit-captions-unreviewed',
        message: `${label}'s captions are marked unreviewed.`,
        unitId: unit.id,
      });
    }

    for (const q of unit.quiz.questions) {
      problems.push(...validateQuestion(q, unit, label));
    }

    unitOk.push(problems.slice(before).every((p) => p.level !== 'blocker'));
  });

  const noBlockers = problems.every((p) => p.level !== 'blocker') && course.units.length > 0;
  return {
    ok: noBlockers,
    readyUnits: unitOk.filter(Boolean).length,
    totalUnits: course.units.length,
    problems,
    // Playable in the extension: the deck adapter covers deck units, so a live
    // presentation counts.
    playable: noBlockers,
    // Exportable as a standalone file: every unit's video must be something a bare
    // <video> can open. A deck-backed unit needs its MP4 render first.
    exportable: noBlockers && course.units.every((u) => isSelfContainedVideo(u.video)),
  };
}

/** Per-question rules. Split out so the editor can run them on one row without
 *  walking the whole course on every keystroke. */
export function validateQuestion(q: Question, unit?: CourseUnit | null, unitLabel = ''): Problem[] {
  const out: Problem[] = [];
  const at = unitLabel ? `${unitLabel}: ` : '';
  const add = (level: ProblemLevel, code: string, message: string) =>
    out.push({ level, code, message: at + message, unitId: unit?.id, questionId: q.id });

  if (!q.prompt.trim()) add('blocker', 'q-no-prompt', 'a question has no text.');
  else if (q.prompt.length > 240) add('warning', 'q-prompt-long', `question is ${q.prompt.length} characters — it will crowd the card.`);

  if (q.kind === 'single' || q.kind === 'multi') {
    const opts = q.options;
    const filled = opts.filter((o) => o.trim().length > 0);
    if (filled.length < MIN_OPTIONS) add('blocker', 'q-too-few-options', `"${short(q.prompt)}" needs at least ${MIN_OPTIONS} options.`);
    if (opts.length > MAX_OPTIONS) add('blocker', 'q-too-many-options', `"${short(q.prompt)}" has more than ${MAX_OPTIONS} options.`);
    if (opts.length !== filled.length) add('blocker', 'q-empty-option', `"${short(q.prompt)}" has a blank option.`);

    const seen = new Set<string>();
    for (const o of filled) {
      const key = o.trim().toLowerCase();
      if (seen.has(key)) add('blocker', 'q-duplicate-option', `"${short(q.prompt)}" repeats the option "${short(o)}".`);
      seen.add(key);
      if (o.length > 180) add('warning', 'q-option-long', `an option in "${short(q.prompt)}" is ${o.length} characters — it will wrap past the card.`);
    }

    if (q.kind === 'single') {
      if (!Number.isInteger(q.correct) || q.correct < 0 || q.correct >= opts.length) {
        add('blocker', 'q-no-correct', `"${short(q.prompt)}" has no correct answer marked.`);
      }
    } else {
      if (q.correct.length === 0) add('blocker', 'q-no-correct', `"${short(q.prompt)}" has no correct answers marked.`);
      if (q.correct.some((i) => !Number.isInteger(i) || i < 0 || i >= opts.length)) {
        add('blocker', 'q-correct-out-of-range', `"${short(q.prompt)}" points at an option that does not exist.`);
      }
    }
  }

  // A cue outside the unit's clip would seek the learner somewhere the section
  // does not cover — worse than having no rewatch button at all.
  if (q.cue && unit?.clip) {
    const { start, end } = unit.clip;
    if (q.cue.start < start - 0.5 || q.cue.start > end + 0.5) {
      add('warning', 'q-cue-outside-clip', `the rewatch point for "${short(q.prompt)}" is outside this section's clip.`);
    }
  }

  return out;
}

function short(s: string, n = 42): string {
  const t = s.trim();
  return t.length > n ? `${t.slice(0, n - 1)}…` : t;
}

export function clamp(n: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, n));
}

// ── question shape helpers ───────────────────────────────────────────────────

/**
 * The option texts of ANY question kind, in display order.
 *
 * `true-false` has no `options` array — its two choices are implied by the kind,
 * and storing them would let a course exist where the "True" option said
 * something else. This helper is the one place that asymmetry is resolved, so
 * every consumer (layout, fit, renderer, exporters, scoring) sees a plain string
 * array and none of them needs to know.
 */
export function optionTexts(q: Question, l10n?: Pick<QuizCourse, 'l10n'>): string[] {
  if (q.kind !== 'true-false') return q.options;
  return [l10n ? t(l10n, 'true') : 'True', l10n ? t(l10n, 'false') : 'False'];
}

/** The correct option INDICES of any kind, sorted. `true-false` maps to [0] for
 *  True and [1] for False, matching `optionTexts`' order. */
export function correctIndices(q: Question): number[] {
  if (q.kind === 'true-false') return [q.correct ? 0 : 1];
  if (q.kind === 'multi') return [...q.correct].sort((a, b) => a - b);
  return [q.correct];
}

/** Is this set of chosen indices right? All-or-nothing for multi-select — partial
 *  credit is meaningless under a mastery gate, where you keep going until you are
 *  correct anyway. */
export function isCorrectAnswer(q: Question, chosen: number[]): boolean {
  const want = correctIndices(q);
  if (chosen.length !== want.length) return false;
  const got = [...chosen].sort((a, b) => a - b);
  return want.every((v, i) => got[i] === v);
}

/**
 * Are these the SAME QUESTION as far as an answer is concerned?
 *
 * Identity (`id`) is deliberately not part of it — this is the test for "the object was
 * rebuilt but nothing a learner could notice changed", which is what a re-import or a
 * regenerate does. Everything the learner reads and everything that decides whether
 * they were right is compared; nothing else is (a cue, a layout hint or an explanation
 * can change without invalidating an answer).
 */
export function sameSubstance(a: Question, b: Question): boolean {
  if (a.kind !== b.kind || a.prompt !== b.prompt) return false;
  const optsA = a.kind === 'true-false' ? [] : a.options;
  const optsB = b.kind === 'true-false' ? [] : b.options;
  if (optsA.length !== optsB.length || optsA.some((o, i) => o !== optsB[i])) return false;
  const rightA = correctIndices(a);
  const rightB = correctIndices(b);
  return rightA.length === rightB.length && rightA.every((v, i) => v === rightB[i]);
}

// ── counts & labels ──────────────────────────────────────────────────────────

export function questionCount(course: Pick<QuizCourse, 'units'>): number {
  return course.units.reduce((n, u) => n + u.quiz.questions.length, 0);
}

export function unitDuration(unit: CourseUnit): number {
  if (unit.clip) return Math.max(0, unit.clip.end - unit.clip.start);
  if (!unit.video) return 0;
  return unit.video.kind === 'embed' ? 0 : (unit.video.duration ?? 0);
}

export function courseDuration(course: Pick<QuizCourse, 'units'>): number {
  return course.units.reduce((n, u) => n + unitDuration(u), 0);
}

/** "Section 3" — the eyebrow, or the positional default. */
export function unitEyebrow(course: Pick<QuizCourse, 'display'>, unit: CourseUnit, index: number): string {
  if (unit.eyebrow) return unit.eyebrow;
  const label = course.display.videoLabel;
  return `${label.charAt(0).toUpperCase()}${label.slice(1)} ${index + 1}`;
}

/** Fill `{n}`-style placeholders in an l10n string. Deliberately dumber than a
 *  templating library: the strings are ours, and a dependency here would be
 *  bytes in the inlined runtime for no gain. */
export function t(course: Pick<QuizCourse, 'l10n'>, key: string, vars: Record<string, string | number> = {}): string {
  const raw = course.l10n[key] ?? DEFAULT_L10N[key] ?? key;
  return raw.replace(/\{(\w+)\}/g, (_, k) => String(vars[k] ?? `{${k}}`));
}

// ── content version ──────────────────────────────────────────────────────────

/**
 * Hash the ASSESSED substance of a course.
 *
 * WHAT IS INCLUDED, and the line this draws: title, and for every unit its
 * identity, its video's identity, its clip, its questions (prompt, options,
 * correct answer, explanation, points) and the gating that scores them.
 *
 * WHAT IS EXCLUDED: theme, display spec, l10n copy, posters, captions,
 * timestamps.
 *
 * The line is drawn where a compliance auditor's question falls. They ask "was
 * the assessment the same one this person passed?" — recolouring the brand does
 * not invalidate a record; changing a question, an answer, an option or the pass
 * mark absolutely does. Hashing everything would move the version on a colour
 * tweak and make the field meaningless through noise; hashing too little would
 * let a real change slip past. Both failure modes have a test.
 *
 * FNV-1a over canonical JSON: deterministic, synchronous, dependency-free, and
 * not a security boundary — nobody is defending against a crafted collision
 * here, we are detecting edits.
 */
export function computeContentVersion(course: QuizCourse): string {
  const substance = {
    title: course.title.trim(),
    gating: sortedEntries(course.gating as unknown as Record<string, unknown>),
    attestation: course.attestation ? [course.attestation.required, course.attestation.text.trim()] : null,
    units: course.units.map((u) => ({
      // NO `id`. A unit's id is a storage key, minted locally and necessarily re-minted when
      // a course is imported from a shared file — hashing it would give the SAME assessment
      // a different version on every machine it reached, which is precisely what this field
      // exists to rule out. ORDER is still captured, because this is an ordered array.
      title: u.title.trim(),
      video: videoIdentity(u.video),
      clip: u.clip ? [round3(u.clip.start), round3(u.clip.end)] : null,
      threshold: u.completionThreshold ?? null,
      gating: u.quiz.gating ? sortedEntries(u.quiz.gating as Record<string, unknown>) : null,
      questions: u.quiz.questions.map((q) => ({
        // No `id`, for the same reason as the unit's.
        kind: q.kind,
        prompt: q.prompt.trim(),
        options: q.kind === 'true-false' ? null : q.options.map((o) => o.trim()),
        correct: q.kind === 'true-false' ? q.correct : q.correct,
        explanation: (q.explanation ?? '').trim(),
        points: q.points ?? 1,
      })),
    })),
  };
  return fnv1a(canonicalJson(substance));
}

/**
 * A video's IDENTITY for versioning.
 *
 * DELIBERATELY MACHINE-INDEPENDENT — and that is not a nicety, it is what makes a shared
 * course auditable. `mediaId` and `deckId` are local storage keys: exporting a course to a
 * `.quiz` file and importing it elsewhere necessarily remaps them, so hashing them would
 * give the SAME assessment a different content version on every machine it travelled to,
 * and the field's whole purpose (proving which version somebody completed) would be
 * noise.
 *
 * So a stored video is identified by what it IS — name, byte length, duration. That still
 * changes when the video is genuinely swapped, which is the thing being detected. Two
 * genuinely different files agreeing on all three is possible and not worth guarding
 * against: this is change detection, not a security boundary.
 */
function videoIdentity(v: VideoRef | null): unknown {
  if (!v) return null;
  if (v.kind === 'stored') return ['stored', v.name, v.bytes, round3(v.duration)];
  if (v.kind === 'url') return ['url', v.src];
  // A deck is identified by its title + shape, for the same portability reason — and its
  // rendered MP4 is excluded, so re-rendering the same presentation does not look like the
  // assessment changed.
  if (v.kind === 'deck') return ['deck', v.title, v.slideCount, round3(v.duration)];
  return ['embed', v.provider, v.id];
}

function round3(n: number): number {
  return Math.round(n * 1000) / 1000;
}

function sortedEntries(o: Record<string, unknown>): Array<[string, unknown]> {
  return Object.keys(o)
    .sort()
    .map((k) => [k, o[k]] as [string, unknown]);
}

/** JSON with object keys sorted at every depth, so two structurally identical
 *  courses hash identically regardless of how they were built up. */
export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? 'null';
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj)
    .filter((k) => obj[k] !== undefined)
    .sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJson(obj[k])}`).join(',')}}`;
}

/** FNV-1a, 32-bit, hex. */
export function fnv1a(s: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    // Multiply by the FNV prime with Math.imul so the result stays a 32-bit int
    // (a plain `*` overflows into a float and the hash stops being stable).
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(16).padStart(8, '0');
}

/** Stamp a fresh `contentVersion` + `updatedAt`. The one place either moves. */
export function touchCourse(course: QuizCourse, now: number): QuizCourse {
  return { ...course, contentVersion: computeContentVersion(course), updatedAt: now };
}
