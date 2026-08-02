import { describe, expect, it } from 'vitest';
import { MAX_COURSES, capIndex, indexEntryFrom, mediaRefCounts, orphanMedia, sortCourses, upsertEntry, type CourseIndexEntry } from './courseStore';
import { newCourse, newUnit, type CourseUnit, type QuizCourse, type VideoRef } from '../core/quizCourse';

function stored(mediaId: string): VideoRef {
  return { kind: 'stored', mediaId, name: `${mediaId}.mp4`, mime: 'video/mp4', bytes: 1000, duration: 60, width: 1280, height: 720, hasAudio: true };
}

function unit(mediaId: string | null, questions = 1): CourseUnit {
  const u = newUnit('Section', mediaId ? stored(mediaId) : null);
  u.quiz.questions = Array.from({ length: questions }, (_, i) => ({ id: `q${i}`, kind: 'single' as const, prompt: 'p', options: ['a', 'b'], correct: 0 }));
  return u;
}

function course(units: CourseUnit[], id = 'c1'): QuizCourse {
  return { ...newCourse('Training', 1000), id, units };
}

function entry(id: string, updatedAt: number): CourseIndexEntry {
  return {
    id,
    title: id,
    createdAt: 0,
    updatedAt,
    unitCount: 1,
    questionCount: 1,
    durationSeconds: 60,
    mediaBytes: 1000,
    colors: { brand: '#000', ink: '#111', surface: '#fff' },
    readyUnits: 1,
    contentVersion: 'v',
  };
}

describe('the index', () => {
  it('is newest first', () => {
    expect(sortCourses([entry('a', 1), entry('b', 3), entry('c', 2)]).map((e) => e.id)).toEqual(['b', 'c', 'a']);
  });

  it('caps at MAX_COURSES and reports what must be purged', () => {
    const entries = Array.from({ length: MAX_COURSES + 3 }, (_, i) => entry(`c${i}`, i));
    const { keep, drop } = capIndex(entries);
    expect(keep).toHaveLength(MAX_COURSES);
    expect(drop).toHaveLength(3);
    // The oldest go.
    expect(drop.map((e) => e.id)).toEqual(['c2', 'c1', 'c0']);
  });

  it('upsert replaces by id and moves the entry to the front', () => {
    const entries = [entry('a', 3), entry('b', 2)];
    const next = upsertEntry(entries, entry('b', 9));
    expect(next.map((e) => e.id)).toEqual(['b', 'a']);
    expect(next).toHaveLength(2);
  });

  it('builds a card with everything cheap and nothing heavy', () => {
    const c = course([unit('m1', 3), unit('m1', 2)]);
    const card = indexEntryFrom(c, { mediaBytes: 5000, readyUnits: 2, poster: 'data:,' });
    expect(card).toMatchObject({ id: 'c1', unitCount: 2, questionCount: 5, mediaBytes: 5000, readyUnits: 2 });
    expect(card.durationSeconds).toBe(120);
    expect(card.colors.brand).toBe(c.theme.brand);
  });
});

describe('media ref counting', () => {
  it('counts one file used by several units — the chaptered case', () => {
    const counts = mediaRefCounts([course([unit('m1'), unit('m1'), unit('m2')])]);
    expect(counts.get('m1')).toBe(2);
    expect(counts.get('m2')).toBe(1);
  });

  it('counts across COURSES, so a duplicate cannot delete the original’s video', () => {
    const counts = mediaRefCounts([course([unit('m1')], 'c1'), course([unit('m1')], 'c2')]);
    expect(counts.get('m1')).toBe(2);
  });

  it('counts a deck’s rendered MP4 as a referrer', () => {
    const deckUnit = unit(null);
    deckUnit.video = { kind: 'deck', deckId: 'd1', title: 'D', duration: 10, slideCount: 2, renderedMediaId: 'm9' };
    expect(mediaRefCounts([course([deckUnit])]).get('m9')).toBe(1);
  });

  it('ignores a unit with no video', () => {
    expect(mediaRefCounts([course([unit(null)])]).size).toBe(0);
  });

  it('finds only genuinely unreferenced files', () => {
    const courses = [course([unit('m1'), unit('m1')], 'c1'), course([unit('m2')], 'c2')];
    expect(orphanMedia(['m1', 'm2', 'm3', 'm4'], courses)).toEqual(['m3', 'm4']);
  });

  it('deleting one of two units sharing a file leaves the file referenced', () => {
    const shared = course([unit('m1'), unit('m1')]);
    const afterDelete: QuizCourse = { ...shared, units: [shared.units[0]] };
    // The remaining unit still plays it, so it must not be collected.
    expect(orphanMedia(['m1'], [afterDelete])).toEqual([]);
  });

  it('deleting the LAST referrer makes the file an orphan', () => {
    const emptied = course([]);
    expect(orphanMedia(['m1'], [emptied])).toEqual(['m1']);
  });
});
