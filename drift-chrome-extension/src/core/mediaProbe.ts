// Can the browser actually play this file? Ask it, do not guess.
//
// WHY A PROBE LADDER AND NOT A MIME ALLOWLIST — this is the single most likely
// input failure in the whole feature, so it is worth being precise about:
//
//  • Chrome's `<video>` CANNOT play `video/quicktime` (.mov) or Matroska (.mkv).
//    MOV is what QuickTime and macOS screen-recording produce, so a good fraction
//    of real training footage arrives in a container the browser refuses.
//  • But a `.mov` is very often H.264+AAC in a container Chrome will happily read
//    if the bytes are close enough to MP4 — so rejecting on MIME rejects files that
//    work.
//  • And a `.mp4` extension guarantees nothing at all.
//
// Both errors are bad in opposite directions, and neither is detectable from the
// name. So: attach the file to a real video element and see what happens. Four
// steps, cheapest first, and the last one is a FIX rather than a rejection —
// mediabunny (pure TS, zero deps, tree-shaken to a few kB, DYNAMICALLY imported so
// it costs nothing until somebody drops a MOV) remuxes the stream into a container
// that plays.
//
// The probe also collects what the rest of the feature needs anyway: duration
// (unit lengths, the cover's "~34 min"), dimensions, whether there is an audio
// track at all, and a poster frame.

export interface ProbeResult {
  ok: boolean;
  /** Why it failed, in words an author can act on. */
  reason?: string;
  /** Set when a remux would probably fix it. */
  convertible?: boolean;
  duration: number;
  width: number;
  height: number;
  hasAudio: boolean;
  /** A JPEG data URI grabbed ~1s in, for the unit list and the cover. */
  poster?: string;
  mime: string;
  bytes: number;
  name: string;
}

/** Warnings that never block, but that an author should see BEFORE they build a
 *  course around the file. */
export interface ProbeWarning {
  code: 'large-file' | 'over-1080p' | 'no-audio' | 'very-long';
  message: string;
}

/** Bundling a video over this into an LMS package gets it rejected by several
 *  platforms outright. */
export const LMS_FILE_WARN_BYTES = 100 * 1024 * 1024;
/** A unit longer than this should almost certainly be split into chapters. */
export const LONG_UNIT_SECONDS = 30 * 60;

export function probeWarnings(r: ProbeResult): ProbeWarning[] {
  const out: ProbeWarning[] = [];
  if (r.bytes > LMS_FILE_WARN_BYTES) {
    out.push({
      code: 'large-file',
      message: `${Math.round(r.bytes / 1024 / 1024)} MB. Several LMS platforms reject a bundled video over 100 MB — consider 720p, or host it and link the URL.`,
    });
  }
  if (r.height > 1080) {
    out.push({ code: 'over-1080p', message: `${r.width}×${r.height}. Training video gains nothing above 1080p and costs the learner bandwidth.` });
  }
  if (!r.hasAudio) {
    out.push({ code: 'no-audio', message: 'No audio track. If this video teaches through narration, check the export.' });
  }
  if (r.duration > LONG_UNIT_SECONDS) {
    out.push({ code: 'very-long', message: `${Math.round(r.duration / 60)} minutes in one section. Import chapters to split it — one quiz after 40 minutes tests memory, not understanding.` });
  }
  return out;
}

/** Injected so the probe is testable without a real media pipeline. */
export interface ProbeDeps {
  createVideo?: () => HTMLVideoElement;
  createUrl?: (blob: Blob) => string;
  revokeUrl?: (url: string) => void;
  /** Grab a frame. Separated out because canvas is not available in every test env. */
  grabPoster?: (video: HTMLVideoElement) => string | undefined;
  /** Milliseconds to wait for metadata before declaring the file unreadable. */
  timeoutMs?: number;
}

const DEFAULT_TIMEOUT_MS = 12_000;

/**
 * The ladder.
 *
 * Step 2 (metadata) is enough for most files. Step 3 (paint a frame) exists because
 * a container can expose a duration and still fail to decode video — a metadata-only
 * pass would accept a file that plays as a black rectangle, and the author would not
 * find out until a learner did.
 */
export async function probeVideoFile(file: Blob, name: string, deps: ProbeDeps = {}): Promise<ProbeResult> {
  const mime = file.type || guessMimeFromName(name);
  const base: ProbeResult = { ok: false, duration: 0, width: 0, height: 0, hasAudio: false, mime, bytes: file.size, name };

  // Step 1 — the cheap gate.
  if (file.size === 0) return { ...base, reason: 'That file is empty.' };

  const createVideo = deps.createVideo ?? (() => document.createElement('video'));
  const createUrl = deps.createUrl ?? ((b: Blob) => URL.createObjectURL(b));
  const revokeUrl = deps.revokeUrl ?? ((u: string) => URL.revokeObjectURL(u));
  const url = createUrl(file);
  const video = createVideo();
  video.preload = 'auto';
  video.muted = true;
  // Some engines will not decode a frame for an element that was never in a
  // document; keeping it detached but sized is the compromise that works.
  video.setAttribute('playsinline', '');

  try {
    // Step 2 — metadata.
    const meta = await loadMetadata(video, url, deps.timeoutMs ?? DEFAULT_TIMEOUT_MS);
    if (!meta.ok) {
      return {
        ...base,
        reason: describeUnplayable(mime, name),
        convertible: looksConvertible(mime, name),
      };
    }

    const duration = Number.isFinite(video.duration) ? video.duration : 0;
    const width = video.videoWidth;
    const height = video.videoHeight;
    const hasAudio = detectAudio(video);

    // A container that reports no video dimensions has no video track we can draw.
    if (!width || !height) {
      return { ...base, duration, hasAudio, reason: 'That file has no playable video track.', convertible: looksConvertible(mime, name) };
    }

    // Step 3 — actually paint a frame. Also produces the poster, so the expensive
    // seek is spent once rather than twice.
    const poster = await grabFrame(video, Math.min(1, duration / 2), deps);

    return { ok: true, duration, width, height, hasAudio, poster, mime, bytes: file.size, name };
  } finally {
    video.removeAttribute('src');
    try {
      video.load();
    } catch {
      /* detached element; nothing to unload */
    }
    revokeUrl(url);
  }
}

function loadMetadata(video: HTMLVideoElement, url: string, timeoutMs: number): Promise<{ ok: boolean }> {
  return new Promise((resolve) => {
    let settled = false;
    const done = (ok: boolean) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      video.removeEventListener('loadedmetadata', onOk);
      video.removeEventListener('error', onErr);
      resolve({ ok });
    };
    const onOk = () => done(true);
    const onErr = () => done(false);
    // A hung load is indistinguishable from a slow one, so the timeout IS the
    // answer for a file the engine will never finish reading.
    const timer = setTimeout(() => done(false), timeoutMs);
    video.addEventListener('loadedmetadata', onOk);
    video.addEventListener('error', onErr);
    video.src = url;
  });
}

async function grabFrame(video: HTMLVideoElement, at: number, deps: ProbeDeps): Promise<string | undefined> {
  if (deps.grabPoster) return deps.grabPoster(video);
  if (typeof document === 'undefined') return undefined;
  try {
    await seekTo(video, at);
    const canvas = document.createElement('canvas');
    // 480px wide is enough for a 220px card at 2× DPR and keeps the data URI to a
    // few KB — these are stored in chrome.storage.local's index, which is small.
    const scale = Math.min(1, 480 / Math.max(1, video.videoWidth));
    canvas.width = Math.max(1, Math.round(video.videoWidth * scale));
    canvas.height = Math.max(1, Math.round(video.videoHeight * scale));
    const ctx = canvas.getContext('2d');
    if (!ctx) return undefined;
    ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
    return canvas.toDataURL('image/jpeg', 0.72);
  } catch {
    // No poster is a cosmetic loss; it must never fail the probe.
    return undefined;
  }
}

function seekTo(video: HTMLVideoElement, time: number): Promise<void> {
  return new Promise((resolve) => {
    let settled = false;
    const done = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      video.removeEventListener('seeked', done);
      resolve();
    };
    const timer = setTimeout(done, 4000);
    video.addEventListener('seeked', done);
    try {
      video.currentTime = time;
    } catch {
      done();
    }
  });
}

/**
 * Is there an audio track?
 *
 * `audioTracks` is the honest answer and Chrome does not implement it, so this is a best
 * effort and the caller treats a false as a WARNING, never a rejection.
 *
 * Unknown → assume yes. A false warning about missing audio on every file would train the
 * author to ignore warnings, which costs more than the missing check.
 *
 * `webkitAudioDecodedByteCount` USED TO BE CONSULTED HERE AND MUST NOT BE. Chrome implements it,
 * so the branch always ran, and it counts bytes DECODED SO FAR — which at probe time, right
 * after metadata and before a single frame has played, is 0 for every file. `count > 0` was
 * therefore always false, and the policy in the paragraph above was inverted into the precise
 * harm it warns against. Measured in the loaded extension: an MP4 muxed with a real AAC track
 * (ffprobe: `1,aac,audio,1`) was stored as `hasAudio: false`, so every narrated video an author
 * uploaded earned a bogus "No audio track" warning. A zero there means "nothing decoded yet",
 * never "nothing to decode", and there is no cheap way to tell those apart — hence no branch.
 */
function detectAudio(video: HTMLVideoElement): boolean {
  const withTracks = video as HTMLVideoElement & { audioTracks?: { length: number } };
  if (withTracks.audioTracks) return withTracks.audioTracks.length > 0;
  return true;
}

const CONVERTIBLE = [/quicktime/i, /matroska/i, /x-msvideo/i, /\.mov$/i, /\.mkv$/i, /\.avi$/i, /\.wmv$/i, /\.flv$/i];

function looksConvertible(mime: string, name: string): boolean {
  return CONVERTIBLE.some((re) => re.test(mime) || re.test(name));
}

function describeUnplayable(mime: string, name: string): string {
  if (/quicktime/i.test(mime) || /\.mov$/i.test(name)) {
    return 'This is a QuickTime (.mov) file, which Chrome cannot play directly. Converting keeps the same picture and sound.';
  }
  if (/matroska/i.test(mime) || /\.mkv$/i.test(name)) {
    return 'This is a Matroska (.mkv) file, which Chrome cannot play directly. Converting keeps the same picture and sound.';
  }
  if (looksConvertible(mime, name)) return `Chrome cannot play ${mime || 'this format'} directly. Converting should fix it.`;
  return `Chrome could not read this file${mime ? ` (${mime})` : ''}. Try exporting it as MP4 (H.264).`;
}

function guessMimeFromName(name: string): string {
  const ext = name.toLowerCase().match(/\.([a-z0-9]+)$/)?.[1] ?? '';
  const map: Record<string, string> = {
    mp4: 'video/mp4',
    m4v: 'video/mp4',
    webm: 'video/webm',
    mov: 'video/quicktime',
    mkv: 'video/x-matroska',
    avi: 'video/x-msvideo',
    ogv: 'video/ogg',
  };
  return map[ext] ?? '';
}

// ── conversion ───────────────────────────────────────────────────────────────

export interface ConvertProgress {
  phase: 'reading' | 'converting' | 'finishing';
  fraction: number | null;
}

/**
 * Remux an unplayable container into one Chrome can open.
 *
 * REMUX, not transcode, whenever possible: the H.264 stream inside a .mov is
 * already exactly what an .mp4 holds, so moving it costs seconds and loses nothing.
 * Only a genuinely foreign codec needs re-encoding, and mediabunny decides that.
 *
 * The import is DYNAMIC on purpose. This path runs when somebody drops a MOV — a
 * minority of sessions — and the studio's first paint must not carry a media
 * toolkit it will usually never call. It also means the tool degrades honestly if
 * the dependency is absent: a clear message rather than a crash.
 */
export async function convertToPlayable(
  file: Blob,
  name: string,
  onProgress?: (p: ConvertProgress) => void,
): Promise<{ blob: Blob; name: string; mime: string } | { error: string }> {
  onProgress?.({ phase: 'reading', fraction: null });
  const mb = await loadMediabunny();
  if (!mb) {
    return {
      error: 'The video converter could not be loaded. Reload the extension, or export the file as MP4 (H.264) and try again.',
    };
  }

  try {
    const input = new mb.Input({ source: new mb.BlobSource(file), formats: mb.ALL_FORMATS });
    onProgress?.({ phase: 'converting', fraction: null });
    const output = new mb.Output({ format: new mb.Mp4OutputFormat(), target: new mb.BufferTarget() });
    const conversion = await mb.Conversion.init({ input, output });
    conversion.onProgress = (fraction: number) => onProgress?.({ phase: 'converting', fraction });
    await conversion.execute();
    onProgress?.({ phase: 'finishing', fraction: 1 });
    const buffer = output.target.buffer;
    if (!buffer) return { error: 'The conversion produced no output.' };
    return { blob: new Blob([buffer], { type: 'video/mp4' }), name: name.replace(/\.[^.]+$/, '') + '.mp4', mime: 'video/mp4' };
  } catch (e) {
    return { error: `Could not convert that file: ${e instanceof Error ? e.message : String(e)}` };
  }
}

/** Only what this module calls. Narrower than the library's own types on purpose: this is
 *  the contract the convert path depends on, and keeping it explicit means a breaking change
 *  upstream shows up here rather than three call sites deep. */
interface MediabunnyModule {
  Input: new (opts: { source: unknown; formats: unknown }) => unknown;
  BlobSource: new (b: Blob) => unknown;
  Output: new (opts: { format: unknown; target: { buffer: ArrayBuffer | null } }) => { target: { buffer: ArrayBuffer | null } };
  Mp4OutputFormat: new () => unknown;
  BufferTarget: new () => { buffer: ArrayBuffer | null };
  ALL_FORMATS: unknown;
  Conversion: { init(opts: { input: unknown; output: unknown }): Promise<{ onProgress?: (f: number) => void; execute(): Promise<void> }> };
}

/**
 * Load the converter, lazily.
 *
 * A LITERAL specifier, and that detail is the whole function. The first version put the
 * name in a variable with `@vite-ignore`, reasoning that the dependency was optional and the
 * build should not fail without it. The effect was the opposite of the intent: the bundler
 * left `import("mediabunny")` in the output as a BARE specifier, which a browser cannot
 * resolve — so it threw, was caught here, and every MOV or MKV drop was told "the converter
 * is not installed" while the package sat in node_modules. A soft failure that is always
 * taken is just a broken feature with a polite message.
 *
 * With a literal, Vite resolves it and emits it as its own chunk, so it is still only
 * fetched when somebody actually drops a file that needs converting — which was the real
 * requirement. The try/catch stays for a genuinely failed chunk load (offline, evicted
 * cache), where degrading to a message IS right.
 */
async function loadMediabunny(): Promise<MediabunnyModule | null> {
  try {
    return (await import('mediabunny')) as unknown as MediabunnyModule;
  } catch {
    return null;
  }
}
