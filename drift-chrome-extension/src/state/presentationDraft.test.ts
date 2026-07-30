// The DRAFT contract: an edit is STAGED, never auto-committed.
//
// This is the guarantee the whole save model rests on — opening a deck to try a
// colour must not rewrite the saved deck — so it is tested against a real
// IndexedDB (fake-indexeddb), not just the pure helpers. What each test pins:
//   • a staged edit leaves the payload AND the gallery card untouched,
//   • openDeck hands the draft back so the studio can resume it,
//   • Save commits and clears the draft — the one path that rewrites the deck,
//   • delete / duplicate / rename keep drafts coherent.

import { beforeEach, describe, expect, it, vi } from 'vitest';
import 'fake-indexeddb/auto';
import { IDBFactory } from 'fake-indexeddb';
import { installChromeMock } from '../test/chromeMock';
import type { TimedSlide } from '../core/slideRender';
import type { DeckTheme } from '../core/slideTheme';
import type { DeckPayload } from './presentationStore';

/** The store memoises its IndexedDB connection at module scope, so a per-test
 *  database means a per-test module instance too. */
let store: typeof import('./presentationStore');

const theme = (accent: string) =>
  ({ styleId: 'editorial', background: '#111', accent, foreground: '#eee' }) as unknown as DeckTheme;

const slide = (title: string) => ({ index: 0, title, bullets: [] }) as unknown as TimedSlide;

function payload(id: string): DeckPayload {
  return {
    id,
    version: 1,
    source: { text: '# Doc', fileName: 'doc.md' },
    settings: { granularity: 'balanced', useBrain: false, voice: 'af_heart', speed: 1, splitMode: 'sentence', sentencePauseMs: 1 },
    theme: theme('#f80'),
    slides: [slide('Saved')],
    builtSlides: [slide('Saved')],
    durationSeconds: 20,
    audioBytes: 1000,
    voice: 'af_heart',
    speechSource: 'text',
    transcript: [],
    sections: [],
    alignment: null,
    icons: [],
    synthParams: { speed: 1, mode: 'sentence', sentencePauseMs: 1 },
  } as unknown as DeckPayload;
}

async function seedDeck(id: string, title = 'Deck') {
  await store.createDeck({
    payload: payload(id),
    title,
    audio: new Blob(['x'], { type: 'audio/mpeg' }),
    pcm: null,
    thumbnail: 'data:image/png;base64,SAVED',
  });
}

/** The staged edit a test then asserts about. */
const EDIT = { slides: [slide('Edited')], theme: theme('#0af'), title: 'Edited name' };

async function stageEdit(id: string) {
  await store.saveDeckDraft({ id, title: EDIT.title, slides: EDIT.slides, theme: EDIT.theme, updatedAt: 2 });
}

describe('deck drafts — staged edits never touch the saved deck', () => {
  beforeEach(async () => {
    installChromeMock();
    globalThis.indexedDB = new IDBFactory();
    vi.resetModules();
    store = await import('./presentationStore');
  });

  it('leaves the payload and the gallery card exactly as saved', async () => {
    await seedDeck('d1', 'Q3 Roadmap');
    const before = (await store.getIndex()).find((e) => e.id === 'd1')!;
    await stageEdit('d1');

    const opened = (await store.openDeck('d1'))!;
    expect(opened.payload.slides[0].title).toBe('Saved');
    expect(opened.payload.theme.accent).toBe('#f80');
    const after = (await store.getIndex()).find((e) => e.id === 'd1')!;
    expect(after.title).toBe('Q3 Roadmap');
    expect(after.updatedAt).toBe(before.updatedAt); // the deck did NOT "get edited"
  });

  it('hands the draft back on open so the studio can resume it', async () => {
    await seedDeck('d1');
    await stageEdit('d1');
    const opened = (await store.openDeck('d1'))!;
    expect(opened.draft?.title).toBe('Edited name');
    expect(opened.draft?.slides[0].title).toBe('Edited');
    expect(opened.draft?.theme.accent).toBe('#0af');
  });

  it('reports which decks hold unsaved edits (for the gallery badge)', async () => {
    await seedDeck('d1');
    await seedDeck('d2');
    await stageEdit('d2');
    expect(await store.getDraftIds()).toEqual(['d2']);
  });

  it('a Save commits the edit and clears the draft', async () => {
    await seedDeck('d1', 'Old name');
    await stageEdit('d1');
    await store.saveDeckMeta({ id: 'd1', title: EDIT.title, slides: EDIT.slides, theme: EDIT.theme });

    const opened = (await store.openDeck('d1'))!;
    expect(opened.payload.slides[0].title).toBe('Edited');
    expect(opened.payload.theme.accent).toBe('#0af');
    expect(opened.draft).toBeNull();
    expect((await store.getIndex()).find((e) => e.id === 'd1')!.title).toBe('Edited name');
  });

  it('a Discard drops the staged edit and leaves the deck as saved', async () => {
    await seedDeck('d1');
    await stageEdit('d1');
    await store.deleteDeckDraft('d1');
    const opened = (await store.openDeck('d1'))!;
    expect(opened.draft).toBeNull();
    expect(opened.payload.slides[0].title).toBe('Saved');
  });

  it('deleting a deck purges its draft — no orphan to resurrect on a reused id', async () => {
    await seedDeck('d1');
    await stageEdit('d1');
    await store.deleteDeck('d1');
    expect(await store.getDeckDraft('d1')).toBeNull();
    expect(await store.getDraftIds()).toEqual([]);
  });

  it('duplicating a deck carries the staged edit to the copy — a copy of what you SEE', async () => {
    await seedDeck('d1', 'Original');
    await stageEdit('d1');
    await store.duplicateDeck('d1', 'Original copy');
    const copy = (await store.getIndex()).find((e) => e.title === 'Original copy')!;
    const draft = await store.getDeckDraft(copy.id);
    expect(draft?.slides[0].title).toBe('Edited');
    expect(draft?.title).toBe('Original copy'); // the copy's own name, not the source's
    expect(await store.getDeckDraft('d1')).not.toBeNull(); // …and the source keeps its own
  });

  it('a rename retitles the draft too, so resuming it cannot undo the rename', async () => {
    await seedDeck('d1', 'Old name');
    await stageEdit('d1');
    await store.renameDeck('d1', 'New name');
    expect((await store.getDeckDraft('d1'))?.title).toBe('New name');
    expect((await store.getDeckDraft('d1'))?.slides[0].title).toBe('Edited'); // edit intact
  });

  it('a thumbnail backfill is not a save: no payload rewrite, no edited-at bump', async () => {
    await seedDeck('d1');
    await stageEdit('d1');
    const before = (await store.getIndex()).find((e) => e.id === 'd1')!;
    await store.saveDeckThumbnail('d1', 'data:image/png;base64,FRESH');
    const after = (await store.getIndex()).find((e) => e.id === 'd1')!;
    expect(after.thumbnail).toBe('data:image/png;base64,FRESH');
    expect(after.updatedAt).toBe(before.updatedAt);
    expect((await store.getDeckDraft('d1'))?.slides[0].title).toBe('Edited'); // draft untouched
    expect((await store.openDeck('d1'))!.payload.slides[0].title).toBe('Saved');
  });
});

describe('saveDeckRebuild — committing an incremental rebuild', () => {
  beforeEach(async () => {
    installChromeMock();
    globalThis.indexedDB = new IDBFactory();
    vi.resetModules();
    store = await import('./presentationStore');
  });

  /** A rebuild regenerates the WHOLE payload (new source, sections, slides,
   *  transcript, audio) — this is what the studio hands the store. */
  function rebuilt(id: string): DeckPayload {
    return {
      ...payload(id),
      source: { text: '# Doc\n\nEdited.', fileName: 'doc.md' },
      slides: [slide('Rebuilt')],
      builtSlides: [slide('Rebuilt')],
      durationSeconds: 42,
      audioBytes: 2048,
      speechSource: 'Edited.',
    };
  }

  it('replaces the payload, keeps the deck (and its createdAt), and moves updatedAt', async () => {
    await seedDeck('d1', 'Q3 Roadmap');
    const before = (await store.getIndex()).find((e) => e.id === 'd1')!;

    const after = await store.saveDeckRebuild({
      payload: rebuilt('d1'),
      audio: new Blob(['y'], { type: 'audio/mpeg' }),
      pcm: null,
    });

    // ONE deck, not a clone: a rebuild is the same presentation.
    expect(after).toHaveLength(1);
    const entry = after[0];
    expect(entry.id).toBe('d1');
    expect(entry.title).toBe('Q3 Roadmap'); // the title is carried over
    expect(entry.createdAt).toBe(before.createdAt); // not a new deck
    expect(entry.updatedAt).toBeGreaterThanOrEqual(before.updatedAt);
    expect(entry.durationSeconds).toBe(42);
    expect(entry.audioBytes).toBe(2048);

    // The saved deck IS the rebuilt one — source included, so the NEXT rebuild
    // diffs against the document it was actually built from.
    const opened = (await store.openDeck('d1'))!;
    expect(opened.payload.slides[0].title).toBe('Rebuilt');
    expect(opened.payload.source.text).toContain('Edited.');
    expect(opened.payload.speechSource).toBe('Edited.');
    expect(opened.audio).toBeTruthy();
  });

  it('clears any staged draft — a rebuild commits the state it ran on', async () => {
    await seedDeck('d2');
    await stageEdit('d2');
    expect(await store.getDraftIds()).toContain('d2');

    await store.saveDeckRebuild({
      payload: rebuilt('d2'),
      audio: new Blob(['y'], { type: 'audio/mpeg' }),
      pcm: null,
    });

    expect(await store.getDraftIds()).not.toContain('d2');
    expect((await store.openDeck('d2'))!.draft).toBeNull();
  });

  it('writes the retained PCM when it has it, and drops it when it does not', async () => {
    await seedDeck('d3');
    const pcm = [{ text: 'a', pcm: new Int16Array(4), sampleRate: 24000, batches: [], silentRaw: '' }];
    let index = await store.saveDeckRebuild({
      payload: rebuilt('d3'),
      audio: new Blob(['y']),
      pcm: pcm as never,
    });
    expect(index.find((e) => e.id === 'd3')!.hasPcm).toBe(true);
    expect((await store.openDeck('d3'))!.pcm).toHaveLength(1);

    index = await store.saveDeckRebuild({ payload: rebuilt('d3'), audio: new Blob(['z']), pcm: null });
    expect(index.find((e) => e.id === 'd3')!.hasPcm).toBe(false);
    expect((await store.openDeck('d3'))!.pcm).toBeNull();
  });

  it('accepts a new title without inventing one', async () => {
    await seedDeck('d4', 'Old name');
    const after = await store.saveDeckRebuild({
      payload: rebuilt('d4'),
      title: 'New name',
      audio: new Blob(['y']),
      pcm: null,
    });
    expect(after.find((e) => e.id === 'd4')!.title).toBe('New name');
  });
});
