// "Generate presentation" — the Playground's second tool.
//
// Reuses the Text-to-Speech tool's engine wholesale: the deck's narration is the
// SAME `synthesizeToMp3` batch pipeline, the same Kokoro voice, the same MP3.
// The presentation layer adds three things on top: sectioning, a slide per
// section written by the on-device brain, and an offset-exact merge of the two
// so the slides change on cue.
//
// Flow: paste/upload → tune granularity → Build → edit in the studio → export
// (MP4/WebM with narration, the MP3, the timed transcript, or the deck JSON).
//
// ── Layout ──────────────────────────────────────────────────────────────────
// The panel is ONE JOB AT A TIME, because it is a ~400px-wide side panel with a
// single axis of scroll. Two rules keep it that way:
//
//   1. Compose and Studio are different screens, not two halves of one page.
//      Once a deck exists the build form collapses to a one-line summary; it can
//      be reopened AND re-closed, so reopening it to change the voice is not a
//      one-way door back into a wall of inputs.
//   2. Inside the Studio, the panels that used to stack — edit the slide, export
//      the deck — are TABS. Stacked, they put ~23 controls in one scroll and
//      pushed the export row (the thing the user came for) below the fold. Tabs
//      make them peers: whichever you want is one click, never a scroll.
//
// Everything visual still lives behind the Design button, at whichever scope the
// user picks. Text here, look there — see SlideEditor's header for why.

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { getSharedTtsProvider } from '../../core/ttsEngine';
import { isTtsAvailable, downloadTts } from '../../core/ttsStore';
import { KOKORO_VOICE_SID, DEFAULT_VOICE } from '../../core/ttsProvider';
import { getSharedBrain } from '../../core/brainEngine';
import { isBrainAvailable } from '../../core/brainStore';
import {
  buildPresentation,
  toDeckJson,
  toFullJson,
  type BuildProgress,
  type PresentationBuild,
} from '../../core/buildPresentation';
import {
  DEFAULT_BATCH_CHARS,
  DEFAULT_BATCH_TOKENS,
  DEFAULT_SENTENCE_PAUSE_MS,
  clampSentencePauseMs,
  type SplitMode,
  type BatchProgress,
} from '../../core/ttsBatch';
import { exportDeckVideo, type VideoProgress } from '../../core/slideVideo';
import { exportDeckVideoFast, canExportFast } from '../../core/slideVideoFast';
import { STAGE_WIDTH, STAGE_HEIGHT, type TimedSlide } from '../../core/slideRender';
import { DEFAULT_THEME, applyVisualStyle, type DeckTheme } from '../../core/slideTheme';
import { formatTimecode } from '../../core/slideTiming';
import { buildSlideCues } from '../../core/slideChoreography';
import { setSlideEnd, addSlideAfter, removeSlide, normalizeTimeline } from '../../core/slideTimeline';
import { splitSlideByHighlights, type HighlightSpan } from '../../core/slideSplit';
import { buildTimedTranscript, toChapterVtt } from '../../core/timedTranscript';
import { splitMarkdownSections } from '../../core/markdownSections';
import { getSettings, patchSettings } from '../../state/settings';
import { saveTextFile } from '../../core/saveFile';
import { DeckStage } from './DeckStage';
import { SlideEditor } from './SlideEditor';
import { DesignStudio } from './DesignStudio';
import { NarrationEditor } from './NarrationEditor';
import { DocumentOutline } from './DocumentOutline';
import { useRenderAssets } from './useRenderAssets';
import { refineSlide } from '../../core/presentation';
import { applyNarrationEdits, type NarrationEdit } from '../../core/narrationEdit';
import { Segmented, Tabs, tabPanelId, ProgressBar, Toggle } from '../../ui/controls';
import {
  DownloadIcon,
  PencilIcon,
  FileTextIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  FilmIcon,
  ThermometerIcon,
  SnowflakeIcon,
  PauseIcon,
  PlayIcon,
  CheckCircleIcon,
  WarningIcon,
  VolumeIcon,
  SparkleIcon,
  CheckIcon,
  PresentationIcon,
} from '../../ui/icons';
import { GenerationGovernor, type GovernorSnapshot } from '../../core/generationGovernor';
import { StylePicker } from './StylePicker';
import {
  AUTO_STYLE_ID,
  DEFAULT_STYLE_ID,
  autoSelectStyle,
  pickStyleForContent,
  chooseDesignWithBrain,
  getVisualStyle,
} from '../../core/slideStyles';
import { PresentationLibrary } from './PresentationLibrary';
import { renderDeckThumbnail } from './deckThumbnail';
import {
  getIndex,
  getCurrentDeckId,
  setCurrentDeckId,
  createDeck,
  saveDeckMeta,
  saveDeckAudio,
  renameDeck,
  deleteDeck,
  duplicateDeck,
  openDeck,
  onIndexChange,
  newDeckId,
  defaultDeckTitle,
  type DeckIndexEntry,
} from '../../state/presentationStore';
import { buildToPayload, hydrateDeck } from '../../state/presentationSerialize';

type Status = 'idle' | 'model' | 'building' | 'ready' | 'error';

/** Which studio panel is showing. Export leads: it is the terminal action, and
 *  defaulting to it means the deck's whole point is never behind a click. */
type StudioTab = 'export' | 'slide' | 'narration';

const SOURCE_OPTIONS = [
  { id: 'paste', label: 'Paste markdown' },
  { id: 'file', label: 'Upload file' },
] as const;

const SPLIT_OPTIONS = [
  { id: 'char', label: 'Fast · chars', hint: 'Character budget — quickest to synthesise' },
  { id: 'token', label: 'Precise · tokens', hint: 'BPE-token budget (tiktoken) — tighter fit to the model window' },
  { id: 'sentence', label: 'Smart · sentences', hint: 'Sentence boundaries — slides change on a natural pause' },
] as const;

const STUDIO_TABS = [
  {
    id: 'export',
    label: (
      <>
        <DownloadIcon size={14} /> Export
      </>
    ),
  },
  {
    id: 'slide',
    label: (
      <>
        <PencilIcon size={14} /> Slide
      </>
    ),
  },
  {
    id: 'narration',
    label: (
      <>
        <VolumeIcon size={14} /> Narration
      </>
    ),
  },
] as const;

/** Section token budget → how many slides you get. The labels are what the user
 *  actually cares about; the numbers are the sectioner's `maxTokens`. */
const GRANULARITY = [
  { id: 'fine', label: 'Many short slides', tokens: 120, hardBreakLevel: 2 },
  { id: 'balanced', label: 'Balanced', tokens: 250, hardBreakLevel: 2 },
  { id: 'coarse', label: 'Few long slides', tokens: 500, hardBreakLevel: 1 },
] as const;

/** Stable empty icon set for "no deck built yet" — allocating this inline would
 *  hand `useRenderAssets` a new Map identity on every render. */
const NO_ICONS = new Map<string, never>();

/** Rough spoken pace, matching the TTS tool's estimate: ~15 chars per second. */
const CHARS_PER_SEC = 15;

/** Above this, running the real sectioner on every keystroke would jank the
 *  textarea (it tokenises the whole document), so we approximate instead. The
 *  exact split still runs at build time. */
const EXACT_SPLIT_LIMIT = 20_000;

/** Past this much narration, a real-time video export stops being something you
 *  wait around for — worth saying so BEFORE the click, not after. */
const LONG_EXPORT_SECONDS = 10 * 60;

/** Overheating guard defaults: cool for 45s after every 50 heavy units. Both are
 *  user-editable; 0 units disables the automatic cooldown (manual pause stays). */
const DEFAULT_COOLDOWN_EVERY = 50;
const DEFAULT_COOLDOWN_SECONDS = 45;

function fmtClock(sec: number): string {
  const m = Math.round(sec / 60);
  return m >= 60 ? `${Math.floor(m / 60)}h ${m % 60}m` : `${m}m`;
}

function looksLikeText(file: File): boolean {
  return /\.(txt|md|markdown|text|mdx|rst)$/i.test(file.name) || file.type.startsWith('text/') || file.type === '';
}

function fmtBytes(n: number): string {
  return n >= 1024 * 1024 ? `${(n / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`;
}

export function PresentationTool() {
  // ── Input ────────────────────────────────────────────────────────────
  const [inputMode, setInputMode] = useState<'paste' | 'file'>('paste');
  const [text, setText] = useState('');
  const [fileName, setFileName] = useState<string | null>(null);
  const [dragOver, setDragOver] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);

  // ── Build options ────────────────────────────────────────────────────
  const [granularity, setGranularity] = useState<(typeof GRANULARITY)[number]['id']>('balanced');
  const [useBrain, setUseBrain] = useState(true);
  const [brainReady, setBrainReady] = useState(false);
  const [voice, setVoice] = useState(DEFAULT_VOICE);
  const [speed, setSpeed] = useState(1);
  // Smart/sentence, as everywhere else. It matters MORE here than in the plain
  // TTS tool: every batch is a transcript segment, and segment starts are what
  // the slide timeline is cut on. Sentence boundaries (abbreviation- and
  // decimal-aware) therefore mean slides change on a natural pause instead of
  // mid-clause.
  const [splitMode, setSplitMode] = useState<SplitMode>('sentence');
  // Silence after each spoken sentence — a pacing beat. Default 1000ms (a full
  // second); a smaller value tightens the gap between sentences. 0 turns it off AND
  // restores the faster multi-sentence batching (see ttsBatch.sentencePauseMs). Persisted.
  const [sentencePauseMs, setSentencePauseMs] = useState(DEFAULT_SENTENCE_PAUSE_MS);

  // ── Build state ──────────────────────────────────────────────────────
  const [status, setStatus] = useState<Status>('idle');
  const [prog, setProg] = useState<BuildProgress | null>(null);
  const [modelPct, setModelPct] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [build, setBuild] = useState<PresentationBuild | null>(null);

  // ── Studio state ─────────────────────────────────────────────────────
  const [slides, setSlides] = useState<TimedSlide[]>([]);
  const [theme, setTheme] = useState<DeckTheme>({ ...DEFAULT_THEME, styleId: AUTO_STYLE_ID });
  const [activeIndex, setActiveIndex] = useState(0);
  const [designOpen, setDesignOpen] = useState(false);
  const [setupOpen, setSetupOpen] = useState(true);
  const [studioTab, setStudioTab] = useState<StudioTab>('export');
  const [advancedOpen, setAdvancedOpen] = useState(false);

  // ── Narration editor state ───────────────────────────────────────────
  // The playhead lifted out of DeckStage so the karaoke rows can follow it, and
  // a nonce'd seek request so a karaoke line / outline click can jump the deck to
  // an exact time (finer than a slide boundary).
  const [playheadSeconds, setPlayheadSeconds] = useState(0);
  const [seekRequest, setSeekRequest] = useState<{ seconds: number; nonce: number } | null>(null);
  const seekNonce = useRef(0);
  const seekTo = useCallback((seconds: number) => {
    seekNonce.current += 1;
    setSeekRequest({ seconds, nonce: seekNonce.current });
  }, []);
  // A narration Apply (re-synthesis + re-time) in flight — its own controller and
  // progress, kept apart from the build's so "cancel THIS" is unambiguous.
  const [applying, setApplying] = useState(false);
  const [applyProg, setApplyProg] = useState<BatchProgress | null>(null);
  const applyAbortRef = useRef<AbortController | null>(null);
  // Split-from-highlights: the AI writes each new slide's title/headline/bullets
  // from its span text. Deterministic slides appear instantly; this tracks the
  // async AI pass that upgrades them, so the studio can show progress + Cancel.
  const [splitProg, setSplitProg] = useState<{ current: number; total: number } | null>(null);
  const splitAbortRef = useRef<AbortController | null>(null);
  // The synthesis params the CURRENT deck was built with, captured at build time
  // so a re-synth batches — and paces — a section exactly like the rest of the
  // deck even if the setup sliders have since moved. Voice rides on the build.
  const synthParamsRef = useRef<{ speed: number; mode: SplitMode; sentencePauseMs: number }>({
    speed: 1,
    mode: 'sentence',
    sentencePauseMs: DEFAULT_SENTENCE_PAUSE_MS,
  });

  // ── Overheating guard ────────────────────────────────────────────────
  // Pause + a periodic cooldown so a long build doesn't cook the laptop. The
  // interval/duration are the user's to change and persist across sessions.
  const [cooldownEvery, setCooldownEvery] = useState(DEFAULT_COOLDOWN_EVERY);
  const [cooldownSeconds, setCooldownSeconds] = useState(DEFAULT_COOLDOWN_SECONDS);
  const [governorSnap, setGovernorSnap] = useState<GovernorSnapshot | null>(null);
  // One governor for the panel's lifetime; reset per build. The onChange feeds a
  // snapshot into state so the cooldown countdown and pause status render live.
  const governorRef = useRef<GenerationGovernor | null>(null);
  if (!governorRef.current) {
    governorRef.current = new GenerationGovernor({
      cooldownEvery: DEFAULT_COOLDOWN_EVERY,
      cooldownMs: DEFAULT_COOLDOWN_SECONDS * 1000,
      onChange: setGovernorSnap,
    });
  }

  // ── Export state ─────────────────────────────────────────────────────
  const [videoProg, setVideoProg] = useState<VideoProgress | null>(null);
  // The canvas the exporter records from is created DETACHED, never mounted.
  // A 1280×720 element inside the scrolling panel inflates its scroll region
  // (`.pg` sets overflow-y:auto, which makes overflow-x compute to auto too),
  // which pushed the export actions out of reach. Both the WebCodecs and the
  // MediaRecorder paths work fine on a canvas that was never in the document.
  const exportCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const getExportCanvas = () => {
    if (!exportCanvasRef.current) {
      const el = document.createElement('canvas');
      el.width = STAGE_WIDTH;
      el.height = STAGE_HEIGHT;
      exportCanvasRef.current = el;
    }
    return exportCanvasRef.current;
  };

  // One controller per JOB, not one for the panel. Build and export can't
  // overlap in today's UI, but sharing a ref means whichever finishes second
  // nulls a controller the other may still need — a bug that only appears when
  // someone adds a third async action. Separate refs cost nothing and make
  // "cancel THIS" unambiguous.
  const buildAbortRef = useRef<AbortController | null>(null);
  const exportAbortRef = useRef<AbortController | null>(null);
  const audioUrlRef = useRef<string | null>(null);
  const [audioUrl, setAudioUrl] = useState<string>('');

  // ── Library / persistence ──────────────────────────────────────────────────
  // The whole point of this feature: a built deck is saved to a library the
  // moment it exists and on every edit, so switching the inner tab (which
  // UNMOUNTS this panel) or closing the side panel never loses it — and any past
  // deck can be reopened, replayed and re-edited. See state/presentationStore.
  const [savedDecks, setSavedDecks] = useState<DeckIndexEntry[]>([]);
  /** The library entry this studio is currently editing (null = unsaved/fresh). */
  const [deckId, setDeckId] = useState<string | null>(null);
  const [deckTitle, setDeckTitle] = useState<string>('');
  /** When true, the gallery owns the panel instead of the builder/studio. */
  const [showLibrary, setShowLibrary] = useState(false);
  /** Guards actions while an open/restore is mid-flight. */
  const [libraryBusy, setLibraryBusy] = useState(false);
  /** Blocks the first paint until the mount-time restore has resolved, so a
   *  returning user lands straight on their deck rather than flashing the hero. */
  const [restoring, setRestoring] = useState(true);
  /** Bumped to start playback from the top (a "Play" click in the library). */
  const [autoplayNonce, setAutoplayNonce] = useState(0);
  /** Signature of what auto-save-meta last persisted (title+slides+theme), so an
   *  idle re-render or the restore itself never triggers a redundant write. */
  const savedSigRef = useRef<string>('');
  /** The deck id a non-null thumbnail was last captured for — lets the first
   *  post-build save fill the thumbnail in once the icons have rasterised. */
  const thumbDeckRef = useRef<string | null>(null);
  /** Always points at the latest `persistDeckMeta` closure, so the unmount
   *  handler (whose effect has `[]` deps and would otherwise capture stale state)
   *  can flush the final edit. This is what makes "edit, then switch tab within
   *  the debounce window" not lose the last change. */
  const persistRef = useRef<() => Promise<void>>(async () => {});

  // Every placed image across the deck, flattened to just (id, src) so decoding
  // is keyed on the picture — not on the position/size a drag rewrites each
  // frame. Memoised on `slides` so a slide edit refreshes it but an idle render
  // doesn't hand useRenderAssets a new array identity every pass.
  const slideImageRefs = useMemo(
    () => slides.flatMap((s) => (s.images ?? []).map((im) => ({ id: im.id, src: im.src }))),
    [slides],
  );
  const assets = useRenderAssets(build?.icons ?? NO_ICONS, theme, slideImageRefs);
  const busy = status === 'building' || status === 'model';
  const exporting = videoProg !== null;

  useEffect(() => {
    void getSettings().then((s) => {
      setVoice(s.ttsVoice ?? DEFAULT_VOICE);
      if (typeof s.deckCooldownEvery === 'number') setCooldownEvery(Math.max(0, s.deckCooldownEvery));
      if (typeof s.deckCooldownSeconds === 'number') setCooldownSeconds(Math.max(0, s.deckCooldownSeconds));
      if (typeof s.deckSentencePauseMs === 'number') setSentencePauseMs(clampSentencePauseMs(s.deckSentencePauseMs));
    });
    void isBrainAvailable().then((ok) => {
      setBrainReady(ok);
      // Don't silently promise AI slides we can't deliver — default to the
      // deterministic builder when no brain is installed.
      if (!ok) setUseBrain(false);
    });
  }, []);

  // Unmounting the panel (switching tools, closing the side panel) must stop the
  // work, not orphan it: a build or export left running keeps a worker and the
  // GPU busy for a result that now has nowhere to go.
  useEffect(
    () => () => {
      buildAbortRef.current?.abort();
      exportAbortRef.current?.abort();
      applyAbortRef.current?.abort();
      if (audioUrlRef.current) URL.revokeObjectURL(audioUrlRef.current);
    },
    [],
  );

  // ── Library / persistence helpers ──────────────────────────────────────────

  /** Structural signature of what auto-save-meta persists. Computed only inside
   *  the debounce (never per render), so stringifying the whole deck is fine. */
  function deckSignature(s: TimedSlide[], th: DeckTheme, title: string): string {
    return JSON.stringify({ title, th, s });
  }

  /** Reset the studio to an empty builder, releasing the current audio URL. The
   *  previously-open deck stays saved in the library — this only clears the view. */
  function clearStudio() {
    if (audioUrlRef.current) {
      URL.revokeObjectURL(audioUrlRef.current);
      audioUrlRef.current = null;
    }
    setAudioUrl('');
    setBuild(null);
    setSlides([]);
    setText('');
    setFileName(null);
    setTheme({ ...DEFAULT_THEME, styleId: AUTO_STYLE_ID });
    setActiveIndex(0);
    setStatus('idle');
    setError(null);
    setDeckId(null);
    setDeckTitle('');
    setSetupOpen(true);
    savedSigRef.current = '';
    thumbDeckRef.current = null;
  }

  /** "New presentation": save any pending edit to the current deck, then clear
   *  the studio and drop into the builder. The old deck stays in the library. */
  function startNew() {
    void persistDeckMeta().finally(() => {
      clearStudio();
      void setCurrentDeckId(null);
      setShowLibrary(false);
    });
  }

  /** Load a saved deck into the studio: reconstruct the build, hydrate every bit
   *  of state, swap the audio URL, mark it current. `play` starts it from the top.
   *  A stale/corrupt entry is dropped rather than left dangling in the gallery. */
  async function restoreDeck(
    id: string,
    opts?: { play?: boolean; silent?: boolean },
    knownEntries?: DeckIndexEntry[],
  ) {
    setLibraryBusy(true);
    try {
      // Flush any un-debounced edit to the CURRENTLY-open deck before we swap it
      // out — persistDeckMeta reads the still-current closure state. No-op at
      // mount (no deck open yet) and when nothing changed.
      await persistDeckMeta();
      const opened = await openDeck(id);
      if (!opened) {
        setSavedDecks(await deleteDeck(id));
        if (!opts?.silent) setError('That presentation could not be loaded — it may have been cleared.');
        setShowLibrary(true);
        return;
      }
      const h = hydrateDeck(opened);
      if (audioUrlRef.current) URL.revokeObjectURL(audioUrlRef.current);
      const url = URL.createObjectURL(h.build.audio);
      audioUrlRef.current = url;
      setAudioUrl(url);

      setBuild(h.build);
      setSlides(h.slides);
      setTheme(h.theme);
      setText(h.source.text);
      setFileName(h.source.fileName);
      setVoice(h.settings.voice);
      setSpeed(h.settings.speed);
      setSplitMode(h.settings.splitMode);
      setSentencePauseMs(clampSentencePauseMs(h.settings.sentencePauseMs));
      setGranularity(GRANULARITY.find((g) => g.id === h.settings.granularity)?.id ?? 'balanced');
      // The brain-availability effect corrects this to false if no brain is installed.
      setUseBrain(h.settings.useBrain);
      synthParamsRef.current = h.synthParams;

      const entry = (knownEntries ?? savedDecks).find((d) => d.id === id);
      const title = entry?.title ?? defaultDeckTitle(h.source, h.slides);
      setDeckId(id);
      setDeckTitle(title);
      setActiveIndex(0);
      setStatus('ready');
      setSetupOpen(false);
      setStudioTab('export');
      setDesignOpen(false);
      setShowLibrary(false);
      setError(null);
      await setCurrentDeckId(id);

      // Prime the guards so the restore itself doesn't re-save; a record with no
      // stored thumbnail (older deck) still regenerates one on the next tick.
      savedSigRef.current = deckSignature(h.slides, h.theme, title);
      thumbDeckRef.current = entry?.thumbnail ? id : null;

      if (opts?.play) setAutoplayNonce((n) => n + 1);
    } catch (e) {
      if (!opts?.silent) setError(`Couldn't load that presentation: ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setLibraryBusy(false);
    }
  }

  /** Persist a content/design/timing edit (never the audio). Debounced by the
   *  effect below; a no-op when nothing meaningful changed and a thumbnail exists. */
  async function persistDeckMeta() {
    const id = deckId;
    if (!id) return;
    const sig = deckSignature(slides, theme, deckTitle);
    const needThumb = thumbDeckRef.current !== id;
    if (sig === savedSigRef.current && !needThumb) return;
    const thumb = slides[0] ? renderDeckThumbnail(slides[0], assets) ?? undefined : undefined;
    savedSigRef.current = sig;
    if (thumb != null) thumbDeckRef.current = id;
    try {
      setSavedDecks(await saveDeckMeta({ id, title: deckTitle, slides, theme, thumbnail: thumb }));
    } catch {
      /* a failed autosave must never interrupt the edit */
    }
  }
  // Keep the flush ref pointing at the current closure every render.
  persistRef.current = persistDeckMeta;

  // ── Gallery actions ────────────────────────────────────────────────────────
  function handleRename(id: string, title: string) {
    if (id === deckId) setDeckTitle(title); // the open deck's autosave persists it
    void renameDeck(id, title).then(setSavedDecks);
  }
  function handleDuplicate(id: string) {
    const src = savedDecks.find((d) => d.id === id);
    const title = `${src?.title ?? 'Presentation'} copy`.slice(0, 80);
    setLibraryBusy(true);
    void duplicateDeck(id, title)
      .then(setSavedDecks)
      .finally(() => setLibraryBusy(false));
  }
  function handleDelete(id: string) {
    void deleteDeck(id).then((list) => {
      setSavedDecks(list);
      if (id === deckId) {
        clearStudio();
        void setCurrentDeckId(null);
      }
    });
  }

  // Restore the library index + the last-open deck on mount. This is what makes a
  // tab switch (which unmounted us) seamless — come back and the deck is exactly
  // where it was.
  useEffect(() => {
    let active = true;
    void (async () => {
      try {
        const [idx, current] = await Promise.all([getIndex(), getCurrentDeckId()]);
        if (!active) return;
        setSavedDecks(idx);
        if (current && idx.some((d) => d.id === current)) {
          await restoreDeck(current, { silent: true }, idx);
        } else {
          setShowLibrary(idx.length > 0);
        }
      } catch {
        /* storage unavailable — fall through to a plain builder */
      } finally {
        if (active) setRestoring(false);
      }
    })();
    const off = onIndexChange((entries) => {
      if (active) setSavedDecks(entries);
    });
    return () => {
      active = false;
      off();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Auto-save latest state: debounce content/design/timing edits to the open deck
  // (meta + thumbnail). Audio-changing edits save through their own path. Runs
  // only for a saved deck in the ready studio, never during the mount restore.
  useEffect(() => {
    if (!deckId || status !== 'ready' || restoring) return;
    const handle = window.setTimeout(() => void persistDeckMeta(), 700);
    return () => window.clearTimeout(handle);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [deckId, status, restoring, slides, theme, deckTitle, assets]);

  // Flush the pending edit on UNMOUNT — switching the inner tab or closing the
  // side panel unmounts this panel and would otherwise cancel the debounced save,
  // losing the last change. persistDeckMeta self-guards, so this is a no-op when
  // nothing is pending. Best-effort on a full panel close; reliable on tab switch
  // (the JS realm survives, so the IndexedDB write completes).
  useEffect(() => () => void persistRef.current(), []);

  function loadFile(file: File) {
    if (!looksLikeText(file)) {
      setError(`"${file.name}" doesn't look like a text or markdown file.`);
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      setText(typeof reader.result === 'string' ? reader.result : '');
      setFileName(file.name);
      setInputMode('file');
      setError(null);
    };
    reader.onerror = () => setError(`Couldn't read "${file.name}".`);
    reader.readAsText(file);
  }

  async function ensureVoiceModel(signal: AbortSignal) {
    if (await isTtsAvailable()) return;
    setStatus('model');
    setModelPct(0);
    // The signal goes to downloadTts itself, not just to this callback: guarding
    // only the setState would leave Cancel looking like it worked while ~92 MB
    // kept arriving in the background.
    await downloadTts(
      (p) => {
        if (signal.aborted) return;
        setModelPct(p.fraction != null ? Math.round(p.fraction * 100) : null);
      },
      undefined,
      signal,
    );
  }

  async function generate() {
    if (!text.trim()) {
      setError('Add a document (or paste some markdown) first.');
      return;
    }
    setError(null);
    setProg(null);
    setModelPct(null);
    const ac = new AbortController();
    buildAbortRef.current = ac;
    setStatus('building');

    try {
      await ensureVoiceModel(ac.signal);
      if (ac.signal.aborted) throw new DOMException('Aborted', 'AbortError');
      setStatus('building');
      setModelPct(null);

      const brain = useBrain && brainReady ? await getSharedBrain() : null;
      const g = GRANULARITY.find((x) => x.id === granularity)!;

      // Fresh governor per build, seeded from the current (persisted) settings,
      // so pause/resume and the cooldown reflect exactly what the user set. The
      // ref lets the Pause button reach THIS build's governor.
      const governor = new GenerationGovernor({
        cooldownEvery,
        cooldownMs: cooldownSeconds * 1000,
        onChange: setGovernorSnap,
      });
      governorRef.current = governor;

      // Auto-select resolves HERE, against the finished document rather than
      // against whatever had been typed when the picker was last looked at.
      // AUTO-SELECT: ONE AI call decides the whole design — style AND colour
      // effect — both from the curated catalogues. With a brain it chooses;
      // without one it falls back to the keyword table / seeded hash for the
      // style and no effect, so an offline build still gets a stable design.
      // The concrete style + effect are applied so the render is deterministic;
      // styleId stays AUTO so a later rebuild re-picks for changed text.
      let deckStyle = getVisualStyle(theme.styleId ?? DEFAULT_STYLE_ID);
      // Capture the resolved theme so the SAVE below records what was actually
      // built, not the stale pre-auto-select `theme` closure (setTheme is async).
      let resolvedTheme: DeckTheme = theme;
      if (theme.styleId === AUTO_STYLE_ID) {
        setProg({ phase: 'sections', message: 'Choosing the design…', fraction: 0 });
        const design = await chooseDesignWithBrain(text, brain, ac.signal);
        deckStyle = design.style;
        resolvedTheme = {
          ...applyVisualStyle(theme, design.style),
          colorEffectId: design.colorEffect.id,
          styleId: AUTO_STYLE_ID,
        };
        setTheme(resolvedTheme);
      }
      if (ac.signal.aborted) throw new DOMException('Aborted', 'AbortError');

      const result = await buildPresentation({
        markdown: text,
        ttsProvider: getSharedTtsProvider(),
        brain,
        style: deckStyle,
        sectionTokens: g.tokens,
        hardBreakLevel: g.hardBreakLevel,
        voice,
        speed,
        ttsMode: splitMode,
        sentencePauseMs,
        signal: ac.signal,
        governor,
        onProgress: setProg,
      });

      if (audioUrlRef.current) URL.revokeObjectURL(audioUrlRef.current);
      const url = URL.createObjectURL(result.audio);
      audioUrlRef.current = url;
      setAudioUrl(url);

      // Remember exactly how this deck was voiced, so a later per-slide re-synth
      // (the narration editor) matches its batching + pace.
      synthParamsRef.current = { speed, mode: splitMode, sentencePauseMs };

      setBuild(result);
      setSlides(result.slides);
      setActiveIndex(0);
      setStatus('ready');
      setSetupOpen(false); // hand the panel over to the studio
      setStudioTab('export');
      void patchSettings({ ttsVoice: voice });

      // Save the finished deck to the library right away, so switching the inner
      // tab (which unmounts this panel) can't lose it. The thumbnail fills in on
      // the next tick once the icons rasterise — see the auto-save effect.
      const id = newDeckId();
      const title = defaultDeckTitle({ text, fileName }, result.slides);
      setDeckId(id);
      setDeckTitle(title);
      savedSigRef.current = deckSignature(result.slides, resolvedTheme, title);
      thumbDeckRef.current = null; // force the first autosave to capture a thumbnail
      try {
        const payload = buildToPayload({
          id,
          build: result,
          slides: result.slides,
          theme: resolvedTheme,
          source: { text, fileName },
          settings: { granularity, useBrain, voice, speed, splitMode, sentencePauseMs },
          synthParams: synthParamsRef.current,
        });
        setSavedDecks(await createDeck({ payload, title, audio: result.audio, pcm: result.perSection ?? null }));
      } catch (err) {
        // A save failure must not sink the build — the deck still works in-memory.
        console.warn('Could not save the presentation to the library:', err);
      }
    } catch (e) {
      if (e instanceof DOMException && e.name === 'AbortError') {
        setStatus(build ? 'ready' : 'idle');
        setProg(null);
      } else {
        setError(e instanceof Error ? e.message : String(e));
        setStatus('error');
      }
    } finally {
      buildAbortRef.current = null;
      setGovernorSnap(null); // clear the cooldown/pause status once the build ends
    }
  }

  function cancelBuild() {
    buildAbortRef.current?.abort();
  }

  /** Pause/resume the running build (writing + audio). The abort still cancels;
   *  this only holds the work so the machine can cool without losing progress. */
  function togglePause() {
    const gov = governorRef.current;
    if (!gov) return;
    if (gov.isPaused()) gov.resume();
    else gov.pause();
  }

  /** Persist the overheating-guard settings as the user edits them. Clamped so a
   *  blank or negative field can never mean "cool forever" or a negative wait. */
  function updateCooldownEvery(n: number) {
    const v = Math.max(0, Math.floor(Number.isFinite(n) ? n : 0));
    setCooldownEvery(v);
    void patchSettings({ deckCooldownEvery: v });
  }
  function updateCooldownSeconds(n: number) {
    const v = Math.max(0, Math.floor(Number.isFinite(n) ? n : 0));
    setCooldownSeconds(v);
    void patchSettings({ deckCooldownSeconds: v });
  }
  /** Persist the sentence pause as the user edits it, clamped to the same
   *  [0, MAX] range the synthesiser enforces so the UI and the audio agree. */
  function updateSentencePause(n: number) {
    const v = clampSentencePauseMs(n);
    setSentencePauseMs(v);
    void patchSettings({ deckSentencePauseMs: v });
  }

  function cancelExport() {
    exportAbortRef.current?.abort();
  }

  function baseName(): string {
    return (fileName ? fileName.replace(/\.[^.]+$/, '') : 'presentation').replace(/[^\w.-]+/g, '_').slice(0, 60) || 'presentation';
  }

  function patchSlide(patch: Partial<TimedSlide>) {
    setSlides((prev) =>
      prev.map((s, i) => {
        if (i !== activeIndex) return s;
        const next = { ...s, ...patch };
        // Re-choreograph on EDIT rather than patching the existing cues. Editing
        // a bullet changes the text the anchor matched on, and adding or removing
        // one shifts every cue key after it — a patched map would leave the new
        // text riding the old text's cue, which is exactly the desync this
        // feature exists to remove. The recompute is a few string scans.
        return build ? { ...next, cues: buildSlideCues(next, build.transcript) } : next;
      }),
    );
  }

  // ── Manual timeline editing ──────────────────────────────────────────────
  // The slide switch-times and the slide COUNT are the user's to control, layered
  // over the audio-derived defaults. The audio is never touched — these change
  // only WHEN a slide changes (setSlideEnd) and HOW MANY there are (add/remove).
  // The deck total is the audio length; every edit keeps the deck a gapless
  // partition of [0, total] (see slideTimeline), so preview + export follow for
  // free.
  const deckTotal = build?.durationSeconds ?? (slides.length ? slides[slides.length - 1].end : 0);

  /** Set when the ACTIVE slide hands over to the next (its transition timestamp). */
  function setActiveSlideEnd(seconds: number) {
    setSlides((prev) => setSlideEnd(prev, activeIndex, seconds, deckTotal));
  }
  /** Insert a blank, silent slide after the active one, and select it. */
  function addSlideAfterActive() {
    setSlides((prev) => addSlideAfter(prev, activeIndex, deckTotal).slides);
    setActiveIndex((i) => i + 1);
  }
  /** Remove the active slide (never the last one); keep the selection in range. */
  function removeActiveSlide() {
    setSlides((prev) => removeSlide(prev, activeIndex, deckTotal));
    setActiveIndex((i) => Math.max(0, Math.min(i, slides.length - 2)));
  }
  // Restoring audio-synced timing is only meaningful while the deck still maps
  // 1:1 to the built one — once a slide is added or removed there is no built
  // counterpart to copy back from.
  const canResetTimings = !!build && slides.length === build.slides.length;
  function resetTimings() {
    if (!build || slides.length !== build.slides.length) return;
    setSlides((prev) =>
      prev.map((s, i) => ({
        ...s,
        start: build.slides[i].start,
        end: build.slides[i].end,
        duration: build.slides[i].duration,
      })),
    );
  }

  /** Split the active slide into itself + one child per highlighted span of its
   *  raw source text. The audio is untouched — children subdivide the parent's
   *  on-screen window (see core/slideSplit). Content is written deterministically
   *  from each span (instant, offline); any child can then be AI-refined via the
   *  Refine control. Cues are recomputed for the new slides; the deck is
   *  re-normalised so it stays a gapless partition. */
  async function splitActiveSlide(spans: HighlightSpan[]) {
    const parent = slides[activeIndex];
    if (!parent || spans.length === 0 || splitProg) return;
    const idx = Math.max(0, slides.indexOf(parent));

    // 1) DETERMINISTIC children first — instant, and RENDER-SAFE. They take the
    //    plain 'bullet-list' layout (title + bullets) rather than inheriting a
    //    demanding parent layout like big-stat/process-flow, whose draw code can
    //    throw on arbitrary fragment content and kill the render loop (the "play
    //    stopped working after a split" bug). The AI may pick a better layout next.
    const children = splitSlideByHighlights(
      parent,
      spans,
      (text) => {
        const lines = text.split('\n').map((l) => l.trim()).filter(Boolean);
        const strip = (l: string) => l.replace(/^[#>\-*\d.\s]+/, '').replace(/\*\*/g, '').trim();
        const title = (strip(lines[0] ?? '') || 'New slide').slice(0, 80);
        const bullets = lines.slice(1).map(strip).filter(Boolean).slice(0, 4);
        return { title, headline: '', bullets, iconKeywords: [], layout: 'bullet-list' };
      },
      { transcript: build?.transcript },
    );
    const withCues = (arr: TimedSlide[]): TimedSlide[] =>
      build
        ? arr.map((s, i) => (i >= idx && i < idx + children.length ? { ...s, cues: buildSlideCues(s, build.transcript) } : s))
        : arr;

    let working = withCues(normalizeTimeline([...slides.slice(0, idx), ...children, ...slides.slice(idx + 1)], deckTotal));
    setSlides(working);
    setActiveIndex(idx + 1); // reveal the first new slide

    // 2) AI PASS — the brain writes each new slide's title, headline, bullets and
    //    layout from its span text (reusing refineSlide, the same writer the
    //    Refine control uses). Deterministic result stands if there's no brain or
    //    a slide fails; a fresh AbortController lets Cancel/unmount stop it.
    const brain = useBrain && brainReady ? await getSharedBrain() : null;
    if (!brain) return;
    const n = children.length - 1; // the NEW slides (excluding the re-windowed parent)
    if (n <= 0) return;
    const ac = new AbortController();
    splitAbortRef.current = ac;
    setSplitProg({ current: 0, total: n });
    const INSTRUCTION =
      'Rewrite this into a clear presentation slide: a short punchy title, a one-line headline, and 2–4 concise bullet points capturing the key ideas. Stay faithful to the text.';
    try {
      for (let k = 0; k < n; k++) {
        if (ac.signal.aborted) break;
        setSplitProg({ current: k + 1, total: n });
        const childIdx = idx + 1 + k;
        const child = working[childIdx];
        if (!child) continue;
        try {
          const { content } = await refineSlide(child, INSTRUCTION, brain, { signal: ac.signal });
          const next: TimedSlide = {
            ...child,
            title: content.title,
            headline: content.headline,
            bullets: content.bullets,
            iconKeywords: content.iconKeywords,
            layout: content.layout,
          };
          const cued = build ? { ...next, cues: buildSlideCues(next, build.transcript) } : next;
          working = working.map((s, i) => (i === childIdx ? cued : s));
          setSlides(working);
        } catch {
          /* keep the deterministic slide for this one */
        }
      }
    } finally {
      setSplitProg(null);
      splitAbortRef.current = null;
    }
  }

  /** Re-voice the active slide from a narration edit, and re-time the WHOLE deck.
   *  Runs the planner's targeted re-synth + reassembly through a fresh governor
   *  (so it cools like a build), then swaps the result in atomically — a failure
   *  or cancel leaves the current deck untouched. See narrationEdit.ts. */
  async function applyNarration(edit: NarrationEdit) {
    if (!build || !build.perSection?.length) return;
    const idx = activeIndex; // capture: a slow apply must not retarget on slide switch
    const ac = new AbortController();
    applyAbortRef.current = ac;
    setApplying(true);
    setApplyProg(null);
    setError(null);
    const governor = new GenerationGovernor({
      cooldownEvery,
      cooldownMs: cooldownSeconds * 1000,
      onChange: setGovernorSnap,
    });
    governorRef.current = governor;
    try {
      const result = await applyNarrationEdits({
        perSection: build.perSection,
        slides,
        edits: new Map([[idx, edit]]),
        provider: getSharedTtsProvider(),
        // Voice rides on the build; speed + mode + sentence pause are what the deck
        // was voiced with, so a re-voiced slide paces identically to its neighbours.
        ttsOptions: {
          voice: build.voice,
          speed: synthParamsRef.current.speed,
          mode: synthParamsRef.current.mode,
          sentencePauseMs: synthParamsRef.current.sentencePauseMs,
        },
        governor,
        signal: ac.signal,
        onProgress: setApplyProg,
      });
      // Atomic swap of the whole downstream chain — audio, timings, transcript,
      // cues, retained PCM — so nothing is left pointing at the pre-edit deck.
      if (audioUrlRef.current) URL.revokeObjectURL(audioUrlRef.current);
      const url = URL.createObjectURL(result.audio);
      audioUrlRef.current = url;
      setAudioUrl(url);
      setBuild((prev) =>
        prev
          ? {
              ...prev,
              slides: result.slides,
              audio: result.audio,
              audioBytes: result.audioBytes,
              durationSeconds: result.durationSeconds,
              transcript: result.transcript,
              perSection: result.perSection,
              alignment: result.alignment,
            }
          : prev,
      );
      setSlides(result.slides);

      // Persist the re-voiced deck: the MP3, PCM and audio-derived fields all
      // changed, so this goes through the audio-save path (not the meta debounce).
      if (deckId) {
        const thumb = result.slides[0] ? renderDeckThumbnail(result.slides[0], assets) ?? undefined : undefined;
        savedSigRef.current = deckSignature(result.slides, theme, deckTitle); // pre-empt a duplicate meta save
        if (thumb != null) thumbDeckRef.current = deckId;
        try {
          setSavedDecks(
            await saveDeckAudio({
              id: deckId,
              slides: result.slides,
              durationSeconds: result.durationSeconds,
              audioBytes: result.audioBytes,
              transcript: result.transcript,
              alignment: result.alignment ?? null,
              audio: result.audio,
              pcm: result.perSection ?? null,
              thumbnail: thumb,
            }),
          );
        } catch (err) {
          console.warn('Could not save the re-voiced narration to the library:', err);
        }
      }
    } catch (e) {
      if (!(e instanceof DOMException && e.name === 'AbortError')) {
        setError(`Couldn't update the narration: ${e instanceof Error ? e.message : String(e)}`);
      }
    } finally {
      setApplying(false);
      setApplyProg(null);
      setGovernorSnap(null);
      applyAbortRef.current = null;
    }
  }

  /** Refine the active slide with the brain: apply the new CONTENT to the preview
   *  immediately and return the new spoken script (which the editor queues for
   *  Apply). Never throws — a failure, a missing brain, or a cancel just leaves
   *  the slide as it was and returns null. */
  async function refineActiveSlide(instruction: string): Promise<string | null> {
    const idx = activeIndex;
    const slide = slides[idx];
    if (!slide || !(useBrain && brainReady)) return null;
    try {
      const brain = await getSharedBrain();
      const { content, narration } = await refineSlide(slide, instruction, brain, {});
      // Live-apply the on-screen content to THIS slide (by captured index, so a
      // slow refine can't patch whichever slide the user selected meanwhile).
      setSlides((prev) =>
        prev.map((s, i) => {
          if (i !== idx) return s;
          const next = {
            ...s,
            title: content.title,
            headline: content.headline,
            bullets: content.bullets,
            iconKeywords: content.iconKeywords,
            layout: content.layout,
          };
          return build ? { ...next, cues: buildSlideCues(next, build.transcript) } : next;
        }),
      );
      return narration;
    } catch {
      return null;
    }
  }

  async function exportVideo() {
    if (!build) return;
    const ac = new AbortController();
    exportAbortRef.current = ac;
    setError(null);
    setVideoProg({ fraction: 0, message: 'Starting…', seconds: 0 });
    try {
      const args = {
        canvas: getExportCanvas(),
        slides,
        assets,
        audio: build.audio,
        signal: ac.signal,
        onProgress: setVideoProg,
      };
      // WebCodecs encodes far faster than real time; the MediaRecorder path is
      // only a fallback for browsers that can't. Fall back on a genuine encoder
      // failure too — but never on a user cancel.
      let res;
      if (await canExportFast()) {
        try {
          res = await exportDeckVideoFast(args);
        } catch (e) {
          if (e instanceof DOMException && e.name === 'AbortError') throw e;
          setVideoProg({ fraction: 0, message: 'Fast encoder failed — falling back to real-time…', seconds: 0 });
          res = await exportDeckVideo(args);
        }
      } else {
        res = await exportDeckVideo(args);
      }
      await saveTextFile({
        suggestedName: `${baseName()}.${res.extension}`,
        data: res.blob,
        mime: res.mimeType,
        description: res.extension.toUpperCase() + ' video',
        extensions: [`.${res.extension}`],
      });
    } catch (e) {
      if (!(e instanceof DOMException && e.name === 'AbortError')) {
        setError(`Video export failed: ${e instanceof Error ? e.message : String(e)}`);
      }
    } finally {
      setVideoProg(null);
      exportAbortRef.current = null;
    }
  }

  async function download(kind: 'mp3' | 'transcript' | 'chapters' | 'deck' | 'full') {
    if (!build) return;
    try {
      if (kind === 'mp3') {
        await saveTextFile({
          suggestedName: `${baseName()}.mp3`,
          data: build.audio,
          mime: 'audio/mpeg',
          description: 'MP3 audio',
          extensions: ['.mp3'],
        });
        return;
      }
      if (kind === 'transcript') {
        // Merge the SLIDE timeline into the word timeline: every segment now
        // carries the slide on screen while it plays, and the deck's slides ride
        // along as chapters. Built from the LIVE slides, so edited titles export.
        const timed = buildTimedTranscript(slides, build.transcript, build.durationSeconds);
        const json = {
          source: fileName ?? 'pasted text',
          voice: build.voice,
          durationSeconds: build.durationSeconds,
          slideCount: timed.slideCount,
          segmentCount: timed.segmentCount,
          // The slide timeline — start/end/title per slide, as chapters.
          slides: timed.slides,
          // The word timeline — each segment tagged with its on-screen slide.
          segments: timed.segments,
        };
        await saveTextFile({
          suggestedName: `${baseName()}.transcript.json`,
          data: JSON.stringify(json, null, 2),
          mime: 'application/json',
          description: 'Transcript JSON (slide-synced)',
          extensions: ['.json'],
        });
        return;
      }
      if (kind === 'chapters') {
        // WebVTT chapter track for the slides — drop it beside the MP4 for a
        // clickable "jump to slide N" seek bar in any standard player.
        const timed = buildTimedTranscript(slides, build.transcript, build.durationSeconds);
        await saveTextFile({
          suggestedName: `${baseName()}.chapters.vtt`,
          data: toChapterVtt(timed),
          mime: 'text/vtt',
          description: 'Slide chapters (WebVTT)',
          extensions: ['.vtt'],
        });
        return;
      }
      if (kind === 'full') {
        await saveTextFile({
          suggestedName: `${baseName()}.slides.json`,
          data: JSON.stringify(toFullJson({ ...build, slides }, slides, theme, fileName ?? 'pasted text'), null, 2),
          mime: 'application/json',
          description: 'Full slides JSON',
          extensions: ['.json'],
        });
        return;
      }
      await saveTextFile({
        suggestedName: `${baseName()}.deck.json`,
        data: JSON.stringify(toDeckJson({ ...build, slides }, fileName ?? 'pasted text'), null, 2),
        mime: 'application/json',
        description: 'Deck JSON',
        extensions: ['.json'],
      });
    } catch (e) {
      setError(`Couldn't save the file: ${e instanceof Error ? e.message : String(e)}`);
    }
  }

  const chars = text.length;

  // What Auto would choose for THIS document. Recomputed as the user types so
  // the picker's Auto card can name its suggestion honestly — and memoised on
  // the text, because both the keyword scan and the hash walk the string.
  const autoPicked = useMemo(() => autoSelectStyle(text, pickStyleForContent(text)), [text]);
  const aiCount = useMemo(() => slides.filter((s) => s.fromBrain).length, [slides]);
  // Unmounted rather than CSS-hidden once a deck exists: a `display:none` form
  // still ships its inputs to the DOM, and hidden-but-present fields are a
  // liability for keyboard and screen-reader users.
  const setupVisible = !(build && status === 'ready' && !setupOpen);

  // Up-front cost estimate. A long document means a long narration, and export
  // records in real time — so surface the scale before the user commits to it.
  const estimate = useMemo(() => {
    if (!chars) return null;
    const g = GRANULARITY.find((x) => x.id === granularity)!;
    const slideCount =
      chars <= EXACT_SPLIT_LIMIT
        ? splitMarkdownSections(text, { maxTokens: g.tokens, hardBreakLevel: g.hardBreakLevel }).length
        : Math.max(1, Math.round(chars / 4 / g.tokens));
    return { slideCount, seconds: Math.round(chars / CHARS_PER_SEC), exact: chars <= EXACT_SPLIT_LIMIT };
  }, [text, chars, granularity]);

  return (
    <div className="pg-panel">
      {showLibrary ? (
        <PresentationLibrary
          decks={savedDecks}
          currentId={deckId}
          busy={libraryBusy}
          onNew={startNew}
          onOpen={(id) => void restoreDeck(id)}
          onPlay={(id) => void restoreDeck(id, { play: true })}
          onRename={handleRename}
          onDuplicate={handleDuplicate}
          onDelete={handleDelete}
        />
      ) : (
        <>
      {/* A slim bar to reach the saved-deck gallery from anywhere in the builder
          or studio, plus a "Saved" cue so the persistence is legible. */}
      <div className="pv-topbar">
        <button
          className="pv-lib-btn"
          onClick={() => setShowLibrary(true)}
          title="Your saved presentations"
        >
          <PresentationIcon size={15} /> Library{savedDecks.length ? ` · ${savedDecks.length}` : ''}
        </button>
        {deckId && (
          <span className="pv-saved-hint" title="Auto-saved to your library">
            <CheckIcon size={13} /> Saved
          </span>
        )}
      </div>

      {/* First-run hero — the identity moment. Retires once a deck exists so the
          studio owns the panel rather than repeating the pitch below itself. */}
      {!build && (
        <header className="pv-hero">
          <span className="pv-hero-badge" aria-hidden>
            <FilmIcon size={20} />
          </span>
          <div className="pv-hero-copy">
            <h2 className="pv-hero-title">Presentation Studio</h2>
            <p className="pv-hero-sub">
              Turn a document into a <strong>narrated video</strong>. Sections become slides, the on-device brain writes
              each one, and the same Kokoro voice narrates it — synced to the audio, to the millisecond.
            </p>
          </div>
        </header>
      )}

      {/* Once a deck exists the setup form is ~400px of scroll between the user
          and the studio. Collapse it to a one-line summary — and let them close
          it again (see the Done control below), so reopening it to change one
          setting isn't a one-way trip back to the wall of inputs. */}
      {build && status === 'ready' && !setupOpen && (
        <button className="pv-setup-summary" onClick={() => setSetupOpen(true)}>
          <span className="pv-setup-icon">
            <FileTextIcon size={16} />
          </span>
          <span className="pv-setup-text">
            {fileName ?? 'Pasted text'} · {GRANULARITY.find((g) => g.id === granularity)?.label} · {voice}
          </span>
          <span className="pv-setup-change">
            Change <ChevronDownIcon size={13} />
          </span>
        </button>
      )}

      {setupVisible && (
        <div className="pv-setup">
          {/* The escape hatch out of a reopened form. Without it the only way
              back to the deck was a full rebuild. */}
          {build && status === 'ready' && (
            <div className="pv-setup-head">
              <span className="pv-setup-head-title">Build settings</span>
              <button className="btn ghost pv-reset" onClick={() => setSetupOpen(false)} disabled={busy}>
                Done
              </button>
            </div>
          )}

          {/* ── 1 · Source ─────────────────────────────────────────────── */}
          <section className="pv-step">
            <h4 className="pv-step-title">Source</h4>
            <Segmented
              label="Where the document comes from"
              options={SOURCE_OPTIONS}
              value={inputMode}
              onChange={setInputMode}
              disabled={busy}
            />

            {inputMode === 'paste' ? (
              <textarea
                className="pg-textarea"
                placeholder="# Your document&#10;&#10;Paste markdown — headings become slides…"
                value={text}
                disabled={busy}
                onChange={(e) => {
                  setText(e.target.value);
                  setFileName(null);
                }}
              />
            ) : (
              <div
                className={`pg-drop ${dragOver ? 'over' : ''}`}
                onDragOver={(e) => {
                  e.preventDefault();
                  setDragOver(true);
                }}
                onDragLeave={() => setDragOver(false)}
                onDrop={(e) => {
                  e.preventDefault();
                  setDragOver(false);
                  const f = e.dataTransfer.files?.[0];
                  if (f) loadFile(f);
                }}
                onClick={() => !busy && fileInputRef.current?.click()}
              >
                <input
                  ref={fileInputRef}
                  type="file"
                  accept=".txt,.md,.markdown,.mdx,.text,.rst,text/*"
                  hidden
                  onChange={(e) => {
                    const f = e.target.files?.[0];
                    if (f) loadFile(f);
                    e.target.value = '';
                  }}
                />
                <div className="pg-drop-icon">
                  <FilmIcon size={28} />
                </div>
                {fileName ? (
                  <>
                    <div className="pg-drop-main">{fileName}</div>
                    <div className="pg-drop-sub">{chars.toLocaleString()} characters · click to replace</div>
                  </>
                ) : (
                  <>
                    <div className="pg-drop-main">Drop a .md or .txt file here</div>
                    <div className="pg-drop-sub">or click to browse</div>
                  </>
                )}
              </div>
            )}
          </section>

          {/* ── 2 · Slides ─────────────────────────────────────────────── */}
          <section className="pv-step">
            <h4 className="pv-step-title">
              Slides
              <span className="pv-step-hint">How much of the document lands on each one</span>
            </h4>
            <Segmented
              label="Slide density"
              options={GRANULARITY}
              value={granularity}
              onChange={setGranularity}
              disabled={busy}
            />
            <Toggle
              checked={useBrain && brainReady}
              disabled={busy || !brainReady}
              onChange={setUseBrain}
            >
              Let the on-device brain write each slide
              {!brainReady && (
                <em className="pv-note-inline"> — model not installed; slides come from the document structure</em>
              )}
            </Toggle>
          </section>

          {/* ── 3 · Visual style ───────────────────────────────────────────
              Chosen BEFORE the build, not only afterwards in the Design modal:
              it is a decision about the artefact you're asking for, and the
              cards run the real renderer so the choice is made by looking
              rather than by reading adjectives. Auto is the default — the deck
              picks from the document, and picks the SAME style again for the
              same text. */}
          <section className="pv-step">
            <h4 className="pv-step-title">
              Visual style
              <span className="pv-step-hint">Texture, shapes and type for every slide</span>
            </h4>
            <StylePicker
              theme={theme}
              onChange={setTheme}
              autoPick={autoPicked}
              autoUsesBrain={useBrain && brainReady}
              onChooseAuto={() => setTheme((t) => ({ ...applyVisualStyle(t, autoPicked), styleId: AUTO_STYLE_ID }))}
            />
          </section>

          {/* ── 4 · Voice ──────────────────────────────────────────────── */}
          <section className="pv-step">
            <h4 className="pv-step-title">
              Voice
              <span className="pv-step-hint">Narration is synthesised on-device</span>
            </h4>
            <div className="pg-controls">
              <label className="pg-ctl">
                <span>Voice</span>
                <select className="model-select" value={voice} disabled={busy} onChange={(e) => setVoice(e.target.value)}>
                  {Object.keys(KOKORO_VOICE_SID).map((v) => (
                    <option key={v} value={v}>
                      {v}
                    </option>
                  ))}
                </select>
              </label>
              <label className="pg-ctl">
                <span>Speed · {speed.toFixed(2)}×</span>
                <input
                  type="range"
                  min={0.5}
                  max={1.5}
                  step={0.05}
                  value={speed}
                  disabled={busy}
                  onChange={(e) => setSpeed(Number(e.target.value))}
                />
              </label>
              <label className="pg-ctl">
                <span>Sentence pause · {sentencePauseMs === 0 ? 'off' : `${sentencePauseMs} ms`}</span>
                <input
                  type="range"
                  min={0}
                  max={1000}
                  step={10}
                  value={sentencePauseMs}
                  disabled={busy}
                  onChange={(e) => updateSentencePause(Number(e.target.value))}
                />
              </label>
            </div>
            <p className="pv-note">
              A beat of silence after every sentence that ends with a period. 0 turns it off and speeds up synthesis.
            </p>
          </section>

          {/* ── Advanced ───────────────────────────────────────────────────
              Narration batching decides where the slide timeline may be cut, so
              it genuinely matters — but 'sentence' is right for prose and the
              other two are for people who already know why they want them.
              Folded away rather than removed. */}
          <section className="pv-step">
            <button
              className="pv-disclosure"
              aria-expanded={advancedOpen}
              onClick={() => setAdvancedOpen((v) => !v)}
            >
              <span className="pv-disclosure-caret">
                {advancedOpen ? <ChevronDownIcon size={13} /> : <ChevronRightIcon size={13} />}
              </span>
              Advanced · narration batching
              {!advancedOpen && (
                <span className="pv-disclosure-value">
                  {SPLIT_OPTIONS.find((o) => o.id === splitMode)?.label}
                </span>
              )}
            </button>
            {advancedOpen && (
              <>
                <Segmented
                  label="Narration batching"
                  options={SPLIT_OPTIONS}
                  value={splitMode}
                  onChange={setSplitMode}
                  disabled={busy}
                />
                <p className="pv-note">{SPLIT_OPTIONS.find((o) => o.id === splitMode)?.hint}</p>
              </>
            )}
          </section>

          {/* ── Overheating guard ───────────────────────────────────────────
              A long deck pins the GPU for minutes; on a thin laptop the fans
              max out and the chassis gets hot. After N heavy units (slides +
              audio) the build pauses to cool. Both numbers are the user's; set
              "every" to 0 to turn the automatic cooldown off (manual Pause stays). */}
          <section className="pv-step">
            <h4 className="pv-step-title">
              <ThermometerIcon size={14} /> Overheating guard
              <span className="pv-step-hint">Pause the build periodically so your machine can cool</span>
            </h4>
            <div className="pv-cooldown">
              <label className="pv-cooldown-field">
                <span>Pause for</span>
                <input
                  type="number"
                  min={0}
                  max={600}
                  value={cooldownSeconds}
                  disabled={busy}
                  onChange={(e) => updateCooldownSeconds(e.target.valueAsNumber)}
                />
                <span>s</span>
              </label>
              <label className="pv-cooldown-field">
                <span>every</span>
                <input
                  type="number"
                  min={0}
                  max={999}
                  value={cooldownEvery}
                  disabled={busy}
                  onChange={(e) => updateCooldownEvery(e.target.valueAsNumber)}
                />
                <span>slides</span>
              </label>
            </div>
            <p className="pv-note">
              {cooldownEvery > 0
                ? `Cools ${cooldownSeconds}s after every ${cooldownEvery} slides written or narrated. You can also pause by hand any time.`
                : 'Automatic cooldown off — use the Pause button during a build if it gets hot.'}
            </p>
          </section>

          {estimate && (
            <>
              <div className="pg-estimate">
                <span className="pg-estimate-mode">
                  {splitMode === 'char' ? `≤${DEFAULT_BATCH_CHARS} ch` : `≤${DEFAULT_BATCH_TOKENS} tok`}
                </span>
                <span>·</span>
                <span className="pg-estimate-mode">
                  {estimate.exact ? '' : '~'}
                  {estimate.slideCount} slide{estimate.slideCount === 1 ? '' : 's'}
                </span>
                <span>·</span>
                <span>{chars.toLocaleString()} chars</span>
                <span>·</span>
                <span>~{fmtClock(estimate.seconds)} narration</span>
              </div>
              {estimate.seconds > LONG_EXPORT_SECONDS && (
                <div className="pv-warn">
                  That's a long deck — roughly {fmtClock(estimate.seconds)} of narration. Synthesising the voice is the
                  slow part; video export encodes much faster than real time.
                </div>
              )}
            </>
          )}

          {/* ── Action ───────────────────────────────────────────────────── */}
          {!busy ? (
            <button className="btn block pg-generate" onClick={() => void generate()} disabled={!text.trim() || exporting}>
              {build ? 'Rebuild presentation' : 'Build presentation'}
            </button>
          ) : (
            <div className="pv-build-actions">
              <button className="btn ghost pg-generate" onClick={cancelBuild}>
                Cancel
              </button>
              {/* Pause is for the SLIDE build only — the one-time model download
                  has no per-unit loop to hold, just its own cancel. */}
              {status === 'building' && (
                <button className="btn ghost pv-pause" onClick={togglePause}>
                  {governorSnap?.paused ? (
                    <>
                      <PlayIcon size={14} /> Resume
                    </>
                  ) : (
                    <>
                      <PauseIcon size={14} /> Pause
                    </>
                  )}
                </button>
              )}
            </div>
          )}
        </div>
      )}

      {busy && (
        <ProgressBar
          fraction={status === 'model' && modelPct != null ? modelPct / 100 : prog ? prog.fraction : null}
          message={
            governorSnap?.status === 'cooling' ? (
              <>
                <SnowflakeIcon size={14} /> Cooling down · {governorSnap.coolingSecondsLeft}s
              </>
            ) : governorSnap?.paused ? (
              <>
                <PauseIcon size={14} /> Paused
              </>
            ) : status === 'model' ? (
              `Downloading the voice model${modelPct != null ? ` · ${modelPct}%` : '…'} (one time)`
            ) : (
              (prog?.message ?? 'Starting…')
            )
          }
          detail={
            governorSnap?.status === 'cooling'
              ? 'Letting your machine cool so it does not overheat — the build resumes on its own.'
              : governorSnap?.paused
                ? 'Paused to cool down. Resume when you are ready.'
                : status === 'model'
                  ? 'Cancel stops the download — nothing is kept part-way.'
                  : undefined
          }
        />
      )}

      {/* role=alert: a build can fail minutes after the click, by which time the
          user is looking elsewhere. Silence would read as "still working". */}
      {error && (
        <div className="pg-error" role="alert">
          <WarningIcon size={16} /> {error}
        </div>
      )}

      {/* ── Studio ───────────────────────────────────────────────────── */}
      {build && status === 'ready' && slides.length > 0 && (
        <div className="pv-studio">
          <div className="pg-result-head">
            <span className="pg-result-title">
              <CheckCircleIcon size={15} /> Deck ready
            </span>
            <span className="pg-result-meta">
              {slides.length} slides · {formatTimecode(build.durationSeconds).slice(3, 8)} · {fmtBytes(build.audioBytes)}
              {aiCount > 0 && ` · ${aiCount} AI-written`}
              {/* Only ever shown when the offset-exact mapping FAILED. Saying
                  "synced" on every successful build would be noise; saying
                  nothing when it broke would be a lie of omission — the deck
                  would claim a precision it no longer has. */}
              {/* Optional-chained: a deck restored from an older export predates
                  the alignment report, and "no report" means "nothing to warn
                  about", not "crash the studio". */}
              {build.alignment?.exact === false && (
                <em
                  className="pv-note-inline"
                  title={build.alignment.issues.map((i) => i.detail).join('\n')}
                >
                  {' '}
                  · timings approximate
                </em>
              )}
            </span>
          </div>

          {/* The deck's NAME — the handle it lives under in the library. Editing it
              flows through the same auto-save as any other edit (deckTitle is a
              dependency of the meta-save effect), so there is no explicit commit. */}
          {deckId && (
            <label className="pv-deck-titlebar">
              <span className="pv-deck-titlebar-label">Name</span>
              <input
                className="pv-deck-title-input"
                value={deckTitle}
                onChange={(e) => setDeckTitle(e.target.value)}
                placeholder="Untitled presentation"
                aria-label="Presentation name"
                maxLength={80}
              />
            </label>
          )}

          {/* AI generation progress after a split-from-highlights. The slides are
              already on screen (deterministic); this shows the brain upgrading
              each one, with a Cancel that leaves the deterministic slides. */}
          {splitProg && (
            <ProgressBar
              fraction={splitProg.total ? splitProg.current / splitProg.total : null}
              message={
                <>
                  <SparkleIcon size={14} /> Writing slide {splitProg.current} of {splitProg.total} with AI…
                </>
              }
              detail="Generating slides from your highlights — each written from its own text."
              action={
                <button className="btn ghost pv-reset" onClick={() => splitAbortRef.current?.abort()}>
                  Cancel
                </button>
              }
            />
          )}

          <DeckStage
            slides={slides}
            assets={assets}
            audioUrl={audioUrl}
            activeIndex={activeIndex}
            onActiveIndexChange={setActiveIndex}
            onTimeChange={setPlayheadSeconds}
            seekRequest={seekRequest}
            autoplayNonce={autoplayNonce}
          />

          {/* On a wide panel the stage keeps its own column and everything that
              acts ON it — the Design entry, the panel switcher and the open
              panel — shares the inspector column beside it. On a narrow panel
              this is just a vertical stack (see .pv-inspector / the min-width
              grid in app.css). The Design modal is position:fixed, so it is out
              of flow and never a grid item. */}
          <div className="pv-inspector">
          {/* The primary way in to every visual decision. Sits directly under
              the stage so "I don't like how that looks" has one obvious next
              click, rather than a hunt through two panels of controls. It is
              deliberately NOT one of the tabs below: those swap what you're
              looking at, this opens a modal over it. */}
          <button className="btn block pv-design-open" onClick={() => setDesignOpen(true)}>
            <PencilIcon size={16} /> Edit slide — text, design &amp; motion
          </button>

          {designOpen && slides[activeIndex] && (
            <DesignStudio
              slide={slides[activeIndex]}
              theme={theme}
              icons={assets.icons}
              logo={assets.logo}
              onClose={() => setDesignOpen(false)}
              // Bridge to the spoken script: the editor's Content tab links here,
              // where a text change is re-voiced (TTS) and the deck realigned.
              onEditNarration={() => {
                setDesignOpen(false);
                setStudioTab('narration');
              }}
              onApply={(nextTheme, overrides, content) => {
                setTheme(nextTheme);
                // patchSlide re-choreographs, so edited bullets get fresh cues.
                patchSlide({ overrides, ...(content ?? {}) });
                setDesignOpen(false);
              }}
              // Split is structural (reshapes the deck), so it closes the editor
              // then splices the new child slides in.
              onSplit={(spans) => {
                setDesignOpen(false);
                splitActiveSlide(spans);
              }}
              // The SAME narration editor, embedded as the editor's Audio tab so
              // one editor covers content + audio + design. Re-uses the exact
              // wiring the studio Narration tab uses (TTS re-voice + deck realign).
              narrationPanel={
                build ? (
                  <NarrationEditor
                    slide={slides[activeIndex]}
                    transcript={build.transcript}
                    playheadSeconds={playheadSeconds}
                    brainReady={useBrain && brainReady}
                    applying={applying}
                    progress={applyProg}
                    governorSnap={governorSnap}
                    canReapply={(build.perSection?.length ?? 0) > 0}
                    onSeek={seekTo}
                    onApply={(edit) => void applyNarration(edit)}
                    onCancel={() => applyAbortRef.current?.abort()}
                    onPauseToggle={togglePause}
                    onRefine={refineActiveSlide}
                  />
                ) : undefined
              }
            />
          )}

          {/* ── Studio panels ───────────────────────────────────────────
              Export and slide-editing used to stack, which put the export row
              — the whole point of the tool — below a full editor's worth of
              inputs. As tabs they're peers: one click either way, and only one
              panel's controls are ever on screen. Export leads because it is
              the terminal action. */}
          {/* A FULL-WIDTH sticky bar wrapping the compact segmented pill. The bar
              is what masks the column while scrolling; the pill alone is
              inline-flex, so a sticky background on it would only cover its own
              width and the Export button below would bleed through beside it. */}
          <div className="pv-tabbar">
            <Tabs
              className="pg-seg pv-studio-tabs"
              idPrefix="pv-studio"
              label="Studio panel"
              options={STUDIO_TABS}
              value={studioTab}
              onChange={setStudioTab}
              // Lock the panel switcher while an export OR a narration re-synth is
              // running — both own the deck and a mid-flight tab change would strand
              // their progress UI.
              disabled={exporting || applying}
            />
          </div>

          {studioTab === 'export' && (
            <div
              className="pv-export"
              id={tabPanelId('pv-studio', 'export')}
              role="tabpanel"
              aria-labelledby="pv-studio-tab-export"
            >
              {exporting ? (
                <ProgressBar
                  fraction={videoProg?.fraction ?? 0}
                  message={videoProg?.message}
                  detail="Encoding with WebCodecs — keep this panel open."
                  action={
                    <button className="btn ghost pv-reset" onClick={cancelExport}>
                      Cancel
                    </button>
                  }
                />
              ) : (
                <>
                  <button className="btn block pg-generate" onClick={() => void exportVideo()}>
                    <FilmIcon size={16} /> Export narrated video
                  </button>
                  <div className="pg-result-actions">
                    <button className="btn ghost pg-download" onClick={() => void download('mp3')}>
                      <DownloadIcon size={15} /> MP3
                    </button>
                    <button
                      className="btn ghost pg-download"
                      onClick={() => void download('transcript')}
                      title="Word timeline synced to slides: every segment tagged with the slide on screen, plus the slide chapter list"
                    >
                      <DownloadIcon size={15} /> Transcript
                    </button>
                    <button
                      className="btn ghost pg-download"
                      onClick={() => void download('chapters')}
                      title="WebVTT chapter track — drop beside the MP4 for a clickable “jump to slide” seek bar"
                    >
                      <DownloadIcon size={15} /> Chapters (VTT)
                    </button>
                    <button
                      className="btn ghost pg-download"
                      onClick={() => void download('deck')}
                      title="Curated timeline: one entry per slide with its timings"
                    >
                      <DownloadIcon size={15} /> Deck JSON
                    </button>
                    <button
                      className="btn ghost pg-download"
                      onClick={() => void download('full')}
                      title="Everything: every slide field verbatim, plus the theme, sections, transcript and resolved icons"
                    >
                      <DownloadIcon size={15} /> Full slides JSON
                    </button>
                  </div>
                </>
              )}
            </div>
          )}

          {/* Text lives here; every VISUAL choice lives in the Design modal.
              Splitting them this way means neither surface repeats the other. */}
          {studioTab === 'slide' && slides[activeIndex] && (
            <div id={tabPanelId('pv-studio', 'slide')} role="tabpanel" aria-labelledby="pv-studio-tab-slide">
              <SlideEditor
                slide={slides[activeIndex]}
                onChange={patchSlide}
                slideCount={slides.length}
                deckTotal={deckTotal}
                onSetEnd={setActiveSlideEnd}
                onAddAfter={addSlideAfterActive}
                onRemove={removeActiveSlide}
                onResetTimings={resetTimings}
                canResetTimings={canResetTimings}
                onSplit={splitActiveSlide}
              />
            </div>
          )}

          {/* Narration — what each slide SAYS, with a scrollable outline to jump
              anywhere in the deck. The editor re-voices one slide and re-times the
              rest on Apply; the outline is how you reach slide 137 of a booklet
              without scrubbing the strip. */}
          {studioTab === 'narration' && slides[activeIndex] && build && !designOpen && (
            <div
              className="pv-narration-panel"
              id={tabPanelId('pv-studio', 'narration')}
              role="tabpanel"
              aria-labelledby="pv-studio-tab-narration"
            >
              <NarrationEditor
                slide={slides[activeIndex]}
                transcript={build.transcript}
                playheadSeconds={playheadSeconds}
                brainReady={useBrain && brainReady}
                applying={applying}
                progress={applyProg}
                governorSnap={governorSnap}
                canReapply={(build.perSection?.length ?? 0) > 0}
                onSeek={seekTo}
                onApply={(edit) => void applyNarration(edit)}
                onCancel={() => applyAbortRef.current?.abort()}
                onPauseToggle={togglePause}
                onRefine={refineActiveSlide}
              />
              <DocumentOutline slides={slides} activeIndex={activeIndex} onSelect={setActiveIndex} />
            </div>
          )}
          </div>
        </div>
      )}
        </>
      )}
    </div>
  );
}
