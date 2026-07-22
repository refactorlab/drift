// Update-lifecycle state, persisted in chrome.storage.local.
//
// The Chrome update events only fire in the background service worker, so the SW
// WRITES this and the side panel READS it (via useStore). Two independent signals:
//
//   • whatsNew    — onInstalled(reason='update') fired: a newer build is now
//                   running and we haven't shown its release notes yet.
//   • updateReady — onUpdateAvailable fired: Chrome DOWNLOADED a newer build and
//                   is holding it until the extension is idle. We offer a reload.
//
// Kept separate from user Settings (state/settings.ts) on purpose — this is
// machine-managed lifecycle state, not a user preference — but mirrors its exact
// get / patch / onChange shape so the store wiring is identical.

export interface UpdateStatus {
  /** A newer build was installed; its notes are pending. Cleared once viewed. */
  whatsNew?: { previousVersion?: string; version: string };
  /** Chrome downloaded a newer build, applied on reload/restart. Cleared once the
   *  running build already IS that version (see the SW's onInstalled handler). */
  updateReady?: { version: string };
  /** Epoch ms of the last user-initiated "check for updates", for display. */
  lastCheckedAt?: number;
}

const KEY = 'drift:update-status';

export const DEFAULT_UPDATE_STATUS: UpdateStatus = {};

export async function getUpdateStatus(): Promise<UpdateStatus> {
  const data = await chrome.storage.local.get(KEY);
  return { ...DEFAULT_UPDATE_STATUS, ...(data[KEY] as Partial<UpdateStatus> | undefined) };
}

export async function patchUpdateStatus(patch: Partial<UpdateStatus>): Promise<UpdateStatus> {
  const next = { ...(await getUpdateStatus()), ...patch };
  await chrome.storage.local.set({ [KEY]: next });
  return next;
}

export function onUpdateStatusChange(cb: (s: UpdateStatus) => void): () => void {
  const listener = (changes: Record<string, chrome.storage.StorageChange>, area: string) => {
    if (area === 'local' && KEY in changes) {
      cb({ ...DEFAULT_UPDATE_STATUS, ...(changes[KEY].newValue as Partial<UpdateStatus> | undefined) });
    }
  };
  chrome.storage.onChanged.addListener(listener);
  return () => chrome.storage.onChanged.removeListener(listener);
}

/** Drop one field entirely (a merge-patch can't remove a key, so rewrite whole). */
async function clearField(field: keyof UpdateStatus): Promise<void> {
  const cur = await getUpdateStatus();
  if (cur[field] === undefined) return;
  const next = { ...cur };
  delete next[field];
  await chrome.storage.local.set({ [KEY]: next });
}

/** Mark the pending release notes as seen — clears the "what's new" banner. */
export function dismissWhatsNew(): Promise<void> {
  return clearField('whatsNew');
}

/** Dismiss the "update ready — reload" banner without reloading. */
export function dismissUpdateReady(): Promise<void> {
  return clearField('updateReady');
}
