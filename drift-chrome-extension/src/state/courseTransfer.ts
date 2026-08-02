// Writing a `.quiz` file out, and reading one back in.
//
// This is the IO half of coursePackage (which owns the format and the rules). It touches
// three stores — the course store, the course media store, and the PRESENTATION store — and
// the whole reason it exists in one file is that a course package is only useful if all
// three arrive together.
//
// ── BOTH DIRECTIONS STREAM ──────────────────────────────────────────────────
// A course with five 100 MB sections is half a gigabyte. Building the archive in memory
// would mean holding the zip AND the source Blobs at once; reading it that way would mean
// holding the archive AND every extracted file. So the export writes through fflate's
// streaming `Zip` into a disk handle, and the import feeds the file's own `ReadableStream`
// into fflate's `Unzip`, collecting each entry into a Blob as its chunks arrive. Memory
// stays flat at both ends.
//
// ── IMPORT IS ALWAYS ADDITIVE ───────────────────────────────────────────────
// Nothing is overwritten, ever. New course id, new media ids, new deck ids, all remapped
// (coursePackage.remapImportedCourse). Import the same file twice and you get two courses.
// That is not caution for its own sake: reusing the sender's ids would risk colliding with
// something the receiver already has, and a collision there does not throw — it silently
// plays the wrong video.

import { Unzip, UnzipInflate, Zip, ZipDeflate, ZipPassThrough } from 'fflate';
import {
  COURSE_PATH,
  MANIFEST_PATH,
  PACKAGE_FORMAT,
  PACKAGE_VERSION,
  README_PATH,
  checkManifest,
  deckAudioPath,
  deckPayloadPath,
  emptyIdMap,
  mediaPath,
  packageFileName,
  planPackage,
  readmeText,
  remapImportedCourse,
  type PackageManifest,
  type PackagedDeck,
  type PackagedMedia,
} from '../core/coursePackage';
import { courseDuration, newId, questionCount, readiness, type QuizCourse } from '../core/quizCourse';
import { saveStreamedFile } from '../core/saveFile';
import { blobChunks, blobText } from '../core/blobIo';
import { getMedia, putMedia, saveCourse, type StoredMedia } from './courseStore';
import { getIndex as getDeckIndex, importDeck, openDeck, type DeckPayload } from './presentationStore';
import { hydrateDeck } from './presentationSerialize';

export interface TransferProgress {
  phase: 'planning' | 'writing' | 'reading' | 'installing' | 'done';
  /** What is being handled right now, for a one-line status. */
  detail: string;
  /** 0–1 where known; null while indeterminate. */
  fraction: number | null;
}

export type OnProgress = (p: TransferProgress) => void;

// ── export ───────────────────────────────────────────────────────────────────

export interface ExportResult {
  cancelled: boolean;
  bytes: number;
  /** References that could not be packaged, already reported by `planPackage`. */
  problems: string[];
}

/**
 * Write the whole course to one file.
 *
 * ORDER MATTERS INSIDE THE ARCHIVE. The manifest goes first so a reader can validate the
 * format — and refuse a version it cannot read — before streaming gigabytes of video it is
 * going to throw away. The README is second for the human who double-clicks it. The heavy
 * entries come last.
 *
 * COMPRESSION IS PER ENTRY. JSON deflates to a fraction of its size; an MP4 is already
 * compressed, so deflating it costs seconds of CPU to save fractions of a percent. Videos go
 * in stored (`ZipPassThrough`), text goes in deflated. The same reasoning as the
 * presentation exporter's zip.
 */
export async function exportCoursePackage(course: QuizCourse, onProgress?: OnProgress): Promise<ExportResult> {
  const report = (p: TransferProgress) => onProgress?.(p);
  report({ phase: 'planning', detail: 'Working out what to include…', fraction: null });

  const plan = planPackage(course);

  // Collect the metadata BEFORE the picker opens, so the manifest is complete and the
  // progress total is real. This reads index rows, not video bytes.
  const media: Array<{ entry: PackagedMedia; blob: Blob }> = [];
  for (const id of plan.mediaIds) {
    const stored = await getMedia(id);
    if (!stored) {
      plan.problems.push({ unitId: '', unitTitle: '', message: `A video referenced by this course is missing from storage and will not be included.` });
      continue;
    }
    media.push({
      entry: {
        id,
        path: mediaPath(id, stored.mime),
        name: stored.name,
        mime: stored.mime,
        bytes: stored.bytes,
        duration: stored.duration,
        width: stored.width,
        height: stored.height,
        hasAudio: stored.hasAudio,
      },
      blob: stored.blob,
    });
  }

  const decks: Array<{ entry: PackagedDeck; payload: DeckPayload; audio: Blob | null; thumbnail?: string }> = [];
  const deckIndex = plan.deckIds.length ? await getDeckIndex() : [];
  for (const deckId of plan.deckIds) {
    const opened = await openDeck(deckId);
    if (!opened) {
      plan.problems.push({ unitId: '', unitTitle: '', message: `A presentation this course plays is no longer in your library and will not be included.` });
      continue;
    }
    const hydrated = hydrateDeck(opened);
    const audio = hydrated.build.audio ?? null;
    // The title and thumbnail live on the INDEX row, not the payload — `openDeck` returns
    // the heavy record only, so the card's own fields are looked up separately.
    const card = deckIndex.find((e) => e.id === deckId);
    decks.push({
      entry: {
        id: deckId,
        title: card?.title ?? 'Presentation',
        ...(card?.thumbnail ? { thumbnail: card.thumbnail } : {}),
        payloadPath: deckPayloadPath(deckId),
        ...(audio ? { audioPath: deckAudioPath(deckId) } : {}),
        audioBytes: audio?.size ?? 0,
        slideCount: hydrated.slides.length,
        durationSeconds: hydrated.build.durationSeconds,
      },
      payload: opened.payload,
      audio,
      thumbnail: card?.thumbnail,
    });
  }

  const manifest: PackageManifest = {
    format: PACKAGE_FORMAT,
    version: PACKAGE_VERSION,
    createdAt: new Date().toISOString(),
    producer: producerName(),
    course: {
      id: course.id,
      title: course.title,
      contentVersion: course.contentVersion,
      unitCount: course.units.length,
      questionCount: questionCount(course),
      durationSeconds: Math.round(courseDuration(course)),
    },
    media: media.map((m) => m.entry),
    decks: decks.map((d) => d.entry),
    totalBytes: media.reduce((n, m) => n + m.blob.size, 0) + decks.reduce((n, d) => n + (d.audio?.size ?? 0), 0),
  };

  // Two different counters, because they answer two different questions:
  //   • `mediaWritten` — how far through the HEAVY entries we are, for the progress bar. It
  //     is measured against `manifest.totalBytes`, so both sides of the fraction count the
  //     same thing.
  //   • `archiveBytes` — how big the FILE is, which is what `ExportResult.bytes` means.
  // Reporting `manifest.totalBytes` as the file size was wrong in a way that got worse the
  // less video a course had: a quiz-only course packages real JSON but has no media at all,
  // so it reported "0 bytes" for a file that plainly is not empty.
  let mediaWritten = 0;
  let archiveBytes = 0;
  const outcome = await saveStreamedFile({
    suggestedName: packageFileName(course.title),
    mime: 'application/zip',
    description: 'Drift training course',
    extensions: ['.quiz'],
    produce: async (sink) => {
      // fflate's Zip pushes chunks through a callback; the promise chain below is what lets
      // the producer await the disk between entries, which is what applies backpressure.
      //
      // THE CHUNK IS COPIED SYNCHRONOUSLY, and that is not defensive tidiness — fflate
      // REUSES its output buffer between callbacks. Deferring the write while holding a
      // reference to that buffer means the bytes have already been overwritten by the time
      // the write runs, and the archive comes out corrupt: valid-looking, wrong contents.
      // The copy has to happen before the `then`.
      let flushing: Promise<void> = Promise.resolve();
      let failed: Error | null = null;
      const zip = new Zip((err, chunk, _final) => {
        if (err) {
          failed = err;
          return;
        }
        const owned = chunk.slice();
        archiveBytes += owned.byteLength;
        flushing = flushing.then(() => sink.write(owned));
      });

      const addText = (path: string, text: string) => {
        const entry = new ZipDeflate(path, { level: 6 });
        zip.add(entry);
        entry.push(new TextEncoder().encode(text), true);
      };

      // 1 · the manifest, first, so a reader can bail early.
      addText(MANIFEST_PATH, JSON.stringify(manifest, null, 2));
      addText(README_PATH, readmeText(manifest));
      addText(COURSE_PATH, JSON.stringify(course, null, 2));
      for (const deck of decks) addText(deck.entry.payloadPath, JSON.stringify(deck.payload));
      await flushing;

      // 2 · the heavy entries, stored rather than deflated, streamed a slice at a time so
      // a 2 GB file is never fully resident.
      for (const { entry, blob } of media) {
        report({ phase: 'writing', detail: entry.name, fraction: manifest.totalBytes ? mediaWritten / manifest.totalBytes : null });
        const zipEntry = new ZipPassThrough(entry.path);
        zip.add(zipEntry);
        await pushBlob(blob, zipEntry, async () => {
          await flushing;
        });
        mediaWritten += blob.size;
        if (failed) throw failed;
      }
      for (const deck of decks) {
        if (!deck.audio || !deck.entry.audioPath) continue;
        report({ phase: 'writing', detail: `${deck.entry.title} · narration`, fraction: manifest.totalBytes ? mediaWritten / manifest.totalBytes : null });
        const zipEntry = new ZipPassThrough(deck.entry.audioPath);
        zip.add(zipEntry);
        await pushBlob(deck.audio, zipEntry, async () => {
          await flushing;
        });
        mediaWritten += deck.audio.size;
      }

      zip.end();
      await flushing;
      if (failed) throw failed;
      report({ phase: 'done', detail: 'Written', fraction: 1 });
    },
  });

  return {
    cancelled: Boolean(outcome.cancelled),
    bytes: archiveBytes,
    problems: plan.problems.map((p) => (p.unitTitle ? `${p.unitTitle} ${p.message}` : p.message)),
  };
}

/**
 * Feed a Blob into a zip entry without ever holding all of it.
 *
 * `blob.stream()` is the primary path and the reason this is cheap: the browser hands over
 * chunks as it reads them, so a 2 GB video passes through in whatever slices the platform
 * chooses and never exists as one buffer. Awaiting `drain()` between chunks is what applies
 * backpressure — without it the producer races ahead of the disk and the queue becomes the
 * memory problem this avoids.
 *
 * The fallback reads the Blob whole. It exists for environments without `Blob.stream` (a
 * jsdom shim, an older engine); those are test-sized, and a fallback that works on small
 * inputs beats a crash. It is NOT a slice loop: `blob.slice().arrayBuffer()` is missing in
 * exactly the same environments that lack `stream()`, so a slice loop would be a second
 * path with the same gap.
 */
async function pushBlob(blob: Blob, entry: ZipPassThrough, drain: () => Promise<void>): Promise<void> {
  // Held back by one chunk so the LAST push can carry the `final` flag — fflate closes the
  // entry on that flag, and a stream offers no lookahead.
  let pending: Uint8Array | null = null;
  for await (const chunk of blobChunks(blob)) {
    if (pending) {
      entry.push(pending, false);
      await drain();
    }
    pending = chunk;
  }
  // Also the zero-length case: an empty entry still needs its terminating push, or it is
  // never closed and the archive is truncated.
  entry.push(pending ?? new Uint8Array(0), true);
  await drain();
}

function producerName(): string {
  const version = typeof chrome !== 'undefined' && chrome.runtime?.getManifest ? chrome.runtime.getManifest().version : 'dev';
  return `drift-extension/${version}`;
}

// ── import ───────────────────────────────────────────────────────────────────

export interface ImportResult {
  ok: boolean;
  error: string | null;
  course: QuizCourse | null;
  /** Things the package promised but did not contain, or could not be installed. */
  problems: string[];
  manifest: PackageManifest | null;
}

/**
 * Read a `.quiz` file and install it as a new course.
 *
 * THE ORDER IS DELIBERATE: extract everything first, THEN install. A half-installed course —
 * media written, deck missing, model never saved — would leave orphaned blobs in the
 * receiver's storage and a library entry pointing at nothing. Extraction is the part that
 * can fail on a corrupt file, so it finishes before anything is committed.
 */
export async function importCoursePackage(file: Blob, onProgress?: OnProgress): Promise<ImportResult> {
  const report = (p: TransferProgress) => onProgress?.(p);
  report({ phase: 'reading', detail: 'Opening the file…', fraction: null });

  let entries: Map<string, Blob>;
  try {
    entries = await readArchive(file, (detail, fraction) => report({ phase: 'reading', detail, fraction }));
  } catch (e) {
    return fail(`That file could not be read as a course package: ${e instanceof Error ? e.message : String(e)}`);
  }

  const manifestBlob = entries.get(MANIFEST_PATH);
  if (!manifestBlob) return fail('That file has no course manifest — it may not be a Drift course package.');

  let manifestJson: unknown;
  try {
    manifestJson = JSON.parse(await blobText(manifestBlob));
  } catch {
    return fail('That course package has a damaged manifest.');
  }
  const check = checkManifest(manifestJson);
  if (!check.ok || !check.manifest) return fail(check.error ?? 'That course package could not be read.');
  const manifest = check.manifest;

  const courseBlob = entries.get(COURSE_PATH);
  if (!courseBlob) return fail('That course package is missing its course definition.');
  let incoming: QuizCourse;
  try {
    incoming = JSON.parse(await blobText(courseBlob)) as QuizCourse;
  } catch {
    return fail('That course package has a damaged course definition.');
  }
  if (!Array.isArray(incoming.units)) return fail('That course package does not contain a course.');

  // ── install ──
  report({ phase: 'installing', detail: 'Adding the videos…', fraction: null });
  const ids = emptyIdMap();
  const problems: string[] = [];
  const now = Date.now();

  for (const [i, m] of manifest.media.entries()) {
    const blob = entries.get(m.path);
    if (!blob) {
      problems.push(`The video "${m.name}" was listed but not found in the file.`);
      continue;
    }
    const localId = newId('m');
    await putMedia({
      id: localId,
      blob,
      name: m.name,
      mime: m.mime || blob.type || 'video/mp4',
      bytes: blob.size,
      duration: m.duration,
      width: m.width,
      height: m.height,
      hasAudio: m.hasAudio,
    } satisfies Omit<StoredMedia, 'createdAt'>);
    ids.media.set(m.id, localId);
    report({ phase: 'installing', detail: m.name, fraction: manifest.media.length ? (i + 1) / manifest.media.length : null });
  }

  for (const d of manifest.decks) {
    const payloadBlob = entries.get(d.payloadPath);
    if (!payloadBlob) {
      problems.push(`The presentation "${d.title}" was listed but not found in the file.`);
      continue;
    }
    let payload: DeckPayload;
    try {
      payload = JSON.parse(await blobText(payloadBlob)) as DeckPayload;
    } catch {
      problems.push(`The presentation "${d.title}" could not be read.`);
      continue;
    }
    const audioBlob = d.audioPath ? (entries.get(d.audioPath) ?? null) : null;
    const localDeckId = newId('deck');
    try {
      await importDeck({ id: localDeckId, payload, audio: audioBlob, thumbnail: d.thumbnail });
      ids.decks.set(d.id, localDeckId);
    } catch (e) {
      problems.push(`The presentation "${d.title}" could not be added to your library: ${e instanceof Error ? e.message : String(e)}`);
    }
    report({ phase: 'installing', detail: d.title, fraction: null });
  }

  const remapped = remapImportedCourse(incoming, ids, now);
  problems.push(...remapped.dropped);

  const saved = remapped.course;
  await saveCourse(saved, readiness(saved).readyUnits);
  report({ phase: 'done', detail: saved.title, fraction: 1 });

  return { ok: true, error: null, course: saved, problems, manifest };
}

function fail(error: string): ImportResult {
  return { ok: false, error, course: null, problems: [], manifest: null };
}

/**
 * Read every entry of a zip, streaming.
 *
 * The archive's own `ReadableStream` is pushed through fflate's `Unzip`, and each entry's
 * chunks are collected into an array of `Uint8Array` that becomes a Blob only at the end —
 * so a 500 MB video is one Blob built from slices, never a 500 MB string or a doubled
 * buffer. `UnzipInflate` has to be registered explicitly or deflated entries (all our JSON)
 * come out empty.
 */
async function readArchive(file: Blob, onProgress: (detail: string, fraction: number | null) => void): Promise<Map<string, Blob>> {
  const out = new Map<string, Blob>();
  const parts = new Map<string, Uint8Array[]>();
  const done = new Set<string>();
  let failure: Error | null = null;

  const unzip = new Unzip((entry) => {
    // A directory entry has no data and must not be registered, or it shows up as an
    // empty file with the same name as a folder.
    if (entry.name.endsWith('/')) return;
    parts.set(entry.name, []);
    entry.ondata = (err, chunk, final) => {
      if (err) {
        failure = err;
        return;
      }
      if (chunk?.length) parts.get(entry.name)!.push(chunk);
      if (final) {
        const collected = parts.get(entry.name)!;
        out.set(entry.name, new Blob(collected as BlobPart[]));
        parts.delete(entry.name);
        done.add(entry.name);
      }
    };
    entry.start();
  });
  unzip.register(UnzipInflate);

  let read = 0;
  for await (const chunk of blobChunks(file)) {
    read += chunk.byteLength;
    unzip.push(chunk, false);
    onProgress('Reading…', file.size ? read / file.size : null);
    if (failure) throw failure;
  }
  unzip.push(new Uint8Array(0), true);
  if (failure) throw failure;
  return out;
}
