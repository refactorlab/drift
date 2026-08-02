// Persistent library of training courses. Mirrors presentationStore's split, for
// the same reasons and with one addition.
//
//   • chrome.storage.local holds a TINY, newest-first INDEX (one lightweight entry
//     per course: title, dates, unit/question counts, colours, a small poster) plus
//     a CURRENT-course pointer. One cheap read paints the gallery and restores the
//     course you were on.
//   • IndexedDB holds the heavy per-course records in SEPARATE object stores so
//     listing never loads a video: `payload` (the QuizCourse JSON — KB, not MB),
//     `media` (one video Blob per file), `draft` (edits you have NOT saved), and
//     `records` (completed attempts awaiting export).
//
// THE ADDITION: `media` is REF-COUNTED. A 40-minute recording split into five
// chaptered units is one Blob referenced five times, so deleting a unit cannot
// delete the file its four siblings are still playing. presentationStore never
// needed this because a deck owns its audio outright; here the many-to-one is the
// normal case, so the ref count is not an optimisation — it is correctness.
//
// EDITS ARE STAGED. Opening a course to look at it must never change it. Every edit
// lands in `draft` within ~700ms (crash-safe), and the card, the payload and
// `updatedAt` move only on an explicit Save.
//
// The PURE helpers (`indexEntryFrom`, `capIndex`, `upsertEntry`, `mediaRefCounts`)
// carry the decisions and unit-test without a browser; the IndexedDB wrappers stay
// thin. `unlimitedStorage` (already in the manifest) keeps a multi-GB course from
// being evicted.

import { computeContentVersion, questionCount, courseDuration, type QuizCourse } from '../core/quizCourse';
import type { CourseProgress, QuizScore } from '../core/quizRuntime';

// ── keys / limits ────────────────────────────────────────────────────────────

const INDEX_KEY = 'drift:courses:index';
const CURRENT_KEY = 'drift:courses:current';

/** Hard ceiling on saved courses. Oldest (by updatedAt) are purged past this. */
export const MAX_COURSES = 24;

const DB_NAME = 'drift-courses';
const DB_VERSION = 1;
const PAYLOAD_STORE = 'payload';
const MEDIA_STORE = 'media';
const DRAFT_STORE = 'draft';
const RECORD_STORE = 'records';

// ── types ────────────────────────────────────────────────────────────────────

export interface CourseIndexEntry {
  id: string;
  title: string;
  createdAt: number;
  updatedAt: number;
  unitCount: number;
  questionCount: number;
  /** Seconds of video across every unit. */
  durationSeconds: number;
  mediaBytes: number;
  colors: { brand: string; ink: string; surface: string };
  /** Poster of unit 1, for the gallery card. */
  poster?: string;
  /** Units with no blockers — the "4 of 6 ready" counter, cached so the gallery
   *  does not have to load payloads to render a readiness chip. */
  readyUnits: number;
  /** Stamped so a record can be tied to the exact content that produced it. */
  contentVersion: string;
}

/** One stored video. Kept out of `payload` so listing never touches a byte of it. */
export interface StoredMedia {
  id: string;
  blob: Blob;
  name: string;
  mime: string;
  bytes: number;
  duration: number;
  width: number;
  height: number;
  hasAudio: boolean;
  createdAt: number;
}

/** An uncommitted edit. See the header: the saved course only ever changes on Save. */
export interface CourseDraft {
  id: string;
  course: QuizCourse;
  savedAt: number;
}

export interface StoredRecord {
  /** `${courseId}:${finishedAt}` — unique per attempt, sortable, no uuid needed. */
  id: string;
  courseId: string;
  contentVersion: string;
  progress: CourseProgress;
  score: QuizScore;
  finishedAt: number;
}

export interface OpenedCourse {
  course: QuizCourse;
  /** The draft, when one exists — the caller decides whether to resume it. */
  draft: CourseDraft | null;
}

// ── pure helpers ─────────────────────────────────────────────────────────────

/** Newest first, by `updatedAt`. The gallery's only ordering. */
export function sortCourses(entries: CourseIndexEntry[]): CourseIndexEntry[] {
  return [...entries].sort((a, b) => b.updatedAt - a.updatedAt);
}

/** Trim to MAX_COURSES, returning what stays and what must be purged. */
export function capIndex(entries: CourseIndexEntry[], max = MAX_COURSES): { keep: CourseIndexEntry[]; drop: CourseIndexEntry[] } {
  const sorted = sortCourses(entries);
  return { keep: sorted.slice(0, max), drop: sorted.slice(max) };
}

/** The gallery card for a course. Everything cheap, nothing heavy. */
export function indexEntryFrom(course: QuizCourse, extra: { mediaBytes: number; readyUnits: number; poster?: string }): CourseIndexEntry {
  return {
    id: course.id,
    title: course.title || 'Untitled training',
    createdAt: course.createdAt,
    updatedAt: course.updatedAt,
    unitCount: course.units.length,
    questionCount: questionCount(course),
    durationSeconds: Math.round(courseDuration(course)),
    mediaBytes: extra.mediaBytes,
    colors: { brand: course.theme.brand, ink: course.theme.ink, surface: course.theme.surface },
    poster: extra.poster ?? course.units[0]?.poster,
    readyUnits: extra.readyUnits,
    contentVersion: course.contentVersion,
  };
}

export function upsertEntry(entries: CourseIndexEntry[], entry: CourseIndexEntry): CourseIndexEntry[] {
  const without = entries.filter((e) => e.id !== entry.id);
  return sortCourses([entry, ...without]);
}

/**
 * How many times each `mediaId` is referenced across every course.
 *
 * THE FUNCTION THE REF COUNT LIVES IN, and the reason it takes ALL courses rather
 * than one: the same file can legitimately back units in two different courses
 * (duplicate a course, then edit one). Counting within a single course would delete
 * a Blob the duplicate is still playing.
 */
export function mediaRefCounts(courses: QuizCourse[]): Map<string, number> {
  const counts = new Map<string, number>();
  const bump = (id: string | undefined) => {
    if (!id) return;
    counts.set(id, (counts.get(id) ?? 0) + 1);
  };
  for (const course of courses) {
    for (const unit of course.units) {
      if (unit.video?.kind === 'stored') bump(unit.video.mediaId);
      if (unit.video?.kind === 'deck') bump(unit.video.renderedMediaId);
    }
  }
  return counts;
}

/** Media ids stored but referenced by nothing — safe to delete. */
export function orphanMedia(storedIds: string[], courses: QuizCourse[]): string[] {
  const counts = mediaRefCounts(courses);
  return storedIds.filter((id) => !counts.has(id));
}

// ── chrome.storage: the index ───────────────────────────────────────────────

/** Guarded so a bare test render degrades to empty rather than throwing. */
function storage(): chrome.storage.LocalStorageArea | null {
  return typeof chrome !== 'undefined' && chrome.storage?.local ? chrome.storage.local : null;
}

export async function getCourseIndex(): Promise<CourseIndexEntry[]> {
  const s = storage();
  if (!s) return [];
  const data = await s.get(INDEX_KEY);
  return sortCourses((data[INDEX_KEY] as CourseIndexEntry[] | undefined) ?? []);
}

async function setCourseIndex(entries: CourseIndexEntry[]): Promise<void> {
  await storage()?.set({ [INDEX_KEY]: entries });
}

export async function getCurrentCourseId(): Promise<string | null> {
  const s = storage();
  if (!s) return null;
  const data = await s.get(CURRENT_KEY);
  return (data[CURRENT_KEY] as string | null | undefined) ?? null;
}

export async function setCurrentCourseId(id: string | null): Promise<void> {
  await storage()?.set({ [CURRENT_KEY]: id });
}

/** Subscribe to index changes, so a second open panel (or the player tab) editing
 *  the library is reflected without a reload. */
export function onCourseIndexChange(cb: (entries: CourseIndexEntry[]) => void): () => void {
  if (typeof chrome === 'undefined' || !chrome.storage?.onChanged) return () => {};
  const handler = (changes: Record<string, chrome.storage.StorageChange>, area: string) => {
    if (area === 'local' && changes[INDEX_KEY]) {
      cb(sortCourses((changes[INDEX_KEY].newValue as CourseIndexEntry[] | undefined) ?? []));
    }
  };
  chrome.storage.onChanged.addListener(handler);
  return () => chrome.storage.onChanged.removeListener(handler);
}

// ── IndexedDB ────────────────────────────────────────────────────────────────

let dbPromise: Promise<IDBDatabase> | null = null;

function openDb(): Promise<IDBDatabase> {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      // `payload`, `media`, `draft` and `records` all key themselves by `id`, so a
      // put is a single call with no separate key argument.
      if (!db.objectStoreNames.contains(PAYLOAD_STORE)) db.createObjectStore(PAYLOAD_STORE, { keyPath: 'id' });
      if (!db.objectStoreNames.contains(MEDIA_STORE)) db.createObjectStore(MEDIA_STORE, { keyPath: 'id' });
      if (!db.objectStoreNames.contains(DRAFT_STORE)) db.createObjectStore(DRAFT_STORE, { keyPath: 'id' });
      if (!db.objectStoreNames.contains(RECORD_STORE)) {
        const store = db.createObjectStore(RECORD_STORE, { keyPath: 'id' });
        // Records are read per course ("show me who completed this training"), never
        // as one global list, so the index is on courseId.
        store.createIndex('byCourse', 'courseId');
      }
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

async function idbPut(storeName: string, value: unknown): Promise<void> {
  const db = await openDb();
  const t = db.transaction(storeName, 'readwrite');
  t.objectStore(storeName).put(value);
  await txDone(t);
}

async function idbGet<T>(storeName: string, key: IDBValidKey): Promise<T | undefined> {
  const db = await openDb();
  const t = db.transaction(storeName, 'readonly');
  return reqToPromise(t.objectStore(storeName).get(key) as IDBRequest<T | undefined>);
}

async function idbGetAll<T>(storeName: string): Promise<T[]> {
  const db = await openDb();
  const t = db.transaction(storeName, 'readonly');
  return reqToPromise(t.objectStore(storeName).getAll() as IDBRequest<T[]>);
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

// ── media ────────────────────────────────────────────────────────────────────

/** Store a video and return its id. Ids are content-independent (a fresh uuid), so
 *  uploading the same file twice stores it twice — deduplicating would need a hash
 *  of every byte, which for a 2 GB file costs more than the disk it saves. */
export async function putMedia(media: Omit<StoredMedia, 'createdAt'>): Promise<string> {
  await idbPut(MEDIA_STORE, { ...media, createdAt: Date.now() });
  return media.id;
}

export async function getMedia(id: string): Promise<StoredMedia | null> {
  return (await idbGet<StoredMedia>(MEDIA_STORE, id)) ?? null;
}

/** A playable URL for a stored video. The caller MUST revoke it (the runtime does,
 *  on unit change) or a long session leaks a Blob URL per video watched. */
export async function mediaUrl(id: string): Promise<string | null> {
  const media = await getMedia(id);
  return media ? URL.createObjectURL(media.blob) : null;
}

export async function listMediaIds(): Promise<string[]> {
  return (await idbGetAllKeys(MEDIA_STORE)).map(String);
}

/**
 * Delete media nothing references any more.
 *
 * Deliberately a SWEEP over every course rather than a decrement on delete: a
 * decrement has to be right at every call site forever, and one missed path leaks
 * gigabytes silently. A sweep is O(courses) over a few KB of payloads and cannot be
 * wrong. It runs after any structural edit.
 */
export async function collectOrphanMedia(): Promise<{ deleted: string[]; freedBytes: number }> {
  const [ids, payloads] = await Promise.all([listMediaIds(), idbGetAll<QuizCourse>(PAYLOAD_STORE)]);
  const drafts = await idbGetAll<CourseDraft>(DRAFT_STORE);
  // Drafts count as referrers: a video referenced only by an unsaved edit must
  // survive, or discarding the tab loses the upload.
  const courses = [...payloads, ...drafts.map((d) => d.course)];
  const orphans = orphanMedia(ids, courses);
  let freed = 0;
  for (const id of orphans) {
    const media = await getMedia(id);
    freed += media?.bytes ?? 0;
    await idbDelete(MEDIA_STORE, id).catch(() => {});
  }
  return { deleted: orphans, freedBytes: freed };
}

/** Total bytes of the media a course references. */
export async function courseMediaBytes(course: QuizCourse): Promise<number> {
  const ids = new Set<string>();
  for (const unit of course.units) {
    if (unit.video?.kind === 'stored') ids.add(unit.video.mediaId);
    if (unit.video?.kind === 'deck' && unit.video.renderedMediaId) ids.add(unit.video.renderedMediaId);
  }
  let total = 0;
  for (const id of ids) total += (await getMedia(id))?.bytes ?? 0;
  return total;
}

// ── save / open ──────────────────────────────────────────────────────────────

/**
 * Commit a course: payload + index entry + `contentVersion`, and drop the draft.
 *
 * The ONE place a saved course changes. `readyUnits` is passed in rather than
 * recomputed so this module does not have to import the validator (and so the
 * caller's already-rendered readiness is what the card shows — no chance of the
 * badge disagreeing with the panel).
 */
export async function saveCourse(course: QuizCourse, readyUnits: number): Promise<CourseIndexEntry[]> {
  const now = Date.now();
  const stamped: QuizCourse = { ...course, contentVersion: computeContentVersion(course), updatedAt: now };
  const mediaBytes = await courseMediaBytes(stamped);
  await idbPut(PAYLOAD_STORE, stamped);
  await deleteDraft(stamped.id);

  const entry = indexEntryFrom(stamped, { mediaBytes, readyUnits });
  const { keep, drop } = capIndex(upsertEntry(await getCourseIndex(), entry));
  await setCourseIndex(keep);
  for (const gone of drop) await purgeCourseData(gone.id);
  // Purging a course can orphan its videos.
  if (drop.length) await collectOrphanMedia();
  await setCurrentCourseId(stamped.id);
  return keep;
}

export async function openCourse(id: string): Promise<OpenedCourse | null> {
  const course = await idbGet<QuizCourse>(PAYLOAD_STORE, id);
  if (!course) return null;
  const draft = await getDraft(id);
  return { course, draft };
}

export async function deleteCourse(id: string): Promise<CourseIndexEntry[]> {
  const remaining = (await getCourseIndex()).filter((e) => e.id !== id);
  await setCourseIndex(remaining);
  await purgeCourseData(id);
  await collectOrphanMedia();
  if ((await getCurrentCourseId()) === id) await setCurrentCourseId(remaining[0]?.id ?? null);
  return remaining;
}

export async function renameCourse(id: string, title: string): Promise<CourseIndexEntry[]> {
  const course = await idbGet<QuizCourse>(PAYLOAD_STORE, id);
  if (course) await idbPut(PAYLOAD_STORE, { ...course, title, updatedAt: Date.now() });
  const entries = (await getCourseIndex()).map((e) => (e.id === id ? { ...e, title, updatedAt: Date.now() } : e));
  const sorted = sortCourses(entries);
  await setCourseIndex(sorted);
  return sorted;
}

/**
 * Copy a course.
 *
 * Unit and question IDS ARE PRESERVED, and media is shared rather than copied. That
 * is the right trade: the copy's questions are the same questions (so an item
 * analysis across both is meaningful), and duplicating a 2 GB video to try a
 * different colour would be absurd. The ref count is what makes sharing safe.
 */
export async function duplicateCourse(id: string, newId: string, title: string): Promise<CourseIndexEntry[]> {
  const course = await idbGet<QuizCourse>(PAYLOAD_STORE, id);
  if (!course) return getCourseIndex();
  const now = Date.now();
  const copy: QuizCourse = { ...course, id: newId, title, createdAt: now, updatedAt: now };
  return saveCourse(copy, copy.units.length);
}

async function purgeCourseData(id: string): Promise<void> {
  await Promise.all([idbDelete(PAYLOAD_STORE, id).catch(() => {}), idbDelete(DRAFT_STORE, id).catch(() => {})]);
}

// ── drafts ───────────────────────────────────────────────────────────────────

export async function saveDraft(course: QuizCourse): Promise<void> {
  await idbPut(DRAFT_STORE, { id: course.id, course, savedAt: Date.now() } satisfies CourseDraft);
}

export async function getDraft(id: string): Promise<CourseDraft | null> {
  return (await idbGet<CourseDraft>(DRAFT_STORE, id)) ?? null;
}

export async function deleteDraft(id: string): Promise<void> {
  await idbDelete(DRAFT_STORE, id).catch(() => {});
}

export async function getDraftIds(): Promise<string[]> {
  return (await idbGetAllKeys(DRAFT_STORE)).map(String);
}

// ── records ──────────────────────────────────────────────────────────────────

/** Store a completed attempt. Never overwrites: the id carries `finishedAt`, so two
 *  runs by the same person are two rows — which is what an audit trail means. */
export async function putRecord(record: Omit<StoredRecord, 'id'>): Promise<void> {
  await idbPut(RECORD_STORE, { ...record, id: `${record.courseId}:${record.finishedAt}` });
}

export async function getRecords(courseId?: string): Promise<StoredRecord[]> {
  const all = await idbGetAll<StoredRecord>(RECORD_STORE);
  const filtered = courseId ? all.filter((r) => r.courseId === courseId) : all;
  return filtered.sort((a, b) => b.finishedAt - a.finishedAt);
}

// ── storage pressure ─────────────────────────────────────────────────────────

export interface StorageEstimate {
  usedBytes: number;
  quotaBytes: number;
  fraction: number;
}

/** How full the origin's storage is. The banner threshold lives in the UI; this just
 *  reports. Returns null where the API is absent rather than guessing. */
export async function storageEstimate(): Promise<StorageEstimate | null> {
  if (typeof navigator === 'undefined' || !navigator.storage?.estimate) return null;
  const est = await navigator.storage.estimate();
  const used = est.usage ?? 0;
  const quota = est.quota ?? 0;
  return { usedBytes: used, quotaBytes: quota, fraction: quota ? used / quota : 0 };
}
