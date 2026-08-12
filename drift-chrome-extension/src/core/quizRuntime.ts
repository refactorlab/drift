// THE PLAYER. One video, then its quiz, then the next — until the units run out.
//
// This module is the product. Everything else prepares data for it.
//
// ── FIVE DESIGN RULES, and each one is load-bearing ──────────────────────────
//
// 1. THE GATE IS THE STATE MACHINE, not the CSS. `unit(i+1)` is reachable from
//    exactly one place: `unit(i)` finishing its quiz. There is no code path that
//    hides a screen and calls it locked, because a `display:none` gate is not a
//    gate — it is a devtools tutorial.
//
// 2. FRAMEWORK-FREE, AND HOST-FREE. No React, no chrome.*, no bundler magic. This
//    file is what gets inlined into an exported HTML file, so it may only touch the
//    DOM. Everything host-specific (where a Blob lives, how a presentation is
//    drawn) arrives through injected callbacks — which is also why a deck-backed
//    unit works in the extension without this file knowing what a deck is.
//
// 3. textContent, NEVER innerHTML, for anything an author typed. Questions arrive
//    from CSV, JSON and XML files that we did not write. The reference prototype
//    interpolates option text straight into innerHTML; that is an XSS hole the
//    moment a bank contains `<img onerror=…>`, and in an LMS context the page it
//    would run in is authenticated. Markup is built node by node.
//
// 4. ONE RUNTIME, TWO HOSTS. The studio's preview and the full-tab player mount
//    THIS function. If they ever diverge the studio is lying about the export, and
//    a preview that lies is worse than no preview.
//
// 5. PREVIEW RECORDS NOTHING, and says so on screen. The badge is drawn by the
//    runtime rather than the host, so its ABSENCE is what makes a real run real.
//
// Unit-tested in jsdom: the loop, the gate, attempts, rewatch, resume, and the
// accessibility contract.

import {
  correctIndices,
  coverMeta,
  isCorrectAnswer,
  optionTexts,
  resolveGating,
  resolveLook,
  sameSubstance,
  t,
  unitEyebrow,
  type CourseTheme,
  type CourseUnit,
  type GatingPolicy,
  type Question,
  type QuizCourse,
  type VideoRef,
} from './quizCourse';
import { bindWidow, fitPlanFor, resolveQuestionLayout } from './quizLayout';
import { buildStylesheet, fitVars, optionsClasses, questionClasses, themeTokens, QZ_SCOPE } from './quizStyles';
import type { ScreenKind } from './quizMotion';

// ── playback: injected, never imported ───────────────────────────────────────

/**
 * What the runtime needs from a thing that plays.
 *
 * A plain `<video>` satisfies this, and so does a live-rendered presentation (a
 * canvas plus the deck's MP3, ticked on requestAnimationFrame). The runtime cannot
 * tell them apart, which is the whole point: `slideRender` is thousands of lines
 * and must never be linked into the inlinable runtime, so the deck adapter is built
 * by the HOST and handed in.
 */
export interface PlaybackAdapter {
  /** Put the player into `container` and load `ref`. Resolves when the duration is
   *  known — the runtime needs it before it can draw a scrubber. */
  attach(container: HTMLElement, ref: VideoRef, clip?: { start: number; end: number }): Promise<void>;
  play(): Promise<void>;
  pause(): void;
  seek(seconds: number): void;
  currentTime(): number;
  duration(): number;
  /** Wire an event. Returns an unsubscribe, so the runtime can tear one unit's
   *  listeners down without knowing how many it registered. */
  on(event: PlaybackEvent, fn: () => void): () => void;
  destroy(): void;
  /** True when the adapter draws its own controls (a `<video controls>`), so the
   *  runtime knows whether to render a transport bar of its own. */
  hasNativeControls?: boolean;
}

export type PlaybackEvent = 'ended' | 'timeupdate' | 'seeking' | 'error' | 'play' | 'pause';

/** Build an adapter for this reference, or null if the host cannot play it. */
export type AdapterFactory = (ref: VideoRef) => PlaybackAdapter | null;

// ── events ───────────────────────────────────────────────────────────────────

export type CourseEvent =
  | { t: 'course.start' | 'course.complete'; courseId: string; at: number }
  | { t: 'unit.start' | 'unit.complete'; unitId: string; index: number; at: number }
  | { t: 'video.played' | 'video.paused'; unitId: string; time: number; playedSegments: string; at: number }
  | { t: 'video.seeked'; unitId: string; from: number; to: number; playedSegments: string; at: number }
  | { t: 'video.ended'; unitId: string; progress: number; playedSegments: string; at: number }
  | {
      t: 'question.answered';
      unitId: string;
      questionId: string;
      correct: boolean;
      chosen: number[];
      attempt: number;
      msToAnswer: number;
      at: number;
    }
  | { t: 'question.rewatch'; unitId: string; questionId: string; seekTo: number; at: number }
  | { t: 'quiz.complete'; unitId: string; result: QuizScore; at: number }
  | { t: 'attested'; at: number };

// ── results ──────────────────────────────────────────────────────────────────

export interface QuestionScore {
  id: string;
  attempts: number;
  firstTry: boolean;
  /**
   * Did they END UP right?
   *
   * Recorded rather than inferred. It used to be neither: the results screen showed
   * `completionScore` under the word "Correct", and completion counts a question as
   * done the moment it CLOSES — including one the learner gave up on and had revealed.
   * So a run could be reported as 100% "correct" having got nothing right, and — the
   * way it was actually noticed — a run that got everything right could be reported as
   * 0%, because nothing on the screen was reading correctness at all.
   */
  correct: boolean;
  msToAnswer: number;
  chosen: number[];
  rewatched: boolean;
  revealed: boolean;
}

export interface QuizScore {
  /** % right on the FIRST attempt — the pedagogically real number, and the one the
   *  pass mark is applied to. Under a mastery gate everybody eventually reaches
   *  100% completion, which is exactly why this exists separately. */
  firstTryScore: number;
  /** % answered correctly in the end, however many tries it took. THE headline
   *  number, and the one the results screen labels "Correct". */
  correctScore: number;
  /** % of questions closed — answered or revealed. ≈100 whenever `requireCorrect`
   *  is on, which is why it is NOT the headline: it says "they finished", not "they
   *  knew it". */
  completionScore: number;
  attempts: number[];
  durationMs: number;
  perQuestion: QuestionScore[];
}

export interface UnitProgressSnapshot {
  unitId: string;
  watched: number;
  playedSegments: string;
  score: QuizScore | null;
  /**
   * The per-question state of a unit IN PROGRESS — answers given so far, before the
   * unit's gate has been crossed and `score` exists.
   *
   * Without it a resume silently discarded work: `score` is only written when a unit
   * COMPLETES, so somebody who answered four of five questions and came back the next
   * day resumed with an empty answer state, and the unit was then scored — and
   * recorded — as one question out of five. The report has to be able to say what
   * actually happened, which means what actually happened has to survive a reload.
   */
  partial?: QuestionScore[];
}

export interface CourseProgress {
  courseId: string;
  contentVersion: string;
  unitIndex: number;
  questionIndex: number;
  screen: ScreenKind;
  units: UnitProgressSnapshot[];
  startedAt: number;
  attestedAt?: number;
}

/** Where progress is kept between reloads. Injected so the runtime does not know
 *  whether that is `localStorage` (export) or `chrome.storage.session` (extension). */
export interface ProgressStore {
  load(courseId: string): CourseProgress | null;
  save(p: CourseProgress): void;
  clear(courseId: string): void;
}

// ── options ──────────────────────────────────────────────────────────────────

export interface ScreenRef {
  unitIndex: number;
  screen: ScreenKind;
  questionIndex?: number;
}

export interface QuizRuntimeOptions {
  course: QuizCourse;
  /** Build a player for this reference. The host decides what it can play. */
  createAdapter: AdapterFactory;
  onEvent?: (e: CourseEvent) => void;
  /** Preview only: start somewhere specific. Learners always start at the cover. */
  startAt?: ScreenRef;
  mode?: 'learner' | 'preview';
  progress?: ProgressStore;
  /** Injected so tests are deterministic and the export has no hidden clock. */
  now?: () => number;
  /** Called when the learner asks for their record (results screen). */
  onDownloadRecord?: (progress: CourseProgress, score: QuizScore) => void;
  /**
   * May the runtime MOVE FOCUS? Default true.
   *
   * True is right when the runtime IS the content: a learner arriving at a question should
   * find focus on its heading, and a screen reader should announce it. It is catastrophic
   * when the runtime is an EMBEDDED REFLECTION — an inline preview inside an editor —
   * because every redraw then yanks the caret out of whatever field the author is typing
   * in. That reads as "typing stalls and then stops", which is how it was reported and why
   * it was mistaken for a performance problem for so long: the JS was always fast; the
   * keystrokes were going nowhere.
   *
   * So the studio's preview passes `false`, and the full-tab player leaves it alone.
   */
  manageFocus?: boolean;
  /** Called when the course finishes, after any attestation. */
  onFinish?: (progress: CourseProgress) => void;
  /** The results screen's "Up next" handoff. The host decides what next means — the
   *  next course, an LMS step, closing the tab — because the runtime cannot know. */
  onHandoff?: (progress: CourseProgress) => void;
  scope?: string;
}

export interface CourseHandle {
  /**
   * Swap the course and re-render IN PLACE.
   *
   * THE REASON THIS EXISTS: the studio's preview used to remount on every change, and
   * its change signature included the question text — so every keystroke tore the
   * runtime down and rebuilt it. That meant, per character: a full DOM rebuild, a ~30 KB
   * stylesheet written to a <style> element (which makes the browser re-parse it), and —
   * for a section backed by a presentation — an IndexedDB read plus re-rasterising every
   * icon in the deck. Typing became visibly stepwise.
   *
   * Anything the current screen can simply redraw belongs here. The caller only remounts
   * for changes the machine's own state depends on (which unit, how many, which screen).
   */
  update(course: QuizCourse): void;
  /**
   * Tokens only: no DOM rebuild, no stylesheet, no state.
   *
   * Exists so a caller can keep a colour-picker drag frame-accurate while DEBOUNCING the
   * structural redraw. Splitting them is what lets the preview be instant about the cheap
   * thing and patient about the expensive one, without this module knowing anything about
   * latency policy.
   */
  applyTheme(theme: CourseTheme): void;
  destroy(): void;
  /** Jump somewhere. Preview-only in practice; the gate still governs a learner. */
  goTo(ref: ScreenRef): void;
  /** Wipe retained progress and restart at the cover — what "run it again as a
   *  first-timer" means, and what the studio's Learner run does by default. */
  restart(): void;
  getProgress(): CourseProgress;
}

// ── the mount ────────────────────────────────────────────────────────────────

export function mountCourse(root: HTMLElement, opts: QuizRuntimeOptions): CourseHandle {
  // `let`, not a destructured const: `update()` swaps it and every closure in this
  // function reads the same binding, so a re-render picks the new course up with no
  // teardown. See CourseHandle.update for why that matters so much.
  let course = opts.course;
  const scopeClass = opts.scope ?? QZ_SCOPE;
  const now = opts.now ?? (() => Date.now());
  const preview = opts.mode === 'preview';
  // Deliberately NOT derived from `mode`: the full-tab "Start quiz with the videos" run is
  // also mode 'preview' (it records nothing), and it absolutely must manage focus, because
  // there the runtime is the whole page.
  const manageFocus = opts.manageFocus !== false;
  const emit = (e: CourseEvent) => opts.onEvent?.(e);

  // ── state ──
  // Deliberately plain fields rather than a store: the whole machine is small
  // enough to read in one screen, and every transition goes through `go()`.
  let screen: ScreenKind = 'cover';
  let unitIndex = 0;
  let questionIndex = 0;
  let destroyed = false;

  /** Per-unit, per-question working state for THIS attempt. */
  interface QState {
    attempts: number;
    chosen: number[];
    wrongPicks: Set<number>;
    closed: boolean;
    /** Their answer was right (on whichever attempt closed it). */
    correct: boolean;
    revealed: boolean;
    rewatched: boolean;
    startedAt: number;
    msToAnswer: number;
  }
  const qStates = new Map<string, QState>();
  const unitScores = new Map<string, QuizScore>();
  const watched = new Map<string, { progress: number; segments: PlayedSegments }>();
  let startedAt = now();
  let attestedAt: number | undefined;

  /** The furthest unit the learner has legitimately reached. The gate reads THIS,
   *  never `unitIndex` — so a jump (rail click, deep link, preview `startAt`)
   *  cannot become a way past the gate. */
  let unlockedUnit = 0;

  /** The CSS currently in the <style> element, and the inputs it came from — see
   *  refreshStylesheet. */
  let lastCss = '';
  let lastCssSignature = '';
  /** A coalesced `render()` from `update()` — see the handle. Two variables on purpose:
   *  the FLAG guards, the id only cancels. */
  let renderQueued = false;
  let frame = 0;
  const lastTokens: Record<string, string> = {};
  let pendingFocus: HTMLElement | null = null;
  let adapter: PlaybackAdapter | null = null;
  let adapterOff: Array<() => void> = [];
  /** Set when the learner pressed Rewatch, so the video screen knows to offer
   *  "back to question N" and to return there on end. */
  let returnToQuestion: number | null = null;
  /** Where a Rewatch should seek to, applied once the adapter has attached.
   *
   *  DECLARED HERE WITH THE REST OF THE STATE, and that matters: it previously sat
   *  further down the function body, below the `return` — where a `let` initialiser
   *  never runs, leaving the binding permanently in its temporal dead zone so every
   *  assignment threw. Only the FUNCTION declarations down there are hoisted; nothing
   *  else below a return is reachable. */
  let pendingSeek: number | null = null;

  // ── DOM scaffolding ──
  root.classList.add(scopeClass);
  const styleEl = document.createElement('style');
  const flash = div('qz-flash');
  const stage = div('qz-stage');
  /** The single live region. One per mount, reused — creating a fresh live region
   *  per announcement is the classic reason announcements get dropped. */
  const live = div('qz-sr');
  live.setAttribute('role', 'status');
  live.setAttribute('aria-live', 'polite');

  root.append(styleEl, flash, stage, live);
  if (preview) {
    const badge = div('qz-badge-preview');
    badge.textContent = t(course, 'previewBadge');
    badge.title = t(course, 'previewNote');
    root.append(badge);
  }
  applyTokens();

  // ── resume / start ──
  const restored = !preview ? opts.progress?.load(course.id) ?? null : null;
  if (restored && restored.contentVersion === course.contentVersion) {
    // Only resume into a course whose ASSESSED substance is unchanged. A restored
    // question index into an edited quiz would put somebody on question 7 of a
    // 5-question quiz, or worse, silently skip a question they never saw.
    unitIndex = clampInt(restored.unitIndex, 0, course.units.length - 1);
    unlockedUnit = unitIndex;
    questionIndex = Math.max(0, restored.questionIndex);
    screen = restored.screen;
    startedAt = restored.startedAt;
    attestedAt = restored.attestedAt;
    for (const u of restored.units) {
      if (u.score) unitScores.set(u.unitId, normaliseScore(u.score));
      watched.set(u.unitId, { progress: u.watched, segments: new PlayedSegments(u.playedSegments) });
      // Put the ANSWERS back, not just the totals. A resumed run then scores exactly
      // like an uninterrupted one, and a question already answered comes back closed
      // rather than asking for an answer it will not count.
      for (const p of u.partial ?? u.score?.perQuestion ?? []) rehydrate(p);
    }
  } else if (opts.startAt) {
    unitIndex = clampInt(opts.startAt.unitIndex, 0, Math.max(0, course.units.length - 1));
    // Clamped to the unit's own question count. An index past the end used to render
    // "this section has no questions yet" over a unit that has some, and — worse — the
    // gate then treated the unit as finished and scored every question as unattempted.
    const count = course.units[unitIndex]?.quiz.questions.length ?? 0;
    questionIndex = clampInt(opts.startAt.questionIndex ?? 0, 0, Math.max(0, count - 1));
    screen = opts.startAt.screen;
    // Preview jumps unlock what they land on; a learner's `startAt` does not exist.
    unlockedUnit = preview ? unitIndex : 0;
  }

  emit({ t: 'course.start', courseId: course.id, at: now() });
  render();

  // ── public handle ──
  return {
    /**
     * Two speeds, on purpose.
     *
     * TOKENS APPLY IMMEDIATELY. They are ~30 custom-property writes with no DOM
     * structure change, so a colour-picker drag stays frame-accurate.
     *
     * THE DOM REBUILD IS COALESCED to one per frame. A screen is ~40 elements; rebuilding
     * it several times inside one tick (React can easily deliver two updates) is waste,
     * and the browser only paints once anyway.
     */
    applyTheme(theme) {
      if (destroyed) return;
      course = { ...course, theme };
      applyTokens();
    },
    update(next) {
      if (destroyed) return;
      const prev = course;
      course = next;
      carryAnswersOver(prev, next);
      applyTokens();
      // The flag is set BEFORE scheduling, and it is a boolean rather than the frame id.
      // Storing the id would be a latent bug: if the callback runs before the assignment
      // completes (a synchronous rAF, a polyfill, a test stub), it clears the flag and the
      // id is then written back over it — leaving it permanently truthy, so every later
      // update early-returns and the preview silently stops redrawing.
      if (renderQueued) return;
      renderQueued = true;
      frame = requestAnimationFrame(() => {
        renderQueued = false;
        frame = 0;
        if (!destroyed) render();
      });
    },
    destroy() {
      destroyed = true;
      if (frame) cancelAnimationFrame(frame);
      renderQueued = false;
      teardownAdapter();
      root.classList.remove(scopeClass);
      root.replaceChildren();
    },
    goTo(ref) {
      unitIndex = clampInt(ref.unitIndex, 0, Math.max(0, course.units.length - 1));
      questionIndex = Math.max(0, ref.questionIndex ?? 0);
      if (preview) unlockedUnit = Math.max(unlockedUnit, unitIndex);
      go(ref.screen);
    },
    restart() {
      qStates.clear();
      unitScores.clear();
      watched.clear();
      unitIndex = 0;
      questionIndex = 0;
      unlockedUnit = 0;
      attestedAt = undefined;
      startedAt = now();
      opts.progress?.clear(course.id);
      go('cover');
    },
    getProgress: snapshot,
  };

  // ── state transitions ──────────────────────────────────────────────────────

  /**
   * THE ONE transition function.
   *
   * Every screen change goes through here, which is what makes the invariants
   * testable: teardown happens once, progress is saved once, focus moves once.
   */
  function go(next: ScreenKind): void {
    if (destroyed) return;
    if (next !== 'video') teardownAdapter();
    screen = next;
    persist();
    render();
  }

  function currentUnit(): CourseUnit | undefined {
    return course.units[unitIndex];
  }

  function gating(): GatingPolicy {
    return resolveGating(course, currentUnit());
  }

  /** The questions of the current unit, in the order this attempt will see them. */
  function questions(): Question[] {
    const unit = currentUnit();
    if (!unit) return [];
    const g = gating();
    if (!g.shuffleQuestions) return unit.quiz.questions;
    // Seeded by unit id so the order is stable across a reload — a learner who
    // refreshes must not get a different question 3.
    return shuffleSeeded(unit.quiz.questions, hashString(unit.id));
  }

  function qState(q: Question): QState {
    let s = qStates.get(q.id);
    if (!s) {
      s = blankState();
      qStates.set(q.id, s);
    }
    return s;
  }

  /**
   * Follow the learner's answers across a question that changed IDENTITY but not
   * substance.
   *
   * THE BUG THIS EXISTS FOR, in full, because it presented as arithmetic and was not:
   * answer state is keyed by question id, and a studio edit that rebuilds a question
   * object — a re-import, a regenerate, anything that runs the question through
   * `newId('q')` again — hands the live runtime the same quiz with new keys. Every
   * lookup then missed, so a run in which the learner answered everything correctly
   * scored 0% correct, 0% first try, 0 attempts, and reported "0 tries" against a
   * question they had just answered.
   *
   * The condition is deliberately strict: same unit, same position, and the same
   * assessed substance (prompt, kind, options, right answer). That is not a guess about
   * the author's intent — it is the same question, so the learner's answer to it still
   * stands. Change any of the substance and the answer is NOT carried: they answered a
   * different question, and the report says so (`reportChanged`).
   */
  function carryAnswersOver(prev: QuizCourse, next: QuizCourse): void {
    if (prev === next || !qStates.size) return;
    for (const unit of next.units) {
      const before = prev.units.find((u) => u.id === unit.id);
      if (!before) continue;
      unit.quiz.questions.forEach((q, i) => {
        const was = before.quiz.questions[i];
        if (!was || was.id === q.id) return;
        const carried = qStates.get(was.id);
        if (!carried || qStates.has(q.id)) return;
        if (!sameSubstance(was, q)) return;
        qStates.set(q.id, carried);
        qStates.delete(was.id);
      });
    }
  }

  /**
   * A stored per-question score, back into working state.
   *
   * `wrongPicks` is deliberately not restored — the picks that were ruled out are a
   * within-question convenience, and the record only keeps the answer that closed the
   * question. Everything the REPORT reads is restored exactly.
   */
  function rehydrate(p: QuestionScore): void {
    if (p.attempts <= 0) return;
    const correct = typeof p.correct === 'boolean' ? p.correct : !p.revealed;
    qStates.set(p.id, {
      ...blankState(),
      attempts: p.attempts,
      chosen: p.chosen ?? [],
      closed: correct || p.revealed,
      correct,
      revealed: p.revealed,
      rewatched: p.rewatched,
      msToAnswer: p.msToAnswer,
    });
  }

  function blankState(): QState {
    return {
      attempts: 0,
      chosen: [],
      wrongPicks: new Set(),
      closed: false,
      correct: false,
      revealed: false,
      rewatched: false,
      startedAt: now(),
      msToAnswer: 0,
    };
  }

  /**
   * Advance past the question just closed.
   *
   * The ONLY route from a unit's quiz to the next unit. It is also where the unit's
   * score is computed and `unlockedUnit` moves — so there is exactly one place the
   * gate opens.
   */
  function advanceQuestion(): void {
    const list = questions();

    // THE GATE DOES NOT DEPEND ON CSS.
    //
    // The control that calls this is `hidden` until the question closes, and for a while
    // that was the only thing stopping anyone using it: an author `display` rule beats the
    // UA's `[hidden]`, so the button was on screen throughout and one click skipped the
    // question — unanswered, unscored, and past the mastery gate. The stylesheet is fixed
    // too, but a rule in a stylesheet is the wrong place for a policy about whether
    // somebody has answered. Asked and answered here, where the answer is known.
    const current = list[questionIndex];
    if (current && !qStates.get(current.id)?.closed) return;

    if (questionIndex < list.length - 1) {
      questionIndex += 1;
      go('quiz');
      return;
    }

    const unit = currentUnit();
    if (unit) {
      const score = scoreQuestions(list);
      unitScores.set(unit.id, score);
      emit({ t: 'quiz.complete', unitId: unit.id, result: score, at: now() });
      emit({ t: 'unit.complete', unitId: unit.id, index: unitIndex, at: now() });
    }
    // THE GATE OPENS HERE, and nowhere else.
    unlockedUnit = Math.max(unlockedUnit, unitIndex + 1);
    questionIndex = 0;

    const isLast = unitIndex >= course.units.length - 1;
    if (isLast) {
      emit({ t: 'course.complete', courseId: course.id, at: now() });
      go('results');
    } else if (course.display.unitCompleteBeat) {
      go('unit-done');
    } else {
      unitIndex += 1;
      go('video');
    }
  }

  function nextUnit(): void {
    if (unitIndex >= course.units.length - 1) {
      go('results');
      return;
    }
    unitIndex += 1;
    questionIndex = 0;
    go('video');
  }

  /**
   * Score a list of questions from the LIVE answer state.
   *
   * Pure with respect to `qStates`: same states in, same score out, whenever it is
   * called. That is what lets the gate and the results screen share one implementation
   * instead of the results screen trusting a number computed minutes earlier against a
   * question list that may since have changed under it.
   */
  function scoreQuestions(list: Question[]): QuizScore {
    return scoreFromStates(list.map((q) => questionScore(q.id, qStates.get(q.id))));
  }

  function questionScore(id: string, s: QState | undefined): QuestionScore {
    return {
      id,
      attempts: s?.attempts ?? 0,
      // Right, on the first go, unaided. All three clauses matter: `attempts === 1`
      // alone counts a single wrong answer that was then revealed as a first-try win.
      firstTry: (s?.attempts ?? 0) === 1 && Boolean(s?.correct) && !(s?.revealed ?? false),
      correct: Boolean(s?.correct),
      msToAnswer: s?.msToAnswer ?? 0,
      chosen: s?.chosen ?? [],
      rewatched: s?.rewatched ?? false,
      revealed: s?.revealed ?? false,
    };
  }

  /**
   * One unit's score, RECONCILED.
   *
   * The live answer state is the truth whenever there is any — it is what the learner
   * did, this run, to the questions that exist now. A stored score is the fallback for
   * the one case where live state legitimately does not exist: a unit finished in an
   * earlier session whose per-question detail predates `partial` (see
   * `UnitProgressSnapshot`). Preferring live state over a stored number is the whole
   * fix: a stale stored score is exactly how a completed unit came to be reported as
   * 0%.
   */
  function unitScore(unit: CourseUnit): QuizScore {
    const live = scoreQuestions(unit.quiz.questions);
    if (live.perQuestion.some((p) => p.attempts > 0)) return live;
    const stored = unitScores.get(unit.id);
    return stored ? normaliseScore(stored) : live;
  }

  function snapshot(): CourseProgress {
    return {
      courseId: course.id,
      contentVersion: course.contentVersion,
      unitIndex,
      questionIndex,
      screen,
      startedAt,
      attestedAt,
      units: course.units.map((u) => ({
        unitId: u.id,
        watched: watched.get(u.id)?.progress ?? 0,
        playedSegments: watched.get(u.id)?.segments.serialise() ?? '',
        score: unitScores.get(u.id) ?? null,
        // Every unit, complete or not — this is what makes a resume keep the answers
        // somebody already gave. ANSWERED questions only: merely rendering a question
        // creates its working state (see `qState`), and writing those would put rows
        // with no answer in them into the record.
        partial: u.quiz.questions
          .filter((q) => (qStates.get(q.id)?.attempts ?? 0) > 0)
          .map((q) => questionScore(q.id, qStates.get(q.id))),
      })),
    };
  }

  function persist(): void {
    // RULE 5: preview writes nothing. Not "writes to a temp key" — nothing.
    if (preview) return;
    // Nothing has happened at the cover, so there is nothing to resume INTO. Writing
    // here would also make `restart()` look like it had not cleared anything.
    if (screen === 'cover' && unitScores.size === 0) return;
    opts.progress?.save(snapshot());
  }

  // ── rendering ──────────────────────────────────────────────────────────────

  function applyTokens(): void {
    const tokens = themeTokens(course.theme);
    for (const [k, v] of Object.entries(tokens)) {
      if (lastTokens[k] === v) continue;
      lastTokens[k] = v;
      root.style.setProperty(k, v);
    }
    // The flag the stylesheet keys the background layers off. An attribute rather than
    // a class so a host that re-themes a live preview flips one thing, and so the
    // "no image" case costs no pseudo-elements at all.
    if (course.theme.backgroundImage) root.setAttribute('data-bg', '');
    else root.removeAttribute('data-bg');
  }

  /**
   * Rebuild the stylesheet only when something that AFFECTS it has changed.
   *
   * Two savings, and both matter per keystroke:
   *
   *  • The build itself is ~200 template strings producing ~30 KB. A signature over the
   *    inputs skips it entirely — and editing a prompt changes none of them, because
   *    every COLOUR reaches the sheet as a custom property rather than a literal.
   *  • Assigning `styleEl.textContent` makes the engine re-parse the whole sheet even
   *    when the text is identical, so the write is guarded separately.
   */
  function refreshStylesheet(): void {
    const unit = currentUnit();
    const list = questions();
    const q = list[questionIndex];
    const look = resolveLook(q ?? null, unit ?? null, course.theme);
    const t = course.theme;
    const optionCount = q ? optionTexts(q, course).length : 4;
    // Only the inputs the sheet is a function of. Colours are absent on purpose: they
    // are tokens, and tokens are applied without touching the sheet.
    const signature = [
      screen,
      optionCount,
      look.screenTransition,
      look.reveal,
      look.staggerMs,
      look.feedback,
      look.spring.stiffness,
      look.spring.damping,
      look.spring.mass,
      t.motion.reduceMotion,
      t.optionStyle,
      t.typeScale,
      t.radius,
      t.radiusSm,
      t.fontStack,
    ].join('|');
    if (signature === lastCssSignature) return;
    lastCssSignature = signature;

    const css = buildStylesheet({ theme: t, look, screen, optionCount, scope: scopeClass });
    if (css !== lastCss) {
      lastCss = css;
      styleEl.textContent = css;
    }
  }

  function render(): void {
    if (destroyed) return;
    refreshStylesheet();
    stage.replaceChildren();

    if (!course.units.length) {
      stage.append(emptyState());
      return;
    }

    // EVERY screen sits inside one `.qz-screen` element, and that is not a styling
    // convenience — it is what the entrance keyframes target (quizMotion emits
    // `.qz-screen { animation: … }`), and it is the focus-containment boundary. A
    // screen rendered outside it would silently never animate.
    const wrap = div('qz-screen');
    wrap.setAttribute('role', 'group');
    wrap.dataset.screen = screen;

    switch (screen) {
      case 'cover':
        wrap.append(renderCover());
        break;
      case 'video':
        wrap.append(renderHeader(), renderVideo());
        break;
      case 'quiz': {
        const header = renderHeader();
        const body = renderQuiz();
        // Point the group at the question's own heading, so entering the screen
        // announces the question rather than "group".
        const promptId = body.querySelector('h2.qz-prompt')?.id;
        if (promptId) wrap.setAttribute('aria-labelledby', promptId);
        wrap.append(header, body);
        break;
      }
      case 'unit-done':
        wrap.append(renderHeader(), renderUnitDone());
        break;
      case 'results':
        wrap.append(renderResults());
        break;
    }
    stage.append(wrap);
    flushFocus();
  }

  function emptyState(): HTMLElement {
    const wrap = div('qz-body');
    const panel = div('qz-panel');
    panel.append(el('h2', 'qz-prompt', 'This course has no sections yet.'));
    wrap.append(panel);
    return wrap;
  }

  // ── header: the rail + counters, identical on a unit's video AND quiz ──────

  /**
   * The unit header.
   *
   * IT MUST NOT CHANGE between a unit's video screen and its quiz screen. That
   * continuity is the entire mechanism by which a learner understands "this quiz
   * belongs to the video I just watched" — if the header re-labels itself, the
   * quiz reads as a separate thing that interrupted the course.
   */
  /**
   * The brand mark, or null when the course has none.
   *
   * Null rather than an empty container on purpose: a logo slot with no logo in it is
   * a coloured shape the learner has to decide is not a button. `lg` is the cover's
   * larger setting of the same mark — one element, one rule, two sizes.
   */
  function markLogo(size?: 'lg'): HTMLElement | null {
    if (!course.theme.logo.image) return null;
    const logo = div(size === 'lg' ? 'qz-logo lg' : 'qz-logo');
    const img = document.createElement('img');
    img.src = course.theme.logo.image;
    img.alt = '';
    logo.append(img);
    return logo;
  }

  function renderHeader(): HTMLElement {
    const bar = div('qz-topbar');

    const brand = div('qz-brandrow');
    // THE MARK IS THE MARK — no plate behind it, and no plate INSTEAD of it.
    //
    // The container used to be an unconditional brand-coloured disc: with a logo it
    // put the brand colour behind artwork that had its own (so a transparent PNG came
    // out as a knockout on magenta, and picking a brand colour silently restyled the
    // logo), and with no logo it drew an empty coloured circle that meant nothing. A
    // brand mark is supplied art; the course's job is to place it, not to repaint it.
    // See markLogo for the sizing.
    const logo = markLogo();
    if (logo) brand.append(logo);
    if (course.theme.logo.text) brand.append(el('span', 'qz-wordmark', course.theme.logo.text));

    const unit = currentUnit();
    const label = div('qz-unit-label');
    if (course.display.showUnitCounter && unit) {
      label.textContent = `${t(course, 'unitCounter', {
        label: capitalise(course.display.videoLabel),
        n: unitIndex + 1,
        total: course.units.length,
      })} · ${unit.title}`;
    }

    bar.append(brand, label);

    const wrap = div('qz-header');
    wrap.append(bar);
    // ── A ONE-UNIT RAIL IS NOT A PROGRESS INDICATOR ──────────────────────────
    //
    // "That pink circle is adding nothing and can get removed entirely." It was the
    // rail, rendering a single dot: a progress strip whose denominator is 1 has no
    // progress to show and no next step to point at, so all it contributes is a brand-
    // coloured circle under the logo that the eye reads as a control. The rail earns
    // its place the moment there are two units to move between, and not before —
    // `unitCounter` in the label above already says which unit this is.
    if (course.display.rail !== 'none' && course.units.length > 1) wrap.append(renderRail());
    if (screen === 'quiz' && course.display.showQuizProgressBar) wrap.append(renderQuizBar());
    return wrap;
  }

  /**
   * The rail: one item per UNIT.
   *
   * Never per question — the rail answers "where am I in the course" and the bar
   * under it answers "where am I in this quiz". Two denominators, two indicators;
   * one indicator trying to be both is how the learner reads a reset quiz bar as
   * "back to the start".
   *
   * Past `RAIL_COMPACT_AT` units it becomes a counter plus a bar rather than a
   * scrolling strip: a progress indicator you have to scroll to read is not one.
   */
  function renderRail(): HTMLElement {
    const total = course.units.length;
    if (total > RAIL_COMPACT_AT || course.display.rail === 'none') return renderRailCompact();

    const list = document.createElement('ol');
    list.className = 'qz-rail';
    list.setAttribute('aria-label', t(course, 'contents'));

    course.units.forEach((unit, i) => {
      const item = document.createElement('li');
      const done = unitScores.has(unit.id);
      const current = i === unitIndex && screen !== 'results';
      item.className = `qz-rail-item${done ? ' done' : ''}${current ? ' current' : ''}`;
      if (current) item.setAttribute('aria-current', 'step');

      const state = done ? t(course, 'done') : current ? t(course, 'current') : t(course, 'locked');
      const name = `${capitalise(course.display.videoLabel)} ${i + 1} of ${total}, ${unit.title || ''}, ${state}`;

      // A completed unit is a LINK (replay is read-only); a locked one is inert.
      // Rendering a locked step as a disabled button rather than omitting it is
      // deliberate: the learner should see how much is left.
      const reachable = course.display.contentsMenu && done && i !== unitIndex && gating().allowReplay;
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'qz-rail-btn';
      btn.setAttribute('aria-label', name);
      btn.disabled = !reachable;
      btn.append(div('qz-rail-dot'));
      if (course.display.rail === 'numbers') btn.append(el('span', 'qz-rail-num', String(i + 1)));
      if (course.display.rail === 'titles') btn.append(el('span', 'qz-rail-title', unit.title || `${i + 1}`));
      if (reachable) {
        btn.addEventListener('click', () => {
          unitIndex = i;
          questionIndex = 0;
          go('video');
        });
      }
      item.append(btn);
      if (i < total - 1) item.append(div('qz-rail-line'));
      list.append(item);
    });
    return list;
  }

  function renderRailCompact(): HTMLElement {
    const wrap = div('qz-rail-compact');
    const done = course.units.filter((u) => unitScores.has(u.id)).length;
    wrap.append(
      el(
        'span',
        'qz-rail-compact-label',
        t(course, 'unitCounter', { label: capitalise(course.display.videoLabel), n: unitIndex + 1, total: course.units.length }),
      ),
    );
    wrap.append(bar(done / Math.max(1, course.units.length)));
    return wrap;
  }

  /** The per-quiz bar. Resets at every unit — and the rail above is what stops that
   *  reading as lost progress. */
  function renderQuizBar(): HTMLElement {
    const list = questions();
    const answered = list.filter((q) => qStates.get(q.id)?.closed).length;
    return bar(list.length ? answered / list.length : 0);
  }

  function bar(fraction: number): HTMLElement {
    const outer = div('qz-progress');
    outer.setAttribute('role', 'progressbar');
    outer.setAttribute('aria-valuemin', '0');
    outer.setAttribute('aria-valuemax', '100');
    outer.setAttribute('aria-valuenow', String(Math.round(clamp01(fraction) * 100)));
    const inner = document.createElement('i');
    inner.style.width = `${clamp01(fraction) * 100}%`;
    outer.append(inner);
    return outer;
  }

  // ── cover ──────────────────────────────────────────────────────────────────

  function renderCover(): HTMLElement {
    const body = div('qz-body');
    const grid = div('qz-cover');

    const left = document.createElement('div');
    const logo = markLogo('lg');
    if (logo) left.append(logo);
    const h1 = el('h1', '', course.title);
    h1.tabIndex = -1;
    left.append(h1);
    if (course.cover.eyebrow) left.append(el('p', 'qz-eyebrow', course.cover.eyebrow));
    left.append(div('rule'));
    if (course.cover.body) left.append(el('p', 'lede', course.cover.body));

    const cta = div('cta');
    const start = button('qz-btn', course.cover.ctaLabel || t(course, 'start'));
    start.dataset.action = 'start';
    start.append(arrowGlyph());
    start.addEventListener('click', () => {
      startedAt = now();
      go('video');
    });
    cta.append(start);
    // Derived, translated, and switchable — see quizCourse.coverMeta. It was built
    // here by concatenation, which is how a one-section course came to announce
    // itself as "1 sections · 1 questions" on its own first screen.
    const meta = coverMeta(course);
    if (meta) cta.append(el('span', 'meta', meta));
    left.append(cta);

    const cards = div('qz-cards');
    for (const b of course.cover.bullets) {
      const card = div('qz-infocard');
      card.append(div('dot'));
      const txt = document.createElement('span');
      txt.append(el('b', '', b.title), el('small', '', b.detail));
      card.append(txt);
      cards.append(card);
    }

    grid.append(left, cards);
    body.append(grid);
    queueFocus(h1);
    return body;
  }

  // ── video ──────────────────────────────────────────────────────────────────

  function renderVideo(): HTMLElement {
    const unit = currentUnit();
    const body = div('qz-body');
    const wrap = div('qz-video-wrap');
    if (!unit || !unit.video) {
      wrap.append(el('p', 'qz-video-note', 'This section has no video yet.'));
      body.append(wrap);
      return body;
    }

    emit({ t: 'unit.start', unitId: unit.id, index: unitIndex, at: now() });

    const frame = div('qz-video-frame');
    wrap.append(frame);

    const note = div('qz-video-note');
    const qn = unit.quiz.questions.length;
    note.append(el('span', '', t(course, 'watchToEnd', { n: qn })));
    wrap.append(note);

    // The "back to question N" affordance, present only when we got here via
    // Rewatch. It is a persistent escape hatch, not a toast: somebody who rewatched
    // to check an answer must be able to return the moment they are satisfied,
    // without waiting out the rest of the clip.
    if (returnToQuestion != null) {
      const back = button('qz-btn ghost', t(course, 'backToQuestion', { n: returnToQuestion + 1 }));
      back.dataset.action = 'back-to-question';
      back.addEventListener('click', () => {
        questionIndex = returnToQuestion ?? 0;
        returnToQuestion = null;
        go('quiz');
      });
      note.append(back);
    }

    const g = gating();
    const built = opts.createAdapter(unit.video);
    if (!built) {
      note.replaceChildren(el('span', '', 'This section’s video cannot be played here.'));
      // Do NOT strand the learner: a course whose unit 3 will not load must still
      // reach unit 4, or the whole course is bricked by one bad file.
      const skip = button('qz-btn ghost', t(course, 'next'));
      skip.dataset.action = 'skip-video';
      skip.addEventListener('click', () => go('quiz'));
      note.append(skip);
      body.append(wrap);
      return body;
    }

    adapter = built;
    const seg = watched.get(unit.id)?.segments ?? new PlayedSegments();
    watched.set(unit.id, { progress: watched.get(unit.id)?.progress ?? 0, segments: seg });

    void built.attach(frame, unit.video, unit.clip).then(() => {
      if (destroyed || adapter !== built) return;
      if (returnToQuestion != null && pendingSeek != null) {
        built.seek(pendingSeek);
        pendingSeek = null;
      }
      if (!built.hasNativeControls) wrap.append(renderTransport(built));
      void built.play().catch(() => {
        /* autoplay refused — the transport (or native controls) is the fallback */
      });
    });

    const clipStart = unit.clip?.start ?? 0;
    const clipEnd = unit.clip?.end;
    let high = seg.max();

    adapterOff.push(
      built.on('timeupdate', () => {
        const time = built.currentTime();
        seg.mark(time);
        high = Math.max(high, time);
        const dur = clipEnd != null ? clipEnd : built.duration();
        const span = Math.max(0.001, dur - clipStart);
        const progress = clamp01((time - clipStart) / span);
        watched.set(unit.id, { progress, segments: seg });
        // A clipped unit has no native 'ended' at its clip boundary, so we make one.
        if (clipEnd != null && time >= clipEnd - 0.05) onVideoEnded();
      }),
    );
    adapterOff.push(
      built.on('seeking', () => {
        const to = built.currentTime();
        // THE SEEK CLAMP. 'watched-only' means rewind freely, never fast-forward
        // past your own high-water mark. Enforced here rather than by hiding the
        // scrubber, because the native controls belong to the browser and a hidden
        // control is not a policy.
        if (g.videoSeek === 'locked' && to > high + 0.4) built.seek(high);
        else if (g.videoSeek === 'watched-only' && to > high + 1.5) built.seek(high);
        emit({ t: 'video.seeked', unitId: unit.id, from: high, to, playedSegments: seg.serialise(), at: now() });
      }),
    );
    adapterOff.push(built.on('play', () => emit({ t: 'video.played', unitId: unit.id, time: built.currentTime(), playedSegments: seg.serialise(), at: now() })));
    adapterOff.push(built.on('pause', () => emit({ t: 'video.paused', unitId: unit.id, time: built.currentTime(), playedSegments: seg.serialise(), at: now() })));
    adapterOff.push(built.on('ended', onVideoEnded));
    adapterOff.push(
      built.on('error', () => {
        note.replaceChildren(el('span', '', 'That video failed to load.'));
        const skip = button('qz-btn ghost', t(course, 'next'));
        skip.dataset.action = 'skip-video';
        skip.addEventListener('click', () => go('quiz'));
        note.append(skip);
      }),
    );

    body.append(wrap);
    queueFocus(frame);
    return body;

    function onVideoEnded(): void {
      if (destroyed || screen !== 'video') return;
      const progress = watched.get(unit!.id)?.progress ?? 1;
      emit({ t: 'video.ended', unitId: unit!.id, progress, playedSegments: seg.serialise(), at: now() });
      // Returning from a Rewatch goes back to the question, not on to the next one.
      const back = returnToQuestion;
      returnToQuestion = null;
      if (back != null) questionIndex = back;
      go('quiz');
    }
  }

  /** Our own transport, for an adapter with no native controls (a live deck). */
  function renderTransport(a: PlaybackAdapter): HTMLElement {
    const wrap = div('qz-deck-bar');
    const play = button('qz-iconbtn', '');
    play.setAttribute('aria-label', 'Play or pause');
    play.textContent = '❚❚';
    const track = div('qz-progress');
    const inner = document.createElement('i');
    track.append(inner);
    const time = div('qz-time');

    let playing = true;
    play.addEventListener('click', () => {
      if (playing) a.pause();
      else void a.play();
      playing = !playing;
      play.textContent = playing ? '❚❚' : '▶';
    });
    track.addEventListener('click', (e) => {
      const rect = track.getBoundingClientRect();
      const frac = clamp01((e.clientX - rect.left) / Math.max(1, rect.width));
      a.seek(frac * a.duration());
    });
    adapterOff.push(
      a.on('timeupdate', () => {
        const d = Math.max(0.001, a.duration());
        inner.style.width = `${clamp01(a.currentTime() / d) * 100}%`;
        time.textContent = `${clock(a.currentTime())} / ${clock(d)}`;
      }),
    );
    wrap.append(play, track, time);
    return wrap;
  }

  function teardownAdapter(): void {
    for (const off of adapterOff) off();
    adapterOff = [];
    adapter?.destroy();
    adapter = null;
  }

  // ── quiz ───────────────────────────────────────────────────────────────────

  function renderQuiz(): HTMLElement {
    const unit = currentUnit();
    const list = questions();
    const q = list[questionIndex];
    const body = div('qz-body');
    if (!unit || !q) {
      body.append(el('p', 'qz-hint', 'This section has no questions yet.'));
      return body;
    }

    const g = gating();
    const state = qState(q);
    if (!state.attempts) state.startedAt = now();

    const panel = div('qz-panel');
    const layout = resolveQuestionLayout(q, course.theme);
    const container = div(questionClasses(layout));

    if (course.display.showQuestionCounter) {
      container.append(el('p', 'qz-eyebrow', t(course, 'questionCounter', { n: questionIndex + 1, total: list.length })));
    }

    // The prompt is an h2 with a real id: every interaction starts with a heading
    // (H5P's own guidance, learned from their accessibility log) and the fieldset
    // below points at it, so a screen reader announces the question when focus
    // enters the option group.
    const prompt = el('h2', 'qz-prompt', bindWidow(q.prompt));
    prompt.id = `${scopeClass}-q-${q.id}`;
    prompt.tabIndex = -1;

    if (q.media) {
      const fig = div('qz-media');
      const img = document.createElement('img');
      img.src = q.media.src;
      img.alt = q.media.alt;
      if (q.media.fit) img.style.objectFit = q.media.fit;
      fig.append(img);
      // In 'aside' the picture is a sibling of the text column, not part of it.
      if (layout === 'aside') {
        const textCol = document.createElement('div');
        textCol.append(prompt);
        container.append(fig, textCol);
      } else {
        container.append(fig, prompt);
      }
    } else {
      container.append(prompt);
    }

    const multi = q.kind === 'multi';
    const texts = optionTexts(q, course);
    const plan = fitPlanFor(q, layout);

    const fieldset = document.createElement('fieldset');
    fieldset.className = optionsClasses(q.optionStyle ?? course.theme.optionStyle, plan);
    for (const [k, v] of Object.entries(fitVars(plan))) fieldset.style.setProperty(k, v);
    const legend = el('legend', 'qz-sr', t(course, multi ? 'chooseAll' : 'chooseOne'));
    fieldset.append(legend);

    const inputs: HTMLInputElement[] = [];
    const labels: HTMLLabelElement[] = [];
    const order = g.shuffleOptions ? shuffleSeeded(texts.map((_, i) => i), hashString(q.id)) : texts.map((_, i) => i);

    order.forEach((optIndex, position) => {
      const label = document.createElement('label');
      label.className = 'qz-option';
      label.style.setProperty('--i', String(position));

      const input = document.createElement('input');
      input.type = multi ? 'checkbox' : 'radio';
      input.name = `${scopeClass}-${q.id}`;
      input.value = String(optIndex);
      // An option already ruled out stays visible but unselectable — the learner
      // can see what they eliminated, which is most of what makes the retry
      // instructive.
      const ruledOut = state.wrongPicks.has(optIndex) && g.lockWrongOptions;
      input.disabled = state.closed || ruledOut;

      const badge = el('span', 'qz-opt-badge', LETTERS[position] ?? String(position + 1));
      badge.setAttribute('aria-hidden', 'true');
      const text = el('span', 'qz-opt-label', texts[optIndex]);
      const mark = el('span', 'qz-opt-state', '');
      mark.setAttribute('aria-hidden', 'true');

      label.append(input, badge, text, mark);
      if (ruledOut) {
        label.classList.add('wrong', 'disabled');
        mark.textContent = '✕';
      }
      if (state.closed) label.classList.add('disabled');

      // Double-click submits: mouse users keep the reference prototype's one-gesture
      // feel, while the explicit Check button is what makes the keyboard path
      // WCAG-legal (no auto-advance on selection).
      label.addEventListener('dblclick', () => {
        if (!input.disabled) {
          input.checked = true;
          submit();
        }
      });

      inputs.push(input);
      labels.push(label);
      fieldset.append(label);
    });

    container.append(fieldset);

    // ── footer ──
    const foot = div('qz-foot');
    // The hint is VISIBLE TEXT ONLY — deliberately not a live region.
    //
    // It used to carry `role="status"` + `aria-live="polite"` of its own, which read as
    // belt-and-braces and was in fact a defect: every path that sets `hint.textContent` also
    // calls `announce()`, which writes the same string into `.qz-sr`. Two polite live regions
    // holding identical text means a screen reader says "Not quite — try another answer"
    // twice. Measured in a browser: two `[aria-live]` nodes, same text, one 293×23 and one
    // 1×1.
    //
    // `announce()` is the single announcer precisely because it can also say things that have
    // no visible counterpart, and because one code path is the only way to keep the
    // clear-then-set trick (below) working. Sighted users read this element; screen-reader
    // users hear `.qz-sr`.
    const hint = div('qz-hint');

    // `data-action` on each control: a STABLE hook that survives a copy change or a
    // re-theme. The tests use it, and so does anyone automating an exported course —
    // matching on visible label text would break the first time somebody edits the
    // l10n or ships a translation.
    const rewatch = button('qz-btn ghost', '');
    rewatch.dataset.action = 'rewatch';
    rewatch.hidden = true;
    const check = button('qz-btn', t(course, 'check'));
    check.dataset.action = 'submit';
    const next = button('qz-btn', questionIndex >= list.length - 1 ? nextLabelForLastQuestion() : t(course, 'next'));
    next.dataset.action = 'next';
    next.append(arrowGlyph());
    next.hidden = true;

    foot.append(hint, rewatch, check, next);
    container.append(foot);

    // Wire the controls BEFORE the early return below. (These two lines used to sit
    // at the bottom of the function, after `return body`, where they were
    // unreachable — hoisting makes the handler FUNCTIONS visible but not the
    // addEventListener statements, so every button silently did nothing. Kept as a
    // note because the shape that caused it — helpers declared after the return —
    // still reads as fine.)
    check.addEventListener('click', submit);
    next.addEventListener('click', () => advanceQuestion());

    if (state.closed) showClosed();

    panel.append(container);
    body.append(panel);
    queueFocus(prompt);
    return body;

    function chosen(): number[] {
      return inputs.filter((i) => i.checked).map((i) => Number(i.value)).sort((a, b) => a - b);
    }

    function submit(): void {
      if (state.closed) return;
      const picks = chosen();
      if (!picks.length) {
        hint.className = 'qz-hint';
        hint.textContent = t(course, multi ? 'chooseAll' : 'chooseOne');
        return;
      }
      state.attempts += 1;
      state.chosen = picks;
      state.msToAnswer = now() - state.startedAt;
      const right = isCorrectAnswer(q, picks);

      emit({
        t: 'question.answered',
        unitId: unit!.id,
        questionId: q.id,
        correct: right,
        chosen: picks,
        attempt: state.attempts,
        msToAnswer: state.msToAnswer,
        at: now(),
      });

      if (right) {
        state.closed = true;
        state.correct = true;
        pulse(true);
        hint.className = 'qz-hint ok';
        hint.textContent = state.attempts === 1 ? t(course, 'correctFirst') : t(course, 'correctAfter', { n: state.attempts });
        announce(hint.textContent);
        showClosed();
        persist();
        return;
      }

      // Wrong: mark, maybe rule out, maybe reveal, maybe offer a rewatch.
      for (const p of picks) state.wrongPicks.add(p);
      pulse(false);
      inputs.forEach((input, i) => {
        if (picks.includes(Number(input.value))) {
          labels[i].classList.add('wrong');
          labels[i].querySelector('.qz-opt-state')!.textContent = '✕';
          if (g.lockWrongOptions) input.disabled = true;
          input.checked = false;
        }
      });

      const outOfAttempts = g.maxAttemptsPerQuestion > 0 && state.attempts >= g.maxAttemptsPerQuestion;
      const shouldReveal = g.revealAfterAttempts > 0 && state.attempts >= g.revealAfterAttempts;

      if (shouldReveal || outOfAttempts || !g.requireCorrect) {
        state.revealed = true;
        state.closed = true;
        hint.className = 'qz-hint';
        hint.textContent = t(course, 'revealed');
        markCorrectOption();
        showClosed();
        announce(hint.textContent);
        persist();
        return;
      }

      hint.className = 'qz-hint err';
      hint.textContent = t(course, 'wrong');
      announce(hint.textContent);

      if (g.rewatchOnWrong && q.cue) {
        rewatch.hidden = false;
        rewatch.textContent = t(course, 'rewatch', { time: clock(q.cue.start) });
        rewatch.onclick = () => {
          state.rewatched = true;
          returnToQuestion = questionIndex;
          pendingSeek = q.cue!.start;
          emit({ t: 'question.rewatch', unitId: unit!.id, questionId: q.id, seekTo: q.cue!.start, at: now() });
          go('video');
        };
      }
      // Focus the first still-available option so the keyboard path continues
      // without a Tab hunt through ruled-out choices.
      if (manageFocus) {
        const nextOpen = inputs.find((i) => !i.disabled);
        nextOpen?.focus();
      }
      persist();
    }

    function markCorrectOption(): void {
      const want = correctIndices(q);
      inputs.forEach((input, i) => {
        if (want.includes(Number(input.value))) {
          labels[i].classList.add('correct');
          labels[i].querySelector('.qz-opt-state')!.textContent = '✓';
        }
      });
    }

    function showClosed(): void {
      state.closed = true;
      markCorrectOption();
      inputs.forEach((input, i) => {
        input.disabled = true;
        labels[i].classList.add('disabled');
        if (!labels[i].classList.contains('correct') && !labels[i].classList.contains('wrong')) labels[i].classList.add('dim');
      });
      check.hidden = true;
      rewatch.hidden = true;
      // `hidden` until it is available (so it is not in the tab order or announced),
      // then ANIMATED in — the prototype does this with opacity+pointer-events, which
      // leaves a button that is invisible but focusable. Keeping `hidden` and animating
      // the reveal gets the same feel without that trap.
      next.hidden = false;
      next.classList.remove('reveal');
      void next.offsetWidth;
      next.classList.add('reveal');
      if (q.explanation) {
        const ex = el('p', 'qz-explain', q.explanation);
        if (!container.querySelector('.qz-explain')) container.insertBefore(ex, foot);
      }
      if (!hint.textContent) {
        hint.className = 'qz-hint ok';
        hint.textContent = state.attempts === 1 ? t(course, 'correctFirst') : t(course, 'correctAfter', { n: state.attempts });
      }
      // Do not steal focus on the initial render of an already-closed question
      // (a resume) — only after an answer, where the learner's attention is here.
      if (state.attempts > 0) queueFocus(next);
    }

    function nextLabelForLastQuestion(): string {
      const isLastUnit = unitIndex >= course.units.length - 1;
      if (isLastUnit) return t(course, 'seeResults');
      return course.display.unitCompleteBeat ? t(course, 'next') : t(course, 'nextVideo');
    }
  }

  // ── the between-units beat ────────────────────────────────────────────────

  function renderUnitDone(): HTMLElement {
    const unit = currentUnit();
    const body = div('qz-body');
    const panel = div('qz-panel qz-done');
    const tick = div('qz-tick');
    tick.append(checkGlyph());
    panel.append(tick);

    const h2 = el('h2', '', t(course, 'unitComplete', { label: capitalise(course.display.videoLabel), n: unitIndex + 1 }));
    h2.tabIndex = -1;
    panel.append(h2);

    // From the live answer state, like the results screen — not from the stored number.
    const score = unit ? unitScore(unit) : undefined;
    if (score && score.perQuestion.length) {
      const first = score.perQuestion.filter((p) => p.firstTry).length;
      panel.append(el('p', 'upnext', t(course, 'unitFirstTry', { correct: first, total: score.perQuestion.length })));
    }

    const nextUnitObj = course.units[unitIndex + 1];
    if (nextUnitObj) {
      panel.append(el('p', 'upnext', `${t(course, 'upNext')} · ${unitEyebrow(course, nextUnitObj, unitIndex + 1)}: ${nextUnitObj.title}`));
    }

    // A CLICK, never a timer. Auto-advancing steals the moment the learner uses to
    // register that they finished something, and a timed advance is also a WCAG
    // 2.2.1 problem the instant anybody reads slower than we guessed.
    const go2 = button('qz-btn', t(course, 'nextVideo'));
    go2.dataset.action = 'next-unit';
    go2.append(arrowGlyph());
    go2.addEventListener('click', nextUnit);
    panel.append(go2);

    body.append(panel);
    queueFocus(h2);
    return body;
  }

  // ── results ────────────────────────────────────────────────────────────────

  function renderResults(): HTMLElement {
    const report = buildReport();
    const total = report.score;
    const body = div('qz-body');
    const panel = div('qz-panel qz-results');

    const trophy = div(`qz-trophy${course.theme.motion.celebration === 'trophy-pop' ? ' pop' : ''}`);
    trophy.append(checkGlyph());
    panel.append(trophy);

    const h2 = el('h2', '', t(course, 'resultsTitle'));
    h2.tabIndex = -1;
    panel.append(h2);

    // THE SUB-LINE SAYS WHAT THE NUMBERS SAY.
    //
    // It used to say "You answered all N questions correctly" for every run that was
    // not a flawless one — including a run with nothing answered at all, printed
    // directly above three zeros. Congratulating somebody on a score the screen is
    // simultaneously reporting as 0% is how the whole screen stopped being believable.
    panel.append(el('p', 'qz-sub', summaryLine(report)));

    const stats = div('qz-stats');
    stats.append(
      // CORRECT, not "closed". `completionScore` counts a question the learner gave up
      // on and had revealed, so it was the wrong number to put under this word.
      stat(`${total.correctScore}%`, t(course, 'statCorrect'), t(course, 'ofTotal', { n: report.correct, total: report.total })),
      stat(`${total.firstTryScore}%`, t(course, 'statFirstTry'), t(course, 'ofTotal', { n: report.firstTry, total: report.total })),
      stat(String(report.attemptsTotal), t(course, 'statAttempts')),
    );
    panel.append(stats);

    // The preview is the only place a question can change identity mid-run (an author
    // editing behind it), and silence there is what made this look like a scoring bug.
    if (preview && report.orphans > 0) panel.append(el('p', 'qz-warn', t(course, 'reportChanged')));

    if (course.results.showAttemptBreakdown) {
      panel.append(el('p', 'qz-section-title', t(course, 'attemptsTitle')));
      const bd = div('qz-breakdown');
      // Grouped BY UNIT. Because the pairing is 1:1, "which section did they
      // struggle with" is a lookup rather than a join — and it is the question a
      // trainer actually has.
      for (const row of report.questions) {
        const line = div('qz-brow');
        line.append(
          el('span', 'qn', row.number),
          el('span', 'qt', row.question.prompt),
          el('span', `qz-chip ${chipClass(row)}`, chipLabel(row)),
        );
        bd.append(line);
      }
      panel.append(bd);
    }

    if (course.results.showReview) {
      panel.append(el('p', 'qz-section-title', t(course, 'reviewTitle')));
      const rev = div('qz-review');
      // EVERYTHING THEY DID NOT GET RIGHT FIRST TIME — which is what "questions you
      // found tricky" means. The old test was `attempts > 1`, so a question answered
      // wrongly once and then revealed (attempts === 1) was left out of the review
      // precisely because the learner never worked it out.
      const tricky = report.questions.filter((r) => r.outcome !== 'first-try');
      for (const row of tricky) {
        const card = div('qz-rev');
        card.append(el('p', 'q', `${row.number} ${row.question.prompt}`));
        // THE ANSWER IS ONLY REPEATED TO SOMEBODY WHO HAS ALREADY SEEN IT. Every
        // outcome except `unattempted` ends with the right option marked on the question
        // itself (`markCorrectOption`), so the review is a reminder. For a question
        // never attempted it would be a giveaway — and `allowReplay` means there may
        // well be another run after this screen.
        if (row.outcome !== 'unattempted') {
          const texts = optionTexts(row.question, course);
          const right = correctIndices(row.question).map((i) => texts[i]).join(', ');
          const answer = el('p', 'a', `${t(course, 'correctAnswerIs')} — `);
          answer.append(el('b', '', right));
          card.append(answer);
        }
        card.append(el('p', 'a why', outcomeNote(row)));
        if (row.question.explanation && row.outcome !== 'unattempted') card.append(el('p', 'a', row.question.explanation));
        rev.append(card);
      }
      if (!tricky.length) rev.append(el('div', 'qz-perfect', t(course, 'reviewPerfect')));
      panel.append(rev);
    }

    if (course.attestation?.required && !attestedAt) {
      const wrap = div('qz-attest');
      const box = document.createElement('input');
      box.type = 'checkbox';
      box.id = `${scopeClass}-attest`;
      const label = document.createElement('label');
      label.htmlFor = box.id;
      label.textContent = course.attestation.text || t(course, 'attestLabel');
      wrap.append(box, label);
      panel.append(wrap);
      box.addEventListener('change', () => {
        if (!box.checked) return;
        attestedAt = now();
        emit({ t: 'attested', at: attestedAt });
        persist();
        opts.onFinish?.(snapshot());
        render();
      });
    } else {
      opts.onFinish?.(snapshot());
    }

    // The "Up next" HANDOFF, as the reference prototype has it: a card with a play
    // mark, a section label and the CTA — not a loose button. It is the last thing on
    // the screen and the only forward motion left, so it has to look like the thing to
    // press rather than a footer control.
    if (course.results.handoff) {
      panel.append(el('p', 'qz-section-title', t(course, 'upNext')));
      const card = div('qz-nextvid');
      const play = div('qz-nextvid-play');
      play.append(playGlyph());
      const txt = div('qz-nextvid-txt');
      txt.append(el('small', '', course.results.handoff.label), el('b', '', course.results.handoff.sublabel));
      const cta = button('qz-btn', course.results.handoff.ctaLabel);
      cta.dataset.action = 'handoff';
      cta.append(arrowGlyph());
      cta.addEventListener('click', () => {
        // The label changes and the button locks, so a second press cannot double-fire
        // whatever the host wired up.
        cta.textContent = t(course, 'handoffBusy');
        cta.disabled = true;
        opts.onHandoff?.(snapshot());
      });
      card.append(play, txt, cta);
      panel.append(card);
    }

    const actions = div('qz-actions');
    if (course.results.allowRecordDownload && opts.onDownloadRecord) {
      const dl = button('qz-btn ghost', t(course, 'downloadRecord'));
      dl.dataset.action = 'download-record';
      dl.disabled = Boolean(course.attestation?.required && !attestedAt);
      dl.addEventListener('click', () => opts.onDownloadRecord?.(snapshot(), total));
      actions.append(dl);
    }
    // Start again, when replay is allowed. The prototype calls this "(demo)"; here it is
    // a real affordance — somebody who wants another pass at the material should not
    // have to reload the page to get one. It is a NEW attempt: progress is cleared, so
    // the second run's first-try score is honest.
    if (gating().allowReplay) {
      const again = button('qz-btn ghost', t(course, 'startAgain'));
      again.dataset.action = 'restart';
      again.addEventListener('click', () => {
        qStates.clear();
        unitScores.clear();
        watched.clear();
        unitIndex = 0;
        questionIndex = 0;
        unlockedUnit = 0;
        attestedAt = undefined;
        startedAt = now();
        opts.progress?.clear(course.id);
        go('cover');
      });
      actions.append(again);
    }
    if (actions.childElementCount) panel.append(actions);

    body.append(panel);
    queueFocus(h2);
    return body;
  }

  function stat(value: string, label: string, detail?: string): HTMLElement {
    const s = div('qz-stat');
    s.append(el('b', '', value), el('small', '', label));
    // The COUNT behind the percentage. "100%" with no denominator is unfalsifiable —
    // 1 of 1 and 40 of 40 read identically — and a percentage with nothing behind it is
    // exactly the shape this screen's numbers failed in.
    if (detail) s.append(el('span', 'qz-stat-detail', detail));
    return s;
  }

  // ── the report ─────────────────────────────────────────────────────────────
  //
  // ONE derivation, feeding every number the results screen shows.
  //
  // The old screen read three different sources — a roll-up of per-unit scores for the
  // percentages, the per-unit score map for the breakdown, and the course object for
  // the totals — so they could disagree, and they did: a completed run displayed 0% /
  // 0% / 0 attempts beside a question row that said "0 tries", under the sentence "you
  // answered all 1 questions correctly". Every one of those numbers now comes from the
  // same walk over the same state, so a disagreement is not expressible.

  interface ReportRow {
    /** "2.3" — unit index, question index, both 1-based. */
    number: string;
    question: Question;
    score: QuestionScore;
    outcome: 'first-try' | 'retried' | 'revealed' | 'wrong' | 'unattempted';
  }

  interface CourseReport {
    questions: ReportRow[];
    /** Questions in the course NOW. The denominator of everything below. */
    total: number;
    answered: number;
    correct: number;
    firstTry: number;
    attemptsTotal: number;
    /** Answers held for questions that no longer exist — see `reportChanged`. */
    orphans: number;
    /** The percentages — derived from `questions` and nothing else, so a tile cannot
     *  disagree with the rows printed underneath it. */
    score: QuizScore;
  }

  function buildReport(): CourseReport {
    const questions: ReportRow[] = [];
    const counted = new Set<string>();

    course.units.forEach((unit, ui) => {
      const score = unitScore(unit);
      unit.quiz.questions.forEach((q, qi) => {
        const per = score.perQuestion.find((p) => p.id === q.id) ?? questionScore(q.id, qStates.get(q.id));
        counted.add(q.id);
        questions.push({ number: `${ui + 1}.${qi + 1}`, question: q, score: per, outcome: outcomeOf(per) });
      });
    });

    // Answers whose question is no longer in the course. They are NOT scored — the
    // learner answered something that is not being asked any more — but they are the
    // difference between a report with a gap in it and a report that is simply wrong,
    // so the screen gets to say which one it is.
    let orphans = 0;
    for (const [id, s] of qStates) if (s.attempts > 0 && !counted.has(id)) orphans += 1;

    return {
      questions,
      total: questions.length,
      answered: questions.filter((r) => r.score.attempts > 0).length,
      correct: questions.filter((r) => r.score.correct).length,
      firstTry: questions.filter((r) => r.score.firstTry).length,
      attemptsTotal: questions.reduce((n, r) => n + r.score.attempts, 0),
      orphans,
      score: scoreFromStates(questions.map((r) => r.score)),
    };
  }

  function outcomeOf(p: QuestionScore): ReportRow['outcome'] {
    if (p.attempts === 0) return 'unattempted';
    if (p.firstTry) return 'first-try';
    if (p.correct) return 'retried';
    return p.revealed ? 'revealed' : 'wrong';
  }

  function summaryLine(report: CourseReport): string {
    if (!report.answered) return t(course, 'resultsNone', { total: report.total });
    if (report.firstTry === report.total) return t(course, 'resultsPerfect');
    if (report.correct === report.total) return t(course, 'resultsGood', { total: report.total });
    return t(course, 'resultsPartial', { correct: report.correct, total: report.total });
  }

  /** Green only for right. An unattempted question used to be chipped green (the class
   *  was chosen by `attempts <= 1`), which read as a pass. */
  function chipClass(row: ReportRow): string {
    switch (row.outcome) {
      case 'first-try':
        return 'g';
      case 'retried':
        return row.score.attempts === 2 ? 'a' : 'r';
      default:
        return 'r';
    }
  }

  function chipLabel(row: ReportRow): string {
    if (row.outcome === 'unattempted') return t(course, 'notAttempted');
    if (row.outcome === 'revealed') return t(course, 'chipRevealed');
    if (row.outcome === 'wrong') return t(course, 'chipWrong');
    return row.score.attempts === 1 ? t(course, 'oneTry') : t(course, 'nTries', { n: row.score.attempts });
  }

  function outcomeNote(row: ReportRow): string {
    switch (row.outcome) {
      case 'retried':
        return t(course, 'noteRetried', { n: row.score.attempts });
      case 'revealed':
        return t(course, 'noteRevealed');
      case 'wrong':
        return t(course, 'noteWrong');
      case 'unattempted':
        return t(course, 'noteUnattempted');
      default:
        return '';
    }
  }

  // ── feedback + a11y plumbing ──────────────────────────────────────────────

  /** The one-shot answer pulse. Restarted by removing the class, forcing a reflow
   *  and re-adding it — the only reliable way to replay a CSS animation. */
  function pulse(ok: boolean): void {
    const fx = course.theme.motion.feedback;
    if (fx === 'none') return;
    const panel = stage.querySelector('.qz-panel');
    flash.classList.remove('on', 'ok', 'no');
    panel?.classList.remove('pulse-ok', 'pulse-no');
    void flash.offsetWidth;
    if (fx === 'flash' || fx === 'flash+ring') flash.classList.add('on', ok ? 'ok' : 'no');
    if (fx !== 'flash') panel?.classList.add(ok ? 'pulse-ok' : 'pulse-no');
    window.setTimeout(() => {
      flash.classList.remove('on', 'ok', 'no');
      panel?.classList.remove('pulse-ok', 'pulse-no');
    }, 760);
  }

  /**
   * Announce to the live region.
   *
   * The text is cleared first: an identical string written twice in a row is not
   * re-announced by most screen readers, and "Not quite — try another answer" twice
   * in a row is precisely the case a learner needs to hear both times.
   */
  function announce(message: string): void {
    live.textContent = '';
    window.setTimeout(() => {
      if (!destroyed) live.textContent = message;
    }, 60);
  }

  /**
   * Put focus on `target` as soon as it is focusable.
   *
   * TWO CASES, and conflating them cost a keyboard user their place:
   *
   *  • Target NOT yet in the document — the screen builders run before their output is
   *    appended, and focusing a disconnected element is a silent no-op. So the intent is
   *    recorded and `flushFocus` moves it after the append.
   *
   *  • Target ALREADY in the document — which happens when a screen changes IN PLACE rather
   *    than being rebuilt. Closing an answered question is exactly this: "Check answer" is
   *    hidden and "Next question" revealed, with no screen swap and therefore no `flushFocus`
   *    to follow. Queueing there meant the intent was recorded and never acted on, so pressing
   *    "Check answer" hid the focused button and focus fell to `<body>` — measured in a
   *    browser: `activeElement=<body>`, one focusable left on screen, and a keyboard user
   *    tabbing from the top of the document to find it. Focus is moved immediately in this
   *    case.
   *
   * One entry point on purpose: every caller means "focus this", and which case it is depends
   * on facts the caller should not have to know.
   */
  function queueFocus(target: HTMLElement | null): void {
    // An embedded preview must never take focus off the page's real editor. See
    // QuizRuntimeOptions.manageFocus.
    if (!manageFocus) return;
    if (target?.isConnected) {
      pendingFocus = target;
      flushFocus();
      return;
    }
    pendingFocus = target;
  }

  function flushFocus(): void {
    const target = pendingFocus;
    pendingFocus = null;
    if (!target) return;
    requestAnimationFrame(() => {
      if (!destroyed && target.isConnected) target.focus({ preventScroll: false });
    });
  }
}

/**
 * The whole-course roll-up, from per-unit scores.
 *
 * OVER QUESTIONS, not averaged over units — and that is a deliberate change from what
 * this used to do. Averaging the per-unit percentages has a real argument behind it (a
 * 20-question section should not drown out a 4-question one), but it produces a headline
 * the learner cannot check: a course with a 1-question section and a 4-question one
 * shows "63% correct" directly above five rows of which two say they were right. A score
 * that disagrees with the evidence printed underneath it is not believed, and this screen
 * has already been through that. Two correct out of five reads as 40%, so it says 40%.
 *
 * If per-section weighting is wanted back, it belongs in the report as a per-section
 * figure beside the questions it covers — not as the one number at the top.
 *
 * Exported because the player page needs the same number for the record it writes. It
 * used to compute its own copy; two implementations of "the score" is how a results
 * screen and a compliance record end up disagreeing.
 */
export function rollUpScores(scores: Array<QuizScore | null>): QuizScore {
  const present = scores.filter((s): s is QuizScore => Boolean(s)).map(normaliseScore);
  if (!present.length) return emptyScore();
  return {
    ...scoreFromStates(present.flatMap((s) => s.perQuestion)),
    durationMs: present.reduce((n, s) => n + s.durationMs, 0),
  };
}

export function emptyScore(): QuizScore {
  return { firstTryScore: 0, correctScore: 0, completionScore: 0, attempts: [], durationMs: 0, perQuestion: [] };
}

/**
 * The three percentages, DERIVED from the per-question detail.
 *
 * One function so the three numbers on the results screen, the number on the unit beat,
 * and the number in the compliance record cannot disagree — every one of them comes
 * through here. Anything reported has a per-question row behind it; anything without a
 * row is not reported.
 */
export function scoreFromStates(per: QuestionScore[]): QuizScore {
  const pct = (n: number) => (per.length ? Math.round((n / per.length) * 100) : 0);
  return {
    firstTryScore: pct(per.filter((p) => p.firstTry).length),
    correctScore: pct(per.filter((p) => p.correct).length),
    completionScore: pct(per.filter((p) => p.attempts > 0).length),
    attempts: per.map((p) => p.attempts),
    durationMs: per.reduce((n, p) => n + p.msToAnswer, 0),
    perQuestion: per,
  };
}

/**
 * Fill in what a score stored by an older build does not carry.
 *
 * `correct` and `correctScore` are newer than the records already sitting in
 * `chrome.storage` and in exported packages. For a question closed WITHOUT being
 * revealed, correctness is recoverable: the runtime has only ever closed a question on
 * a right answer or on a reveal. Recomputing rather than defaulting to `false` is what
 * stops the upgrade from retroactively zeroing somebody's completed training.
 */
export function normaliseScore(score: QuizScore): QuizScore {
  if (typeof score.correctScore === 'number' && score.perQuestion.every((p) => typeof p.correct === 'boolean')) return score;
  const per = score.perQuestion.map((p) => ({ ...p, correct: typeof p.correct === 'boolean' ? p.correct : p.attempts > 0 && !p.revealed }));
  return { ...scoreFromStates(per), durationMs: score.durationMs };
}

// ── played segments (xAPI Video Profile) ─────────────────────────────────────

/**
 * The watched ranges of one video, as the xAPI Video Profile's
 * `played-segments` string ("0.000[.]12.500[,]20.000[.]31.250").
 *
 * WHY IT IS WORTH THE CODE: it is the difference between "they opened the video"
 * and "they watched it", which is the only interesting question a compliance
 * auditor has. A scrub to the end produces one 0.2-second segment and this shows
 * that plainly.
 */
export class PlayedSegments {
  private ranges: Array<[number, number]> = [];
  private last: number | null = null;

  constructor(serialised?: string) {
    if (!serialised) return;
    for (const part of serialised.split('[,]')) {
      const [a, b] = part.split('[.]').map(Number);
      if (Number.isFinite(a) && Number.isFinite(b)) this.ranges.push([a, b]);
    }
  }

  /** Record that playback is at `time`. Contiguous ticks extend the open range; a
   *  jump of more than 2s starts a new one (that is a seek, not playback). */
  mark(time: number): void {
    if (this.last != null && Math.abs(time - this.last) < 2 && time >= this.last) {
      const open = this.ranges[this.ranges.length - 1];
      if (open) open[1] = time;
      else this.ranges.push([this.last, time]);
    } else {
      this.ranges.push([time, time]);
    }
    this.last = time;
  }

  max(): number {
    return this.ranges.reduce((n, r) => Math.max(n, r[1]), 0);
  }

  /** Total unique seconds watched — overlaps counted once. */
  covered(): number {
    const sorted = [...this.ranges].sort((a, b) => a[0] - b[0]);
    let total = 0;
    let cur: [number, number] | null = null;
    for (const r of sorted) {
      if (!cur) cur = [...r] as [number, number];
      else if (r[0] <= cur[1]) cur[1] = Math.max(cur[1], r[1]);
      else {
        total += cur[1] - cur[0];
        cur = [...r] as [number, number];
      }
    }
    if (cur) total += cur[1] - cur[0];
    return Math.round(total * 1000) / 1000;
  }

  serialise(): string {
    return this.ranges
      .filter((r) => r[1] > r[0])
      .map((r) => `${r[0].toFixed(3)}[.]${r[1].toFixed(3)}`)
      .join('[,]');
  }
}

// ── small helpers ────────────────────────────────────────────────────────────

const LETTERS = ['A', 'B', 'C', 'D', 'E', 'F'];

/**
 * Inline SVG, not a text glyph.
 *
 * `✓` and `→` render as a different picture on every OS (and are missing outright in
 * some LMS-embedded webviews), so the reference prototype draws them as SVG and so do
 * we. `aria-hidden` throughout: every one of these sits beside a real text label, and
 * a screen reader announcing "right arrow" after "Next question" is noise.
 */
function svg(viewBox: string, build: (svg: SVGSVGElement) => void, cls: string): SVGSVGElement {
  const node = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  node.setAttribute('viewBox', viewBox);
  node.setAttribute('aria-hidden', 'true');
  node.setAttribute('focusable', 'false');
  node.setAttribute('class', cls);
  build(node);
  return node;
}

function path(d: string, attrs: Record<string, string> = {}): SVGPathElement {
  const node = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  node.setAttribute('d', d);
  for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v);
  return node;
}

function checkGlyph(): SVGSVGElement {
  return svg('0 0 24 24', (node) => node.append(path('M20 6 9 17l-5-5', { fill: 'none', stroke: 'currentColor', 'stroke-width': '2.4', 'stroke-linecap': 'round', 'stroke-linejoin': 'round' })), 'qz-glyph');
}

function playGlyph(): SVGSVGElement {
  return svg('0 0 24 24', (node) => node.append(path('M8 5v14l11-7z', { fill: 'currentColor' })), 'qz-glyph');
}

function arrowGlyph(): SVGSVGElement {
  return svg('0 0 24 24', (node) => {
    node.append(path('M5 12h13M13 6l6 6-6 6', { fill: 'none', stroke: 'currentColor', 'stroke-width': '2.2', 'stroke-linecap': 'round', 'stroke-linejoin': 'round' }));
  }, 'qz-glyph qz-arrow');
}
/** Past this many units the rail becomes a counter + bar. Eight dots is the most
 *  a person can count at a glance without landing on "some". */
export const RAIL_COMPACT_AT = 8;

function div(className: string): HTMLDivElement {
  const d = document.createElement('div');
  d.className = className;
  return d;
}

/** Create an element with TEXT content. The only way author-supplied strings enter
 *  the DOM in this file — see rule 3 in the header. */
function el<K extends keyof HTMLElementTagNameMap>(tag: K, className: string, text: string): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (className) e.className = className;
  e.textContent = text;
  return e;
}

function button(className: string, text: string): HTMLButtonElement {
  const b = document.createElement('button');
  b.type = 'button';
  b.className = className;
  b.textContent = text;
  return b;
}

function clamp01(n: number): number {
  return Math.min(1, Math.max(0, Number.isFinite(n) ? n : 0));
}

function clampInt(n: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, Math.trunc(Number.isFinite(n) ? n : lo)));
}

export function clock(seconds: number): string {
  const s = Math.max(0, Math.round(seconds));
  const m = Math.floor(s / 60);
  const r = s % 60;
  return `${m}:${String(r).padStart(2, '0')}`;
}

function capitalise(s: string): string {
  return s.charAt(0).toUpperCase() + s.slice(1);
}

/** Deterministic shuffle. Seeded so a reload cannot reorder a learner's options —
 *  which would look like the quiz changing under them mid-attempt. */
export function shuffleSeeded<T>(items: T[], seed: number): T[] {
  const out = [...items];
  let s = seed || 1;
  for (let i = out.length - 1; i > 0; i--) {
    // xorshift32: tiny, deterministic, and good enough to break an ordering bias.
    s ^= s << 13;
    s ^= s >>> 17;
    s ^= s << 5;
    const j = Math.abs(s) % (i + 1);
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

export function hashString(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}
