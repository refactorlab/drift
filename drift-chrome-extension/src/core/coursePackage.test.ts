import { describe, expect, it } from 'vitest';
import {
  MANIFEST_PATH,
  PACKAGE_EXTENSION,
  PACKAGE_FORMAT,
  PACKAGE_VERSION,
  checkManifest,
  deckAudioPath,
  deckPayloadPath,
  emptyIdMap,
  extensionForMime,
  mediaPath,
  packageFileName,
  planPackage,
  readmeText,
  remapImportedCourse,
  safeSegment,
  type PackageManifest,
} from './coursePackage';
import { computeContentVersion, newCourse, newUnit, type CourseUnit, type QuizCourse, type VideoRef } from './quizCourse';

const stored = (mediaId: string, name = `${mediaId}.mp4`): VideoRef => ({
  kind: 'stored',
  mediaId,
  name,
  mime: 'video/mp4',
  bytes: 1000,
  duration: 60,
  width: 1280,
  height: 720,
  hasAudio: true,
});

function unit(id: string, video: VideoRef | null, questions = 2): CourseUnit {
  const u = newUnit(`Section ${id}`, video);
  u.id = id;
  u.quiz.id = `qz-${id}`;
  u.quiz.questions = Array.from({ length: questions }, (_, i) => ({
    id: `${id}q${i}`,
    kind: 'single' as const,
    prompt: `Q ${i}`,
    options: ['a', 'b', 'c'],
    correct: 1,
  }));
  return u;
}

function courseWith(units: CourseUnit[]): QuizCourse {
  const c = newCourse('Onboarding', 1000);
  return { ...c, units, contentVersion: computeContentVersion({ ...c, units }) };
}

describe('planning what travels', () => {
  it('collects every stored video, de-duplicated', () => {
    // A chaptered recording is one file behind several units, and must be written once.
    const plan = planPackage(courseWith([unit('u1', stored('m1')), unit('u2', stored('m1')), unit('u3', stored('m2'))]));
    expect(plan.mediaIds.sort()).toEqual(['m1', 'm2']);
    expect(plan.problems).toEqual([]);
  });

  it('collects the presentation behind a deck-backed section', () => {
    const plan = planPackage(courseWith([unit('u1', { kind: 'deck', deckId: 'd1', title: 'Deck', duration: 90, slideCount: 5 })]));
    expect(plan.deckIds).toEqual(['d1']);
  });

  it('takes a deck’s rendered MP4 too, so the far side need not re-render', () => {
    const plan = planPackage(courseWith([unit('u1', { kind: 'deck', deckId: 'd1', title: 'D', duration: 9, slideCount: 2, renderedMediaId: 'm9' })]));
    expect(plan.deckIds).toEqual(['d1']);
    expect(plan.mediaIds).toEqual(['m9']);
  });

  it('reports a URL video rather than copying it', () => {
    // Not ours to copy, possibly gigabytes behind a CDN, and copying it would turn a
    // maintained link into a stale snapshot.
    const plan = planPackage(courseWith([unit('u1', { kind: 'url', src: 'https://cdn/x.mp4' })]));
    expect(plan.mediaIds).toEqual([]);
    expect(plan.problems[0].message).toContain('https://cdn/x.mp4');
  });

  it('reports a unit with no video, and one that cannot be packaged', () => {
    const plan = planPackage(courseWith([unit('u1', null), unit('u2', { kind: 'embed', provider: 'youtube', id: 'abc' })]));
    expect(plan.problems).toHaveLength(2);
    expect(plan.problems[0].unitTitle).toBe('Section u1');
  });
});

describe('paths', () => {
  it('names media by id and MIME so the archive is browsable', () => {
    expect(mediaPath('m1', 'video/mp4')).toBe('media/m1.mp4');
    expect(mediaPath('m2', 'video/webm')).toBe('media/m2.webm');
    expect(extensionForMime('video/quicktime')).toBe('.mov');
    expect(extensionForMime('anything/else')).toBe('.mp4');
  });

  it('puts each deck in its own folder', () => {
    expect(deckPayloadPath('d1')).toBe('decks/d1/deck.json');
    expect(deckAudioPath('d1')).toBe('decks/d1/audio.mp3');
  });

  it('flattens anything that could escape the archive', () => {
    // A `..` entry name is the classic zip-traversal trick. We never write to a filesystem
    // path, but the same string becomes an IndexedDB key, so it is sanitised regardless.
    expect(safeSegment('../../etc/passwd')).not.toContain('..');
    expect(safeSegment('a/b')).toBe('a_b');
    expect(mediaPath('../x', 'video/mp4').startsWith('media/')).toBe(true);
    expect(mediaPath('../x', 'video/mp4')).not.toContain('..');
  });

  it('names the file after the course, safely', () => {
    expect(packageFileName('Flamingo Plus: Onboarding')).toBe(`Flamingo-Plus-Onboarding${PACKAGE_EXTENSION}`);
    expect(packageFileName('')).toBe(`training-course${PACKAGE_EXTENSION}`);
    expect(packageFileName('../../evil')).not.toContain('/');
  });
});

describe('checking a manifest on the way in', () => {
  const good: PackageManifest = {
    format: PACKAGE_FORMAT,
    version: PACKAGE_VERSION,
    createdAt: '2026-07-31T00:00:00.000Z',
    producer: 'drift-extension/0.1.15',
    course: { id: 'c1', title: 'Onboarding', contentVersion: 'abc', unitCount: 2, questionCount: 4, durationSeconds: 120 },
    media: [],
    decks: [],
    totalBytes: 0,
  };

  it('accepts our own', () => {
    expect(checkManifest(good)).toMatchObject({ ok: true, error: null });
  });

  it('accepts an OLDER version, since the layout only gains entries', () => {
    expect(checkManifest({ ...good, version: PACKAGE_VERSION - 1 }).ok).toBe(true);
  });

  it('REFUSES a newer version, and names both numbers', () => {
    // A half-import of a format we do not understand produces a course that looks fine and
    // misbehaves later — worse than a clear no.
    const check = checkManifest({ ...good, version: PACKAGE_VERSION + 5 });
    expect(check.ok).toBe(false);
    expect(check.error).toContain(String(PACKAGE_VERSION + 5));
    expect(check.error).toContain(String(PACKAGE_VERSION));
    expect(check.error).toMatch(/update the extension/i);
  });

  it('refuses somebody else’s file, quoting what it claims to be', () => {
    const check = checkManifest({ ...good, format: 'scorm.package' });
    expect(check.ok).toBe(false);
    expect(check.error).toContain('scorm.package');
  });

  it('refuses nonsense without throwing', () => {
    for (const junk of [null, undefined, 42, 'text', [], {}]) {
      const check = checkManifest(junk);
      expect(check.ok).toBe(false);
      expect(check.error).toBeTruthy();
    }
  });

  it('refuses a manifest missing its lists', () => {
    expect(checkManifest({ ...good, media: undefined }).ok).toBe(false);
    expect(checkManifest({ ...good, course: undefined }).ok).toBe(false);
  });
});

describe('remapping on import', () => {
  const course = courseWith([unit('u1', stored('pkg-m1')), unit('u2', stored('pkg-m2'))]);

  it('points every video at the locally written file', () => {
    const ids = emptyIdMap();
    ids.media.set('pkg-m1', 'local-1');
    ids.media.set('pkg-m2', 'local-2');
    const { course: out, dropped } = remapImportedCourse(course, ids, 5000);
    expect(out.units.map((u) => (u.video as { mediaId: string }).mediaId)).toEqual(['local-1', 'local-2']);
    expect(dropped).toEqual([]);
  });

  it('mints a NEW course id, so an import can never overwrite one of yours', () => {
    const ids = emptyIdMap();
    ids.media.set('pkg-m1', 'l1');
    ids.media.set('pkg-m2', 'l2');
    const { course: out } = remapImportedCourse(course, ids, 5000);
    expect(out.id).not.toBe(course.id);
    expect(out.createdAt).toBe(5000);
  });

  it('mints new unit, quiz and question ids, so two imports are two courses', () => {
    const ids = emptyIdMap();
    ids.media.set('pkg-m1', 'l1');
    ids.media.set('pkg-m2', 'l2');
    const a = remapImportedCourse(course, ids, 1).course;
    const b = remapImportedCourse(course, ids, 2).course;
    expect(a.units[0].id).not.toBe(b.units[0].id);
    expect(a.units[0].quiz.questions[0].id).not.toBe(b.units[0].quiz.questions[0].id);
    // …and none of them are the sender's.
    expect(a.units[0].quiz.questions[0].id).not.toBe('u1q0');
  });

  it('KEEPS contentVersion, because the assessment did not change by travelling', () => {
    const ids = emptyIdMap();
    ids.media.set('pkg-m1', 'l1');
    ids.media.set('pkg-m2', 'l2');
    const { course: out } = remapImportedCourse(course, ids, 1);
    expect(out.contentVersion).toBe(course.contentVersion);
    // And recomputing it on the far side agrees — which is the real requirement, and why
    // videoIdentity hashes a video's name/bytes/duration rather than its local media id.
    expect(computeContentVersion(out)).toBe(computeContentVersion(course));
  });

  it('nulls a video the package promised but did not contain, and says which', () => {
    const ids = emptyIdMap();
    ids.media.set('pkg-m1', 'l1'); // m2 absent
    const { course: out, dropped } = remapImportedCourse(course, ids, 1);
    // Nulled rather than left dangling: the unit shows up in the readiness panel as "no
    // video" instead of failing at play time.
    expect(out.units[1].video).toBeNull();
    expect(dropped[0]).toContain('pkg-m2.mp4');
  });

  it('remaps a deck reference and its rendered MP4', () => {
    const deckCourse = courseWith([unit('u1', { kind: 'deck', deckId: 'pkg-d1', title: 'D', duration: 9, slideCount: 2, renderedMediaId: 'pkg-m9' })]);
    const ids = emptyIdMap();
    ids.decks.set('pkg-d1', 'local-d');
    ids.media.set('pkg-m9', 'local-m');
    const { course: out } = remapImportedCourse(deckCourse, ids, 1);
    expect(out.units[0].video).toMatchObject({ kind: 'deck', deckId: 'local-d', renderedMediaId: 'local-m' });
  });

  it('falls back to a deck’s rendered video when the deck itself is missing', () => {
    // Still playable, so the section survives rather than arriving empty.
    const deckCourse = courseWith([unit('u1', { kind: 'deck', deckId: 'pkg-d1', title: 'D', duration: 9, slideCount: 2, renderedMediaId: 'pkg-m9' })]);
    const ids = emptyIdMap();
    ids.media.set('pkg-m9', 'local-m');
    const { course: out, dropped } = remapImportedCourse(deckCourse, ids, 1);
    expect(out.units[0].video).toMatchObject({ kind: 'stored', mediaId: 'local-m' });
    expect(dropped[0]).toContain('D');
  });

  it('leaves a URL video exactly as it was', () => {
    const urlCourse = courseWith([unit('u1', { kind: 'url', src: 'https://cdn/a.mp4' })]);
    const { course: out } = remapImportedCourse(urlCourse, emptyIdMap(), 1);
    expect(out.units[0].video).toMatchObject({ kind: 'url', src: 'https://cdn/a.mp4' });
  });

  it('carries the questions through unchanged apart from their ids', () => {
    const ids = emptyIdMap();
    ids.media.set('pkg-m1', 'l1');
    ids.media.set('pkg-m2', 'l2');
    const { course: out } = remapImportedCourse(course, ids, 1);
    expect(out.units[0].quiz.questions.map((q) => q.prompt)).toEqual(course.units[0].quiz.questions.map((q) => q.prompt));
    expect(out.units[0].quiz.questions[0]).toMatchObject({ options: ['a', 'b', 'c'], correct: 1 });
  });
});

describe('the README aimed at a human', () => {
  const manifest: PackageManifest = {
    format: PACKAGE_FORMAT,
    version: PACKAGE_VERSION,
    createdAt: '2026-07-31T00:00:00.000Z',
    producer: 'drift-extension/1.0',
    course: { id: 'c', title: 'Onboarding', contentVersion: 'v', unitCount: 6, questionCount: 47, durationSeconds: 2040 },
    media: [{ id: 'm', path: 'media/m.mp4', name: 'a.mp4', mime: 'video/mp4', bytes: 10, duration: 1, width: 2, height: 1, hasAudio: true }],
    decks: [],
    totalBytes: 5 * 1024 * 1024,
  };

  it('says what the file is and how to open it', () => {
    const text = readmeText(manifest);
    expect(text).toContain('Onboarding');
    expect(text).toContain('Sections:   6');
    expect(text).toContain('Questions:  47');
    expect(text).toMatch(/Playground .* Training Course/);
  });

  it('tells somebody WITHOUT the extension how to get their content out', () => {
    // A training record a regulator may want in five years must not be trapped in a format
    // only we can open.
    const text = readmeText(manifest);
    expect(text).toContain('ZIP');
    expect(text).toContain('course.json');
  });

  it('promises the import is non-destructive, because that is the first worry', () => {
    expect(readmeText(manifest)).toMatch(/nothing you already have is changed/i);
  });
});

describe('the manifest path is first', () => {
  it('is a fixed, known name so a reader can validate before streaming gigabytes', () => {
    expect(MANIFEST_PATH).toBe('manifest.json');
  });
});
