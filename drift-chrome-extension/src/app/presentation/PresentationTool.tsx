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
import { DEFAULT_THEME, type DeckTheme } from '../../core/slideTheme';
import { formatTimecode } from '../../core/slideTiming';
import { splitMarkdownSections } from '../../core/markdownSections';
import { getSettings, patchSettings } from '../../state/settings';
import { saveTextFile } from '../../core/saveFile';
import { DeckStage } from './DeckStage';
import { SlideEditor } from './SlideEditor';
import { DesignStudio } from './DesignStudio';
import { useRenderAssets } from './useRenderAssets';

type Status = 'idle' | 'model' | 'building' | 'ready' | 'error';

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
  // Smart/sentence by default — DELIBERATELY different from the Text-to-Speech
  // tool's 'char' default. Here the batch boundaries are not just an encoding
  // detail: every batch is a transcript segment, and segment starts are what the
  // slide timeline is cut on. Sentence boundaries (abbreviation- and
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
  const [theme, setTheme] = useState<DeckTheme>(DEFAULT_THEME);
  const [activeIndex, setActiveIndex] = useState(0);
  const [designOpen, setDesignOpen] = useState(false);
  const [setupOpen, setSetupOpen] = useState(true);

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

  const abortRef = useRef<AbortController | null>(null);
  const audioUrlRef = useRef<string | null>(null);
  const [audioUrl, setAudioUrl] = useState<string>('');

  const assets = useRenderAssets(build?.icons ?? NO_ICONS, theme);
  const busy = status === 'building' || status === 'model';
  const exporting = videoProg !== null;

  useEffect(() => {
    void getSettings().then((s) => setVoice(s.ttsVoice ?? DEFAULT_VOICE));
    void isBrainAvailable().then((ok) => {
      setBrainReady(ok);
      // Don't silently promise AI slides we can't deliver — default to the
      // deterministic builder when no brain is installed.
      if (!ok) setUseBrain(false);
    });
  }, []);

  useEffect(
    () => () => {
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
    await downloadTts((p) => {
      if (signal.aborted) return;
      setModelPct(p.fraction != null ? Math.round(p.fraction * 100) : null);
    });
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
    abortRef.current = ac;
    setStatus('building');

    try {
      await ensureVoiceModel(ac.signal);
      if (ac.signal.aborted) throw new DOMException('Aborted', 'AbortError');
      setStatus('building');
      setModelPct(null);

      const brain = useBrain && brainReady ? await getSharedBrain() : null;
      const g = GRANULARITY.find((x) => x.id === granularity)!;

      const result = await buildPresentation({
        markdown: text,
        ttsProvider: getSharedTtsProvider(),
        brain,
        sectionTokens: g.tokens,
        hardBreakLevel: g.hardBreakLevel,
        voice,
        speed,
        ttsMode: splitMode,
        signal: ac.signal,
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
      abortRef.current = null;
    }
  }

  function cancel() {
    abortRef.current?.abort();
  }

  function baseName(): string {
    return (fileName ? fileName.replace(/\.[^.]+$/, '') : 'presentation').replace(/[^\w.-]+/g, '_').slice(0, 60) || 'presentation';
  }

  function patchSlide(patch: Partial<TimedSlide>) {
    setSlides((prev) => prev.map((s, i) => (i === activeIndex ? { ...s, ...patch } : s)));
  }

  async function exportVideo() {
    if (!build) return;
    const ac = new AbortController();
    abortRef.current = ac;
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
      abortRef.current = null;
    }
  }

  async function download(kind: 'mp3' | 'transcript' | 'deck' | 'full') {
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
        const json = {
          source: fileName ?? 'pasted text',
          voice: build.voice,
          durationSeconds: build.durationSeconds,
          segments: build.transcript.map((s) => ({
            index: s.index,
            start: s.start,
            end: s.end,
            timeStart: formatTimecode(s.start),
            timeEnd: formatTimecode(s.end),
            text: s.text,
            rawText: s.raw,
          })),
        };
        await saveTextFile({
          suggestedName: `${baseName()}.transcript.json`,
          data: JSON.stringify(json, null, 2),
          mime: 'application/json',
          description: 'Transcript JSON',
          extensions: ['.json'],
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

  const pct = prog ? Math.round(prog.fraction * 100) : null;
  const chars = text.length;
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

      {/* Once a deck exists the setup form is ~400px of scroll the user has to
          get past every time they want the studio. Collapse it to a one-line
          summary they can reopen, so the deck is the page. */}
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
      {/* ── Source ───────────────────────────────────────────────────── */}
      <div className="pg-seg" role="tablist">
        <button
          className={`pg-seg-btn ${inputMode === 'paste' ? 'active' : ''}`}
          onClick={() => setInputMode('paste')}
          disabled={busy}
        >
          Paste markdown
        </button>
        <button
          className={`pg-seg-btn ${inputMode === 'file' ? 'active' : ''}`}
          onClick={() => setInputMode('file')}
          disabled={busy}
        >
          Upload file
        </button>
      </div>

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

      {/* ── Build options ────────────────────────────────────────────── */}
      <div className="pg-mode">
        <div className="pg-mode-head">
          <span className="pg-mode-title">Slide density</span>
          <span className="pg-mode-hint">How much of the document lands on each slide</span>
        </div>
        <div className="pg-seg" role="tablist">
          {GRANULARITY.map((g) => (
            <button
              key={g.id}
              className={`pg-seg-btn ${granularity === g.id ? 'active' : ''}`}
              onClick={() => setGranularity(g.id)}
              disabled={busy}
            >
              {g.label}
            </button>
          ))}
        </div>
      </div>

      {/* Narration batching — the same splitter the Text to Speech tool uses.
          It also decides where the slide timeline can be cut, so it is exposed
          here rather than buried. */}
      <div className="pg-mode">
        <div className="pg-mode-head">
          <span className="pg-mode-title">Narration batching</span>
          <span className="pg-mode-hint">
            {splitMode === 'char'
              ? 'Fast · character budget — quickest to synthesise'
              : splitMode === 'token'
                ? 'Precise · BPE-token budget (tiktoken) — tighter fit to the model window'
                : 'Smart · sentence boundaries (abbreviation & decimal aware) — slides change on a natural pause'}
          </span>
        </div>
        <div className="pg-seg" role="tablist">
          {(['char', 'token', 'sentence'] as const).map((m) => (
            <button
              key={m}
              className={`pg-seg-btn ${splitMode === m ? 'active' : ''}`}
              role="tab"
              aria-selected={splitMode === m}
              onClick={() => setSplitMode(m)}
              disabled={busy}
            >
              {m === 'char' ? 'Fast · chars' : m === 'token' ? 'Precise · tokens' : 'Smart · sentences'}
            </button>
          ))}
        </div>
      </div>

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
              That's a long deck — roughly {fmtClock(estimate.seconds)} of narration. Synthesising the voice is the slow
              part; video export encodes much faster than real time.
            </div>
          )}
        </>
      )}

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

      <label className="pv-check">
        <input
          type="checkbox"
          checked={useBrain && brainReady}
          disabled={busy || !brainReady}
          onChange={(e) => setUseBrain(e.target.checked)}
        />
        <span>
          Let the on-device brain write each slide
          {!brainReady && <em className="pv-note-inline"> — model not installed; slides come from the document structure</em>}
        </span>
      </label>

      {/* ── Action ───────────────────────────────────────────────────── */}
      {!busy ? (
        <button className="btn block pg-generate" onClick={() => void generate()} disabled={!text.trim() || exporting}>
          {build ? 'Rebuild presentation' : 'Build presentation'}
        </button>
      ) : (
        <button className="btn ghost block pg-generate" onClick={cancel}>
          Cancel
        </button>
      )}

        </div>
      )}

      {busy && (
        <div className="pg-progress">
          <div className="pg-bar">
            <div className={`pg-bar-fill ${pct == null ? 'indet' : ''}`} style={pct == null ? undefined : { width: `${pct}%` }} />
          </div>
          <div className="pg-progress-row">
            <span className="pg-progress-msg">
              {status === 'model'
                ? `Downloading the voice model${modelPct != null ? ` · ${modelPct}%` : '…'} (one time)`
                : (prog?.message ?? 'Starting…')}
            </span>
            {pct != null && <span className="pg-progress-pct">{pct}%</span>}
          </div>
        </div>
      )}

      {error && <div className="pg-error">⚠ {error}</div>}

      {/* ── Studio ───────────────────────────────────────────────────── */}
      {build && status === 'ready' && slides.length > 0 && (
        <div className="pv-studio">
          <div className="pg-result-head">
            <span className="pg-result-title">✓ Deck ready</span>
            <span className="pg-result-meta">
              {slides.length} slides · {formatTimecode(build.durationSeconds).slice(3, 8)} · {fmtBytes(build.audioBytes)}
              {aiCount > 0 && ` · ${aiCount} AI-written`}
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
              click, rather than a hunt through two panels of controls. */}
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

          {/* ── Export ───────────────────────────────────────────────────
              Directly under the stage and the Design button, ABOVE the content
              editor. These are the actions the user came for; burying them
              under a long panel of controls meant scrolling past everything to
              find them (and the last row fell off the bottom entirely). */}
          <div className="pv-export">
            {exporting ? (
              <>
                <div className="pg-bar">
                  <div className="pg-bar-fill" style={{ width: `${Math.round((videoProg?.fraction ?? 0) * 100)}%` }} />
                </div>
                <div className="pg-progress-row">
                  <span className="pg-progress-msg">{videoProg?.message}</span>
                  <button className="btn ghost pv-reset" onClick={cancel}>
                    Cancel
                  </button>
                </div>
                <div className="pg-progress-sub">Encoding with WebCodecs — keep this panel open.</div>
              </>
            ) : (
              <>
                <button className="btn block pg-generate" onClick={() => void exportVideo()}>
                  🎬 Export narrated video
                </button>
                <div className="pg-result-actions">
                  <button className="btn ghost pg-download" onClick={() => void download('mp3')}>
                    ⬇ MP3
                  </button>
                  <button className="btn ghost pg-download" onClick={() => void download('transcript')}>
                    ⬇ Transcript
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

          {/* ── Content editing ──────────────────────────────────────────
              Text lives here; every VISUAL choice lives in the Design modal.
              Splitting them this way means neither surface repeats the other. */}
          {slides[activeIndex] && <SlideEditor slide={slides[activeIndex]} onChange={patchSlide} />}
        </div>
      )}
    </div>
  );
}
