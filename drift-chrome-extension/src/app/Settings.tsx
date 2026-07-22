import { useEffect, useState } from 'react';
import { signInWithGoogle, signOut, type AuthState } from '../auth/google';
import { HAS_GOOGLE_OAUTH } from '../config';
import { patchSettings, type Settings as SettingsT, type ThemePref } from '../state/settings';
import { ensureScanner } from '../core/scannerStore';
import { downloadTts } from '../core/ttsStore';
import { downloadBrain } from '../core/brainStore';
import { isBrainSupported } from '../core/brainRuntime';
import { DEFAULT_GEMINI_LIVE_MODEL } from '../core/geminiLiveController';
import { checkOllama, DEFAULT_OLLAMA_URL, type OllamaStatus } from '../core/ollamaBrain';
import { KOKORO_VOICE_SID, DEFAULT_VOICE } from '../core/ttsProvider';
import { GoogleIcon } from './GoogleIcon';
import { getHistory, clearHistoryForPr, type ScanRecord } from '../state/scanHistory';
import { removeSpokenAudioForUrl } from '../state/spokenAudio';
import { currentVersion } from '../core/changelog';
import { patchUpdateStatus } from '../state/updateStatus';

// The live-scan engine dependency: shows the acquired wasm version + source.
//   • "Check for update" re-verifies the BUNDLED build (the store-compliant
//     default that ships in the package).
//   • "Download latest" is the OPTIONAL override — it pulls the prebuilt wasm
//     from the GitHub release and caches it on-device, so this device runs the
//     latest scanner without waiting for a Web Store update. (Remote wasm isn't
//     the store default — MV3 forbids remote code — so this is a dev/sideload
//     affordance.) Once downloaded, every scan uses the cached build.
function ScannerRow({ settings }: { settings: SettingsT }) {
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const [pct, setPct] = useState<number | null>(null);
  const s = settings.scanner;
  const downloaded = s?.source === 'remote';

  async function recheck() {
    setBusy(true);
    setNote(null);
    try {
      const r = await ensureScanner((p) => setNote(p.phase));
      setNote(r.status === 'ready' ? `Up to date · v${r.meta.version}` : `${r.status} · v${r.meta.version}`);
    } catch (e) {
      setNote(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  async function download() {
    // STORE BUILD GUARD: __DRIFT_STORE_BUILD__ is statically `true` in the
    // Web Store build, so everything below is dead-code-eliminated and the
    // remote-download module (scannerDownload.ts) never enters the bundle.
    if (__DRIFT_STORE_BUILD__) return;
    setBusy(true);
    setNote(null);
    setPct(0);
    try {
      // Dynamic import so the store build (where this line is unreachable) drops
      // the module entirely — keeps fetch-remote-wasm code out of the package.
      const { downloadScanner } = await import('../core/scannerDownload');
      const r = await downloadScanner((p) => {
        setNote(p.phase);
        setPct(p.fraction != null ? Math.round(p.fraction * 100) : null);
      });
      setNote(r.status === 'ready' ? `Up to date · v${r.meta.version}` : `${r.status} · v${r.meta.version}`);
    } catch (e) {
      setNote(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
      setPct(null);
    }
  }

  return (
    <>
      <div className="section-title">Scan engine</div>
      <div className="row">
        <div className="grow">
          <div className="label">Static drift profiler (WASM)</div>
          <div className="hint">
            {note ??
              (s
                ? `v${s.version} · ${(s.bytes / 1024 / 1024).toFixed(1)} MB · ${s.source}`
                : 'Not acquired yet')}
            {busy && pct != null && ` · ${pct}%`}
          </div>
        </div>
        <button className="btn ghost" onClick={() => void recheck()} disabled={busy}>
          {busy && pct == null ? 'Checking…' : 'Check for update'}
        </button>
      </div>
      {/* DEV/SIDELOAD ONLY. __DRIFT_STORE_BUILD__ is statically true in the
          store build, so this whole row is dead-code-eliminated and never
          renders — the shipping package has no remote-download affordance. */}
      {!__DRIFT_STORE_BUILD__ && (
        <div className="row" style={{ borderBottom: 'none' }}>
          <div className="grow">
            <div className="label">Latest from release</div>
            <div className="hint">
              Download the newest scanner from the Drift release and run it on this device.
            </div>
          </div>
          <button className="btn ghost" onClick={() => void download()} disabled={busy}>
            {busy && pct != null ? (pct ? `Downloading ${pct}%` : 'Downloading…') : downloaded ? 'Re-download' : 'Download latest'}
          </button>
        </div>
      )}
    </>
  );
}

// The live-scan voice engine: the Kokoro WASM synthesizer that speaks the
// spoken summary (the same engine the action uses). Shows the acquired version,
// lets the user toggle audio, pick a voice, and re-check / update the engine.
// When the engine isn't staged, the live scan fails soft to the system voice.
function VoiceEngineRow({ settings }: { settings: SettingsT }) {
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const [pct, setPct] = useState<number | null>(null);
  const s = settings.tts;
  const enabled = settings.ttsEnabled !== false; // default on
  const voice = settings.ttsVoice ?? DEFAULT_VOICE;
  const downloaded = s?.source === 'remote';

  // Explicitly download the ~92 MB Kokoro model (a one-time action). Once it's
  // recorded, every live scan synthesises with Kokoro by default.
  async function download() {
    setBusy(true);
    setNote(null);
    setPct(0);
    try {
      const r = await downloadTts((p) => {
        setNote(p.phase);
        setPct(p.fraction != null ? Math.round(p.fraction * 100) : null);
      });
      setNote(r.status === 'ready' ? `Up to date · ${r.meta.version}` : `Downloaded · ${r.meta.version}`);
    } catch (e) {
      setNote(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
      setPct(null);
    }
  }

  return (
    <>
      <div className="section-title">Voice engine</div>
      <div className="row">
        <div className="grow">
          <div className="label">Spoken summary</div>
          <div className="hint">Narrate the live scan with the on-device Kokoro voice (no AI, no API).</div>
        </div>
        <Switch on={enabled} onChange={(v) => void patchSettings({ ttsEnabled: v })} />
      </div>
      <div className="row">
        <div className="grow">
          <div className="label">Voice</div>
          <div className="hint">Kokoro multi-lang voice catalog — matches the action's tts-voice.</div>
        </div>
        <select
          className="model-select"
          value={voice}
          disabled={!enabled}
          onChange={(e) => void patchSettings({ ttsVoice: e.target.value })}
        >
          {Object.keys(KOKORO_VOICE_SID).map((name) => (
            <option key={name} value={name}>
              {name}
            </option>
          ))}
        </select>
      </div>
      <div className="row" style={{ borderBottom: 'none' }}>
        <div className="grow">
          <div className="label">Kokoro voice model</div>
          <div className="hint">
            {note ??
              (downloaded
                ? `${s!.version} · ${(s!.bytes / 1024 / 1024).toFixed(0)} MB · downloaded`
                : 'Not downloaded — fetch the on-device voice (~92 MB, one time). Until then the spoken summary uses your system voice.')}
            {busy && pct != null && ` · ${pct}%`}
          </div>
        </div>
        <button className="btn ghost" onClick={() => void download()} disabled={busy}>
          {busy ? (pct != null ? `Downloading ${pct}%` : 'Downloading…') : downloaded ? 'Re-download' : 'Download model'}
        </button>
      </div>
    </>
  );
}

// The in-browser AI brain: Qwen 2.5 1.5B Instruct via WebLLM (WebGPU). Lets the
// user pre-download the ~1.1 GB model and edit the assistant persona. Without the
// model the chat prompts to download it inline; without WebGPU the brain is off.
function AiBrainRow({ settings }: { settings: SettingsT }) {
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const [pct, setPct] = useState<number | null>(null);
  const [supported, setSupported] = useState<boolean | null>(null);
  const [mode, setMode] = useState<'local' | 'ollama' | 'gemini-live'>(settings.brainMode ?? 'local');
  const s = settings.brain;
  const downloaded = s?.source === 'remote';

  useEffect(() => {
    let alive = true;
    void isBrainSupported().then((ok) => alive && setSupported(ok));
    return () => {
      alive = false;
    };
  }, []);

  async function download() {
    setBusy(true);
    setNote(null);
    setPct(0);
    try {
      const r = await downloadBrain((p) => {
        setNote(p.phase);
        setPct(p.fraction != null ? Math.round(p.fraction * 100) : null);
      });
      setNote(r.status === 'ready' ? `Up to date · ${r.meta.version}` : `Downloaded · ${r.meta.version}`);
    } catch (e) {
      setNote(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
      setPct(null);
    }
  }

  return (
    <>
      <div className="section-title">AI assistant</div>
      <div className="row">
        <div className="grow">
          <div className="label">Chat brain</div>
          <div className="hint">On-device runs on WebGPU; Gemini uses the free API on your key (chat + voice); Ollama uses your local models.</div>
        </div>
        <select
          className="model-select"
          value={mode}
          onChange={(e) => {
            const m = e.target.value as 'local' | 'ollama' | 'gemini-live';
            setMode(m);
            void patchSettings({ brainMode: m });
          }}
        >
          <option value="local">On-device (Qwen)</option>
          <option value="gemini-live">Gemini (free API)</option>
          <option value="ollama">Ollama (local)</option>
        </select>
      </div>
      {mode === 'ollama' && <OllamaConfig settings={settings} />}
      {mode === 'gemini-live' && (
        <>
          <div className="row">
            <div className="grow">
              <div className="label">Gemini API key</div>
              <div className="hint">Free key from aistudio.google.com/app/api-keys — stored on-device, sent only to Google.</div>
            </div>
          </div>
          <div className="row">
            <input
              className="persona-input"
              type="password"
              placeholder="AIza…"
              defaultValue={settings.geminiApiKey ?? ''}
              onBlur={(e) => void patchSettings({ geminiApiKey: e.target.value.trim() || undefined })}
            />
          </div>
          <div className="row">
            <div className="grow">
              <div className="label">Gemini Live model</div>
              <div className="hint">Voice uses Gemini’s native speech — no Whisper or Kokoro download.</div>
            </div>
            <input
              className="model-select"
              placeholder={DEFAULT_GEMINI_LIVE_MODEL}
              defaultValue={settings.geminiLiveModel ?? ''}
              onBlur={(e) => void patchSettings({ geminiLiveModel: e.target.value.trim() || undefined })}
            />
          </div>
        </>
      )}
      <div className="row">
        <div className="grow">
          <div className="label">Assistant persona</div>
          <div className="hint">System prompt for the on-device chat brain (leave blank for the default).</div>
        </div>
      </div>
      <div className="row">
        <textarea
          className="persona-input"
          rows={2}
          placeholder="You are Andy, a concise on-device assistant…"
          defaultValue={settings.persona ?? ''}
          onBlur={(e) => void patchSettings({ persona: e.target.value.trim() || undefined })}
        />
      </div>
      {mode === 'local' && (
        <div className="row" style={{ borderBottom: 'none' }}>
          <div className="grow">
            <div className="label">AI model (Qwen 2.5 1.5B)</div>
            <div className="hint">
              {supported === false
                ? 'This browser has no WebGPU — the on-device AI can’t run here.'
                : (note ??
                  (downloaded
                    ? `${s!.version} · ~${(s!.bytes / 1024 / 1024 / 1024).toFixed(1)} GB · downloaded`
                    : 'Not downloaded — fetch the on-device AI model (~1.1 GB, one time). Runs fully in your browser on WebGPU.'))}
              {busy && pct != null && ` · ${pct}%`}
            </div>
          </div>
          <button className="btn ghost" onClick={() => void download()} disabled={busy || supported === false}>
            {busy ? (pct != null ? `Downloading ${pct}%` : 'Downloading…') : downloaded ? 'Re-download' : 'Download model'}
          </button>
        </div>
      )}
    </>
  );
}

// One OS-labelled, COPYABLE setup command (the browser can't set OLLAMA_ORIGINS for the
// user, so we hand them the exact line to paste). Quotes are baked in so the shell can't
// expand the value.
function CopyableCmd({ os, cmd }: { os: string; cmd: string }) {
  const [copied, setCopied] = useState(false);
  const copy = () =>
    void navigator.clipboard
      ?.writeText(cmd)
      .then(() => {
        setCopied(true);
        window.setTimeout(() => setCopied(false), 1500);
      })
      .catch(() => {});
  return (
    <div style={{ marginTop: 8 }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
        <span style={{ fontSize: 11, fontWeight: 700, letterSpacing: '.02em', opacity: 0.85 }}>{os}</span>
        <button type="button" className="btn ghost" style={{ fontSize: 11, padding: '1px 8px' }} onClick={copy}>
          {copied ? 'Copied ✓' : 'Copy'}
        </button>
      </div>
      <code style={{ display: 'block', marginTop: 3, padding: '6px 8px', borderRadius: 6, background: 'rgba(0,0,0,.22)', fontSize: 11.5, whiteSpace: 'pre-wrap', wordBreak: 'break-all' }}>
        {cmd}
      </code>
    </div>
  );
}

// Ollama provider config: a base-URL field, a live model dropdown fetched from the local
// server's /api/tags, and — when it can't connect — the exact OLLAMA_ORIGINS command to
// allow THIS extension's origin (the one setup step that the browser can't do for you).
function OllamaConfig({ settings }: { settings: SettingsT }) {
  const [baseUrl, setBaseUrl] = useState(settings.ollamaBaseUrl ?? DEFAULT_OLLAMA_URL);
  const [status, setStatus] = useState<OllamaStatus | null>(null);
  const [testing, setTesting] = useState(false);
  const extId = typeof chrome !== 'undefined' ? chrome.runtime?.id : undefined;

  async function test(url: string) {
    setTesting(true);
    const r = await checkOllama(url);
    setStatus(r);
    setTesting(false);
    // If the saved model is no longer installed, drop it so the user re-picks.
    if (r.ok && settings.ollamaModel && !r.models.includes(settings.ollamaModel)) {
      void patchSettings({ ollamaModel: undefined });
    }
  }

  // Probe once when the Ollama panel opens.
  useEffect(() => {
    void test(baseUrl);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const hasModels = (status?.models.length ?? 0) > 0;
  // The exact origin to allow (this extension), quoted so no shell expands it. One command
  // per OS — each quits/stops the running Ollama, then restarts it with the origin allowed.
  const origin = extId ? `chrome-extension://${extId}` : 'chrome-extension://*';
  const cmds = {
    mac: `osascript -e 'quit app "Ollama"'; pkill -x ollama; OLLAMA_ORIGINS='${origin}' ollama serve`,
    linux: `pkill ollama; OLLAMA_ORIGINS='${origin}' ollama serve`,
    windows: `Stop-Process -Name ollama -Force -ErrorAction SilentlyContinue; $env:OLLAMA_ORIGINS='${origin}'; ollama serve`,
  };
  const blocked = !!status && !status.ok; // detected a 403 / unreachable → red; else a muted guide
  return (
    <>
      <div className="row">
        <div className="grow">
          <div className="label">Ollama server</div>
          <div className="hint">A local Ollama (ollama.com) — nothing is downloaded here; your models run in Ollama.</div>
        </div>
        <input
          className="model-select"
          defaultValue={baseUrl}
          placeholder={DEFAULT_OLLAMA_URL}
          onBlur={(e) => {
            const u = e.target.value.trim() || DEFAULT_OLLAMA_URL;
            setBaseUrl(u);
            void patchSettings({ ollamaBaseUrl: u === DEFAULT_OLLAMA_URL ? undefined : u });
            void test(u);
          }}
        />
      </div>
      <div className="row">
        <div className="grow">
          <div className="label">Model</div>
          <div className="hint">
            {testing
              ? 'Checking Ollama…'
              : status?.blocked
                ? '⚠️ Models found, but Ollama is blocking chat from this extension (HTTP 403) — allow the origin below.'
                : status?.ok
                  ? status.models.length
                    ? `${status.models.length} installed model(s)`
                    : 'Connected, but no models — run `ollama pull <model>`.'
                  : (status?.error ?? 'Not connected.')}
          </div>
        </div>
        {hasModels ? (
          <select
            className="model-select"
            value={settings.ollamaModel ?? ''}
            onChange={(e) => void patchSettings({ ollamaModel: e.target.value || undefined })}
          >
            <option value="">Choose…</option>
            {status!.models.map((m) => (
              <option key={m} value={m}>
                {m}
              </option>
            ))}
          </select>
        ) : (
          <button className="btn ghost" onClick={() => void test(baseUrl)} disabled={testing}>
            {testing ? 'Testing…' : 'Test connection'}
          </button>
        )}
      </div>
      {/* Setup GUIDE — always shown in Ollama mode so the commands to allow this extension are
          at hand. Red when we detect a block (403 / unreachable); a muted reference otherwise. */}
      <div className="row" style={{ borderBottom: 'none' }}>
        <div
          className="grow"
          style={{
            borderLeft: `3px solid ${blocked ? '#f85149' : 'rgba(127,127,127,.4)'}`,
            background: blocked ? 'rgba(248,81,73,.10)' : 'rgba(127,127,127,.07)',
            borderRadius: 8,
            padding: '8px 10px',
          }}
        >
          <div style={{ color: blocked ? '#f85149' : 'inherit', fontWeight: 700, fontSize: 12, marginBottom: 2 }}>
            {blocked ? '⚠️ Ollama is blocking this extension' : 'Allow this extension in Ollama'}
          </div>
          <div className="hint" style={{ marginBottom: 2 }}>
            Ollama only answers chat from allowed origins. <b>Quit the Ollama app</b>, then paste the line for your OS in a
            terminal (the quotes matter — they stop the shell mangling the value). Leave it running.
          </div>
          <CopyableCmd os="macOS" cmd={cmds.mac} />
          <CopyableCmd os="Linux" cmd={cmds.linux} />
          <CopyableCmd os="Windows (PowerShell)" cmd={cmds.windows} />
          <div className="hint" style={{ marginTop: 8, opacity: 0.7 }}>
            Then press <b>Test connection</b> above. {extId ? 'This allows only this extension.' : ''}
          </div>
        </div>
      </div>
    </>
  );
}

function Switch({ on, onChange }: { on: boolean; onChange: (v: boolean) => void }) {
  return (
    <label className="switch">
      <input type="checkbox" checked={on} onChange={(e) => onChange(e.target.checked)} />
      <span className="track" />
    </label>
  );
}

function Account({ auth }: { auth: AuthState | null }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const profile = auth?.profile ?? null;
  const isGoogle = auth?.provider === 'google';
  const initial = (profile?.name || 'G').charAt(0).toUpperCase();

  async function connectGoogle() {
    setBusy(true);
    setError(null);
    try {
      await signInWithGoogle();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <div className="section-title">Account</div>
      <div className="row">
        {profile?.picture ? (
          <img className="avatar" src={profile.picture} alt="" />
        ) : (
          <div className="avatar avatar-initial">{initial}</div>
        )}
        <div className="grow">
          <div className="label">{profile?.name ?? 'Guest'}</div>
          <div className="hint">
            {isGoogle ? profile?.email : 'Guest · local to this device'}
          </div>
        </div>
        {isGoogle ? (
          <button className="btn ghost" onClick={() => void signOut()}>
            Sign out
          </button>
        ) : (
          <button
            className="btn google"
            onClick={() => void connectGoogle()}
            disabled={busy || !HAS_GOOGLE_OAUTH}
            title={HAS_GOOGLE_OAUTH ? 'Connect your Google account' : 'Set a Google client id in src/config.ts'}
          >
            <GoogleIcon />
            {busy ? 'Connecting…' : 'Connect Google'}
          </button>
        )}
      </div>
      {error && <div className="row hint" style={{ color: 'var(--drift-bad-soft)' }}>{error}</div>}
    </>
  );
}

// Coarse "x ago" for the saved-scan rows.
function timeAgo(ts: number): string {
  const s = Math.max(0, Math.round((Date.now() - ts) / 1000));
  if (s < 60) return 'just now';
  const m = Math.round(s / 60);
  if (m < 60) return `${m}m ago`;
  const h = Math.round(m / 60);
  if (h < 24) return `${h}h ago`;
  return `${Math.round(h / 24)}d ago`;
}

interface ScanGroup {
  url: string;
  title: string;
  count: number;
  lastTs: number;
}

function groupByPr(records: ScanRecord[]): ScanGroup[] {
  const byUrl = new Map<string, ScanRecord[]>();
  for (const r of records) {
    const list = byUrl.get(r.url);
    if (list) list.push(r);
    else byUrl.set(r.url, [r]);
  }
  return [...byUrl.values()]
    .map((recs) => ({
      url: recs[0].url,
      title: `${recs[0].owner}/${recs[0].repo} #${recs[0].number}`,
      count: recs.length,
      lastTs: Math.max(...recs.map((r) => r.ts)),
    }))
    .sort((a, b) => b.lastTs - a.lastTs);
}

// Saved scans live in chrome.storage.local (state/scanHistory + state/spokenAudio).
// This section makes that storage visible and manageable: one row per PR, with a
// per-PR delete that drops BOTH the scan history and its cached spoken audio.
function SavedScans() {
  const [groups, setGroups] = useState<ScanGroup[] | null>(null);

  async function load() {
    setGroups(groupByPr(await getHistory()));
  }
  useEffect(() => {
    void load();
  }, []);

  async function deletePr(url: string) {
    await clearHistoryForPr(url);
    await removeSpokenAudioForUrl(url);
    await load();
  }

  if (groups == null) return null;

  return (
    <>
      <div className="section-title">Saved scans · {groups.length}</div>
      {groups.length === 0 ? (
        <div className="hint" style={{ padding: '6px 0' }}>
          No scans saved yet. Run a live scan and it’s stored here for instant replay.
        </div>
      ) : (
        groups.map((g) => (
          <div className="row" key={g.url}>
            <div className="grow">
              <div className="label">{g.title}</div>
              <div className="hint">
                {g.count} scan{g.count === 1 ? '' : 's'} · last {timeAgo(g.lastTs)}
              </div>
            </div>
            <button
              className="btn ghost danger"
              onClick={() => void deletePr(g.url)}
              title="Delete this PR's saved scans and audio"
            >
              Delete
            </button>
          </div>
        ))
      )}
    </>
  );
}

// Account + preferences. Writes straight through to chrome.storage; the store
// subscription re-renders the rest of the app.
// Extension version + a manual "check now". Chrome already auto-updates from the
// Web Store on its own schedule (startup + every few hours, applied only when the
// extension is idle), so this is a nudge, not the primary path: requestUpdateCheck
// asks Chrome to look now. If it finds one, onUpdateAvailable fires in the SW and
// the header banner offers a reload; otherwise we just report "up to date".
function UpdatesRow() {
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);

  async function check() {
    setBusy(true);
    setNote(null);
    void patchUpdateStatus({ lastCheckedAt: Date.now() });
    try {
      const res = await chrome.runtime.requestUpdateCheck?.();
      const status = res?.status;
      setNote(
        status === 'update_available'
          ? 'Update found — a reload prompt will appear.'
          : status === 'throttled'
            ? 'Checked too often — try again shortly.'
            : 'You’re on the latest version.',
      );
    } catch {
      // Not available when running unpacked / sideloaded (no Web Store channel).
      setNote('Update checks run only for the Web Store build.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <div className="section-title">Updates</div>
      <div className="row" style={{ borderBottom: 'none' }}>
        <div className="grow">
          <div className="label">Version {currentVersion()}</div>
          <div className="hint">
            {note ?? 'Chrome updates this extension automatically. Check now to look right away.'}
          </div>
        </div>
        <button className="btn ghost" onClick={() => void check()} disabled={busy}>
          {busy ? 'Checking…' : 'Check for updates'}
        </button>
      </div>
    </>
  );
}

export function Settings({
  auth,
  settings,
  onBack,
}: {
  auth: AuthState | null;
  settings: SettingsT;
  onBack: () => void;
}) {
  async function clearData() {
    await chrome.storage.local.clear();
  }

  return (
    <div className="drift-app drift-root">
      <header className="app-bar">
        <button className="iconbtn" title="Back" onClick={onBack}>
          ←
        </button>
        <h1>Settings</h1>
      </header>

      <div className="settings">
        <Account auth={auth} />

        <div className="section-title">Behavior</div>
        <div className="row">
          <div className="grow">
            <div className="label">Ask before acting</div>
            <div className="hint">Confirm before any action runs on your behalf.</div>
          </div>
          <Switch
            on={settings.askBeforeActing}
            onChange={(v) => void patchSettings({ askBeforeActing: v })}
          />
        </div>
        <div className="row">
          <div className="grow">
            <div className="label">Appearance</div>
            <div className="hint">Match the system theme or force one.</div>
          </div>
          <select
            className="model-select"
            value={settings.theme}
            onChange={(e) => void patchSettings({ theme: e.target.value as ThemePref })}
          >
            <option value="system">System</option>
            <option value="dark">Dark</option>
            <option value="light">Light</option>
          </select>
        </div>
        <div className="row">
          <div className="grow">
            <div className="label">Diagram sounds</div>
            <div className="hint">Soft ticks as the change-impact graph reveals. Always on in voice mode.</div>
          </div>
          <Switch
            on={settings.graphSoundEnabled !== false}
            onChange={(v) => void patchSettings({ graphSoundEnabled: v })}
          />
        </div>

        <ScannerRow settings={settings} />

        <AiBrainRow settings={settings} />

        <VoiceEngineRow settings={settings} />

        <div className="section-title">Data</div>
        <SavedScans />
        <div className="row" style={{ borderBottom: 'none' }}>
          <div className="grow">
            <div className="label">Clear local data</div>
            <div className="hint">Removes ALL saved scans, cached audio and downloaded files from this browser.</div>
          </div>
          <button className="btn ghost danger" onClick={() => void clearData()}>
            Clear all
          </button>
        </div>

        <UpdatesRow />
      </div>
    </div>
  );
}
