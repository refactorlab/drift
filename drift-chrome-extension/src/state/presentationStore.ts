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
//     most-recent few decks), and `thumb` (the gallery bitmap).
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
const DB_VERSION = 1;
const PAYLOAD_STORE = 'payload';
const AUDIO_STORE = 'audio';
const PCM_STORE = 'pcm';
const THUMB_STORE = 'thumb';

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

/** The full result of opening a deck for the studio. */
export interface OpenedDeck {
  payload: DeckPayload;
  audio: Blob;
  /** null when the PCM was evicted (older deck) — narration re-voice is then off. */
  pcm: SectionAudio[] | null;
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

async function idbDelete(storeName: string, key: IDBValidKey): Promise<void> {
  const db = await openDb();
  const t = db.transaction(storeName, 'readwrite');
  t.objectStore(storeName).delete(key);
  await txDone(t);
}

/** Remove every trace of a deck from IndexedDB (payload + audio + pcm + thumb). */
async function purgeDeckData(id: string): Promise<void> {
  await Promise.all([
    idbDelete(PAYLOAD_STORE, id).catch(() => {}),
    idbDelete(AUDIO_STORE, id).catch(() => {}),
    idbDelete(PCM_STORE, id).catch(() => {}),
    idbDelete(THUMB_STORE, id).catch(() => {}),
  ]);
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

/** Auto-save a content/design/timing edit: rewrite the payload's mutable fields
 *  and refresh the index entry (title, colours, thumbnail, counts, updatedAt).
 *  Never touches the audio store — the MP3 is unchanged by these edits. */
export async function saveDeckMeta(input: {
  id: string;
  title: string;
  slides: TimedSlide[];
  theme: DeckTheme;
  thumbnail?: string;
}): Promise<DeckIndexEntry[]> {
  const now = Date.now();
  const payload = await idbGet<DeckPayload>(PAYLOAD_STORE, input.id);
  if (!payload) return getIndex();
  const next: DeckPayload = { ...payload, slides: input.slides, theme: input.theme };
  await idbPut(PAYLOAD_STORE, next);
  if (input.thumbnail !== undefined) await idbPut(THUMB_STORE, input.thumbnail, input.id);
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

/** Rename a deck. Title lives only in the index; keep the deck's position (a
 *  rename is not an edit, so updatedAt is left untouched). */
export async function renameDeck(id: string, title: string): Promise<DeckIndexEntry[]> {
  const entries = await getIndex();
  if (!entries.some((e) => e.id === id)) return entries;
  const next = entries.map((e) => (e.id === id ? { ...e, title: title.trim() || e.title } : e));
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
 *  audio + pcm + thumbnail under a fresh id. Does NOT change the current deck. */
export async function duplicateDeck(id: string, title: string): Promise<DeckIndexEntry[]> {
  const payload = await idbGet<DeckPayload>(PAYLOAD_STORE, id);
  const audio = await idbGet<Blob>(AUDIO_STORE, id);
  if (!payload || !audio) return getIndex();
  const pcm = (await idbGet<SectionAudio[]>(PCM_STORE, id)) ?? null;
  const thumbnail = await idbGet<string>(THUMB_STORE, id);
  const now = Date.now();
  const copy: DeckPayload = { ...payload, id: newDeckId() };
  await idbPut(PAYLOAD_STORE, copy);
  await idbPut(AUDIO_STORE, audio, copy.id);
  if (thumbnail) await idbPut(THUMB_STORE, thumbnail, copy.id);
  const hasPcm = !!(pcm && pcm.length);
  if (hasPcm) await idbPut(PCM_STORE, pcm, copy.id);
  const entry = indexEntryFromPayload(copy, { title, createdAt: now, updatedAt: now, thumbnail, hasPcm });
  return commitIndex(upsertIndexEntry(await getIndex(), entry));
}

/** Load a deck for the studio: payload + MP3 (+ PCM when still retained). Returns
 *  null if the payload or audio is missing (a partially-purged / corrupt row). */
export async function openDeck(id: string): Promise<OpenedDeck | null> {
  const payload = await idbGet<DeckPayload>(PAYLOAD_STORE, id);
  const audio = await idbGet<Blob>(AUDIO_STORE, id);
  if (!payload || !audio) return null;
  const pcm = (await idbGet<SectionAudio[]>(PCM_STORE, id)) ?? null;
  return { payload, audio, pcm };
}
