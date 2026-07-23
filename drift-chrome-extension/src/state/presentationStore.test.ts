import { beforeEach, describe, expect, it } from 'vitest';
import { installChromeMock } from '../test/chromeMock';
import {
  capIndex,
  pcmKeepIds,
  upsertIndexEntry,
  sortDecks,
  indexEntryFromPayload,
  defaultDeckTitle,
  newDeckId,
  getIndex,
  getCurrentDeckId,
  setCurrentDeckId,
  MAX_DECKS,
  MAX_PCM_DECKS,
  type DeckIndexEntry,
  type DeckPayload,
} from './presentationStore';

function entry(id: string, updatedAt: number, extra: Partial<DeckIndexEntry> = {}): DeckIndexEntry {
  return {
    id,
    title: id,
    createdAt: updatedAt,
    updatedAt,
    slideCount: 3,
    durationSeconds: 30,
    audioBytes: 1000,
    voice: 'af_heart',
    colors: { background: '#000', accent: '#0af', foreground: '#fff' },
    hasPcm: true,
    ...extra,
  };
}

describe('sortDecks / capIndex', () => {
  it('orders newest-first by updatedAt', () => {
    const out = sortDecks([entry('a', 1), entry('b', 3), entry('c', 2)]);
    expect(out.map((e) => e.id)).toEqual(['b', 'c', 'a']);
  });

  it('breaks ties deterministically so reads are stable', () => {
    const a = sortDecks([entry('x', 5), entry('y', 5)]).map((e) => e.id);
    const b = sortDecks([entry('y', 5), entry('x', 5)]).map((e) => e.id);
    expect(a).toEqual(b);
  });

  it('caps to MAX_DECKS and reports the evicted ids', () => {
    const many = Array.from({ length: MAX_DECKS + 3 }, (_, i) => entry(`d${i}`, i));
    const { kept, evicted } = capIndex(many);
    expect(kept).toHaveLength(MAX_DECKS);
    expect(evicted).toHaveLength(3);
    // The three OLDEST (lowest updatedAt) fall off.
    expect(evicted.sort()).toEqual(['d0', 'd1', 'd2'].sort());
    // Nothing kept is also evicted.
    expect(kept.some((k) => evicted.includes(k.id))).toBe(false);
  });
});

describe('pcmKeepIds', () => {
  it('keeps PCM for the most-recent MAX_PCM_DECKS only', () => {
    const list = Array.from({ length: MAX_PCM_DECKS + 2 }, (_, i) => entry(`d${i}`, i));
    const keep = pcmKeepIds(list);
    expect(keep.size).toBe(MAX_PCM_DECKS);
    // Newest ids (highest updatedAt) are the ones retained.
    const newest = sortDecks(list).slice(0, MAX_PCM_DECKS).map((e) => e.id);
    expect([...keep].sort()).toEqual(newest.sort());
  });
});

describe('upsertIndexEntry', () => {
  it('replaces an existing entry by id and moves it to the front', () => {
    const list = [entry('a', 3), entry('b', 2), entry('c', 1)];
    const out = upsertIndexEntry(list, entry('c', 4, { title: 'renamed' }));
    expect(out.map((e) => e.id)).toEqual(['c', 'a', 'b']);
    expect(out.find((e) => e.id === 'c')?.title).toBe('renamed');
    expect(out).toHaveLength(3); // no duplicate
  });

  it('inserts a new entry', () => {
    const out = upsertIndexEntry([entry('a', 1)], entry('b', 2));
    expect(out.map((e) => e.id)).toEqual(['b', 'a']);
  });
});

describe('indexEntryFromPayload', () => {
  const payload = {
    id: 'p1',
    slides: [{ title: 'One' }, { title: 'Two' }],
    durationSeconds: 42,
    audioBytes: 5000,
    voice: 'af_bella',
    theme: { styleId: 'editorial', background: '#111', accent: '#f80', foreground: '#eee' },
  } as unknown as DeckPayload;

  it('projects the lightweight card fields, including theme colours', () => {
    const e = indexEntryFromPayload(payload, { title: 'Deck', createdAt: 10, updatedAt: 20, hasPcm: true });
    expect(e).toMatchObject({
      id: 'p1',
      title: 'Deck',
      createdAt: 10,
      updatedAt: 20,
      slideCount: 2,
      durationSeconds: 42,
      audioBytes: 5000,
      voice: 'af_bella',
      styleId: 'editorial',
      colors: { background: '#111', accent: '#f80', foreground: '#eee' },
      hasPcm: true,
    });
  });
});

describe('defaultDeckTitle', () => {
  it('prefers the uploaded file name (extension stripped)', () => {
    expect(defaultDeckTitle({ text: '# Hello', fileName: 'Q3 Roadmap.md' }, [{ title: 'X' }])).toBe('Q3 Roadmap');
  });
  it('falls back to the first slide title', () => {
    expect(defaultDeckTitle({ text: 'body', fileName: null }, [{ title: 'Onboarding' }])).toBe('Onboarding');
  });
  it('then to the first meaningful document line (markdown stripped)', () => {
    expect(defaultDeckTitle({ text: '## Launch Plan\nbody', fileName: null }, [{}])).toBe('Launch Plan');
  });
  it('finally to a generic label', () => {
    expect(defaultDeckTitle({ text: '   \n\n', fileName: null }, [])).toBe('Untitled presentation');
  });
});

describe('newDeckId', () => {
  it('is unique and prefixed', () => {
    const a = newDeckId();
    const b = newDeckId();
    expect(a).not.toBe(b);
    expect(a.startsWith('deck_')).toBe(true);
  });
});

describe('chrome index + current pointer', () => {
  beforeEach(() => {
    installChromeMock();
  });

  it('getIndex returns [] when empty and sorted newest-first when set', async () => {
    expect(await getIndex()).toEqual([]);
    await chrome.storage.local.set({ 'drift:presentations:index': [entry('a', 1), entry('b', 3)] });
    expect((await getIndex()).map((e) => e.id)).toEqual(['b', 'a']);
  });

  it('current-deck pointer round-trips and clears', async () => {
    expect(await getCurrentDeckId()).toBeNull();
    await setCurrentDeckId('deck_x');
    expect(await getCurrentDeckId()).toBe('deck_x');
    await setCurrentDeckId(null);
    expect(await getCurrentDeckId()).toBeNull();
  });
});
