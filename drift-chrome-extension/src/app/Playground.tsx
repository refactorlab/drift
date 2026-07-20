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

type Tool = 'tts' | 'presentation';
type Status = 'idle' | 'model' | 'working' | 'done' | 'error';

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
        <div className="pg-tabs" role="tablist">
          <button
            className={`pg-tab ${tool === 'tts' ? 'active' : ''}`}
            role="tab"
            aria-selected={tool === 'tts'}
            onClick={() => setTool('tts')}
          >
            🔊 Text to Speech
          </button>
          <button
            className={`pg-tab ${tool === 'presentation' ? 'active' : ''}`}
            role="tab"
            aria-selected={tool === 'presentation'}
            onClick={() => setTool('presentation')}
          >
            🎬 Generate Presentation
          </button>
        </div>

        {tool === 'tts' && <TextToSpeech />}
        {tool === 'presentation' && <PresentationTool />}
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
  const [splitMode, setSplitMode] = useState<SplitMode>('char');
  const [dragOver, setDragOver] = useState(false);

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
    await downloadTts((p) => {
      if (signal.aborted) return;
      setModelPct(p.fraction != null ? Math.round(p.fraction * 100) : null);
      setProg({ phase: 'preparing', message: p.phase, fraction: p.fraction });
    });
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

  const pct = prog?.fraction != null ? Math.round(prog.fraction * 100) : null;

  return (
    <div className="pg-panel">
      <p className="pg-lede">
        Turn any text or <strong>.txt / .md</strong> file into a single MP3, spoken by the on-device Kokoro voice. Long
        inputs are batched automatically — no length limit, nothing leaves your machine.
      </p>

      {/* Input mode */}
      <div className="pg-seg" role="tablist">
        <button
          className={`pg-seg-btn ${inputMode === 'paste' ? 'active' : ''}`}
          onClick={() => setInputMode('paste')}
          disabled={busy}
        >
          Paste text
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
          <div className="pg-drop-icon">📄</div>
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

      {/* Batching mode — how the text is chopped into synthesis batches. Every
          mode also enforces a spoken-token ceiling so no batch overruns Kokoro's
          window (which would silently drop words). */}
      <div className="pg-mode">
        <div className="pg-mode-head">
          <span className="pg-mode-title">Batching</span>
          <span className="pg-mode-hint">
            {splitMode === 'char'
              ? 'Fast · character budget — closest to the PR-comment audio'
              : splitMode === 'token'
                ? 'Precise · BPE-token budget (tiktoken) — tighter fit to the model window'
                : 'Smart · sentence boundaries (abbreviation & decimal aware) — best for prose'}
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

      {/* Controls */}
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
        <div className="pg-progress">
          <div className="pg-bar">
            <div
              className={`pg-bar-fill ${pct == null ? 'indet' : ''}`}
              style={pct == null ? undefined : { width: `${pct}%` }}
            />
          </div>
          <div className="pg-progress-row">
            <span className="pg-progress-msg">
              {status === 'model'
                ? `Downloading voice model${modelPct != null ? ` · ${modelPct}%` : '…'} (one time)`
                : (prog?.message ?? 'Starting…')}
            </span>
            {pct != null && <span className="pg-progress-pct">{pct}%</span>}
          </div>
          {prog?.audioSeconds ? <div className="pg-progress-sub">{fmtDuration(prog.audioSeconds)} of audio so far</div> : null}
        </div>
      )}

      {/* Error */}
      {error && <div className="pg-error">⚠ {error}</div>}

      {/* Result */}
      {result && status === 'done' && (
        <div className="pg-result">
          <div className="pg-result-head">
            <span className="pg-result-title">✓ MP3 ready</span>
            <span className="pg-result-meta">
              {fmtDuration(result.durationSeconds)} · {fmtBytes(result.bytes)} · {result.voice} · {result.batchCount} batch
              {result.batchCount === 1 ? '' : 'es'}
            </span>
          </div>
          <audio className="pg-audio" src={result.url} controls />
          <div className="pg-result-actions">
            <button className="btn pg-download" onClick={() => void download()}>
              ⬇ Download MP3
            </button>
            <button
              className="btn ghost pg-download"
              onClick={() => void downloadTranscript()}
              title="Timed transcript: each segment's text and its start/end time in the MP3"
            >
              ⬇ Transcript JSON
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
