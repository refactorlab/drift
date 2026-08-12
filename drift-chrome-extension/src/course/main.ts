// The COURSE PLAYER TAB — what opens when the author presses "Start quiz with the
// videos", and what a learner is sent to.
//
// This page exists instead of an in-panel player for three reasons that all point
// the same way:
//
//  1. A 16:9 video plus a question panel does not fit a 400px side panel. Playing a
//     course there would mean designing a second, worse course.
//  2. It is a real tab, so full-screen video, the browser's own media keys and the
//     OS's caption settings all work — none of which is true inside a side panel.
//  3. It is the same ORIGIN as the extension, so the course and its videos come
//     straight out of IndexedDB. No export step, no file, no copy of a 2 GB video —
//     pressing the button plays what is on screen in the studio.
//
// It reads the hash, not a message: `#draft=<id>` / `#course=<id>`. A URL survives a
// reload, can be bookmarked, and cannot be missed the way a `postMessage` sent
// before the listener attached can.
//
// Registered as an explicit rollup input (see vite.config.ts) exactly like
// src/permission/index.html — CRXJS cannot discover a page no manifest field points
// at, and this one is opened at runtime via chrome.tabs.create.

import { mountCourse, rollUpScores, scoreFromStates, type CourseProgress, type QuizScore } from '../core/quizRuntime';
import { newCourse, readiness, type QuizCourse } from '../core/quizCourse';
import { createExtensionAdapter } from '../app/course/playback';
import { getDraft, openCourse, putRecord } from '../state/courseStore';
import { saveTextFile } from '../core/saveFile';

const root = document.getElementById('course') as HTMLElement;
const boot = document.getElementById('boot') as HTMLElement;
const bootMsg = document.getElementById('boot-msg') as HTMLElement;

void start();

async function start(): Promise<void> {
  const params = parseHash(location.hash);
  const id = params.get('draft') ?? params.get('course');
  const preview = params.has('preview') || params.has('draft');
  // `fresh` is the default for a preview run: the bug an author needs to see is the
  // FIRST-run bug, so a preview never resumes unless asked.
  const fresh = params.get('resume') !== '1';

  if (!id) {
    fail('No course was specified. Open a course from the Training Course tool.');
    return;
  }

  const course = await load(id, Boolean(params.get('draft')));
  if (!course) {
    fail('That course could not be found. It may have been deleted.');
    return;
  }

  const check = readiness(course);
  if (!check.playable) {
    // Naming the blockers matters: "not ready" sends the author back to hunt, and
    // the whole point of the readiness model is that it already knows.
    const blockers = check.problems.filter((p) => p.level === 'blocker').map((p) => p.message);
    fail(`This course is not ready to play yet:\n• ${blockers.join('\n• ')}`);
    return;
  }

  document.title = `${course.title} — Drift`;
  boot.classList.add('hidden');

  mountCourse(root, {
    course,
    createAdapter: createExtensionAdapter,
    mode: preview ? 'preview' : 'learner',
    // Progress lives in session storage, so closing the tab ends the attempt but a
    // reload (or an accidental navigation) does not. A learner mid-course who
    // refreshes is not restarted; a learner who closes the tab starts clean, which
    // is what "an attempt" means.
    progress: fresh && preview ? undefined : sessionProgressStore(),
    onEvent: (e) => {
      // Kept as a console breadcrumb rather than a store: the xAPI/SCORM reporters
      // are the next phase, and inventing a half-transport now would be a thing to
      // rip out.
      if (e.t === 'quiz.complete' || e.t === 'course.complete') console.debug('[course]', e.t, e);
    },
    onFinish: (progress) => {
      if (preview) return; // RULE: preview records nothing.
      void recordAttempt(course, progress);
    },
    onDownloadRecord: (progress, score) => void downloadRecord(course, progress, score),
  });
}

async function load(id: string, wantDraft: boolean): Promise<QuizCourse | null> {
  // A draft is the UNSAVED edit, which is exactly what an author previewing wants to
  // see — otherwise "Start quiz" would play the last saved version and every change
  // would appear to do nothing.
  if (wantDraft) {
    const draft = await getDraft(id);
    if (draft) return draft.course;
  }
  const opened = await openCourse(id);
  return opened?.course ?? null;
}

function parseHash(hash: string): URLSearchParams {
  return new URLSearchParams(hash.replace(/^#/, ''));
}

function fail(message: string): void {
  boot.classList.remove('hidden');
  bootMsg.textContent = message;
  bootMsg.style.whiteSpace = 'pre-line';
  const spinner = boot.querySelector('.spin');
  spinner?.remove();
}

/**
 * Progress in `sessionStorage`.
 *
 * Not `chrome.storage.session`: this page is a normal extension page, sessionStorage
 * is synchronous (the runtime's ProgressStore interface is sync by design, so a
 * reload restores before the first paint), and per-tab is the correct scope for
 * "this attempt".
 */
function sessionProgressStore() {
  const key = (courseId: string) => `drift:course-progress:${courseId}`;
  return {
    load(courseId: string): CourseProgress | null {
      try {
        const raw = sessionStorage.getItem(key(courseId));
        return raw ? (JSON.parse(raw) as CourseProgress) : null;
      } catch {
        return null;
      }
    },
    save(p: CourseProgress): void {
      try {
        sessionStorage.setItem(key(p.courseId), JSON.stringify(p));
      } catch {
        /* a full quota must not break the quiz — progress is a convenience */
      }
    },
    clear(courseId: string): void {
      try {
        sessionStorage.removeItem(key(courseId));
      } catch {
        /* ignore */
      }
    },
  };
}

async function recordAttempt(course: QuizCourse, progress: CourseProgress): Promise<void> {
  const score = rollUp(progress);
  await putRecord({
    courseId: course.id,
    // The version the learner actually took, so an auditor can tie the completion to
    // exact content even after the course is edited.
    contentVersion: course.contentVersion,
    progress,
    score,
    finishedAt: Date.now(),
  }).catch(() => {
    /* a failed write must not block the results screen */
  });
}

/**
 * The course score, from the RUNTIME's own roll-up — not a second implementation.
 * Two versions of "the score" is how a results screen and a compliance record end up
 * disagreeing about whether somebody passed.
 *
 * `partial` is the fallback for a unit with answers but no `score`: the score is only
 * written when a unit's gate is crossed, so a record written over an unfinished unit
 * used to drop those answers entirely rather than count them.
 */
function rollUp(progress: CourseProgress): QuizScore {
  return rollUpScores(progress.units.map((u) => u.score ?? (u.partial?.length ? scoreFromStates(u.partial) : null)));
}

/**
 * The learner's own copy of their record.
 *
 * Present because an LRS is not wired yet and a completion nobody can prove is
 * worthless in a compliance context — this is the manual fallback, and it stays
 * useful even once the transport exists (for the learner who wants their own copy).
 */
async function downloadRecord(course: QuizCourse, progress: CourseProgress, score: QuizScore): Promise<void> {
  const record = {
    course: { id: course.id, title: course.title, contentVersion: course.contentVersion },
    startedAt: new Date(progress.startedAt).toISOString(),
    finishedAt: new Date().toISOString(),
    attestedAt: progress.attestedAt ? new Date(progress.attestedAt).toISOString() : null,
    firstTryScore: score.firstTryScore,
    // The number the results screen puts under "Correct". Absent from the record until
    // now, which meant the learner's copy and the screen they were looking at reported
    // different things — completion, not correctness.
    correctScore: score.correctScore,
    completionScore: score.completionScore,
    questionsCorrect: score.perQuestion.filter((q) => q.correct).length,
    questionsTotal: score.perQuestion.length,
    passMark: course.gating.passMark,
    passed: score.firstTryScore >= course.gating.passMark,
    units: course.units.map((unit, i) => {
      const snap = progress.units.find((u) => u.unitId === unit.id);
      return {
        index: i + 1,
        title: unit.title,
        watchedFraction: Math.round((snap?.watched ?? 0) * 100) / 100,
        playedSegments: snap?.playedSegments ?? '',
        firstTryScore: snap?.score?.firstTryScore ?? null,
        correctScore: snap?.score?.correctScore ?? null,
        // `partial` when the unit was left unfinished, so the record covers what the
        // learner actually did rather than only what they completed.
        questions: (snap?.score?.perQuestion ?? snap?.partial ?? []).map((q) => {
          const question = unit.quiz.questions.find((x) => x.id === q.id);
          return {
            prompt: question?.prompt ?? q.id,
            attempts: q.attempts,
            correct: q.correct,
            firstTry: q.firstTry,
            revealed: q.revealed,
            rewatched: q.rewatched,
            secondsToAnswer: Math.round(q.msToAnswer / 100) / 10,
          };
        }),
      };
    }),
  };

  const safe = course.title.replace(/[^\w.-]+/g, '_').slice(0, 50) || 'training';
  await saveTextFile({
    suggestedName: `${safe}-record.json`,
    data: JSON.stringify(record, null, 2),
    mime: 'application/json',
    description: 'Training record JSON',
    extensions: ['.json'],
  }).catch(() => {
    /* the picker was dismissed — not an error */
  });
}

// Keep the unused import honest: `newCourse` is re-exported for the dev console, so
// a broken course can be replaced by hand without rebuilding the extension.
Object.assign(window as unknown as Record<string, unknown>, { __driftNewCourse: newCourse });
