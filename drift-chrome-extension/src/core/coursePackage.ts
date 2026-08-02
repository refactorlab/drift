// The `.quiz` file: one course, everything it needs, portable to another machine.
//
// WHAT PROBLEM THIS SOLVES. A course lives in two IndexedDB databases and a
// chrome.storage index: the model, the video Blobs, and — for a section that plays a
// presentation — a whole deck (slides, theme, narration MP3, icon artwork) belonging to a
// different feature. None of that travels. Handing somebody "the course" meant handing
// them `course.json` and a folder of files and a set of instructions, which is not a hand-off.
//
// So: ONE FILE that contains all of it, and an import that rebuilds the same course on the
// other side.
//
// ── IT IS A ZIP, AND THAT IS ON PURPOSE ─────────────────────────────────────
// `.quiz` is a zip with a known layout. Rename it to `.zip` and everything is inspectable:
// the JSON is readable, the videos are playable, the deck is recoverable. That is a
// feature, not a leak — a training record that regulators may need in five years should
// not be trapped in a format only we can open. It also means we get streaming both ways
// from a dependency already in the tree (fflate), so a 2 GB course never sits in memory.
//
// ── THE LAYOUT ──────────────────────────────────────────────────────────────
//   manifest.json              first entry, so a reader can validate before streaming GBs
//   course.json                the QuizCourse model
//   media/<mediaId>.<ext>      one video per stored reference
//   decks/<deckId>/deck.json   the deck payload for a presentation-backed section
//   decks/<deckId>/audio.mp3   its narration
//   README.txt                 what this file is, for a human who double-clicks it
//
// ── IMPORT NEVER TRUSTS AN ID ───────────────────────────────────────────────
// Every id in the package is REMAPPED on the way in — course, media, deck. The alternative
// (reuse the ids) risks colliding with something the receiver already has, and a collision
// there does not error, it silently plays the wrong video. Remapping also means importing
// the same file twice gives two independent courses rather than one overwritten one.
//
// Pure: no IO, no DOM, no stores. The IO lives in state/courseTransfer.

import { newId, type QuizCourse, type VideoRef } from './quizCourse';

/** Marks the file as ours. Checked on import before anything else is read. */
export const PACKAGE_FORMAT = 'drift.course';
/** Bumped when the LAYOUT changes incompatibly. A reader refuses anything higher, by name,
 *  rather than half-importing a file it does not understand. */
export const PACKAGE_VERSION = 1;
export const PACKAGE_EXTENSION = '.quiz';

export const MANIFEST_PATH = 'manifest.json';
export const COURSE_PATH = 'course.json';
export const MEDIA_DIR = 'media/';
export const DECK_DIR = 'decks/';
export const README_PATH = 'README.txt';

// ── the manifest ─────────────────────────────────────────────────────────────

export interface PackagedMedia {
  /** The id used inside this package — remapped on import. */
  id: string;
  path: string;
  name: string;
  mime: string;
  bytes: number;
  duration: number;
  width: number;
  height: number;
  hasAudio: boolean;
}

export interface PackagedDeck {
  id: string;
  title: string;
  /** The library card's preview image (a small data URI), so the receiver's gallery is not
   *  blank until they open the deck. Cheap enough to sit in the manifest. */
  thumbnail?: string;
  payloadPath: string;
  /** Absent for a silent deck — rare, but a deck with no narration is legal. */
  audioPath?: string;
  audioBytes: number;
  slideCount: number;
  durationSeconds: number;
}

export interface PackageManifest {
  format: typeof PACKAGE_FORMAT;
  version: number;
  /** When the package was written, ISO-8601. Informational; nothing keys off it. */
  createdAt: string;
  /** The producing extension's version, so a bug report can name it. */
  producer: string;
  course: {
    id: string;
    title: string;
    /** Carried so a receiver can tell two exports of the same assessment apart from two
     *  different assessments — see quizCourse.computeContentVersion. */
    contentVersion: string;
    unitCount: number;
    questionCount: number;
    durationSeconds: number;
  };
  media: PackagedMedia[];
  decks: PackagedDeck[];
  /** Total bytes of the payload entries, for a progress bar and a sanity check. */
  totalBytes: number;
}

// ── planning an export ───────────────────────────────────────────────────────

export interface PackagePlan {
  /** Stored-media ids the course actually references, de-duplicated. Several units can
   *  share one file (a chaptered recording), and it must be written once. */
  mediaIds: string[];
  /** Deck ids that must travel because a unit plays them live. */
  deckIds: string[];
  /** References that CANNOT travel, with the reason — surfaced before the export runs so
   *  the author is not surprised on the far side. */
  problems: Array<{ unitId: string; unitTitle: string; message: string }>;
}

/**
 * What has to go into the package, and what cannot.
 *
 * A `url` video is left as a URL: it is not ours to copy, it may be gigabytes behind a CDN,
 * and copying it would silently turn a maintained link into a stale snapshot. It travels as
 * a reference and is reported, because on the far side it needs the network.
 */
export function planPackage(course: QuizCourse): PackagePlan {
  const mediaIds = new Set<string>();
  const deckIds = new Set<string>();
  const problems: PackagePlan['problems'] = [];

  course.units.forEach((unit, i) => {
    const title = unit.title || `Section ${i + 1}`;
    const v = unit.video;
    if (!v) {
      problems.push({ unitId: unit.id, unitTitle: title, message: 'has no video, so it will arrive empty.' });
      return;
    }
    if (v.kind === 'stored') {
      mediaIds.add(v.mediaId);
      return;
    }
    if (v.kind === 'deck') {
      deckIds.add(v.deckId);
      // A rendered MP4 travels too when it exists: it is what makes the course exportable
      // as a standalone file on the other side, without re-rendering.
      if (v.renderedMediaId) mediaIds.add(v.renderedMediaId);
      return;
    }
    if (v.kind === 'url') {
      problems.push({ unitId: unit.id, unitTitle: title, message: `links to ${v.src} — the file is not copied, so the far side needs access to that URL.` });
      return;
    }
    problems.push({ unitId: unit.id, unitTitle: title, message: 'uses an embedded video, which cannot be packaged.' });
  });

  return { mediaIds: [...mediaIds], deckIds: [...deckIds], problems };
}

/** Extension for a video's MIME, so the archive is browsable by a human. */
export function extensionForMime(mime: string): string {
  if (mime.includes('webm')) return '.webm';
  if (mime.includes('ogg')) return '.ogv';
  if (mime.includes('quicktime')) return '.mov';
  if (mime.includes('matroska')) return '.mkv';
  return '.mp4';
}

export function mediaPath(id: string, mime: string): string {
  // The id is used verbatim in the path, so it must not contain a separator. Ids are minted
  // by `newId` (`m_<base36>`), but a hand-edited package could carry anything.
  return `${MEDIA_DIR}${safeSegment(id)}${extensionForMime(mime)}`;
}

export function deckPayloadPath(id: string): string {
  return `${DECK_DIR}${safeSegment(id)}/deck.json`;
}

export function deckAudioPath(id: string): string {
  return `${DECK_DIR}${safeSegment(id)}/audio.mp3`;
}

/** Anything that could escape the archive's own directory, flattened. A `..` in an entry
 *  name is the classic zip-traversal trick; we never write to a filesystem path, but the
 *  same string becomes an IndexedDB key, so it is sanitised at the boundary regardless. */
export function safeSegment(id: string): string {
  return (
    id
      // Separators and anything exotic first.
      .replace(/[^\w.-]+/g, '_')
      // Then any RUN of dots. Replacing only a leading `.` left `../../x` as `__.._x`, which
      // still contains a traversal sequence — dots are only ever wanted as an extension
      // separator, and an id has no extension.
      .replace(/\.{2,}/g, '_')
      .replace(/^[.\-]+/, '_')
  );
}

// ── validating one on the way in ─────────────────────────────────────────────

export interface ManifestCheck {
  ok: boolean;
  manifest: PackageManifest | null;
  /** One line, shown verbatim. Names the version when that is the problem. */
  error: string | null;
}

/**
 * Is this our file, and can this build read it?
 *
 * Refusing a NEWER version by name is the important case: a half-import of a format we do
 * not understand produces a course that looks fine and misbehaves later, which is worse
 * than a clear no. Older versions are readable — the layout only ever gains entries.
 */
export function checkManifest(json: unknown): ManifestCheck {
  const fail = (error: string): ManifestCheck => ({ ok: false, manifest: null, error });
  if (!json || typeof json !== 'object') return fail('That file does not contain a course manifest.');

  const m = json as Partial<PackageManifest>;
  if (m.format !== PACKAGE_FORMAT) {
    return fail(`That is not a Drift course file${typeof m.format === 'string' ? ` (it says "${m.format}")` : ''}.`);
  }
  if (typeof m.version !== 'number' || !Number.isFinite(m.version)) return fail('That course file has no version.');
  if (m.version > PACKAGE_VERSION) {
    return fail(`That file was written by a newer version of the extension (format ${m.version}; this build reads up to ${PACKAGE_VERSION}). Update the extension and try again.`);
  }
  if (!m.course || typeof m.course.id !== 'string') return fail('That course file is missing its course details.');
  if (!Array.isArray(m.media) || !Array.isArray(m.decks)) return fail('That course file is missing its media list.');

  return { ok: true, manifest: m as PackageManifest, error: null };
}

// ── remapping ids on the way in ──────────────────────────────────────────────

export interface IdMap {
  /** package media id → the id it was written under locally. */
  media: Map<string, string>;
  /** package deck id → local deck id. */
  decks: Map<string, string>;
}

export function emptyIdMap(): IdMap {
  return { media: new Map(), decks: new Map() };
}

/**
 * Rewrite a course's references to point at what was actually imported.
 *
 * Three things happen here, and each prevents a specific silent failure:
 *
 *  1. Every media and deck id is replaced via the map. An id that is NOT in the map means
 *     the package promised a file it did not contain — so the reference is nulled rather
 *     than left dangling, and the unit shows up as "no video" in the readiness panel
 *     instead of failing at play time.
 *  2. The course, unit, quiz and question ids are all re-minted, so importing the same file
 *     twice yields two independent courses and can never overwrite one of the receiver's.
 *  3. `contentVersion` is left ALONE. It is a hash of the assessment's substance and is
 *     deliberately machine-independent (see quizCourse.videoIdentity), so the same
 *     assessment keeps the same version after travelling — which is the entire point of
 *     having the field.
 */
export function remapImportedCourse(course: QuizCourse, ids: IdMap, now: number): { course: QuizCourse; dropped: string[] } {
  const dropped: string[] = [];

  const remapVideo = (v: VideoRef | null, unitTitle: string): VideoRef | null => {
    if (!v) return null;
    if (v.kind === 'stored') {
      const local = ids.media.get(v.mediaId);
      if (!local) {
        dropped.push(`${unitTitle}: the video "${v.name}" was not in the file.`);
        return null;
      }
      return { ...v, mediaId: local };
    }
    if (v.kind === 'deck') {
      const localDeck = ids.decks.get(v.deckId);
      const localRender = v.renderedMediaId ? ids.media.get(v.renderedMediaId) : undefined;
      if (!localDeck) {
        dropped.push(`${unitTitle}: the presentation "${v.title}" was not in the file.`);
        // A rendered MP4 without its deck is still playable, so keep it if it arrived.
        return localRender ? { kind: 'stored', mediaId: localRender, name: `${v.title}.mp4`, mime: 'video/mp4', bytes: 0, duration: v.duration, width: 1280, height: 720, hasAudio: true } : null;
      }
      return { ...v, deckId: localDeck, ...(localRender ? { renderedMediaId: localRender } : { renderedMediaId: undefined }) };
    }
    return v;
  };

  const units = course.units.map((unit, i) => {
    const title = unit.title || `Section ${i + 1}`;
    return {
      ...unit,
      id: newId('u'),
      video: remapVideo(unit.video, title),
      quiz: {
        ...unit.quiz,
        id: newId('qz'),
        // Question ids ARE re-minted: they key recorded answers, and a fresh import is a
        // fresh course whose records must not be confused with the original's.
        questions: unit.quiz.questions.map((q) => ({ ...q, id: newId('q') })),
      },
    };
  });

  return {
    course: { ...course, id: newId('course'), units, createdAt: now, updatedAt: now },
    dropped,
  };
}

// ── the human-readable note ──────────────────────────────────────────────────

/** Written into the archive so somebody who double-clicks it is not stuck. It is the one
 *  part of the format aimed at a person rather than a parser. */
export function readmeText(manifest: PackageManifest): string {
  const size = manifest.totalBytes > 1024 * 1024 ? `${(manifest.totalBytes / 1024 / 1024).toFixed(1)} MB` : `${Math.round(manifest.totalBytes / 1024)} KB`;
  return [
    `${manifest.course.title}`,
    '='.repeat(Math.max(3, manifest.course.title.length)),
    '',
    'This is a Drift training course: a video-and-quiz course packaged as one file.',
    '',
    `Sections:   ${manifest.course.unitCount}`,
    `Questions:  ${manifest.course.questionCount}`,
    `Video:      ${manifest.media.length} file(s), ${manifest.decks.length} presentation(s)`,
    `Size:       ${size}`,
    `Written:    ${manifest.createdAt}`,
    '',
    'TO OPEN IT',
    '  Open the Drift extension, go to Playground → Training Course, and choose Import.',
    '  Everything — the videos, the presentations, the questions and the design — comes',
    '  back as a new course. Nothing you already have is changed.',
    '',
    'IF YOU DO NOT HAVE THE EXTENSION',
    '  This file is a ZIP archive. Rename it to .zip and open it: course.json holds the',
    '  questions and settings in plain text, and media/ holds the video files. Nothing',
    '  here needs our software to be read.',
    '',
  ].join('\n');
}

/** A filename for the package: the course title, made safe, plus the extension. */
export function packageFileName(title: string): string {
  const base = title.replace(/[^\w.-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60) || 'training-course';
  return `${base}${PACKAGE_EXTENSION}`;
}
