// END TO END over the SAVE MODEL — the whole journey, nothing faked that decides
// whether your work is safe.
//
// The unit tests prove the pieces; this proves the promise a user actually cares
// about: "editing a deck doesn't change it until I say so, and switching tabs
// doesn't lose what I typed". So it drives the REAL component against the REAL
// pipeline and the REAL persistence:
//   • real buildPresentation (sectioner → TTS batching → MP3 → alignment),
//   • real presentationStore over a real IndexedDB (fake-indexeddb) + the chrome
//     storage mock — payloads, index, drafts, the lot,
//   • a real UNMOUNT/REMOUNT between steps, which is exactly what switching the
//     inner Playground tab does to this panel (the bug the library was built for).
//
// Faked only where a browser/GPU is unavoidable, matching the pipeline e2e:
//   • the TTS MODEL (a fake voice: silence proportional to text length — real
//     batching, real MP3 encode, realistic durations),
//   • the icon FETCHER (no network),
//   • the tokenizer (O(1), same ~4 chars/token ratio),
//   • canvas thumbnails, which jsdom cannot rasterise (already self-guarded).
//
// After every step it asserts against what is ON DISK, not just what the UI says:
// a save bar that lies is precisely the failure this feature exists to prevent.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup, waitFor, act, within } from '@testing-library/react';
import 'fake-indexeddb/auto';
import { IDBFactory } from 'fake-indexeddb';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { installChromeMock } from '../../test/chromeMock';
import { encodeWavFromFloat32, KOKORO_SAMPLE_RATE } from '../../core/wav';
import type { TtsProvider, SynthRequest } from '../../core/ttsProvider';
import type { DeckPayload, DeckDraft, DeckIndexEntry } from '../../state/presentationStore';

// Same O(1) tokenizer stand-in the pipeline e2e uses: the sectioner calls it many
// times per build and nothing here asserts on exact token counts.
vi.mock('js-tiktoken/ranks/cl100k_base', () => ({ default: [] }));
vi.mock('js-tiktoken/lite', () => ({
  Tiktoken: class {
    encode(s?: string): number[] {
      return new Array(Math.ceil((s?.length ?? 0) / 4)).fill(0);
    }
    decode(tokens: number[]): string {
      return ' '.repeat(tokens.length);
    }
  },
}));

/** A voice that "speaks" at a fixed rate. Real WAV → real batching → real MP3. */
const fakeVoice: TtsProvider = {
  id: 'fake',
  label: 'Fake voice',
  async isAvailable() {
    return true;
  },
  async synthesize(req: SynthRequest) {
    const samples = new Float32Array(Math.max(1, Math.round(req.text.length * 0.001 * KOKORO_SAMPLE_RATE)));
    return {
      wav: encodeWavFromFloat32(samples, KOKORO_SAMPLE_RATE),
      durationSeconds: samples.length / KOKORO_SAMPLE_RATE,
      sampleRate: KOKORO_SAMPLE_RATE,
      voice: req.voice ?? 'af_heart',
      spoken: req.text,
    };
  },
};

vi.mock('../../core/ttsEngine', () => ({ getSharedTtsProvider: () => fakeVoice }));
vi.mock('../../core/ttsStore', () => ({ isTtsAvailable: async () => true, downloadTts: async () => {} }));
// No brain: the deterministic slide writer, so the deck is a pure function of the
// document and every assertion below is stable.
vi.mock('../../core/brainStore', () => ({ isBrainAvailable: async () => false }));
vi.mock('../../core/brainEngine', () => ({ getSharedBrain: async () => null }));

const INDEX_KEY = 'drift:presentations:index';
const DB_NAME = 'drift-presentations';

/** A real project document (the smallest fixture), so this runs over real prose. */
const DOC = readFileSync(
  join(__dirname, '../../core/__fixtures__', 'WELCOME TO FLAMINGO PLUS booklet -slide 1.md'),
  'utf8',
);

// ── disk readers: what is ACTUALLY stored, independent of the component ──────

/**
 * Read a store directly, as a second pair of eyes on the component's writes.
 *
 * Deliberately careful about the connection: opening a database that does not
 * exist yet CREATES it (empty, v1) and holding that open BLOCKS the app's own
 * v2 upgrade — the reader would deadlock the very code it is checking. So: never
 * open before the app has, and always close afterwards.
 */
async function idb<T>(store: string, read: (s: IDBObjectStore) => IDBRequest<T>): Promise<T | undefined> {
  const existing = (await indexedDB.databases?.()) ?? [];
  if (!existing.some((d) => d.name === DB_NAME)) return undefined;
  return new Promise((resolve, reject) => {
    const open = indexedDB.open(DB_NAME);
    open.onsuccess = () => {
      const db = open.result;
      if (!db.objectStoreNames.contains(store)) {
        db.close();
        return resolve(undefined);
      }
      const req = read(db.transaction(store, 'readonly').objectStore(store));
      req.onsuccess = () => {
        db.close();
        resolve(req.result);
      };
      req.onerror = () => {
        db.close();
        reject(req.error);
      };
    };
    open.onerror = () => reject(open.error);
  });
}

const savedIndex = async (): Promise<DeckIndexEntry[]> =>
  ((await chrome.storage.local.get(INDEX_KEY))[INDEX_KEY] as DeckIndexEntry[] | undefined) ?? [];

const savedPayloads = () => idb<DeckPayload[]>('payload', (s) => s.getAll());
const savedDrafts = () => idb<DeckDraft[]>('draft', (s) => s.getAll());

/** Wait until what's on disk satisfies `pred` — disk writes trail the UI — and
 *  return it with the deck known to be there, so the steps read as assertions
 *  rather than null checks. */
async function onDiskEventually(pred: (d: Awaited<ReturnType<typeof onDisk>>) => boolean) {
  await waitFor(async () => expect(pred(await onDisk())).toBe(true), { timeout: 10000, interval: 100 });
  const d = await onDisk();
  if (!d.entry || !d.payload) throw new Error('the deck should be on disk by now');
  return { ...d, entry: d.entry, payload: d.payload };
}

/** The one deck this journey builds, as it exists on disk right now. */
async function onDisk() {
  const [index, payloads, drafts] = await Promise.all([savedIndex(), savedPayloads(), savedDrafts()]);
  return { entry: index[0], payload: payloads?.[0], draft: drafts?.[0], draftCount: drafts?.length ?? 0 };
}

// ── UI drivers ───────────────────────────────────────────────────────────────

async function mountTool() {
  const { PresentationTool } = await import('./PresentationTool');
  return render(<PresentationTool />);
}

/** Build a deck from the real document — the user's first action. */
async function buildDeck() {
  fireEvent.change(await screen.findByPlaceholderText(/headings become slides/i), { target: { value: DOC } });
  fireEvent.click(await screen.findByRole('button', { name: /Build presentation/i }));
  await screen.findByText(/Deck ready/i, undefined, { timeout: 20000 });
  // The library write lands just AFTER the deck renders (payload + a 190KB audio
  // Blob), so the disk lags the UI here by design — wait for it explicitly. Both
  // halves: the payload (IndexedDB) and the gallery entry (chrome.storage) are
  // written in sequence, and reading between them would be a flake.
  await onDiskNow();
}

/** What's on disk, once the deck is fully written (payload AND gallery entry). */
const onDiskNow = () => onDiskEventually((d) => !!d.payload && !!d.entry);

const nameField = () => screen.getByRole('textbox', { name: 'Presentation name' }) as HTMLInputElement;

/** The studio's panel switcher, by the id the Tabs control actually renders —
 *  "Slide" appears in more than one tablist on screen, so a name query is
 *  ambiguous here. */
const openStudioPanel = (id: 'export' | 'slide' | 'narration') =>
  fireEvent.click(document.getElementById(`pv-studio-tab-${id}`)!);

const slideTitleField = () => screen.getByLabelText('Title') as HTMLInputElement;

/** Edit the ACTIVE SLIDE's title — a real slides[] mutation, not just metadata. */
function editSlideTitle(value: string) {
  openStudioPanel('slide');
  fireEvent.change(slideTitleField(), { target: { value } });
}

const isDirty = () => screen.queryByText(/Unsaved changes/i) !== null;
const waitDirty = () => screen.findByText(/Unsaved changes/i, undefined, { timeout: 3000 });
const waitClean = () => waitFor(() => expect(screen.getByText('Saved')).toBeTruthy());

/** Switch away from the Playground tab and back: the panel really unmounts. */
async function remount() {
  cleanup();
  // Let the unmount flush (persistRef) settle before the fresh mount reads disk.
  await act(async () => {
    await new Promise((r) => setTimeout(r, 50));
  });
  await mountTool();
  await screen.findByText(/Deck ready/i, undefined, { timeout: 10000 });
}

describe('PresentationTool — the save journey, end to end', () => {
  beforeEach(() => {
    installChromeMock();
    globalThis.indexedDB = new IDBFactory();
    // The store memoises its IndexedDB connection at module scope, so a per-test
    // database needs a per-test module graph — otherwise test 2 would write
    // through test 1's dead connection.
    vi.resetModules();
    globalThis.URL.createObjectURL = vi.fn(() => 'blob:fake');
    globalThis.URL.revokeObjectURL = vi.fn();
    globalThis.fetch = vi.fn(async () => ({
      ok: true,
      status: 200,
      text: async () => '<svg stroke="currentColor"></svg>',
      json: async () => ({ icons: [] }),
    })) as unknown as typeof fetch;
  });
  afterEach(() => cleanup());

  it('build → edit → tab-switch → Save → edit → Discard, with disk checked at every step', async () => {
    await mountTool();

    // ── 1. A build is what the user asked for: saved, and clean ──────────────
    await buildDeck();
    const built = await onDiskNow();
    expect(built.payload.slides.length).toBeGreaterThan(0);
    expect(built.draftCount).toBe(0);
    expect(isDirty()).toBe(false);
    const builtTitle = built.payload.slides[0].title;
    const builtDeckName = built.entry.title;
    const builtUpdatedAt = built.entry.updatedAt;

    // ── 2. An edit is STAGED — the saved deck does not move ──────────────────
    editSlideTitle('A title I am only trying out');
    await waitDirty();
    const staged = await onDiskEventually((d) => !!d.draft);
    expect(staged.payload.slides[0].title).toBe(builtTitle); // saved deck untouched
    expect(staged.entry.updatedAt).toBe(builtUpdatedAt); // …and not marked as edited
    expect(staged.draft!.slides[0].title).toBe('A title I am only trying out'); // but kept safe

    // ── 3. Switching the Playground tab unmounts us — resume, still unsaved ──
    await remount();
    openStudioPanel('slide'); // a restore lands on Export, as it does for the user
    expect(slideTitleField().value).toBe('A title I am only trying out');
    await waitDirty();
    expect((await onDiskNow()).payload.slides[0].title).toBe(builtTitle); // STILL not committed

    // ── 4. Save commits: payload + card move, draft is gone ──────────────────
    fireEvent.change(nameField(), { target: { value: 'Flamingo onboarding' } });
    fireEvent.click(await screen.findByRole('button', { name: /^Save$/ }, { timeout: 3000 }));
    await waitClean();
    const committed = await onDiskEventually((d) => d.payload?.slides[0].title === 'A title I am only trying out');
    expect(committed.draftCount).toBe(0);
    expect(committed.entry.title).toBe('Flamingo onboarding');
    expect(committed.entry.title).not.toBe(builtDeckName);
    expect(committed.entry.updatedAt).toBeGreaterThanOrEqual(builtUpdatedAt);

    // ── 5. The commit survives the round trip ───────────────────────────────
    await remount();
    expect(isDirty()).toBe(false);
    expect(nameField().value).toBe('Flamingo onboarding');

    // ── 6. Discard reverts to exactly what was saved ─────────────────────────
    editSlideTitle('Regrettable rewrite');
    await waitDirty();
    fireEvent.click(screen.getByRole('button', { name: /Discard/ }));
    await waitClean();
    await waitFor(() => expect(screen.queryByRole('button', { name: /^Save$/ })).toBeNull());
    openStudioPanel('slide');
    expect(slideTitleField().value).toBe('A title I am only trying out');
    const afterDiscard = await onDiskNow();
    expect(afterDiscard.draftCount).toBe(0);
    expect(afterDiscard.payload.slides[0].title).toBe('A title I am only trying out');
  }, 60000);

  it('a deck left mid-edit is badged in the gallery, and reopening resumes it', async () => {
    await mountTool();
    await buildDeck();

    editSlideTitle('Half-finished thought');
    await waitDirty();

    // Walk away to the gallery — no modal, nothing blocked, nothing lost.
    fireEvent.click(screen.getByRole('button', { name: /Library/ }));
    const card = await screen.findByRole('article');
    expect(await within(card).findByText('Unsaved')).toBeTruthy();

    // Reopen from the card: the staged edit is still there, still unsaved.
    fireEvent.click(screen.getByRole('button', { name: /^Open / }));
    await screen.findByText(/Deck ready/i, undefined, { timeout: 10000 });
    await waitDirty();
    openStudioPanel('slide');
    expect(slideTitleField().value).toBe('Half-finished thought');
  }, 60000);
});
