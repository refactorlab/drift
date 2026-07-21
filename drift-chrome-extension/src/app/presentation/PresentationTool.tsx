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

import { useEffect, useMemo, useRef, useState } from 'react';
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
import { DEFAULT_BATCH_CHARS, DEFAULT_BATCH_TOKENS, type SplitMode } from '../../core/ttsBatch';
import { exportDeckVideo, type VideoProgress } from '../../core/slideVideo';
import { exportDeckVideoFast, canExportFast } from '../../core/slideVideoFast';
import { STAGE_WIDTH, STAGE_HEIGHT, type TimedSlide } from '../../core/slideRender';
import { DEFAULT_THEME, applyVisualStyle, type DeckTheme } from '../../core/slideTheme';
import { formatTimecode } from '../../core/slideTiming';
import { buildSlideCues } from '../../core/slideChoreography';
import { buildTimedTranscript, toChapterVtt } from '../../core/timedTranscript';
import { splitMarkdownSections } from '../../core/markdownSections';
import { getSettings, patchSettings } from '../../state/settings';
import { saveTextFile } from '../../core/saveFile';
import { DeckStage } from './DeckStage';
import { SlideEditor } from './SlideEditor';
import { DesignStudio } from './DesignStudio';
import { useRenderAssets } from './useRenderAssets';
import { Segmented, Tabs, tabPanelId, ProgressBar, Toggle } from '../../ui/controls';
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

type Status = 'idle' | 'model' | 'building' | 'ready' | 'error';

/** Which studio panel is showing. Export leads: it is the terminal action, and
 *  defaulting to it means the deck's whole point is never behind a click. */
type StudioTab = 'export' | 'slide';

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
  { id: 'export', label: '⬇ Export' },
  { id: 'slide', label: '✎ Slide' },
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

  const assets = useRenderAssets(build?.icons ?? NO_ICONS, theme);
  const busy = status === 'building' || status === 'model';
  const exporting = videoProg !== null;

  useEffect(() => {
    void getSettings().then((s) => {
      setVoice(s.ttsVoice ?? DEFAULT_VOICE);
      if (typeof s.deckCooldownEvery === 'number') setCooldownEvery(Math.max(0, s.deckCooldownEvery));
      if (typeof s.deckCooldownSeconds === 'number') setCooldownSeconds(Math.max(0, s.deckCooldownSeconds));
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
      if (audioUrlRef.current) URL.revokeObjectURL(audioUrlRef.current);
    },
    [],
  );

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
      if (theme.styleId === AUTO_STYLE_ID) {
        setProg({ phase: 'sections', message: 'Choosing the design…', fraction: 0 });
        const design = await chooseDesignWithBrain(text, brain, ac.signal);
        deckStyle = design.style;
        setTheme((t) => ({
          ...applyVisualStyle(t, design.style),
          colorEffectId: design.colorEffect.id,
          styleId: AUTO_STYLE_ID,
        }));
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
        signal: ac.signal,
        governor,
        onProgress: setProg,
      });

      if (audioUrlRef.current) URL.revokeObjectURL(audioUrlRef.current);
      const url = URL.createObjectURL(result.audio);
      audioUrlRef.current = url;
      setAudioUrl(url);

      setBuild(result);
      setSlides(result.slides);
      setActiveIndex(0);
      setStatus('ready');
      setSetupOpen(false); // hand the panel over to the studio
      setStudioTab('export');
      void patchSettings({ ttsVoice: voice });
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
      <p className="pg-lede">
        Turn a document into a <strong>narrated video presentation</strong>. Sections become slides, the on-device brain
        writes each one, and the same Kokoro voice narrates it — then the slides are synced to the audio, to the
        millisecond.
      </p>

      {/* Once a deck exists the setup form is ~400px of scroll between the user
          and the studio. Collapse it to a one-line summary — and let them close
          it again (see the Done control below), so reopening it to change one
          setting isn't a one-way trip back to the wall of inputs. */}
      {build && status === 'ready' && !setupOpen && (
        <button className="pv-setup-summary" onClick={() => setSetupOpen(true)}>
          <span className="pv-setup-icon">📄</span>
          <span className="pv-setup-text">
            {fileName ?? 'Pasted text'} · {GRANULARITY.find((g) => g.id === granularity)?.label} · {voice}
          </span>
          <span className="pv-setup-change">Change ▾</span>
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
                <div className="pg-drop-icon">🎬</div>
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
            </div>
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
              <span className="pv-disclosure-caret">{advancedOpen ? '▾' : '▸'}</span>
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
              🌡 Overheating guard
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
                  {governorSnap?.paused ? '▶ Resume' : '⏸ Pause'}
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
            governorSnap?.status === 'cooling'
              ? `❄ Cooling down · ${governorSnap.coolingSecondsLeft}s`
              : governorSnap?.paused
                ? '⏸ Paused'
                : status === 'model'
                  ? `Downloading the voice model${modelPct != null ? ` · ${modelPct}%` : '…'} (one time)`
                  : (prog?.message ?? 'Starting…')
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
          ⚠ {error}
        </div>
      )}

      {/* ── Studio ───────────────────────────────────────────────────── */}
      {build && status === 'ready' && slides.length > 0 && (
        <div className="pv-studio">
          <div className="pg-result-head">
            <span className="pg-result-title">✓ Deck ready</span>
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

          <DeckStage
            slides={slides}
            assets={assets}
            audioUrl={audioUrl}
            activeIndex={activeIndex}
            onActiveIndexChange={setActiveIndex}
          />

          {/* The primary way in to every visual decision. Sits directly under
              the stage so "I don't like how that looks" has one obvious next
              click, rather than a hunt through two panels of controls. It is
              deliberately NOT one of the tabs below: those swap what you're
              looking at, this opens a modal over it. */}
          <button className="btn block pv-design-open" onClick={() => setDesignOpen(true)}>
            🎨 Design — templates, colours &amp; motion
          </button>

          {designOpen && slides[activeIndex] && (
            <DesignStudio
              slide={slides[activeIndex]}
              theme={theme}
              icons={assets.icons}
              logo={assets.logo}
              onClose={() => setDesignOpen(false)}
              onApply={(nextTheme, overrides) => {
                setTheme(nextTheme);
                patchSlide({ overrides });
                setDesignOpen(false);
              }}
            />
          )}

          {/* ── Studio panels ───────────────────────────────────────────
              Export and slide-editing used to stack, which put the export row
              — the whole point of the tool — below a full editor's worth of
              inputs. As tabs they're peers: one click either way, and only one
              panel's controls are ever on screen. Export leads because it is
              the terminal action. */}
          <Tabs
            className="pg-seg pv-studio-tabs"
            idPrefix="pv-studio"
            label="Studio panel"
            options={STUDIO_TABS}
            value={studioTab}
            onChange={setStudioTab}
            disabled={exporting}
          />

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
                    🎬 Export narrated video
                  </button>
                  <div className="pg-result-actions">
                    <button className="btn ghost pg-download" onClick={() => void download('mp3')}>
                      ⬇ MP3
                    </button>
                    <button
                      className="btn ghost pg-download"
                      onClick={() => void download('transcript')}
                      title="Word timeline synced to slides: every segment tagged with the slide on screen, plus the slide chapter list"
                    >
                      ⬇ Transcript
                    </button>
                    <button
                      className="btn ghost pg-download"
                      onClick={() => void download('chapters')}
                      title="WebVTT chapter track — drop beside the MP4 for a clickable “jump to slide” seek bar"
                    >
                      ⬇ Chapters (VTT)
                    </button>
                    <button
                      className="btn ghost pg-download"
                      onClick={() => void download('deck')}
                      title="Curated timeline: one entry per slide with its timings"
                    >
                      ⬇ Deck JSON
                    </button>
                    <button
                      className="btn ghost pg-download"
                      onClick={() => void download('full')}
                      title="Everything: every slide field verbatim, plus the theme, sections, transcript and resolved icons"
                    >
                      ⬇ Full slides JSON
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
              <SlideEditor slide={slides[activeIndex]} onChange={patchSlide} />
            </div>
          )}
        </div>
      )}
    </div>
  );
}
