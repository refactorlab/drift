// Persisted user settings + onboarding flag, stored in chrome.storage.local.

export type ThemePref = 'system' | 'dark' | 'light';

/** The WASM scanner dependency that has been acquired + recorded on this device. */
export interface ScannerMeta {
  /** Version of the static drift profiler the wasm was built from (e.g. "0.8.0"). */
  version: string;
  /** Wasm byte size, for display + sanity. */
  bytes: number;
  /** Where it came from: the packaged build, or a remote URL (latest). */
  source: 'bundled' | 'remote';
  acquiredAt: number;
}

/** The Kokoro TTS engine assets acquired + recorded on this device (the audio
 *  counterpart of {@link ScannerMeta}; see core/ttsStore.ts). */
export interface TtsMeta {
  /** Version tag of the staged sherpa-onnx + Kokoro engine bundle. */
  version: string;
  /** Glue byte size (or advertised model size), for display + sanity. */
  bytes: number;
  source: 'bundled' | 'remote';
  acquiredAt: number;
}

/** The in-browser LLM brain (Qwen via WebLLM) acquired on this device. Unlike
 *  the scanner/TTS the model lives in IndexedDB (WebLLM's own cache), so this is
 *  just the "the user downloaded it" record + version tag (model id). */
export interface BrainMeta {
  /** WebLLM model id (e.g. Qwen2.5-1.5B-Instruct-q4f16_1-MLC). */
  version: string;
  /** Advertised model size in bytes, for display. */
  bytes: number;
  source: 'remote';
  acquiredAt: number;
}

export interface Settings {
  onboarded: boolean;
  askBeforeActing: boolean;
  theme: ThemePref;
  /** Acquired scanner dependency (set during onboarding / on version change). */
  scanner?: ScannerMeta;
  /**
   * Optional override: fetch the scanner wasm + meta from this base URL instead
   * of the packaged build — the hook for "always use the latest". When unset,
   * the bundled scanner is used.
   */
  scannerUrl?: string;
  /** Acquired Kokoro voice engine (set on first synthesis / version change). */
  tts?: TtsMeta;
  /** Remote base URL for the Kokoro engine assets (counterpart of scannerUrl). */
  ttsUrl?: string;
  /** Whether the live scan also synthesises a spoken summary. Default on. */
  ttsEnabled?: boolean;
  /** Kokoro voice name for the spoken summary (default af_heart). */
  ttsVoice?: string;
  /** Whether the change-impact diagram plays soft reveal ticks in TEXT mode. Default
   *  on. (Voice mode always plays them — the diagram rides along with the spoken
   *  walkthrough — so this only gates the typed experience.) */
  graphSoundEnabled?: boolean;
  /** Acquired in-browser LLM brain (set when the user downloads the model). */
  brain?: BrainMeta;
  /** Custom system prompt / persona for the chat brain (optional override). */
  persona?: string;
  /** Which chat brain to use: 'local' = on-device Qwen/WebLLM (default); 'ollama' =
   *  a LOCAL Ollama server; 'gemini-live' = the Gemini API (BYO key) — text chat
   *  (via geminiBrain.ts) PLUS native voice (STT+TTS) that REPLACES Whisper+Kokoro
   *  (see geminiLiveController.ts). The retired standalone 'gemini' (text + cascade
   *  voice) is migrated to 'gemini-live' on read (see {@link normalizeSettings}). */
  brainMode?: 'local' | 'ollama' | 'gemini-live';
  /** BYO Gemini API key (free tier — aistudio.google.com). Stored locally in
   *  chrome.storage; never bundled or committed. */
  geminiApiKey?: string;
  /** Gemini model id (defaults to a free-tier Flash; see geminiBrain.ts). */
  geminiModel?: string;
  /** Gemini Live model for native voice (defaults to DEFAULT_GEMINI_LIVE_MODEL;
   *  see geminiLiveController.ts). Only used by the 'gemini-live' voice path. */
  geminiLiveModel?: string;
  /** Base URL of the local Ollama server (default http://localhost:11434; see
   *  ollamaBrain.ts). Nothing is downloaded — the weights live in the user's Ollama. */
  ollamaBaseUrl?: string;
  /** The installed Ollama model to use (chosen from /api/tags in Settings). */
  ollamaModel?: string;
  /** Presentation build — OVERHEATING GUARD. After this many heavy units (slides
   *  written + audio batches), the build pauses to let the GPU cool. 0 disables.
   *  Default 50. See GenerationGovernor. */
  deckCooldownEvery?: number;
  /** How long each cooldown lasts, seconds. Default 45. */
  deckCooldownSeconds?: number;
  /** Presentation narration — silence (ms) inserted after each spoken sentence, a
   *  pacing beat between sentences. Default {@link DEFAULT_SENTENCE_PAUSE_MS} (1000ms,
   *  a full second); 0 turns it off (and speeds up synthesis). See
   *  ttsBatch.sentencePauseMs. */
  deckSentencePauseMs?: number;
  /** Presentation REBUILD scope — how much of a finished deck a rebuild is allowed
   *  to re-author when the document has been edited: 'changes' (keep every matched
   *  slide, re-voice what moved), 'redraw' (also re-write edited sections' slides),
   *  or 'full' (build the document from scratch). Default 'changes'. See
   *  core/rebuildPlan.RebuildPolicy. */
  deckRebuildScope?: 'changes' | 'redraw' | 'full';
  /** Presentation icons — the icon names most recently picked, newest first.
   *  Offered at the top of the picker so a deck can hold one visual language
   *  without hunting the same icon out of 1700 twice. Capped (see IconPicker). */
  deckRecentIcons?: string[];
}

export const DEFAULT_SETTINGS: Settings = {
  onboarded: false,
  askBeforeActing: true,
  theme: 'light',
};

const KEY = 'drift:settings';

/** Forward-migrate a loaded settings object so retired values keep working. The
 *  standalone 'gemini' brain (text + Whisper/Kokoro cascade voice) was folded into
 *  the unified 'gemini-live' (text + native voice) — same key, one fewer option — so
 *  an existing 'gemini' user lands on 'gemini-live' instead of silently falling back
 *  to the on-device brain. */
function normalizeSettings(s: Settings): Settings {
  if ((s.brainMode as string) === 'gemini') s.brainMode = 'gemini-live';
  return s;
}

export async function getSettings(): Promise<Settings> {
  const data = await chrome.storage.local.get(KEY);
  return normalizeSettings({ ...DEFAULT_SETTINGS, ...(data[KEY] as Partial<Settings> | undefined) });
}

export async function patchSettings(patch: Partial<Settings>): Promise<Settings> {
  const next = { ...(await getSettings()), ...patch };
  await chrome.storage.local.set({ [KEY]: next });
  return next;
}

export function onSettingsChange(cb: (s: Settings) => void): () => void {
  const listener = (
    changes: Record<string, chrome.storage.StorageChange>,
    area: string,
  ) => {
    if (area === 'local' && KEY in changes) {
      cb(normalizeSettings({ ...DEFAULT_SETTINGS, ...(changes[KEY].newValue as Partial<Settings> | undefined) }));
    }
  };
  chrome.storage.onChanged.addListener(listener);
  return () => chrome.storage.onChanged.removeListener(listener);
}
