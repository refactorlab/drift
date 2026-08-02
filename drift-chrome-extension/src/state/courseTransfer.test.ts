// @vitest-environment jsdom
//
// The round trip: write a `.quiz`, read it back, and check the course that comes out is the
// course that went in.
//
// This is the test that matters for a shared file, because every other test here checks one
// side of the boundary. A format is only correct if a real archive written by the real
// exporter is understood by the real importer — so this drives BOTH through fflate for real,
// with real Blobs, and only the two stores are faked.
//
// The stores are faked rather than driven through IndexedDB because jsdom's IDB is a shim:
// testing it would test the shim. What matters here is that the right bytes are written and
// the right ids come back.

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { computeContentVersion, newCourse, newUnit, type CourseUnit, type QuizCourse, type VideoRef } from '../core/quizCourse';
import { PACKAGE_FORMAT, PACKAGE_VERSION, checkManifest } from '../core/coursePackage';
// The tests read Blobs the same way the code does — jsdom's Blob has no `arrayBuffer()`, and
// reaching for it here would test a browser this suite is not running in.
import { blobBytes } from '../core/blobIo';

// ── fake stores ─────────────────────────────────────────────────────────────

interface FakeMedia {
  id: string;
  blob: Blob;
  name: string;
  mime: string;
  bytes: number;
  duration: number;
  width: number;
  height: number;
  hasAudio: boolean;
}

const media = new Map<string, FakeMedia>();
const savedCourses: QuizCourse[] = [];
const importedDecks: Array<{ id: string; payload: unknown; audio: Blob | null; thumbnail?: string }> = [];
const deckStore = new Map<string, { payload: unknown; audio: Blob }>();

vi.mock('./courseStore', () => ({
  getMedia: async (id: string) => media.get(id) ?? null,
  putMedia: async (m: FakeMedia) => {
    media.set(m.id, m);
    return m.id;
  },
  saveCourse: async (c: QuizCourse) => {
    savedCourses.push(c);
    return [];
  },
}));

vi.mock('./presentationStore', () => ({
  getIndex: async () => [{ id: 'deck-1', title: 'Onboarding deck', thumbnail: 'data:image/png;base64,AA' }],
  openDeck: async (id: string) => {
    const d = deckStore.get(id);
    return d ? { payload: d.payload, audio: d.audio, pcm: null, draft: null } : null;
  },
  importDeck: async (input: { id: string; payload: unknown; audio: Blob | null; thumbnail?: string }) => {
    importedDecks.push(input);
    return [];
  },
}));

vi.mock('./presentationSerialize', () => ({
  hydrateDeck: (opened: { payload: { slides: unknown[]; durationSeconds: number }; audio: Blob }) => ({
    slides: opened.payload.slides,
    build: { audio: opened.audio, durationSeconds: opened.payload.durationSeconds },
  }),
}));

/** The written archive, captured instead of hitting the disk. */
let written: Uint8Array[] = [];
let cancelNextSave = false;
vi.mock('../core/saveFile', () => ({
  saveStreamedFile: async (opts: { produce: (sink: { write(c: Uint8Array): Promise<void> }) => Promise<void> }) => {
    if (cancelNextSave) return { method: 'file-system-access', cancelled: true };
    written = [];
    await opts.produce({
      write: async (chunk) => {
        written.push(chunk.slice());
      },
    });
    return { method: 'file-system-access' };
  },
  saveTextFile: async () => ({ method: 'downloads' }),
}));

const { exportCoursePackage, importCoursePackage } = await import('./courseTransfer');

// ── fixtures ────────────────────────────────────────────────────────────────

function videoBytes(size: number, seed = 7): Blob {
  const bytes = new Uint8Array(size);
  for (let i = 0; i < size; i++) bytes[i] = (i * seed) % 256;
  return new Blob([bytes], { type: 'video/mp4' });
}

const storedRef = (mediaId: string, name: string): VideoRef => ({
  kind: 'stored',
  mediaId,
  name,
  mime: 'video/mp4',
  bytes: media.get(mediaId)?.blob.size ?? 0,
  duration: 60,
  width: 1280,
  height: 720,
  hasAudio: true,
});

function unit(id: string, video: VideoRef | null, questions = 2): CourseUnit {
  const u = newUnit(`Section ${id}`, video);
  u.id = id;
  u.quiz.questions = Array.from({ length: questions }, (_, i) => ({
    id: `${id}q${i}`,
    kind: 'single' as const,
    prompt: `${id} question ${i + 1}?`,
    options: ['wrong', 'right', 'also wrong'],
    correct: 1,
    explanation: `Because ${i}.`,
  }));
  u.captions = { lang: 'en', label: 'Captions', cues: [{ index: 0, start: 0, end: 2, text: 'hello', raw: 'hello' }], reviewed: true };
  return u;
}

function courseWith(units: CourseUnit[], patch: Partial<QuizCourse> = {}): QuizCourse {
  const base = { ...newCourse('Flamingo Onboarding', 1000), units, ...patch };
  return { ...base, contentVersion: computeContentVersion(base) };
}

beforeEach(() => {
  media.clear();
  savedCourses.length = 0;
  importedDecks.length = 0;
  deckStore.clear();
  written = [];
  cancelNextSave = false;
});

function archiveBlob(): Blob {
  return new Blob(written as BlobPart[], { type: 'application/zip' });
}

// ── the round trip ──────────────────────────────────────────────────────────

describe('a course survives the round trip', () => {
  it('writes a readable archive and rebuilds the course from it', async () => {
    media.set('m1', { id: 'm1', blob: videoBytes(50_000), name: 'section-1.mp4', mime: 'video/mp4', bytes: 50_000, duration: 60, width: 1280, height: 720, hasAudio: true });
    const course = courseWith([unit('u1', storedRef('m1', 'section-1.mp4'), 3)]);

    const out = await exportCoursePackage(course);
    expect(out.cancelled).toBe(false);
    expect(written.length).toBeGreaterThan(0);

    // A different machine: nothing in the media store.
    media.clear();
    const back = await importCoursePackage(archiveBlob());
    expect(back.error).toBeNull();
    expect(back.ok).toBe(true);
    expect(back.problems).toEqual([]);

    const rebuilt = back.course!;
    expect(rebuilt.title).toBe(course.title);
    expect(rebuilt.units).toHaveLength(1);
    expect(rebuilt.units[0].quiz.questions.map((q) => q.prompt)).toEqual(course.units[0].quiz.questions.map((q) => q.prompt));
    expect(rebuilt.units[0].quiz.questions[0]).toMatchObject({ correct: 1, explanation: 'Because 0.' });
    expect(rebuilt.units[0].captions?.cues[0].text).toBe('hello');
  });

  it('reports the size of the FILE, not of the videos inside it', async () => {
    // `bytes` used to be `manifest.totalBytes`, which counts packaged media only. The error
    // grew as the media shrank, and a quiz-only course — real questions, no video to package
    // — reported 0 bytes for an archive that is plainly not empty.
    const quizOnly = courseWith([unit('u1', null, 4)]);
    const out = await exportCoursePackage(quizOnly);
    const actual = written.reduce((n, c) => n + c.byteLength, 0);
    expect(actual).toBeGreaterThan(0);
    expect(out.bytes).toBe(actual);

    // And with media it is the whole archive, so it is never SMALLER than the video it holds.
    media.set('m1', { id: 'm1', blob: videoBytes(50_000), name: 'a.mp4', mime: 'video/mp4', bytes: 50_000, duration: 60, width: 1280, height: 720, hasAudio: true });
    const withVideo = await exportCoursePackage(courseWith([unit('u1', storedRef('m1', 'a.mp4'))]));
    expect(withVideo.bytes).toBe(written.reduce((n, c) => n + c.byteLength, 0));
    expect(withVideo.bytes).toBeGreaterThan(50_000);
  });

  it('brings the video BYTES, identically', async () => {
    const original = videoBytes(80_000, 13);
    media.set('m1', { id: 'm1', blob: original, name: 'a.mp4', mime: 'video/mp4', bytes: original.size, duration: 60, width: 1280, height: 720, hasAudio: true });
    const course = courseWith([unit('u1', storedRef('m1', 'a.mp4'))]);

    await exportCoursePackage(course);
    media.clear();
    const back = await importCoursePackage(archiveBlob());

    const localId = (back.course!.units[0].video as { mediaId: string }).mediaId;
    const arrived = media.get(localId)!;
    expect(arrived.blob.size).toBe(original.size);
    // Byte-for-byte: a video that is subtly corrupted plays for ten seconds and then stops.
    expect(await blobBytes(arrived.blob)).toEqual(await blobBytes(original));
    expect(arrived.name).toBe('a.mp4');
  });

  it('keeps contentVersion, so the same assessment is recognisable after travelling', async () => {
    media.set('m1', { id: 'm1', blob: videoBytes(1000), name: 'a.mp4', mime: 'video/mp4', bytes: 1000, duration: 60, width: 1280, height: 720, hasAudio: true });
    const course = courseWith([unit('u1', storedRef('m1', 'a.mp4'))]);
    await exportCoursePackage(course);
    media.clear();
    const back = await importCoursePackage(archiveBlob());
    expect(back.course!.contentVersion).toBe(course.contentVersion);
    // And it recomputes to the same value on the far side, which is the real requirement.
    expect(computeContentVersion(back.course!)).toBe(course.contentVersion);
  });

  it('carries the theme, images and display settings', async () => {
    media.set('m1', { id: 'm1', blob: videoBytes(500), name: 'a.mp4', mime: 'video/mp4', bytes: 500, duration: 60, width: 1280, height: 720, hasAudio: true });
    const logo = 'data:image/png;base64,AAAAAAAA';
    const course = courseWith([unit('u1', storedRef('m1', 'a.mp4'))], {
      theme: { ...newCourse('x', 0).theme, brand: '#123456', logo: { image: logo, text: 'Acme', scale: 1.2 }, backgroundImage: logo, backgroundScrim: 0.3 },
      display: { ...newCourse('x', 0).display, rail: 'numbers', videoLabel: 'module' },
    });
    await exportCoursePackage(course);
    const back = await importCoursePackage(archiveBlob());
    expect(back.course!.theme.brand).toBe('#123456');
    expect(back.course!.theme.logo.image).toBe(logo);
    expect(back.course!.theme.backgroundImage).toBe(logo);
    expect(back.course!.display.rail).toBe('numbers');
    expect(back.course!.display.videoLabel).toBe('module');
  });

  it('writes one copy of a file shared by several sections', async () => {
    media.set('m1', { id: 'm1', blob: videoBytes(40_000), name: 'long.mp4', mime: 'video/mp4', bytes: 40_000, duration: 600, width: 1280, height: 720, hasAudio: true });
    const a = unit('u1', storedRef('m1', 'long.mp4'));
    a.clip = { start: 0, end: 300 };
    const b = unit('u2', storedRef('m1', 'long.mp4'));
    b.clip = { start: 300, end: 600 };
    const course = courseWith([a, b]);

    await exportCoursePackage(course);
    media.clear();
    const back = await importCoursePackage(archiveBlob());

    const ids = back.course!.units.map((u) => (u.video as { mediaId: string }).mediaId);
    // One file, two units pointing at it — and the clips preserved.
    expect(new Set(ids).size).toBe(1);
    expect(media.size).toBe(1);
    expect(back.course!.units.map((u) => u.clip)).toEqual([{ start: 0, end: 300 }, { start: 300, end: 600 }]);
  });
});

describe('a presentation travels with the course', () => {
  it('packages the deck and its narration, and installs both', async () => {
    deckStore.set('deck-1', {
      payload: { id: 'deck-1', version: 1, slides: [{ title: 'One' }, { title: 'Two' }], durationSeconds: 90, source: { text: 'hello world', fileName: 'deck.md' } },
      audio: new Blob([new Uint8Array(3000)], { type: 'audio/mpeg' }),
    });
    const course = courseWith([unit('u1', { kind: 'deck', deckId: 'deck-1', title: 'Onboarding deck', duration: 90, slideCount: 2 })]);

    await exportCoursePackage(course);
    deckStore.clear();
    const back = await importCoursePackage(archiveBlob());

    expect(back.ok).toBe(true);
    expect(importedDecks).toHaveLength(1);
    // The narration arrived, and the receiver's library card gets its preview image.
    expect(importedDecks[0].audio?.size).toBe(3000);
    expect(importedDecks[0].thumbnail).toBe('data:image/png;base64,AA');
    // …and the unit points at the LOCAL deck id, not the sender's.
    const video = back.course!.units[0].video as { kind: string; deckId: string };
    expect(video.kind).toBe('deck');
    expect(video.deckId).toBe(importedDecks[0].id);
    expect(video.deckId).not.toBe('deck-1');
  });

  it('reports a presentation that is no longer in the library rather than failing', async () => {
    const course = courseWith([unit('u1', { kind: 'deck', deckId: 'gone', title: 'Missing deck', duration: 9, slideCount: 1 })]);
    const out = await exportCoursePackage(course);
    expect(out.problems.join(' ')).toMatch(/no longer in your library/i);
  });
});

describe('import is additive and never destructive', () => {
  it('gives two independent courses when the same file is imported twice', async () => {
    media.set('m1', { id: 'm1', blob: videoBytes(2000), name: 'a.mp4', mime: 'video/mp4', bytes: 2000, duration: 60, width: 1280, height: 720, hasAudio: true });
    const course = courseWith([unit('u1', storedRef('m1', 'a.mp4'))]);
    await exportCoursePackage(course);
    const archive = archiveBlob();

    const first = await importCoursePackage(archive);
    const second = await importCoursePackage(archive);

    expect(first.course!.id).not.toBe(second.course!.id);
    // Two separate media copies too, so deleting one course cannot break the other.
    expect((first.course!.units[0].video as { mediaId: string }).mediaId).not.toBe((second.course!.units[0].video as { mediaId: string }).mediaId);
    expect(savedCourses).toHaveLength(2);
  });

  it('never reuses the sender’s course id', async () => {
    media.set('m1', { id: 'm1', blob: videoBytes(100), name: 'a.mp4', mime: 'video/mp4', bytes: 100, duration: 1, width: 2, height: 1, hasAudio: true });
    const course = courseWith([unit('u1', storedRef('m1', 'a.mp4'))]);
    await exportCoursePackage(course);
    const back = await importCoursePackage(archiveBlob());
    expect(back.course!.id).not.toBe(course.id);
  });
});

describe('a bad file is refused, not half-imported', () => {
  it('rejects something that is not a zip', async () => {
    const back = await importCoursePackage(new Blob(['this is just text']));
    expect(back.ok).toBe(false);
    expect(back.error).toBeTruthy();
    expect(savedCourses).toHaveLength(0);
  });

  it('rejects a zip with no manifest', async () => {
    const { zipSync, strToU8 } = await import('fflate');
    const zip = zipSync({ 'course.json': strToU8('{}') });
    const back = await importCoursePackage(new Blob([zip as unknown as BlobPart]));
    expect(back.ok).toBe(false);
    expect(back.error).toMatch(/manifest/i);
    expect(savedCourses).toHaveLength(0);
  });

  it('refuses a NEWER format version, by name, without installing anything', async () => {
    const { zipSync, strToU8 } = await import('fflate');
    const manifest = { format: PACKAGE_FORMAT, version: PACKAGE_VERSION + 3, createdAt: '', producer: '', course: { id: 'c', title: 't', contentVersion: 'v', unitCount: 0, questionCount: 0, durationSeconds: 0 }, media: [], decks: [], totalBytes: 0 };
    const zip = zipSync({ 'manifest.json': strToU8(JSON.stringify(manifest)), 'course.json': strToU8('{"units":[]}') });
    const back = await importCoursePackage(new Blob([zip as unknown as BlobPart]));
    expect(back.ok).toBe(false);
    expect(back.error).toContain(String(PACKAGE_VERSION + 3));
    // Nothing written: a half-import is worse than a clear refusal.
    expect(media.size).toBe(0);
    expect(savedCourses).toHaveLength(0);
  });

  it('rejects a damaged course definition', async () => {
    const { zipSync, strToU8 } = await import('fflate');
    const manifest = { format: PACKAGE_FORMAT, version: PACKAGE_VERSION, createdAt: '', producer: '', course: { id: 'c', title: 't', contentVersion: 'v', unitCount: 0, questionCount: 0, durationSeconds: 0 }, media: [], decks: [], totalBytes: 0 };
    const zip = zipSync({ 'manifest.json': strToU8(JSON.stringify(manifest)), 'course.json': strToU8('{ not json') });
    const back = await importCoursePackage(new Blob([zip as unknown as BlobPart]));
    expect(back.ok).toBe(false);
    expect(back.error).toMatch(/damaged/i);
  });

  it('reports a video the manifest promised but the archive lacks, and still imports the rest', async () => {
    const { zipSync, strToU8 } = await import('fflate');
    const course = courseWith([unit('u1', storedRef('m-missing', 'gone.mp4'))]);
    const manifest = {
      format: PACKAGE_FORMAT,
      version: PACKAGE_VERSION,
      createdAt: '',
      producer: '',
      course: { id: course.id, title: course.title, contentVersion: course.contentVersion, unitCount: 1, questionCount: 2, durationSeconds: 60 },
      media: [{ id: 'm-missing', path: 'media/m-missing.mp4', name: 'gone.mp4', mime: 'video/mp4', bytes: 10, duration: 60, width: 2, height: 1, hasAudio: true }],
      decks: [],
      totalBytes: 10,
    };
    const zip = zipSync({ 'manifest.json': strToU8(JSON.stringify(manifest)), 'course.json': strToU8(JSON.stringify(course)) });
    const back = await importCoursePackage(new Blob([zip as unknown as BlobPart]));

    expect(back.ok).toBe(true);
    expect(back.problems.join(' ')).toMatch(/gone\.mp4/);
    // The section arrives with no video rather than a dangling reference, so the readiness
    // panel names it instead of the player failing.
    expect(back.course!.units[0].video).toBeNull();
    expect(back.course!.units[0].quiz.questions).toHaveLength(2);
  });
});

describe('the archive is inspectable without us', () => {
  it('contains a manifest, a README and readable JSON', async () => {
    media.set('m1', { id: 'm1', blob: videoBytes(1000), name: 'a.mp4', mime: 'video/mp4', bytes: 1000, duration: 60, width: 1280, height: 720, hasAudio: true });
    const course = courseWith([unit('u1', storedRef('m1', 'a.mp4'))]);
    await exportCoursePackage(course);

    const { unzipSync, strFromU8 } = await import('fflate');
    const files = unzipSync(await blobBytes(archiveBlob()));
    const names = Object.keys(files);

    expect(names).toContain('manifest.json');
    expect(names).toContain('README.txt');
    expect(names).toContain('course.json');
    expect(names.some((n) => n.startsWith('media/'))).toBe(true);

    // A regulator opening this in five years must not need our software.
    expect(checkManifest(JSON.parse(strFromU8(files['manifest.json']))).ok).toBe(true);
    expect(JSON.parse(strFromU8(files['course.json'])).units).toHaveLength(1);
    expect(strFromU8(files['README.txt'])).toContain('ZIP');
  });

  it('stores video uncompressed, since an MP4 does not deflate', async () => {
    // Deflating already-compressed bytes costs seconds of CPU for fractions of a percent.
    const size = 60_000;
    media.set('m1', { id: 'm1', blob: videoBytes(size, 251), name: 'a.mp4', mime: 'video/mp4', bytes: size, duration: 60, width: 1280, height: 720, hasAudio: true });
    await exportCoursePackage(courseWith([unit('u1', storedRef('m1', 'a.mp4'))]));
    const total = written.reduce((n, c) => n + c.byteLength, 0);
    // The archive is at least as large as the video, i.e. it was not squeezed.
    expect(total).toBeGreaterThanOrEqual(size);
  });
});

describe('cancelling', () => {
  it('reports a cancelled save without an error', async () => {
    cancelNextSave = true;
    media.set('m1', { id: 'm1', blob: videoBytes(100), name: 'a.mp4', mime: 'video/mp4', bytes: 100, duration: 1, width: 2, height: 1, hasAudio: true });
    const out = await exportCoursePackage(courseWith([unit('u1', storedRef('m1', 'a.mp4'))]));
    expect(out.cancelled).toBe(true);
  });
});

describe('progress', () => {
  it('reports phases in order on the way out and back in', async () => {
    media.set('m1', { id: 'm1', blob: videoBytes(20_000), name: 'a.mp4', mime: 'video/mp4', bytes: 20_000, duration: 60, width: 1280, height: 720, hasAudio: true });
    const course = courseWith([unit('u1', storedRef('m1', 'a.mp4'))]);

    const outPhases: string[] = [];
    await exportCoursePackage(course, (p) => outPhases.push(p.phase));
    expect(outPhases[0]).toBe('planning');
    expect(outPhases).toContain('writing');
    expect(outPhases.at(-1)).toBe('done');

    const inPhases: string[] = [];
    media.clear();
    await importCoursePackage(archiveBlob(), (p) => inPhases.push(p.phase));
    expect(inPhases[0]).toBe('reading');
    expect(inPhases).toContain('installing');
    expect(inPhases.at(-1)).toBe('done');
  });
});
