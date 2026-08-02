// Persistent library of generated presentations, so a built deck survives a tab
// switch / side-panel close (the studio unmounts and drops everything today) and
// so any past deck can be reopened, replayed, and re-edited.
//
// WHY THE SPLIT (mirrors the repo's own idiom — scanHistory in chrome.storage,
// prFiles in IndexedDB):
//   • chrome.storage.local holds a TINY, newest-first INDEX (one lightweight
//     entry per deck: title, dates, counts, theme colours, a small thumbnail,
//     whether re-voice data is retained) plus a CURRENT-deck pointer. One cheap
//     read paints the whole gallery and restores the deck you were on.
//   • IndexedDB holds the HEAVY per-deck payload in SEPARATE object stores, so
//     listing never has to load megabytes of audio: `payload` (slides, theme,
//     transcript, sections, icons+SVG, …), `audio` (the MP3 Blob), `pcm` (the
//     per-section PCM the narration editor re-voices from — retained only for the
//     most-recent few decks), `thumb` (the gallery bitmap), and `draft` (edits
//     you have NOT saved yet — see DeckDraft; the saved deck only ever changes on
//     an explicit Save, while the draft keeps in-progress work crash-safe).
//
// The PURE helpers (`capIndex`, `pcmKeepIds`, `indexEntryFromPayload`,
// `defaultDeckTitle`, `upsertIndexEntry`) carry the decisions and unit-test
// without a browser; the IndexedDB wrappers stay thin. `unlimitedStorage`
// (manifest) keeps the store from being evicted under pressure.

import type { TimedSlide } from '../core/slideRender';
import type { DeckTheme } from '../core/slideTheme';
import type { AlignmentReport } from '../core/slideTiming';
import type { MarkdownSection } from '../core/markdownSections';
import type { ResolvedIcon } from '../core/slideIcons';
import type { SectionAudio, SplitMode, TranscriptSegment } from '../core/ttsBatch';

// ── keys / limits ────────────────────────────────────────────────────────────

const INDEX_KEY = 'drift:presentations:index';
const CURRENT_KEY = 'drift:presentations:current';

/** Hard ceiling on saved decks. Oldest (by updatedAt) are purged past this. */
export const MAX_DECKS = 24;
/** Keep the heavy re-voice PCM for only the most-recent N decks; older decks keep
 *  their MP3 (play / restyle / retime / re-export / edit text) but re-voicing
 *  narration on them needs a rebuild. See the "Reload depth" product decision. */
export const MAX_PCM_DECKS = 3;

const DB_NAME = 'drift-presentations';
const DB_VERSION = 2;
const PAYLOAD_STORE = 'payload';
const AUDIO_STORE = 'audio';
const PCM_STORE = 'pcm';
const THUMB_STORE = 'thumb';
/** v2: uncommitted edits, kept OUT of `payload` so the saved deck is only ever
 *  changed by an explicit Save. See DeckDraft. */
const DRAFT_STORE = 'draft';

/** Bumped when the payload shape changes so an old record can be spotted. */
export const DECK_PAYLOAD_VERSION = 1;

// ── types ────────────────────────────────────────────────────────────────────

export interface DeckColors {
  background: string;
  accent: string;
  foreground: string;
}

/** The lightweight gallery-card model — everything the library grid renders,
 *  and nothing heavy. Persisted as a newest-first array in chrome.storage.local. */
export interface DeckIndexEntry {
  id: string;
  title: string;
  createdAt: number;
  updatedAt: number;
  slideCount: number;
  durationSeconds: number;
  audioBytes: number;
  voice: string;
  styleId?: string;
  colors: DeckColors;
  /** Small data-URI preview of slide 1. Optional — fills in after the first
   *  render once the icons have rasterised. */
  thumbnail?: string;
  /** Whether the per-section PCM is still retained (→ narration re-voice works). */
  hasPcm: boolean;
}

export interface DeckSource {
  text: string;
  fileName: string | null;
}

/** The builder inputs, so reopening a deck restores the form as well as the deck. */
export interface DeckSettings {
  granularity: string;
  useBrain: boolean;
  voice: string;
  speed: number;
  splitMode: SplitMode;
  sentencePauseMs: number;
}

/** How the deck was voiced — a per-slice re-synth must match its batching + pace. */
export interface DeckSynthParams {
  speed: number;
  mode: SplitMode;
  sentencePauseMs: number;
}

/** The heavy per-deck record (IndexedDB `payload` store). Everything needed to
 *  reconstruct the studio's `PresentationBuild` + working state, minus the binary
 *  audio (its own store) and the PCM (its own store). */
export interface DeckPayload {
  id: string;
  version: number;
  source: DeckSource;
  settings: DeckSettings;
  theme: DeckTheme;
  /** The working (edited) slides. */
  slides: TimedSlide[];
  /** The pristine as-built slides — lets "reset timings" copy the original back. */
  builtSlides: TimedSlide[];
  durationSeconds: number;
  audioBytes: number;
  voice: string;
  speechSource: string;
  transcript: TranscriptSegment[];
  sections: MarkdownSection[];
  alignment: AlignmentReport | null;
  /** keyword → resolved icon (name + SVG markup) so a restore rasterises offline
   *  without re-hitting the icon API. */
  icons: Array<[string, ResolvedIcon | null]>;
  synthParams: DeckSynthParams;
}

/**
 * An UNCOMMITTED edit to a saved deck.
 *
 * WHY THIS EXISTS: edits used to be written straight into `payload` + the index,
 * so opening a deck to try a colour or nudge a bullet silently rewrote the saved
 * deck — there was no way to look without changing. The draft splits the two:
 * every edit still lands on disk within ~700ms (so a tab switch or a closed side
 * panel can't lose work), but it lands HERE. The library card, the payload and
 * `updatedAt` only move when the user presses Save; Discard deletes this row and
 * the studio reloads the committed payload.
 *
 * Only the cheap, meta-level state lives here — the same fields `saveDeckMeta`
 * commits. Audio-changing work (a narration re-voice) is expensive and explicit,
 * so it commits directly and clears the draft rather than being staged.
 */
export interface DeckDraft {
  id: string;
  title: string;
  slides: TimedSlide[];
  theme: DeckTheme;
  updatedAt: number;
}

/** The full result of opening a deck for the studio. */
export interface OpenedDeck {
  payload: DeckPayload;
  audio: Blob;
  /** null when the PCM was evicted (older deck) — narration re-voice is then off. */
  pcm: SectionAudio[] | null;
  /** Unsaved edits staged on top of `payload`, or null when the deck is clean. */
  draft: DeckDraft | null;
}

// ── pure helpers (no chrome, no IndexedDB) ───────────────────────────────────

/** A fresh, unique deck id. */
export function newDeckId(): string {
  try {
    return `deck_${crypto.randomUUID()}`;
  } catch {
    // Defensive only — crypto.randomUUID exists in the extension and the test env.
    return `deck_${Math.random().toString(36).slice(2)}_${Date.now()}`;
  }
}

/** Newest-first sort by updatedAt (ties broken by createdAt, then id, so the
 *  order is total and stable across reads). */
export function sortDecks(entries: DeckIndexEntry[]): DeckIndexEntry[] {
  return [...entries].sort(
    (a, b) => b.updatedAt - a.updatedAt || b.createdAt - a.createdAt || (a.id < b.id ? 1 : -1),
  );
}

/** Cap the library to `max` decks. Returns the kept entries (newest-first) and
 *  the ids that fell off the end, so their IndexedDB rows can be purged. */
export function capIndex(
  entries: DeckIndexEntry[],
  max = MAX_DECKS,
): { kept: DeckIndexEntry[]; evicted: string[] } {
  const sorted = sortDecks(entries);
  return { kept: sorted.slice(0, max), evicted: sorted.slice(max).map((e) => e.id) };
}

/** The ids that should retain their re-voice PCM: the most-recent `max`. */
export function pcmKeepIds(entries: DeckIndexEntry[], max = MAX_PCM_DECKS): Set<string> {
  return new Set(sortDecks(entries).slice(0, max).map((e) => e.id));
}

/** Replace (or insert) an entry by id and return the list newest-first. Used for
 *  create and audio/meta saves — both bump the deck to the top via updatedAt. */
export function upsertIndexEntry(entries: DeckIndexEntry[], entry: DeckIndexEntry): DeckIndexEntry[] {
  return sortDecks([entry, ...entries.filter((e) => e.id !== entry.id)]);
}

/** Derive the gallery entry from a payload + the facts the payload doesn't carry
 *  (title, timestamps, thumbnail, whether PCM is retained). */
export function indexEntryFromPayload(
  p: DeckPayload,
  opts: { title: string; createdAt: number; updatedAt: number; thumbnail?: string; hasPcm: boolean },
): DeckIndexEntry {
  return {
    id: p.id,
    title: opts.title,
    createdAt: opts.createdAt,
    updatedAt: opts.updatedAt,
    slideCount: p.slides.length,
    durationSeconds: p.durationSeconds,
    audioBytes: p.audioBytes,
    voice: p.voice,
    styleId: p.theme.styleId,
    colors: { background: p.theme.background, accent: p.theme.accent, foreground: p.theme.foreground },
    thumbnail: opts.thumbnail,
    hasPcm: opts.hasPcm,
  };
}

/** A sensible default title: the uploaded file's name, else the first slide's
 *  title, else the document's first meaningful line, else a generic fallback. */
export function defaultDeckTitle(source: DeckSource, slides: { title?: string }[]): string {
  const fromFile = source.fileName?.replace(/\.[^.]+$/, '').trim();
  if (fromFile) return fromFile.slice(0, 80);
  const firstTitled = slides.find((s) => s.title && s.title.trim())?.title?.trim();
  if (firstTitled) return firstTitled.slice(0, 80);
  const firstLine = source.text
    .split('\n')
    .map((l) => l.replace(/^[#>\-*\s]+/, '').trim())
    .find(Boolean);
  return (firstLine || 'Untitled presentation').slice(0, 80);
}

// ── chrome.storage.local: the index + the current-deck pointer ───────────────

/** chrome.storage.local, or null when not in an extension context (e.g. a plain
 *  test render that didn't install the mock) — every accessor degrades to a
 *  no-op / empty result rather than throwing. */
function storage(): chrome.storage.LocalStorageArea | null {
  return typeof chrome !== 'undefined' && chrome.storage?.local ? chrome.storage.local : null;
}

export async function getIndex(): Promise<DeckIndexEntry[]> {
  const s = storage();
  if (!s) return [];
  const data = await s.get(INDEX_KEY);
  return sortDecks((data[INDEX_KEY] as DeckIndexEntry[] | undefined) ?? []);
}

async function setIndex(entries: DeckIndexEntry[]): Promise<void> {
  await storage()?.set({ [INDEX_KEY]: entries });
}

export async function getCurrentDeckId(): Promise<string | null> {
  const s = storage();
  if (!s) return null;
  const data = await s.get(CURRENT_KEY);
  return (data[CURRENT_KEY] as string | null | undefined) ?? null;
}

export async function setCurrentDeckId(id: string | null): Promise<void> {
  await storage()?.set({ [CURRENT_KEY]: id });
}

/** Subscribe to index changes (e.g. a second open panel edited the library). */
export function onIndexChange(cb: (entries: DeckIndexEntry[]) => void): () => void {
  if (typeof chrome === 'undefined' || !chrome.storage?.onChanged) return () => {};
  const handler = (changes: Record<string, chrome.storage.StorageChange>, area: string) => {
    if (area === 'local' && changes[INDEX_KEY]) {
      cb(sortDecks((changes[INDEX_KEY].newValue as DeckIndexEntry[] | undefined) ?? []));
    }
  };
  chrome.storage.onChanged.addListener(handler);
  return () => chrome.storage.onChanged.removeListener(handler);
}

// ── IndexedDB: the heavy per-deck stores ─────────────────────────────────────

let dbPromise: Promise<IDBDatabase> | null = null;

function openDb(): Promise<IDBDatabase> {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      // payload keys itself by `id`; the binary stores use out-of-line keys (the
      // deck id) so a Blob / typed-array value is stored as-is (no wrapper object).
      if (!db.objectStoreNames.contains(PAYLOAD_STORE)) db.createObjectStore(PAYLOAD_STORE, { keyPath: 'id' });
      if (!db.objectStoreNames.contains(AUDIO_STORE)) db.createObjectStore(AUDIO_STORE);
      if (!db.objectStoreNames.contains(PCM_STORE)) db.createObjectStore(PCM_STORE);
      if (!db.objectStoreNames.contains(THUMB_STORE)) db.createObjectStore(THUMB_STORE);
      if (!db.objectStoreNames.contains(DRAFT_STORE)) db.createObjectStore(DRAFT_STORE, { keyPath: 'id' });
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  return dbPromise;
}

function reqToPromise<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

function txDone(t: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    t.oncomplete = () => resolve();
    t.onerror = () => reject(t.error);
    t.onabort = () => reject(t.error);
  });
}

async function idbPut(storeName: string, value: unknown, key?: IDBValidKey): Promise<void> {
  const db = await openDb();
  const t = db.transaction(storeName, 'readwrite');
  const store = t.objectStore(storeName);
  key === undefined ? store.put(value) : store.put(value, key);
  await txDone(t);
}

async function idbGet<T>(storeName: string, key: IDBValidKey): Promise<T | undefined> {
  const db = await openDb();
  const t = db.transaction(storeName, 'readonly');
  const result = await reqToPromise(t.objectStore(storeName).get(key) as IDBRequest<T | undefined>);
  return result;
}

async function idbGetAllKeys(storeName: string): Promise<IDBValidKey[]> {
  const db = await openDb();
  const t = db.transaction(storeName, 'readonly');
  return reqToPromise(t.objectStore(storeName).getAllKeys());
}

async function idbDelete(storeName: string, key: IDBValidKey): Promise<void> {
  const db = await openDb();
  const t = db.transaction(storeName, 'readwrite');
  t.objectStore(storeName).delete(key);
  await txDone(t);
}

/** Remove every trace of a deck from IndexedDB (payload + audio + pcm + thumb +
 *  any uncommitted draft — a draft for a deck that no longer exists is garbage). */
async function purgeDeckData(id: string): Promise<void> {
  await Promise.all([
    idbDelete(PAYLOAD_STORE, id).catch(() => {}),
    idbDelete(AUDIO_STORE, id).catch(() => {}),
    idbDelete(PCM_STORE, id).catch(() => {}),
    idbDelete(THUMB_STORE, id).catch(() => {}),
    idbDelete(DRAFT_STORE, id).catch(() => {}),
  ]);
}

// ── drafts: uncommitted edits ────────────────────────────────────────────────

/** Stage an edit. Cheap and idempotent — the studio calls this on a debounce and
 *  on unmount; it never touches the index, so the gallery doesn't reshuffle and
 *  `updatedAt` doesn't move while you're only trying things out. */
export async function saveDeckDraft(draft: DeckDraft): Promise<void> {
  await idbPut(DRAFT_STORE, draft);
}

/** The staged edit for a deck, or null when it's clean (or storage is absent). */
export async function getDeckDraft(id: string): Promise<DeckDraft | null> {
  try {
    return (await idbGet<DeckDraft>(DRAFT_STORE, id)) ?? null;
  } catch {
    return null;
  }
}

/** Throw the staged edit away (Discard, or a Save that just committed it). */
export async function deleteDeckDraft(id: string): Promise<void> {
  await idbDelete(DRAFT_STORE, id).catch(() => {});
}

/** Ids of every deck holding unsaved edits — one read, so the gallery can badge
 *  the affected cards without loading a single payload. */
export async function getDraftIds(): Promise<string[]> {
  try {
    return (await idbGetAllKeys(DRAFT_STORE)).map(String);
  } catch {
    return [];
  }
}

/**
 * Persist an index, enforcing both caps:
 *   1. drop decks past MAX_DECKS (purge their IndexedDB rows entirely), and
 *   2. evict the re-voice PCM of any surviving deck outside the newest
 *      MAX_PCM_DECKS (keep its MP3 + payload; flip hasPcm off).
 * Returns the committed, newest-first list.
 */
async function commitIndex(entries: DeckIndexEntry[]): Promise<DeckIndexEntry[]> {
  const { kept, evicted } = capIndex(entries);
  await Promise.all(evicted.map((id) => purgeDeckData(id)));
  const keep = pcmKeepIds(kept);
  for (const e of kept) {
    if (e.hasPcm && !keep.has(e.id)) {
      await idbDelete(PCM_STORE, e.id).catch(() => {});
      e.hasPcm = false;
    }
  }
  await setIndex(kept);
  return kept;
}

// ── high-level operations (what the component calls) ─────────────────────────

/** Save a brand-new deck: payload + audio (+ pcm + thumbnail), then index it and
 *  make it the current deck. Caller sets `payload.id` (via {@link newDeckId}) so
 *  it can hold the id in component state without a round trip. */
export async function createDeck(input: {
  payload: DeckPayload;
  title: string;
  thumbnail?: string;
  audio: Blob;
  pcm: SectionAudio[] | null;
}): Promise<DeckIndexEntry[]> {
  const now = Date.now();
  const { payload, title, thumbnail, audio, pcm } = input;
  await idbPut(PAYLOAD_STORE, payload);
  await idbPut(AUDIO_STORE, audio, payload.id);
  if (thumbnail) await idbPut(THUMB_STORE, thumbnail, payload.id);
  const hasPcm = !!(pcm && pcm.length);
  if (hasPcm) await idbPut(PCM_STORE, pcm, payload.id);
  const entry = indexEntryFromPayload(payload, { title, createdAt: now, updatedAt: now, thumbnail, hasPcm });
  await setCurrentDeckId(payload.id);
  return commitIndex(upsertIndexEntry(await getIndex(), entry));
}

/** COMMIT a content/design/timing edit: rewrite the payload's mutable fields and
 *  refresh the index entry (title, colours, thumbnail, counts, updatedAt), then
 *  drop the draft — what's staged is now what's saved. Never touches the audio
 *  store; the MP3 is unchanged by these edits. Only ever called for an explicit
 *  Save (or a re-voice, which is itself explicit) — see {@link saveDeckDraft}. */
export async function saveDeckMeta(input: {
  id: string;
  title: string;
  slides: TimedSlide[];
  theme: DeckTheme;
  thumbnail?: string;
  /** Artwork the deck has picked up since it was built (the icon picker resolves
   *  live, without a rebuild). Committed alongside the slides so reopening it —
   *  offline included — draws the icons the user chose rather than re-fetching
   *  them. Merged, never replaced: a keyword the build resolved keeps its icon
   *  even if this save doesn't mention it. */
  icons?: Array<[string, ResolvedIcon | null]>;
}): Promise<DeckIndexEntry[]> {
  const now = Date.now();
  const payload = await idbGet<DeckPayload>(PAYLOAD_STORE, input.id);
  if (!payload) return getIndex();
  const next: DeckPayload = {
    ...payload,
    slides: input.slides,
    theme: input.theme,
    icons: input.icons ? [...new Map([...payload.icons, ...input.icons])] : payload.icons,
  };
  await idbPut(PAYLOAD_STORE, next);
  if (input.thumbnail !== undefined) await idbPut(THUMB_STORE, input.thumbnail, input.id);
  await deleteDeckDraft(input.id);
  const entries = await getIndex();
  const prev = entries.find((e) => e.id === input.id);
  if (!prev) return entries;
  const entry: DeckIndexEntry = {
    ...prev,
    title: input.title,
    updatedAt: now,
    slideCount: next.slides.length,
    styleId: next.theme.styleId,
    colors: { background: next.theme.background, accent: next.theme.accent, foreground: next.theme.foreground },
    thumbnail: input.thumbnail ?? prev.thumbnail,
  };
  return commitIndex(upsertIndexEntry(entries, entry));
}

/** Backfill a deck's gallery bitmap once the icons have rasterised. Deliberately
 *  NOT a save: it writes only the derived thumbnail, leaves the payload and any
 *  draft alone, and does not move `updatedAt` — merely opening an old deck must
 *  not reshuffle the gallery or claim you edited it. */
export async function saveDeckThumbnail(id: string, thumbnail: string): Promise<DeckIndexEntry[]> {
  const entries = await getIndex();
  const prev = entries.find((e) => e.id === id);
  if (!prev) return entries;
  await idbPut(THUMB_STORE, thumbnail, id);
  return commitIndex(entries.map((e) => (e.id === id ? { ...e, thumbnail } : e)));
}

/** Auto-save after a narration re-voice: the MP3, PCM and audio-derived payload
 *  fields all changed. Writes the audio + pcm stores and patches the payload. */
export async function saveDeckAudio(input: {
  id: string;
  slides: TimedSlide[];
  durationSeconds: number;
  audioBytes: number;
  transcript: TranscriptSegment[];
  alignment: AlignmentReport | null;
  audio: Blob;
  pcm: SectionAudio[] | null;
  thumbnail?: string;
}): Promise<DeckIndexEntry[]> {
  const now = Date.now();
  const payload = await idbGet<DeckPayload>(PAYLOAD_STORE, input.id);
  if (!payload) return getIndex();
  const next: DeckPayload = {
    ...payload,
    slides: input.slides,
    durationSeconds: input.durationSeconds,
    audioBytes: input.audioBytes,
    transcript: input.transcript,
    alignment: input.alignment,
  };
  await idbPut(PAYLOAD_STORE, next);
  await idbPut(AUDIO_STORE, input.audio, input.id);
  if (input.thumbnail !== undefined) await idbPut(THUMB_STORE, input.thumbnail, input.id);
  // A re-voice is an explicit, expensive act performed on the state you can see:
  // it commits that state, so nothing is left staged behind the new audio.
  await deleteDeckDraft(input.id);
  const hasPcm = !!(input.pcm && input.pcm.length);
  if (hasPcm) await idbPut(PCM_STORE, input.pcm, input.id);
  else await idbDelete(PCM_STORE, input.id).catch(() => {});
  const entries = await getIndex();
  const prev = entries.find((e) => e.id === input.id);
  if (!prev) return entries;
  const entry: DeckIndexEntry = {
    ...prev,
    updatedAt: now,
    slideCount: next.slides.length,
    durationSeconds: next.durationSeconds,
    audioBytes: next.audioBytes,
    thumbnail: input.thumbnail ?? prev.thumbnail,
    hasPcm,
  };
  return commitIndex(upsertIndexEntry(entries, entry));
}

/**
 * Commit an incremental REBUILD of an existing deck.
 *
 * Between {@link saveDeckMeta} (design/timing edits — payload fields only) and
 * {@link createDeck} (a brand-new deck) there was no way to save the one thing a
 * rebuild produces: a deck whose SOURCE, sections, slides, transcript and audio
 * all moved at once, while it stays the same library entry the user has been
 * working on. Writing it as a new deck would clone the card and orphan the
 * original; writing it through the audio path would leave `source` and `sections`
 * describing the document as it was BEFORE the edit — so the next rebuild would
 * diff against the wrong text and re-write the whole deck.
 *
 * So the payload is replaced WHOLESALE (it is regenerated by `buildToPayload`
 * from the new build) with two facts carried over from the row it replaces: the
 * deck's `createdAt`, because a rebuild is not a new deck, and its title, unless
 * the caller passes a new one. Like a re-voice, this is an explicit, expensive act
 * performed on the state you can see, so it COMMITS and clears the draft.
 */
export async function saveDeckRebuild(input: {
  payload: DeckPayload;
  title?: string;
  audio: Blob;
  pcm: SectionAudio[] | null;
  thumbnail?: string;
}): Promise<DeckIndexEntry[]> {
  const now = Date.now();
  const { payload, audio, pcm, thumbnail } = input;
  await idbPut(PAYLOAD_STORE, payload);
  await idbPut(AUDIO_STORE, audio, payload.id);
  if (thumbnail !== undefined) await idbPut(THUMB_STORE, thumbnail, payload.id);
  const hasPcm = !!(pcm && pcm.length);
  if (hasPcm) await idbPut(PCM_STORE, pcm, payload.id);
  else await idbDelete(PCM_STORE, payload.id).catch(() => {});
  await deleteDeckDraft(payload.id);
  const entries = await getIndex();
  const prev = entries.find((e) => e.id === payload.id);
  const entry = indexEntryFromPayload(payload, {
    title: input.title ?? prev?.title ?? defaultDeckTitle(payload.source, payload.slides),
    createdAt: prev?.createdAt ?? now,
    updatedAt: now,
    thumbnail: thumbnail ?? prev?.thumbnail,
    hasPcm,
  });
  return commitIndex(upsertIndexEntry(entries, entry));
}

/** Rename a deck. Title lives only in the index; keep the deck's position (a
 *  rename is not an edit, so updatedAt is left untouched). */
export async function renameDeck(id: string, title: string): Promise<DeckIndexEntry[]> {
  const entries = await getIndex();
  if (!entries.some((e) => e.id === id)) return entries;
  const clean = title.trim();
  const next = entries.map((e) => (e.id === id ? { ...e, title: clean || e.title } : e));
  // Carry the new name into any staged edit, or resuming that draft would quietly
  // undo the rename.
  if (clean) {
    const draft = await getDeckDraft(id);
    if (draft) await saveDeckDraft({ ...draft, title: clean });
  }
  return commitIndex(next);
}

/** Delete a deck everywhere (index + all IndexedDB stores). Clears the current
 *  pointer if it pointed here. */
export async function deleteDeck(id: string): Promise<DeckIndexEntry[]> {
  await purgeDeckData(id);
  const entries = (await getIndex()).filter((e) => e.id !== id);
  await setIndex(entries);
  if ((await getCurrentDeckId()) === id) await setCurrentDeckId(null);
  return entries;
}

/** Duplicate a deck as a new library entry (a manual "branch"). Copies payload +
 *  audio + pcm + thumbnail — and any staged draft, so a copy of a deck you're
 *  mid-edit on is a copy of what you can SEE — under a fresh id. Does NOT change
 *  the current deck. */
export async function duplicateDeck(id: string, title: string): Promise<DeckIndexEntry[]> {
  const payload = await idbGet<DeckPayload>(PAYLOAD_STORE, id);
  const audio = await idbGet<Blob>(AUDIO_STORE, id);
  if (!payload || !audio) return getIndex();
  const pcm = (await idbGet<SectionAudio[]>(PCM_STORE, id)) ?? null;
  const thumbnail = await idbGet<string>(THUMB_STORE, id);
  const draft = await getDeckDraft(id);
  const now = Date.now();
  const copy: DeckPayload = { ...payload, id: newDeckId() };
  await idbPut(PAYLOAD_STORE, copy);
  if (draft) await saveDeckDraft({ ...draft, id: copy.id, title });
  await idbPut(AUDIO_STORE, audio, copy.id);
  if (thumbnail) await idbPut(THUMB_STORE, thumbnail, copy.id);
  const hasPcm = !!(pcm && pcm.length);
  if (hasPcm) await idbPut(PCM_STORE, pcm, copy.id);
  const entry = indexEntryFromPayload(copy, { title, createdAt: now, updatedAt: now, thumbnail, hasPcm });
  return commitIndex(upsertIndexEntry(await getIndex(), entry));
}

/** Load a deck for the studio: payload + MP3 (+ PCM when still retained), plus
 *  any staged draft so the studio can reopen exactly where you left off — with
 *  those edits still marked unsaved. Returns null if the payload or audio is
 *  missing (a partially-purged / corrupt row). */
/**
 * Write a deck that arrived from ELSEWHERE — a shared `.quiz` course package.
 *
 * WHY THIS IS NOT `createDeck` + `saveDeckAudio`. Those two model the studio's own flow: a
 * deck is created from a build in progress and then given its audio. Here the whole payload
 * already exists, verbatim, and the only thing that must change is its id — so the honest
 * operation is "put this deck in the library under this id", once, atomically.
 *
 * Going through the studio path instead would mean reconstructing a `PresentationBuild`
 * from a payload just to have it flattened straight back, and would leave `source` and
 * `sections` describing something that never happened on this machine.
 *
 * The caller supplies the id (it has minted one and remapped the course to match), so this
 * function does not invent one — an id it chose would have to be plumbed back out, and the
 * remap has already happened by then.
 */
export async function importDeck(input: {
  id: string;
  payload: DeckPayload;
  audio: Blob | null;
  thumbnail?: string;
}): Promise<DeckIndexEntry[]> {
  const now = Date.now();
  // The payload's own id is overwritten: it is the SENDER's key, and everything local keys
  // off the one we were handed.
  const payload: DeckPayload = { ...input.payload, id: input.id };
  await idbPut(PAYLOAD_STORE, payload);
  if (input.audio) await idbPut(AUDIO_STORE, input.audio, input.id);
  if (input.thumbnail) await idbPut(THUMB_STORE, input.thumbnail, input.id);
  // No PCM: the per-section audio is only there to re-voice a deck you are editing, it is
  // tens of megabytes, and an imported deck is a thing you play rather than re-voice. The
  // index entry says `hasPcm: false`, so the narration editor offers a rebuild instead of
  // silently failing.

  const entry = indexEntryFromPayload(payload, {
    // The carried deck keeps the title it had, derived the same way the studio derives it.
    title: defaultDeckTitle(payload.source, payload.slides),
    createdAt: now,
    updatedAt: now,
    thumbnail: input.thumbnail,
    hasPcm: false,
  });
  const { kept, evicted } = capIndex(upsertIndexEntry(await getIndex(), entry));
  await setIndex(kept);
  for (const id of evicted) await purgeDeckData(id);
  return kept;
}

export async function openDeck(id: string): Promise<OpenedDeck | null> {
  const payload = await idbGet<DeckPayload>(PAYLOAD_STORE, id);
  const audio = await idbGet<Blob>(AUDIO_STORE, id);
  if (!payload || !audio) return null;
  const pcm = (await idbGet<SectionAudio[]>(PCM_STORE, id)) ?? null;
  const draft = await getDeckDraft(id);
  return { payload, audio, pcm, draft };
}
