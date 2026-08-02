// The Playground — a workbench for the extension's on-device models, decoupled
// from any PR. Its first tool is TEXT TO SPEECH: paste text or drop a .txt/.md
// file and get ONE big MP3, synthesised with the same on-device Kokoro voice the
// live scan uses. It batches under the hood (core/ttsBatch) so it scales to a
// whole file — long inputs stream through the warm worker sentence-group by
// sentence-group, with live progress and a cancel button, then one gapless MP3
// falls out the other end.
//
// The panel is deliberately built as an inner TAB strip so more on-device tools
// (speech-to-text, summarise, …) can slot in beside TTS later without another
// top-level view.

import { useEffect, useMemo, useRef, useState } from 'react';
import { getSharedTtsProvider } from '../core/ttsEngine';
import { isTtsAvailable, downloadTts } from '../core/ttsStore';
import { KOKORO_VOICE_SID, DEFAULT_VOICE } from '../core/ttsProvider';
import {
  synthesizeToMp3,
  splitIntoBatches,
  DEFAULT_BATCH_CHARS,
  DEFAULT_BATCH_TOKENS,
  type BatchProgress,
  type SplitMode,
  type TranscriptSegment,
} from '../core/ttsBatch';
import { getSettings, patchSettings } from '../state/settings';
import { saveTextFile } from '../core/saveFile';
import { PresentationTool } from './presentation/PresentationTool';
import { CourseTool } from './course/CourseTool';
import { Segmented, Tabs, tabPanelId, ProgressBar } from '../ui/controls';
import {
  VolumeIcon,
  PresentationIcon,
  QuizIcon,
  FileTextIcon,
  DownloadIcon,
  WarningIcon,
  CheckCircleIcon,
  ChevronDownIcon,
  ChevronRightIcon,
} from '../ui/icons';

type Tool = 'tts' | 'presentation' | 'course';
type Status = 'idle' | 'model' | 'working' | 'done' | 'error';

const TOOL_TABS = [
  {
    id: 'tts',
    label: (
      <>
        <VolumeIcon size={15} /> Text to Speech
      </>
    ),
  },
  {
    id: 'presentation',
    label: (
      <>
        <PresentationIcon size={15} /> Generate Presentation
      </>
    ),
  },
  {
    id: 'course',
    label: (
      <>
        <QuizIcon size={15} /> Training Course
      </>
    ),
  },
] as const;

const SOURCE_OPTIONS = [
  { id: 'paste', label: 'Paste text' },
  { id: 'file', label: 'Upload file' },
] as const;

const SPLIT_OPTIONS = [
  { id: 'char', label: 'Fast · chars', hint: 'Character budget — closest to the PR-comment audio' },
  { id: 'token', label: 'Precise · tokens', hint: 'BPE-token budget (tiktoken) — tighter fit to the model window' },
  { id: 'sentence', label: 'Smart · sentences', hint: 'Sentence boundaries (abbreviation & decimal aware) — best for prose' },
] as const;

type Result = {
  url: string;
  blob: Blob;
  bytes: number;
  durationSeconds: number;
  batchCount: number;
  voice: string;
  transcript: TranscriptSegment[];
};

/** Rough spoken-duration estimate: ~15 characters per second of natural speech. */
const CHARS_PER_SEC = 15;

/** Accept text/markdown by extension or MIME; everything is read as UTF-8 text. */
function looksLikeText(file: File): boolean {
  return /\.(txt|md|markdown|text|mdx|rst|csv|log|json|ya?ml)$/i.test(file.name) || file.type.startsWith('text/') || file.type === '';
}

function fmtDuration(sec: number): string {
  const s = Math.round(sec);
  const m = Math.floor(s / 60);
  const r = s % 60;
  return m ? `${m}m ${r}s` : `${r}s`;
}

/** Seconds → "HH:MM:SS.mmm" timestamp (SRT/VTT-style) for the transcript. Derived
 *  from total milliseconds so rounding can never overflow the ms field to 1000. */
function fmtTimestamp(sec: number): string {
  const total = Math.max(0, Math.round(sec * 1000));
  const ms = total % 1000;
  const s = Math.floor(total / 1000) % 60;
  const m = Math.floor(total / 60000) % 60;
  const h = Math.floor(total / 3600000);
  const p2 = (n: number) => String(n).padStart(2, '0');
  return `${p2(h)}:${p2(m)}:${p2(s)}.${String(ms).padStart(3, '0')}`;
}

function fmtBytes(n: number): string {
  return n >= 1024 * 1024 ? `${(n / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`;
}

export function Playground({ onBack }: { onBack: () => void }) {
  const [tool, setTool] = useState<Tool>('tts');

  return (
    <div className="drift-app drift-root">
      <header className="app-bar">
        <button className="iconbtn" title="Back" onClick={onBack}>
          ←
        </button>
        <h1>Playground</h1>
      </header>

      <div className="pg">
        {/* `scrollable`: three labelled tools no longer fit the side panel's width,
            and a wrapped tab strip reads as two rows of unrelated buttons. The
            chevrons+fade only appear when an edge actually overflows, so a wide
            (Open-in-tab) mount is unchanged. */}
        <Tabs
          className="pg-tabs"
          itemClassName="pg-tab"
          idPrefix="pg-tool"
          label="On-device tool"
          options={TOOL_TABS}
          value={tool}
          onChange={setTool}
          scrollable
        />

        {tool === 'tts' && (
          <div id={tabPanelId('pg-tool', 'tts')} role="tabpanel" aria-labelledby="pg-tool-tab-tts">
            <TextToSpeech />
          </div>
        )}
        {tool === 'presentation' && (
          <div
            id={tabPanelId('pg-tool', 'presentation')}
            role="tabpanel"
            aria-labelledby="pg-tool-tab-presentation"
          >
            <PresentationTool />
          </div>
        )}
        {tool === 'course' && (
          <div id={tabPanelId('pg-tool', 'course')} role="tabpanel" aria-labelledby="pg-tool-tab-course">
            <CourseTool />
          </div>
        )}
      </div>
    </div>
  );
}

function TextToSpeech() {
  const [inputMode, setInputMode] = useState<'paste' | 'file'>('paste');
  const [text, setText] = useState('');
  const [fileName, setFileName] = useState<string | null>(null);
  const [voice, setVoice] = useState(DEFAULT_VOICE);
  const [speed, setSpeed] = useState(1);
  // Smart/sentence, matching the Generate Presentation tool and the ttsBatch
  // default — batch boundaries are audible seams, so they belong on sentence
  // ends rather than wherever a character budget happens to run out.
  const [splitMode, setSplitMode] = useState<SplitMode>('sentence');
  const [dragOver, setDragOver] = useState(false);
  const [advancedOpen, setAdvancedOpen] = useState(false);

  const [status, setStatus] = useState<Status>('idle');
  const [prog, setProg] = useState<BatchProgress | null>(null);
  const [modelPct, setModelPct] = useState<number | null>(null);
  const [result, setResult] = useState<Result | null>(null);
  const [error, setError] = useState<string | null>(null);

  const abortRef = useRef<AbortController | null>(null);
  const blobUrlRef = useRef<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  // Seed the voice from the saved preference (shared with Settings / the scan).
  useEffect(() => {
    void getSettings().then((s) => setVoice(s.ttsVoice ?? DEFAULT_VOICE));
  }, []);

  // Revoke the last object URL when a new result replaces it or on unmount, so a
  // long session generating many clips never leaks blob memory.
  useEffect(() => {
    return () => {
      if (blobUrlRef.current) URL.revokeObjectURL(blobUrlRef.current);
    };
  }, []);

  const chars = text.length;
  // Batch/duration estimates are memoised so typing stays smooth. splitIntoBatches
  // runs the real sanitiser (an exact count), but on a very large paste that regex
  // pass on every keystroke would jank the field — so above a threshold we show a
  // cheap ~char-based approximation instead. The exact count is used at generate.
  const estBatches = useMemo(() => {
    if (!chars) return 0;
    // Token/sentence modes are token-budgeted: never encode (or load a splitter
    // lib) on keystroke; approximate at ~4 chars/token. The exact split runs at
    // generate. Char mode: exact split, but skip it on very large pastes.
    if (splitMode !== 'char') return Math.max(1, Math.ceil(chars / 4 / DEFAULT_BATCH_TOKENS));
    if (chars > 50_000) return Math.max(1, Math.ceil(chars / DEFAULT_BATCH_CHARS));
    return splitIntoBatches(text).length;
  }, [text, chars, splitMode]);
  const estSeconds = Math.round(chars / CHARS_PER_SEC);
  const busy = status === 'working' || status === 'model';

  function loadFile(file: File) {
    if (!looksLikeText(file)) {
      setError(`"${file.name}" doesn't look like a text file. Use .txt, .md, or paste the text instead.`);
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      setText(typeof reader.result === 'string' ? reader.result : '');
      setFileName(file.name);
      setInputMode('file');
      setError(null);
      resetResult();
    };
    reader.onerror = () => setError(`Couldn't read "${file.name}".`);
    reader.readAsText(file);
  }

  function resetResult() {
    if (blobUrlRef.current) {
      URL.revokeObjectURL(blobUrlRef.current);
      blobUrlRef.current = null;
    }
    setResult(null);
  }

  async function ensureModelReady(signal: AbortSignal) {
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
        setProg({ phase: 'preparing', message: p.phase, fraction: p.fraction });
      },
      undefined,
      signal,
    );
  }

  async function generate() {
    if (!text.trim()) {
      setError('Add some text (or upload a file) first.');
      return;
    }
    resetResult();
    setError(null);
    setProg(null);
    setModelPct(null);
    const ac = new AbortController();
    abortRef.current = ac;
    setStatus('working');
    try {
      await ensureModelReady(ac.signal);
      if (ac.signal.aborted) throw new DOMException('Aborted', 'AbortError');
      setStatus('working');
      setModelPct(null);

      const provider = getSharedTtsProvider();
      const res = await synthesizeToMp3(text, provider, {
        voice,
        speed,
        mode: splitMode,
        signal: ac.signal,
        onProgress: setProg,
      });

      const url = URL.createObjectURL(res.mp3);
      blobUrlRef.current = url;
      setResult({
        url,
        blob: res.mp3,
        bytes: res.bytes,
        durationSeconds: res.durationSeconds,
        batchCount: res.batchCount,
        voice: res.voice,
        transcript: res.transcript,
      });
      setStatus('done');
      // Remember the voice choice for next time (and the scan card).
      void patchSettings({ ttsVoice: voice });
    } catch (e) {
      if (e instanceof DOMException && e.name === 'AbortError') {
        setStatus('idle');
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
    return (fileName ? fileName.replace(/\.[^.]+$/, '') : 'speech').replace(/[^\w.-]+/g, '_').slice(0, 60) || 'speech';
  }

  async function download() {
    if (!result) return;
    try {
      await saveTextFile({
        suggestedName: `${baseName()}.mp3`,
        data: result.blob,
        mime: 'audio/mpeg',
        description: 'MP3 audio',
        extensions: ['.mp3'],
      });
    } catch (e) {
      setError(`Couldn't save the file: ${e instanceof Error ? e.message : String(e)}`);
    }
  }

  async function downloadTranscript() {
    if (!result) return;
    // A timed transcript: each segment's spoken text with its [start, end] in the
    // MP3 (seconds). Segments are gapless, so this doubles as a captions/index track.
    const json = {
      source: fileName ?? 'pasted text',
      voice: result.voice,
      speed,
      mode: splitMode,
      durationSeconds: Math.round(result.durationSeconds * 1000) / 1000,
      duration: fmtTimestamp(result.durationSeconds),
      segmentCount: result.transcript.length,
      segments: result.transcript.map((s) => ({
        index: s.index,
        // Numeric seconds for programmatic use…
        start: s.start,
        end: s.end,
        // …and proper HH:MM:SS.mmm timestamps for humans / captions.
        timeStart: fmtTimestamp(s.start),
        timeEnd: fmtTimestamp(s.end),
        duration: Math.round((s.end - s.start) * 1000) / 1000,
        // The cleaned text spoken, and the verbatim original it came from.
        text: s.text,
        rawText: s.raw,
      })),
    };
    try {
      await saveTextFile({
        suggestedName: `${baseName()}.transcript.json`,
        data: JSON.stringify(json, null, 2),
        mime: 'application/json',
        description: 'Transcript JSON',
        extensions: ['.json'],
      });
    } catch (e) {
      setError(`Couldn't save the transcript: ${e instanceof Error ? e.message : String(e)}`);
    }
  }


  return (
    <div className="pg-panel">
      <p className="pg-lede">
        Turn any text or <strong>.txt / .md</strong> file into a single MP3, spoken by the on-device Kokoro voice. Long
        inputs are batched automatically — no length limit, nothing leaves your machine.
      </p>

      {/* ── 1 · Source ─────────────────────────────────────────────────── */}
      <section className="pv-step">
        <h4 className="pv-step-title">Source</h4>
        <Segmented
          label="Where the text comes from"
          options={SOURCE_OPTIONS}
          value={inputMode}
          onChange={setInputMode}
          disabled={busy}
        />

      {inputMode === 'paste' ? (
        <textarea
          className="pg-textarea"
          placeholder="Paste or type the text you want spoken…"
          value={text}
          disabled={busy}
          onChange={(e) => {
            setText(e.target.value);
            setFileName(null);
            resetResult();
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
            const file = e.dataTransfer.files?.[0];
            if (file) loadFile(file);
          }}
          onClick={() => !busy && fileInputRef.current?.click()}
        >
          <input
            ref={fileInputRef}
            type="file"
            accept=".txt,.md,.markdown,.mdx,.text,.rst,.csv,.log,.json,.yaml,.yml,text/*"
            hidden
            onChange={(e) => {
              const file = e.target.files?.[0];
              if (file) loadFile(file);
              e.target.value = ''; // allow re-picking the same file
            }}
          />
          <div className="pg-drop-icon">
            <FileTextIcon size={28} />
          </div>
          {fileName ? (
            <>
              <div className="pg-drop-main">{fileName}</div>
              <div className="pg-drop-sub">{chars.toLocaleString()} characters loaded · click to replace</div>
            </>
          ) : (
            <>
              <div className="pg-drop-main">Drop a .txt or .md file here</div>
              <div className="pg-drop-sub">or click to browse</div>
            </>
          )}
        </div>
      )}

      </section>

      {/* ── 2 · Voice ──────────────────────────────────────────────────── */}
      <section className="pv-step">
        <h4 className="pv-step-title">
          Voice
          <span className="pv-step-hint">Synthesised on-device — nothing leaves your machine</span>
        </h4>
        <div className="pg-controls">
          <label className="pg-ctl">
            <span>Voice</span>
            <select className="model-select" value={voice} disabled={busy} onChange={(e) => setVoice(e.target.value)}>
              {Object.keys(KOKORO_VOICE_SID).map((name) => (
                <option key={name} value={name}>
                  {name}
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

      {/* ── Advanced ───────────────────────────────────────────────────────
          How the text is chopped into synthesis batches. Every mode enforces a
          spoken-token ceiling so no batch overruns Kokoro's window (which would
          silently drop words) — so the default is safe and this is a tuning
          knob, not a decision the user has to make. */}
      <section className="pv-step">
        <button className="pv-disclosure" aria-expanded={advancedOpen} onClick={() => setAdvancedOpen((v) => !v)}>
          <span className="pv-disclosure-caret">
            {advancedOpen ? <ChevronDownIcon size={13} /> : <ChevronRightIcon size={13} />}
          </span>
          Advanced · batching
          {!advancedOpen && (
            <span className="pv-disclosure-value">{SPLIT_OPTIONS.find((o) => o.id === splitMode)?.label}</span>
          )}
        </button>
        {advancedOpen && (
          <>
            <Segmented
              label="Batching"
              options={SPLIT_OPTIONS}
              value={splitMode}
              onChange={setSplitMode}
              disabled={busy}
            />
            <p className="pv-note">{SPLIT_OPTIONS.find((o) => o.id === splitMode)?.hint}</p>
          </>
        )}
      </section>

      {/* Estimate strip */}
      {chars > 0 && (
        <div className="pg-estimate">
          <span className="pg-estimate-mode">{splitMode === 'char' ? `≤${DEFAULT_BATCH_CHARS} ch` : `≤${DEFAULT_BATCH_TOKENS} tok`}</span>
          <span>·</span>
          <span>{chars.toLocaleString()} chars</span>
          <span>·</span>
          <span>~{fmtDuration(estSeconds)} audio</span>
          <span>·</span>
          <span>
            {estBatches} batch{estBatches === 1 ? '' : 'es'}
          </span>
        </div>
      )}

      {/* Action */}
      {!busy ? (
        <button className="btn block pg-generate" onClick={() => void generate()} disabled={!text.trim()}>
          Generate MP3
        </button>
      ) : (
        <button className="btn ghost block pg-generate" onClick={cancel}>
          Cancel
        </button>
      )}

      {/* Progress */}
      {busy && (
        <ProgressBar
          fraction={status === 'model' && modelPct != null ? modelPct / 100 : (prog?.fraction ?? null)}
          message={
            status === 'model'
              ? `Downloading voice model${modelPct != null ? ` · ${modelPct}%` : '…'} (one time)`
              : (prog?.message ?? 'Starting…')
          }
          detail={
            status === 'model'
              ? 'Cancel stops the download — nothing is kept part-way.'
              : prog?.audioSeconds
                ? `${fmtDuration(prog.audioSeconds)} of audio so far`
                : undefined
          }
        />
      )}

      {/* Error */}
      {/* role=alert: a build can fail minutes after the click, by which time the
          user is looking elsewhere. Silence would read as "still working". */}
      {error && (
        <div className="pg-error" role="alert">
          <WarningIcon size={16} /> {error}
        </div>
      )}

      {/* Result */}
      {result && status === 'done' && (
        <div className="pg-result">
          <div className="pg-result-head">
            <span className="pg-result-title">
              <CheckCircleIcon size={15} /> MP3 ready
            </span>
            <span className="pg-result-meta">
              {fmtDuration(result.durationSeconds)} · {fmtBytes(result.bytes)} · {result.voice} · {result.batchCount} batch
              {result.batchCount === 1 ? '' : 'es'}
            </span>
          </div>
          <audio className="pg-audio" src={result.url} controls />
          <div className="pg-result-actions">
            <button className="btn pg-download" onClick={() => void download()}>
              <DownloadIcon size={15} /> Download MP3
            </button>
            <button
              className="btn ghost pg-download"
              onClick={() => void downloadTranscript()}
              title="Timed transcript: each segment's text and its start/end time in the MP3"
            >
              <DownloadIcon size={15} /> Transcript JSON
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
