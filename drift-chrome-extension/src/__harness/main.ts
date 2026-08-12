// A REAL-BROWSER harness for the course runtime.
//
// WHY IT EXISTS: every bug in this feature that reached the user was invisible to the jsdom
// suite — a preview pinned to 280px by a CSS collision, a typing stall from nested
// backdrop-filters, and focus being stolen out of the editor's textarea. jsdom does not lay
// out, does not composite and does not move focus the way a browser does, so a green suite
// said nothing about any of them.
//
// This page mounts the ACTUAL runtime, with a REAL <video>, in a REAL browser, and asserts
// the things only a browser can answer. It is not part of the extension: it is built by its
// own vite config into a temp directory and driven by Playwright.
//
// It deliberately uses `kind: 'url'` for the video so it exercises `createVideoAdapter`'s
// real code path (element, src, clip seek, seek clamping, `ended`) without needing
// IndexedDB — the one part of playback a browser can verify on its own.
//
// ── RUNNING IT ──────────────────────────────────────────────────────────────
//   npm run harness      → http://localhost:8901
//
// A real video is required — a fake Blob has no moov atom and will not decode, which defeats
// the purpose. It is gitignored (binaries do not belong in the tree); make one with:
//
//   ffmpeg -f lavfi -i testsrc=size=640x360:rate=30:duration=3 \
//          -f lavfi -i sine=frequency=440:duration=3 \
//          -c:v libx264 -pix_fmt yuv420p -c:a aac -shortest \
//          src/__harness/public/section-1.mp4
//
// Then, from the console or Playwright:
//   __mount('/section-1.mp4', false)   the quiz screen, studio-preview focus rules
//   __mountVideo('/section-1.mp4')     the video screen, real playback → gate → quiz
//   __update('new title')              the update path the editor uses on every keystroke
//   __roundTrip('/section-1.mp4')      export to .quiz and import it back, real IndexedDB

import { mountCourse, type CourseHandle } from '../core/quizRuntime';
import { createVideoAdapter } from '../app/course/playback';
import { newCourse, newUnit, type CourseUnit, type QuizCourse } from '../core/quizCourse';

const host = document.getElementById('host') as HTMLElement;
// `#prompt` is not referenced here on purpose: Playwright types into it directly, so the
// keystrokes are real browser input events rather than something this file simulates.
const results = document.getElementById('results') as HTMLElement;

const checks: Array<{ name: string; ok: boolean; detail: string }> = [];
function check(name: string, ok: boolean, detail = ''): void {
  checks.push({ name, ok, detail });
  const line = document.createElement('div');
  line.className = ok ? 'pass' : 'fail';
  line.textContent = `${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` — ${detail}` : ''}`;
  results.append(line);
  (window as unknown as Record<string, unknown>).__checks = checks;
}

function unit(title: string, questions: number, videoSrc?: string): CourseUnit {
  const u = newUnit(title, videoSrc ? { kind: 'url', src: videoSrc, duration: 3 } : null);
  u.quiz.questions = Array.from({ length: questions }, (_, i) => ({
    id: `${title}-q${i}`,
    kind: 'single' as const,
    // Deliberately long: the option lengths are what pick the layout, and long options are
    // what the real Flamingo bank is full of.
    prompt: `According to the onboarding script, how does Flamingo Plus measure success in section ${title}, question ${i + 1}?`,
    options: [
      'By the total number of transactions processed per hour',
      'By customer satisfaction, repeat business, customer confidence, and long term relationships',
      'By pushing the highest priced premium inventory',
    ],
    correct: 1,
    explanation: 'Success is measured by the relationship, not the transaction.',
  }));
  return u;
}

function course(videoSrc: string): QuizCourse {
  const base = newCourse('Flamingo Plus — Onboarding', Date.now());
  return {
    ...base,
    units: [unit('One', 2, videoSrc), unit('Two', 2, videoSrc)],
    results: { ...base.results, handoff: { label: 'Section 2', sublabel: 'Continue to the next training video', ctaLabel: 'Continue' } },
  };
}

let handle: CourseHandle | null = null;

/** Exposed so Playwright drives the same entry point the studio does. */
(window as unknown as Record<string, unknown>).__mount = (videoSrc: string, manageFocus: boolean) => {
  handle?.destroy();
  host.replaceChildren();
  handle = mountCourse(host, {
    course: course(videoSrc),
    createAdapter: () => createVideoAdapter(),
    mode: 'preview',
    manageFocus,
    startAt: { unitIndex: 0, screen: 'quiz', questionIndex: 0 },
  });
  return true;
};

(window as unknown as Record<string, unknown>).__mountVideo = (videoSrc: string) => {
  handle?.destroy();
  host.replaceChildren();
  handle = mountCourse(host, {
    course: course(videoSrc),
    createAdapter: () => createVideoAdapter(),
    mode: 'preview',
    manageFocus: false,
    startAt: { unitIndex: 0, screen: 'video' },
  });
  return true;
};

(window as unknown as Record<string, unknown>).__update = (title: string) => {
  const next = { ...course((document.querySelector('video') as HTMLVideoElement)?.src ?? ''), title };
  handle?.update(next);
  return true;
};

/**
 * Re-theme the mounted course, the way the studio's colour pickers do.
 *
 * The reason this exists rather than a mount-per-theme: twenty-five themes have to be
 * checked in a REAL browser, because the numbers that matter are composited ones —
 * `--qz-card` is a translucent surface over a gradient, and a chip is a colour over a wash
 * of itself over that card. The unit tests compute what those SHOULD come to; only the
 * browser can say what they DO come to, and only it resolves `color-mix()`.
 */
(window as unknown as Record<string, unknown>).__preset = async (id: string) => {
  const { applyQuizPreset } = await import('../core/quizThemes');
  const src = (document.querySelector('video') as HTMLVideoElement)?.src ?? '';
  const next = course(src);
  handle?.update({ ...next, theme: applyQuizPreset(next.theme, id) });
  return true;
};

/** Every preset id, so the spec iterates the catalogue rather than a copy of it. */
(window as unknown as Record<string, unknown>).__presetIds = async () => {
  const { QUIZ_THEME_PRESETS } = await import('../core/quizThemes');
  return QUIZ_THEME_PRESETS.map((p) => p.id);
};

/**
 * Jump the way the STUDIO's preview jumps — `startAt`/`goTo`, not a private hook.
 *
 * Here because the results screen has to be readable in a browser for a run that is NOT
 * complete: a report with unanswered questions in it has its own chip, its own colour and
 * its own copy, and "0% correct" painted GREEN under "you answered everything correctly"
 * is the exact defect the report was fixed for. jsdom cannot say what colour anything is.
 */
(window as unknown as Record<string, unknown>).__goTo = (screen: string, unitIndex = 0) => {
  handle?.goTo({ unitIndex, screen: screen as never });
  return true;
};

// ── the .quiz round trip, in a real browser ──────────────────────────────────
//
// WHY THIS CANNOT BE LEFT TO jsdom: the export path streams a real MP4 through fflate's Zip
// into a FileSystemWritableFileStream, and it already shipped two bugs of a kind jsdom is
// blind to — fflate reusing its output buffer between callbacks (which produced a
// valid-looking archive with wrong bytes), and `new Response(blob).text()` silently
// stringifying a foreign Blob to "[object Blob]". Both were about REAL Blobs and REAL
// streams. So the round trip runs here against real IndexedDB and a real 51KB video file.
//
// WHAT IS STUBBED, and only this: `chrome.storage.local` (a key-value map, already covered in
// jsdom) and the OS save dialog. `showSaveFilePicker` cannot open without a user gesture, so
// the harness hands back a writable that collects into memory — which still drives the entire
// real streaming writer, including the backpressure chain and the chunk-copy that the buffer
// reuse bug hid in.
async function roundTrip(videoUrl: string): Promise<string> {
  const w = window as unknown as Record<string, unknown>;

  // 1 · a chrome.storage.local shim over a plain Map.
  const cells = new Map<string, unknown>();
  w.chrome = {
    runtime: { getManifest: () => ({ version: 'harness' }) },
    storage: {
      local: {
        get: async (keys: string | string[]) => {
          const list = typeof keys === 'string' ? [keys] : keys;
          const out: Record<string, unknown> = {};
          for (const k of list) if (cells.has(k)) out[k] = cells.get(k);
          return out;
        },
        set: async (items: Record<string, unknown>) => {
          for (const [k, v] of Object.entries(items)) cells.set(k, v);
        },
        remove: async (keys: string | string[]) => {
          for (const k of typeof keys === 'string' ? [keys] : keys) cells.delete(k);
        },
      },
    },
  };

  // 2 · capture the picker's output instead of opening a dialog.
  let captured: Uint8Array[] = [];
  (w as { showSaveFilePicker?: unknown }).showSaveFilePicker = async () => ({
    name: 'course.quiz',
    createWritable: async () => ({
      write: async (chunk: Uint8Array) => {
        captured.push(chunk instanceof Uint8Array ? chunk.slice() : new Uint8Array(chunk));
      },
      close: async () => {},
      abort: async () => {},
    }),
  });

  const { putMedia, saveCourse, getMedia, openCourse, getCourseIndex } = await import('../state/courseStore');
  const { exportCoursePackage, importCoursePackage } = await import('../state/courseTransfer');
  const { newCourse, newUnit, computeContentVersion } = await import('../core/quizCourse');

  // 3 · a REAL video file into REAL IndexedDB.
  const blob = await (await fetch(videoUrl)).blob();
  const original = new Uint8Array(await blob.arrayBuffer());
  const mediaId = 'harness-media-1';
  await putMedia({
    id: mediaId,
    name: 'section-1.mp4',
    mime: 'video/mp4',
    bytes: blob.size,
    duration: 3,
    width: 640,
    height: 360,
    hasAudio: true,
    blob,
  });

  // 4 · a course that plays it, with a question whose text we can match after the trip.
  const base = newCourse('Flamingo Plus — Onboarding', 1);
  const u = newUnit('Section 1', { kind: 'stored', mediaId, name: 'section-1.mp4', bytes: blob.size, duration: 3, mime: 'video/mp4', width: 640, height: 360, hasAudio: true });
  u.quiz.questions = [{
    id: 'q1',
    kind: 'single',
    prompt: 'Where is Flamingo Plus based — and does “ünïcode” survive the trip?',
    options: ['Sydney', 'Melbourne', 'Perth'],
    correct: 1,
    explanation: 'Head office is in Melbourne.',
  }];
  const source = { ...base, units: [u] };
  const sent = { ...source, contentVersion: computeContentVersion(source) };
  await saveCourse(sent, 1);

  const out: string[] = [];
  const result = await exportCoursePackage(sent);
  const bytes = captured.reduce((n, c) => n + c.byteLength, 0);
  const archive = new Uint8Array(bytes);
  let at = 0;
  for (const c of captured) { archive.set(c, at); at += c.byteLength; }
  out.push(`export: cancelled=${result.cancelled} reported=${result.bytes}B captured=${bytes}B problems=${result.problems.length}`);
  // A real ZIP starts "PK\x03\x04" and ends with the central directory signature.
  const pk = archive[0] === 0x50 && archive[1] === 0x4b && archive[2] === 0x03 && archive[3] === 0x04;
  out.push(`archive: PK=${pk} biggerThanVideo=${bytes > original.byteLength}`);

  // 5 · wipe everything, the way a different machine would have nothing.
  //
  // The object stores are CLEARED rather than the database DELETED: courseStore caches its
  // open connection, so `deleteDatabase` blocks on it and resolves via `onblocked` having
  // done nothing — which would leave the original media in place and make every assertion
  // below pass against data that never went through the archive. (It did, the first run: the
  // DB is `drift-courses`, and a wipe aimed at the wrong name is a silent no-op.) A readwrite
  // transaction just queues behind the existing connection, so this always actually happens.
  cells.clear();
  const cleared = await new Promise<string>((res, rej) => {
    const req = indexedDB.open('drift-courses');
    req.onerror = () => rej(req.error);
    req.onsuccess = () => {
      const db = req.result;
      const names = Array.from(db.objectStoreNames);
      if (!names.length) { db.close(); return res('none'); }
      const tx = db.transaction(names, 'readwrite');
      for (const n of names) tx.objectStore(n).clear();
      tx.oncomplete = () => { db.close(); res(names.join('+')); };
      tx.onerror = () => { db.close(); rej(tx.error); };
    };
  });
  captured = [];
  const survivor = await getMedia(mediaId);
  out.push(`wiped [${cleared}]: index=${(await getCourseIndex()).length} media=${survivor ? 'STILL PRESENT — test would be vacuous' : 'gone'}`);
  if (survivor) return [...out, 'ABORTED: the wipe did not take'].join('\n');

  // 6 · import as the recipient.
  const imported = await importCoursePackage(new Blob([archive], { type: 'application/zip' }));
  const opened = imported.course ? await openCourse(imported.course.id) : null;
  const got = opened?.course ?? imported.course;
  if (!got) return [...out, 'IMPORT RETURNED NO COURSE'].join('\n');

  const q = got.units[0]?.quiz.questions[0];
  out.push(`import: units=${got.units.length} questions=${got.units[0]?.quiz.questions.length} problems=${imported.problems?.length ?? 0}`);
  out.push(`prompt preserved=${q?.prompt === sent.units[0].quiz.questions[0].prompt} correct=${q?.correct}`);
  // THE portability property: the same substance must hash the same on another machine, or
  // compliance records cannot be compared across installs.
  out.push(`contentVersion: sent=${sent.contentVersion} got=${computeContentVersion(got)} match=${computeContentVersion(got) === sent.contentVersion}`);

  // 7 · the video: byte-identical, not merely present.
  const ref = got.units[0]?.video;
  const newId = ref && ref.kind === 'stored' ? ref.mediaId : null;
  const back = newId ? await getMedia(newId) : null;
  if (!back) return [...out, 'VIDEO MISSING AFTER IMPORT'].join('\n');
  const roundTripped = new Uint8Array(await back.blob.arrayBuffer());
  let identical = roundTripped.byteLength === original.byteLength;
  if (identical) for (let i = 0; i < original.byteLength; i++) if (original[i] !== roundTripped[i]) { identical = false; break; }
  out.push(`video: ${original.byteLength}B → ${roundTripped.byteLength}B byteIdentical=${identical} remapped=${newId !== mediaId} playable=${back.mime}`);

  // 8 · and it still actually decodes after the trip.
  const el = document.createElement('video');
  el.src = URL.createObjectURL(back.blob);
  el.muted = true;
  const decoded = await new Promise<string>((res) => {
    el.addEventListener('loadedmetadata', () => res(`${el.videoWidth}x${el.videoHeight} ${el.duration.toFixed(2)}s`), { once: true });
    el.addEventListener('error', () => res('DECODE FAILED'), { once: true });
    setTimeout(() => res('TIMEOUT'), 5000);
  });
  URL.revokeObjectURL(el.src);
  out.push(`re-decoded after round trip: ${decoded}`);
  return out.join('\n');
}

(window as unknown as Record<string, unknown>).__roundTrip = roundTrip;
(window as unknown as Record<string, unknown>).__check = check;
(window as unknown as Record<string, unknown>).__ready = true;
