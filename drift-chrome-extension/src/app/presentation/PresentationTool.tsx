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
import { normalizeKeyword, sharedIconLibrary } from '../../core/slideIcons';
import { usedIcons } from '../../core/slideIconSlots';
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
import { IllustratorExportPanel } from './IllustratorExportPanel';
import { DocumentOutline } from './DocumentOutline';
import { useRenderAssets } from './useRenderAssets';
import { refineSlide } from '../../core/presentation';
import { applyNarrationEdits, type NarrationEdit } from '../../core/narrationEdit';
import { rebuildPresentation } from '../../core/rebuildPresentation';
import { planRebuild, describePlan, type RebuildPolicy, type RebuildPlan } from '../../core/rebuildPlan';
import { resolveVisualStyle } from '../../core/slideRender';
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
  saveDeckRebuild,
  renameDeck,
  deleteDeck,
  duplicateDeck,
  openDeck,
  onIndexChange,
  newDeckId,
  defaultDeckTitle,
  saveDeckDraft,
  deleteDeckDraft,
  getDraftIds,
  saveDeckThumbnail,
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

/**
 * How much of a finished deck a REBUILD may re-author.
 *
 * This control exists because the honest default flipped. "Rebuild" used to mean
 * "throw the deck away and make another one", which is the right thing to do
 * exactly once — the first time. Every rebuild after that is applying an EDIT to
 * a deck whose layouts, points and pictograms the user has already accepted, and
 * re-deriving all of it to change one line of script is work nobody asked for and
 * a result nobody wanted. So the default now keeps what matched and only re-voices
 * what moved; the other two scopes are there for when re-authoring IS the intent.
 */
const REBUILD_SCOPES = [
  {
    id: 'changes',
    label: 'Only my changes',
    hint: 'Keeps every slide that still matches — layout, points, icons, images — and re-records just the narration you edited',
  },
  {
    id: 'redraw',
    label: 'Redraw edited slides',
    hint: 'Also lets the writer re-do the slides whose text changed. Slides you edited by hand are still kept',
  },
  {
    id: 'full',
    label: 'Everything',
    hint: 'Builds the whole deck from scratch: every layout, point and icon re-chosen, all narration re-recorded',
  },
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

  // How much of an existing deck a rebuild may re-author (see REBUILD_SCOPES).
  // Persisted, because it is a working preference rather than a per-build choice:
  // someone who wants their approved slides left alone wants that every time.
  const [rebuildScope, setRebuildScope] = useState<RebuildPolicy>('changes');
  /** What the last rebuild actually did — shown once, under the button, so the
   *  claim ("11 kept · 1 re-voiced") is verifiable rather than implied. */
  const [lastRebuild, setLastRebuild] = useState<RebuildPlan | null>(null);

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
  /**
   * The builder inputs the CURRENT deck was produced with — the two that decide
   * whether an incremental rebuild is even meaningful:
   *
   *   • `granularity` sets the sectioner's budget, and the rebuild diffs SECTIONS.
   *     Change it and the two documents are cut differently, so almost nothing
   *     matches and "keep what matched" quietly becomes "rebuild everything" —
   *     better to say so and take the full path deliberately.
   *   • `voice` is the identity of the recording. A new voice means every section
   *     must be re-recorded, whatever the text diff says (see `renarrate`).
   *
   * Set on every build, rebuild and restore, so it always describes the deck in
   * front of the user rather than the last one this component built.
   */
  const builtInputsRef = useRef<{ granularity: string; voice: string }>({ granularity: 'balanced', voice: DEFAULT_VOICE });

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
  // A built deck is saved to a library the moment it exists, so switching the
  // inner tab (which UNMOUNTS this panel) or closing the side panel never loses
  // it — and any past deck can be reopened, replayed and re-edited.
  //
  // EDITS, THOUGH, ARE STAGED, NOT COMMITTED. Auto-committing every keystroke
  // meant you couldn't open a deck to TRY something — nudge a colour, retime a
  // slide — without silently rewriting the saved version. So an edit is written
  // to a separate `draft` record (crash-safe within ~700ms, survives unmount) and
  // the saved deck + its gallery card only move when the user presses Save.
  // Discard deletes the draft and reloads the committed deck. See DeckDraft.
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
  /** True when the studio holds edits that aren't in the saved deck. Drives the
   *  save bar, the Save/Discard controls and the gallery's "unsaved" badge. */
  const [dirty, setDirty] = useState(false);
  /** Mid-Save, so the button can't be double-fired and reads as working. */
  const [saving, setSaving] = useState(false);
  /** When the open deck was last committed. Shown on hover rather than in the
   *  bar — in a side panel this row has no room for a clock, and the state
   *  (saved / not saved) is the part that has to be readable at a glance. */
  const [savedAt, setSavedAt] = useState<number | null>(null);
  /** Ids of OTHER decks holding staged edits, so the gallery can badge them. */
  const [draftIds, setDraftIds] = useState<Set<string>>(new Set());
  /** Signature of what is COMMITTED for the open deck (title+slides+theme). The
   *  dirty flag is `current !== this`, so undoing an edit by hand goes clean
   *  again rather than leaving a permanent "unsaved" nag. */
  const committedSigRef = useRef<string>('');
  /** Signature the draft record already holds, so an idle re-render or the
   *  restore itself never rewrites an identical draft. */
  const draftSigRef = useRef<string>('');
  /** The deck id a non-null thumbnail was last captured for — lets the first
   *  post-build save fill the thumbnail in once the icons have rasterised. */
  const thumbDeckRef = useRef<string | null>(null);
  /** Always points at the latest `persistDraft` closure, so the unmount handler
   *  (whose effect has `[]` deps and would otherwise capture stale state) can
   *  flush the final edit. This is what makes "edit, then switch tab within the
   *  debounce window" not lose the change — it lands in the draft, unsaved. */
  const persistRef = useRef<() => Promise<void>>(async () => {});

  // Every placed image across the deck, flattened to just (id, src) so decoding
  // is keyed on the picture — not on the position/size a drag rewrites each
  // frame. Memoised on `slides` so a slide edit refreshes it but an idle render
  // doesn't hand useRenderAssets a new array identity every pass.
  const slideImageRefs = useMemo(
    () => slides.flatMap((s) => (s.images ?? []).map((im) => ({ id: im.id, src: im.src }))),
    [slides],
  );
  // Per-slide brand marks, same idea: only the data URIs, so the decode is keyed on
  // the picture rather than on the slide object a colour edit reallocates.
  const slideLogoUris = useMemo(
    () => slides.map((s) => s.overrides?.logoImage).filter((u): u is string => !!u),
    [slides],
  );
  const assets = useRenderAssets(build?.icons ?? NO_ICONS, theme, slideImageRefs, slideLogoUris);
  const busy = status === 'building' || status === 'model';
  // The vector export runs on its own clock, but it locks the studio tabs for the
  // same reason the video export does: switching panels mid-run unmounts the work.
  const [vectorExporting, setVectorExporting] = useState(false);
  const exporting = videoProg !== null || vectorExporting;

  useEffect(() => {
    void getSettings().then((s) => {
      setVoice(s.ttsVoice ?? DEFAULT_VOICE);
      if (typeof s.deckCooldownEvery === 'number') setCooldownEvery(Math.max(0, s.deckCooldownEvery));
      if (typeof s.deckCooldownSeconds === 'number') setCooldownSeconds(Math.max(0, s.deckCooldownSeconds));
      if (typeof s.deckSentencePauseMs === 'number') setSentencePauseMs(clampSentencePauseMs(s.deckSentencePauseMs));
      if (s.deckRebuildScope) setRebuildScope(s.deckRebuildScope);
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

  /** Structural signature of what a save persists. Computed only inside the
   *  debounce (never per render), so stringifying the whole deck is fine. */
  function deckSignature(s: TimedSlide[], th: DeckTheme, title: string): string {
    return JSON.stringify({ title, th, s });
  }

  /** Same signature with a different title — lets a gallery rename move a
   *  baseline without claiming anything about the slides or theme. */
  function withSigTitle(sig: string, title: string): string {
    if (!sig) return sig;
    try {
      return JSON.stringify({ ...(JSON.parse(sig) as object), title });
    } catch {
      return sig;
    }
  }

  /** Mark the current state as the committed one: clean, nothing staged. Used
   *  after a build, a Save, a re-voice and a Discard — every path that makes
   *  "what's on screen" and "what's on disk" agree. */
  function markCommitted(s: TimedSlide[], th: DeckTheme, title: string, at = Date.now()) {
    const sig = deckSignature(s, th, title);
    committedSigRef.current = sig;
    draftSigRef.current = sig;
    setDirty(false);
    setSavedAt(at);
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
    committedSigRef.current = '';
    draftSigRef.current = '';
    thumbDeckRef.current = null;
    setDirty(false);
    setSavedAt(null);
  }

  /** "New presentation": stage any pending edit to the current deck (so it isn't
   *  lost — but isn't committed either), then clear the studio and drop into the
   *  builder. The old deck stays in the library, badged if it has unsaved edits. */
  function startNew() {
    void persistDraft().finally(() => {
      clearStudio();
      void setCurrentDeckId(null);
      setShowLibrary(false);
    });
  }

  /** Load a saved deck into the studio: reconstruct the build, hydrate every bit
   *  of state, swap the audio URL, mark it current. `play` starts it from the top.
   *  Any staged draft is applied ON TOP of the committed deck and the studio opens
   *  dirty, so you resume exactly where you left off and still choose whether to
   *  keep it. `ignoreDraft` reopens the committed version (that's Discard).
   *  A stale/corrupt entry is dropped rather than left dangling in the gallery. */
  async function restoreDeck(
    id: string,
    opts?: { play?: boolean; silent?: boolean; ignoreDraft?: boolean },
    knownEntries?: DeckIndexEntry[],
  ) {
    setLibraryBusy(true);
    try {
      // Stage any un-debounced edit to the CURRENTLY-open deck before we swap it
      // out — persistDraft reads the still-current closure state. No-op at mount
      // (no deck open yet) and when nothing changed.
      await persistDraft();
      const opened = await openDeck(id);
      if (!opened) {
        setSavedDecks(await deleteDeck(id));
        if (!opts?.silent) setError('That presentation could not be loaded — it may have been cleared.');
        setShowLibrary(true);
        return;
      }
      const h = hydrateDeck(opened);
      // The staged edit, if any: what the user last saw, still uncommitted.
      const draft = opts?.ignoreDraft ? null : opened.draft;
      if (audioUrlRef.current) URL.revokeObjectURL(audioUrlRef.current);
      const url = URL.createObjectURL(h.build.audio);
      audioUrlRef.current = url;
      setAudioUrl(url);

      setBuild(h.build);
      setSlides(draft?.slides ?? h.slides);
      setTheme(draft?.theme ?? h.theme);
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
      builtInputsRef.current = { granularity: h.settings.granularity, voice: h.settings.voice };
      setLastRebuild(null);

      const entry = (knownEntries ?? savedDecks).find((d) => d.id === id);
      const savedTitle = entry?.title ?? defaultDeckTitle(h.source, h.slides);
      const title = draft?.title ?? savedTitle;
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

      // Prime the guards so the restore itself neither re-stages nor re-commits.
      // The COMMITTED signature is the deck as saved; when a draft was applied the
      // studio is legitimately dirty and says so. A record with no stored
      // thumbnail (older deck) still regenerates one on the next tick.
      committedSigRef.current = deckSignature(h.slides, h.theme, savedTitle);
      draftSigRef.current = deckSignature(draft?.slides ?? h.slides, draft?.theme ?? h.theme, title);
      thumbDeckRef.current = entry?.thumbnail ? id : null;
      setDirty(draftSigRef.current !== committedSigRef.current);
      setSavedAt(entry?.updatedAt ?? null);
      if (opts?.ignoreDraft) await deleteDeckDraft(id);
      setDraftIds(await draftIdSet());

      if (opts?.play) setAutoplayNonce((n) => n + 1);
    } catch (e) {
      if (!opts?.silent) setError(`Couldn't load that presentation: ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setLibraryBusy(false);
    }
  }

  /** The ids that currently hold unsaved edits (for the gallery badges). */
  async function draftIdSet(): Promise<Set<string>> {
    return new Set(await getDraftIds());
  }

  /** Render slide 1 for the card/preview. Null until the icons have rasterised. */
  function currentThumbnail(): string | undefined {
    return slides[0] ? renderDeckThumbnail(slides[0], assets) ?? undefined : undefined;
  }

  /**
   * STAGE a content/design/timing edit (never the audio). Debounced by the effect
   * below and flushed on unmount. This writes the `draft` record only: the saved
   * deck, its card and its position in the gallery do not move — so opening a
   * deck to try something out costs nothing, but nothing is ever lost either.
   */
  async function persistDraft() {
    const id = deckId;
    if (!id) return;
    const sig = deckSignature(slides, theme, deckTitle);
    if (sig === draftSigRef.current) return;
    draftSigRef.current = sig;
    // Back to what's saved (an undo, or a tweak reverted by hand) — drop the
    // staged copy instead of writing an identical one, so the deck reads clean.
    if (sig === committedSigRef.current) {
      setDirty(false);
      try {
        await deleteDeckDraft(id);
        setDraftIds(await draftIdSet());
      } catch {
        /* a failed draft write must never interrupt the edit */
      }
      return;
    }
    setDirty(true);
    try {
      await saveDeckDraft({ id, title: deckTitle, slides, theme, updatedAt: Date.now() });
      setDraftIds(await draftIdSet());
    } catch {
      /* a failed draft write must never interrupt the edit */
    }
  }
  // Keep the flush ref pointing at the current closure every render.
  persistRef.current = persistDraft;

  /** COMMIT the staged edit — the explicit Save. This is the only path (besides a
   *  re-voice, which is equally explicit) that rewrites the saved deck. */
  async function saveDeck() {
    const id = deckId;
    if (!id || saving) return;
    const sig = deckSignature(slides, theme, deckTitle);
    const needThumb = thumbDeckRef.current !== id;
    if (sig === committedSigRef.current && !needThumb) {
      setDirty(false);
      return;
    }
    setSaving(true);
    const thumb = currentThumbnail();
    if (thumb != null) thumbDeckRef.current = id;
    try {
      setSavedDecks(
        await saveDeckMeta({
          id,
          title: deckTitle,
          slides,
          theme,
          thumbnail: thumb,
          // Icons picked since the build resolved live, so they exist only in
          // memory until now — commit them or reopening would show gaps.
          icons: build ? [...build.icons.entries()] : undefined,
        }),
      );
      markCommitted(slides, theme, deckTitle);
      setDraftIds(await draftIdSet());
    } catch (e) {
      // Unlike a staged write, a failed SAVE must be visible: the user asked for
      // this and would otherwise believe their work is committed.
      setError(`Couldn't save this presentation: ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setSaving(false);
    }
  }

  /** Throw the staged edit away and reload the deck as last saved. */
  async function discardDraft() {
    const id = deckId;
    if (!id || saving) return;
    // Claim the CURRENT state as already-staged so neither the pending debounce
    // nor restoreDeck's own flush re-writes the draft we're about to delete.
    draftSigRef.current = deckSignature(slides, theme, deckTitle);
    await deleteDeckDraft(id).catch(() => {});
    await restoreDeck(id, { ignoreDraft: true, silent: true });
  }

  // ── Gallery actions ────────────────────────────────────────────────────────
  function handleRename(id: string, title: string) {
    // A rename from the gallery is its own explicit commit (the card's field
    // commits on Enter/blur), so it lands on the saved deck immediately. Retitle
    // BOTH baselines — the store does the same to the draft record — so the
    // rename doesn't read as an unsaved edit, and any other pending edit stays
    // exactly as unsaved as it was.
    if (id === deckId) {
      setDeckTitle(title);
      committedSigRef.current = withSigTitle(committedSigRef.current, title);
      draftSigRef.current = withSigTitle(draftSigRef.current, title);
    }
    void renameDeck(id, title).then(setSavedDecks);
  }
  function handleDuplicate(id: string) {
    const src = savedDecks.find((d) => d.id === id);
    const title = `${src?.title ?? 'Presentation'} copy`.slice(0, 80);
    setLibraryBusy(true);
    // Copying the OPEN deck must copy what's on screen, so stage first — the
    // store carries any draft across to the copy.
    void (id === deckId ? persistDraft() : Promise.resolve())
      .then(() => duplicateDeck(id, title))
      .then(setSavedDecks)
      .then(async () => setDraftIds(await draftIdSet()))
      .finally(() => setLibraryBusy(false));
  }
  function handleDelete(id: string) {
    void deleteDeck(id).then(async (list) => {
      setSavedDecks(list);
      setDraftIds(await draftIdSet()); // deleting a deck purges its draft too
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
        const [idx, current, drafts] = await Promise.all([getIndex(), getCurrentDeckId(), draftIdSet()]);
        if (!active) return;
        setSavedDecks(idx);
        setDraftIds(drafts);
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

  // Stage the latest state: debounce content/design/timing edits into the DRAFT
  // record for the open deck. This is crash-safety, not a save — the deck itself
  // is untouched until Save. Audio-changing edits commit through their own path.
  // Runs only for a saved deck in the ready studio, never during the mount restore.
  useEffect(() => {
    if (!deckId || status !== 'ready' || restoring) return;
    const handle = window.setTimeout(() => void persistDraft(), 700);
    return () => window.clearTimeout(handle);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [deckId, status, restoring, slides, theme, deckTitle, assets]);

  // Flush the pending edit on UNMOUNT — switching the inner tab or closing the
  // side panel unmounts this panel and would otherwise cancel the debounced write,
  // losing the last change. It lands in the draft (still unsaved), and persistDraft
  // self-guards, so this is a no-op when nothing is pending. Best-effort on a full
  // panel close; reliable on tab switch (the JS realm survives, so the write lands).
  useEffect(() => () => void persistRef.current(), []);

  // Backfill the gallery bitmap. A freshly built (or older, thumbnail-less) deck
  // has no picture until the icons have rasterised, and the thumbnail is DERIVED —
  // not something the user typed — so it writes itself without needing a Save and
  // without moving the deck's edited-at. Only ever runs on a clean deck: while
  // you have unsaved edits the card must keep showing the saved version.
  useEffect(() => {
    if (!deckId || status !== 'ready' || restoring || dirty) return;
    if (thumbDeckRef.current === deckId) return;
    const handle = window.setTimeout(() => {
      const thumb = currentThumbnail();
      if (!thumb) return;
      thumbDeckRef.current = deckId;
      void saveDeckThumbnail(deckId, thumb).then(setSavedDecks).catch(() => {});
    }, 400);
    return () => window.clearTimeout(handle);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [deckId, status, restoring, dirty, slides, assets]);

  // ⌘S / Ctrl+S commits — the gesture everyone already has in their fingers for
  // exactly this. Scoped to a dirty, ready studio so it never swallows the
  // browser's own Save on the builder screen.
  useEffect(() => {
    if (!deckId || status !== 'ready') return;
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && !e.altKey && (e.key === 's' || e.key === 'S')) {
        e.preventDefault();
        void saveDeck();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [deckId, status, slides, theme, deckTitle, assets, saving]);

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
      builtInputsRef.current = { granularity, voice };
      setLastRebuild(null);

      setBuild(result);
      setSlides(result.slides);
      setActiveIndex(0);
      setStatus('ready');
      setSetupOpen(false); // hand the panel over to the studio
      setStudioTab('export');
      void patchSettings({ ttsVoice: voice });

      // Save the finished deck to the library right away, so switching the inner
      // tab (which unmounts this panel) can't lose it. A BUILD is not an edit —
      // the user asked for this deck, so it starts committed and clean; only what
      // they change afterwards has to be saved. The thumbnail fills in on the next
      // tick once the icons rasterise — see the backfill effect.
      const id = newDeckId();
      const title = defaultDeckTitle({ text, fileName }, result.slides);
      setDeckId(id);
      setDeckTitle(title);
      markCommitted(result.slides, resolvedTheme, title);
      thumbDeckRef.current = null; // force the backfill to capture a thumbnail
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
        setDraftIds(await draftIdSet());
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

  // ── Rebuild: apply the edit, keep the deck ─────────────────────────────────
  //
  // "Rebuild" used to mean `generate()` again — a second full build that discarded
  // every layout, point, pictogram and per-slide decision in order to apply
  // whatever had been typed since. These three pieces make it mean what the word
  // implies instead: work out what changed, keep the rest, and say which is which.

  /**
   * Can this deck take an INCREMENTAL rebuild, or does it have to start over?
   *
   * Three conditions, each of which is a real structural requirement rather than
   * caution:
   *   • a finished deck to diff against, with the sections it was built from;
   *   • one slide per section — the studio can split or add slides by hand, and a
   *     deck that has been re-cut no longer has a slide↔section correspondence to
   *     carry design across;
   *   • the same sectioning granularity, or the two documents are cut differently
   *     and nothing would match anyway (see builtInputsRef).
   * Plus the user not having asked for a full rebuild, which is the whole point of
   * offering the choice.
   */
  function canRebuildIncrementally(): boolean {
    return !!(
      build &&
      status === 'ready' &&
      build.sections.length > 0 &&
      slides.length === build.sections.length &&
      rebuildScope !== 'full' &&
      granularity === builtInputsRef.current.granularity
    );
  }

  /** Have the VOICE settings moved since this deck was recorded? Then every
   *  section has to be re-recorded even where its text is untouched, or the deck
   *  would be half in each voice. */
  function voiceSettingsChanged(): boolean {
    const p = synthParamsRef.current;
    return (
      voice !== builtInputsRef.current.voice ||
      speed !== p.speed ||
      splitMode !== p.mode ||
      sentencePauseMs !== p.sentencePauseMs
    );
  }

  /** The Build/Rebuild button: one entry point that routes to the incremental
   *  path when it is available and to the from-scratch build when it is not. */
  async function runBuild() {
    if (canRebuildIncrementally()) await rebuildDeck();
    else await generate();
  }

  /**
   * Apply the document's edits to the existing deck.
   *
   * Deliberately does NOT re-run auto style selection: the deck's look was chosen
   * (or accepted) already, and re-picking it on a text edit would change every
   * slide's art direction as a side effect of fixing a typo. The writer is handed
   * the style the deck is actually rendering with, so a new slide is written in
   * the same voice as its neighbours.
   */
  async function rebuildDeck() {
    if (!build) return;
    setError(null);
    setProg(null);
    setModelPct(null);
    setLastRebuild(null);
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
      const governor = new GenerationGovernor({
        cooldownEvery,
        cooldownMs: cooldownSeconds * 1000,
        onChange: setGovernorSnap,
      });
      governorRef.current = governor;

      // A voice change re-records everything; otherwise the deck keeps the exact
      // batching and pace it was recorded with, so a re-voiced section seams into
      // its neighbours instead of standing out.
      const renarrate = voiceSettingsChanged();
      const synth = renarrate
        ? { speed, mode: splitMode, sentencePauseMs }
        : synthParamsRef.current;

      const result = await rebuildPresentation({
        markdown: text,
        prior: {
          sections: build.sections,
          // The EDITED slides, not `build.slides` — preserving the deck the user
          // has been working on is the entire point.
          slides,
          perSection: build.perSection ?? null,
          icons: build.icons,
          voice: build.voice,
        },
        policy: rebuildScope,
        ttsProvider: getSharedTtsProvider(),
        brain,
        style: resolveVisualStyle(theme),
        sectionTokens: g.tokens,
        hardBreakLevel: g.hardBreakLevel,
        renarrate,
        ttsOptions: { voice: renarrate ? voice : build.voice, ...synth },
        signal: ac.signal,
        governor,
        onProgress: setProg,
      });

      if (audioUrlRef.current) URL.revokeObjectURL(audioUrlRef.current);
      const url = URL.createObjectURL(result.audio);
      audioUrlRef.current = url;
      setAudioUrl(url);

      synthParamsRef.current = synth;
      builtInputsRef.current = { granularity, voice: result.voice };
      setBuild(result);
      setSlides(result.slides);
      setLastRebuild(result.plan);
      // The deck can be shorter now; keep the selection on a slide that exists.
      setActiveIndex((i) => Math.min(i, Math.max(0, result.slides.length - 1)));
      setStatus('ready');
      if (renarrate) void patchSettings({ ttsVoice: voice });

      // Persist: a rebuild moves the source, the sections, the slides AND the
      // audio, so it commits the whole payload (see saveDeckRebuild) rather than
      // being staged behind a Save — the new narration has nowhere else to live.
      if (deckId) {
        const title = deckTitle || defaultDeckTitle({ text, fileName }, result.slides);
        markCommitted(result.slides, theme, title);
        setDeckTitle(title);
        const thumb = result.slides[0] ? (renderDeckThumbnail(result.slides[0], assets) ?? undefined) : undefined;
        if (thumb != null) thumbDeckRef.current = deckId;
        try {
          setSavedDecks(
            await saveDeckRebuild({
              payload: buildToPayload({
                id: deckId,
                build: result,
                slides: result.slides,
                theme,
                source: { text, fileName },
                settings: { granularity, useBrain, voice: result.voice, speed: synth.speed, splitMode: synth.mode, sentencePauseMs: synth.sentencePauseMs },
                synthParams: synth,
              }),
              title,
              audio: result.audio,
              pcm: result.perSection ?? null,
              thumbnail: thumb,
            }),
          );
          setDraftIds(await draftIdSet());
        } catch (err) {
          // The rebuilt deck still works in memory; a failed save must not undo it.
          console.warn('Could not save the rebuilt presentation to the library:', err);
        }
      }
    } catch (e) {
      if (e instanceof DOMException && e.name === 'AbortError') {
        // The previous deck is untouched — the rebuild is atomic by construction.
        setStatus('ready');
        setProg(null);
      } else {
        setError(e instanceof Error ? e.message : String(e));
        setStatus('error');
      }
    } finally {
      buildAbortRef.current = null;
      setGovernorSnap(null);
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

  // ── Icons, without a rebuild ─────────────────────────────────────────────
  // The deck's `icons` map used to be written once, during the build, from
  // keywords the model wrote. Changing an icon therefore meant rebuilding — TTS
  // and all — which is why nobody changed icons. These two pieces make the map
  // live: the picker pushes artwork in as it is chosen, and anything the map is
  // missing is fetched in the background. Both go through `setBuild`, so the
  // rasteriser (useRenderAssets, keyed on the map's contents) redraws the stage
  // and every thumbnail on the next frame.

  /** Artwork the picker already has → straight into the deck, no request. */
  function learnIcon(name: string, svg: string) {
    const key = normalizeKeyword(name);
    if (!key) return;
    setBuild((prev) => {
      if (!prev || prev.icons.get(key)?.svg === svg) return prev;
      return { ...prev, icons: new Map(prev.icons).set(key, { name: key, svg }) };
    });
  }

  /** Every icon the deck's slides ask for that the map can't draw yet, as a
   *  stable key. Covers all four ways a gap appears: a deck saved before the
   *  picker existed, an icon picked while offline, a keyword the model wrote,
   *  and a slide pasted in from elsewhere. */
  const unresolvedIcons = useMemo(() => {
    if (!build) return '';
    const want = new Set<string>();
    for (const s of slides) {
      for (const name of usedIcons(s.iconKeywords, s.bullets.length)) {
        const key = normalizeKeyword(name);
        if (key && !build.icons.has(key)) want.add(key);
      }
    }
    return [...want].sort().join(' ');
  }, [slides, build]);

  useEffect(() => {
    if (!unresolvedIcons) return;
    let live = true;
    // preload() records an entry for EVERY keyword, including the ones that
    // resolve to nothing. That is what terminates this loop: the next pass finds
    // the key present and asks for nothing, whether or not artwork was found.
    void sharedIconLibrary()
      .preload(unresolvedIcons.split(' '))
      .then((resolved) => {
        if (!live || !resolved.size) return;
        setBuild((prev) => (prev ? { ...prev, icons: new Map([...prev.icons, ...resolved]) } : prev));
      })
      .catch(() => {
        /* offline is not an error here — the slide just draws without the icon */
      });
    return () => {
      live = false;
    };
  }, [unresolvedIcons]);

  /** The fields that are the AUTHOR's words rather than the deck's design. Editing
   *  any of them LOCKS the slide against being re-written by a later rebuild — see
   *  Slide.edited and rebuildPlan's `locked`. Design changes (colours, motion,
   *  layout, logo) are not in this list: they are already carried across a rebuild
   *  untouched, and they say nothing about who wrote the text. */
  const CONTENT_FIELDS: (keyof TimedSlide)[] = ['title', 'headline', 'subhead', 'bullets', 'iconKeywords'];

  function patchSlide(patch: Partial<TimedSlide>) {
    const authored = CONTENT_FIELDS.some((k) => k in patch);
    setSlides((prev) =>
      prev.map((s, i) => {
        if (i !== activeIndex) return s;
        const next = { ...s, ...patch, ...(authored ? { edited: true } : null) };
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
            subhead: content.subhead,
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
      // changed, so this goes through the audio-save path (not the draft debounce).
      // Re-voicing is explicit AND expensive — it can't be staged behind a Save
      // (the new audio has nowhere else to live), so it COMMITS the state it was
      // run on and clears the draft. That's why the studio goes clean here.
      if (deckId) {
        const thumb = result.slides[0] ? renderDeckThumbnail(result.slides[0], assets) ?? undefined : undefined;
        markCommitted(result.slides, theme, deckTitle);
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
          setDraftIds(await draftIdSet());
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
            subhead: content.subhead,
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

  // ── What a rebuild WOULD do, before you press it ───────────────────────────
  //
  // The plan is pure and cheap — the sectioner plus a string diff, no model and no
  // audio — so it can be computed as the user types and shown next to the button.
  // That turns "Rebuild" from a leap of faith into a described action: you can see
  // that eleven slides are kept and one is re-voiced BEFORE committing minutes of
  // synthesis to it. Skipped above EXACT_SPLIT_LIMIT for the same reason the slide
  // estimate is: tokenising a huge document on every keystroke would jank the
  // textarea, and the exact plan still runs at rebuild time.
  const rebuildPreview = useMemo(() => {
    if (!build || status !== 'ready' || !build.sections.length) return null;
    if (rebuildScope === 'full' || chars > EXACT_SPLIT_LIMIT) return null;
    if (slides.length !== build.sections.length) return null;
    if (granularity !== builtInputsRef.current.granularity) return null;
    const g = GRANULARITY.find((x) => x.id === granularity)!;
    const next = splitMarkdownSections(text, { maxTokens: g.tokens, hardBreakLevel: g.hardBreakLevel });
    if (!next.length) return null;
    const locked = new Set<number>();
    slides.forEach((s, i) => {
      if (s.edited) locked.add(i);
    });
    return planRebuild(build.sections, next, {
      policy: rebuildScope,
      locked,
      audioReusable: (build.perSection?.length ?? 0) === build.sections.length,
      renarrate: voiceSettingsChanged(),
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [build, status, slides, text, chars, granularity, rebuildScope, voice, speed, splitMode, sentencePauseMs]);

  return (
    <div className="pg-panel">
      {showLibrary ? (
        <PresentationLibrary
          decks={savedDecks}
          currentId={deckId}
          draftIds={draftIds}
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
          or studio, plus the SAVE STATE — the one place that answers "is what I'm
          looking at what's stored?". It lives up here, outside the scrolling
          studio, because the answer has to be true at every scroll position. */}
      <div className="pv-topbar">
        <button
          className="pv-lib-btn"
          onClick={() => setShowLibrary(true)}
          title="Your saved presentations"
        >
          <PresentationIcon size={15} /> Library{savedDecks.length ? ` · ${savedDecks.length}` : ''}
        </button>
        {deckId && (
          <div className={`pv-savebar${dirty ? ' dirty' : ''}`}>
            {/* One live region for the whole state, so a screen reader hears
                "Unsaved changes" / "Saved" once — not a button label churning. */}
            <span
              className={dirty ? 'pv-save-state unsaved' : 'pv-save-state saved'}
              aria-live="polite"
              title={
                dirty
                  ? 'Your edits are kept safe but are not in the saved presentation yet'
                  : savedAt
                    ? `Last saved ${new Date(savedAt).toLocaleString()}`
                    : 'Saved to your library'
              }
            >
              {dirty ? (
                <>
                  <span className="pv-save-dot" aria-hidden /> Unsaved changes
                </>
              ) : (
                <>
                  <CheckIcon size={13} /> Saved
                </>
              )}
            </span>
            {dirty && (
              <>
                <button
                  className="pv-save-btn"
                  onClick={() => void saveDeck()}
                  disabled={saving || libraryBusy}
                  title="Save these changes to your presentation (⌘S)"
                >
                  {saving ? 'Saving…' : 'Save'}
                </button>
                <button
                  className="pv-discard-btn"
                  onClick={() => void discardDraft()}
                  disabled={saving || libraryBusy}
                  title="Throw these changes away and reload the saved version"
                >
                  Discard
                </button>
              </>
            )}
          </div>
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

          {/* ── Rebuild scope ────────────────────────────────────────────────
              Only shown once there IS a deck, because it is meaningless before
              one: the first build has nothing to preserve. Placed directly above
              the button it governs, with the plan it produces underneath, so the
              chain reads scope → consequence → action in one glance. */}
          {build && status === 'ready' && (
            <section className="pv-step">
              <h4 className="pv-step-title">
                <SparkleIcon size={14} /> What a rebuild changes
                <span className="pv-step-hint">Keep the deck you've built; apply only what you edited</span>
              </h4>
              <Segmented
                options={REBUILD_SCOPES.map((o) => ({ id: o.id, label: o.label }))}
                value={rebuildScope}
                onChange={(id) => {
                  const scope = id as RebuildPolicy;
                  setRebuildScope(scope);
                  void patchSettings({ deckRebuildScope: scope });
                }}
                disabled={busy}
              />
              <p className="pv-note">{REBUILD_SCOPES.find((o) => o.id === rebuildScope)?.hint}</p>
              {slides.length !== build.sections.length ? (
                <p className="pv-note">
                  This deck's slides were re-cut by hand, so its slides no longer line up with the document's
                  sections — a rebuild starts fresh.
                </p>
              ) : granularity !== builtInputsRef.current.granularity ? (
                <p className="pv-note">
                  Slide length changed since this deck was built, so the document is divided differently now — a
                  rebuild starts fresh.
                </p>
              ) : rebuildPreview ? (
                <div className={`pv-rebuild-plan${rebuildPreview.noop ? ' clean' : ''}`} aria-live="polite">
                  {rebuildPreview.noop ? (
                    <>
                      <CheckCircleIcon size={13} /> Nothing has changed — the deck is up to date.
                    </>
                  ) : (
                    <>
                      <span className="pv-plan-line">{describePlan(rebuildPreview)}</span>
                      {rebuildPreview.counts.resynthesized > 0 && (
                        <span className="pv-plan-sub">
                          {rebuildPreview.counts.resynthesized === rebuildPreview.counts.total
                            ? 'The whole narration will be re-recorded.'
                            : `Only ${rebuildPreview.counts.resynthesized} of ${rebuildPreview.counts.total} slide${
                                rebuildPreview.counts.total === 1 ? '' : 's'
                              } needs new audio — the rest keeps the recording you already have.`}
                        </span>
                      )}
                    </>
                  )}
                </div>
              ) : null}
            </section>
          )}

          {/* ── Action ───────────────────────────────────────────────────── */}
          {!busy ? (
            <button className="btn block pg-generate" onClick={() => void runBuild()} disabled={!text.trim() || exporting}>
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

          {/* What the last rebuild actually DID. The preview above is a promise;
              this is the receipt, and they are worded the same way on purpose so
              the two can be compared. */}
          {!busy && lastRebuild && (
            <div className="pv-rebuild-plan done" aria-live="polite">
              <CheckCircleIcon size={13} /> <span className="pv-plan-line">{describePlan(lastRebuild)}</span>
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

          {/* The deck's NAME — the handle it lives under in the library. Renaming
              here is an edit like any other: staged, and committed by Save. (The
              gallery card's rename is the immediate-commit path — it has its own
              Enter/blur gesture.) */}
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
              iconVectors={assets.iconVectors}
              logo={assets.logo}
              onLearnIcon={learnIcon}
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
              {videoProg !== null ? (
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
                  <IllustratorExportPanel
                    slides={slides}
                    theme={theme}
                    assets={assets}
                    transcript={build?.transcript ?? []}
                    audio={build?.audio ?? null}
                    pcm={build?.perSection ?? null}
                    durationSeconds={build?.durationSeconds ?? 0}
                    baseName={baseName()}
                    title={fileName || 'Presentation'}
                    getExportCanvas={getExportCanvas}
                    busy={videoProg !== null || applying}
                    onBusyChange={setVectorExporting}
                  />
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
                onLearnIcon={learnIcon}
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
