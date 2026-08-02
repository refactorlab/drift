// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import { LMS_FILE_WARN_BYTES, LONG_UNIT_SECONDS, probeVideoFile, probeWarnings, type ProbeResult } from './mediaProbe';

/**
 * A fake `<video>` under test control.
 *
 * The probe's whole job is to ASK the engine rather than guess from a MIME type, so
 * the test's job is to be the engine — including the two cases that matter most: a
 * container that errors, and one that reports metadata but no video track.
 */
function fakeVideo(behaviour: { ok: boolean; duration?: number; width?: number; height?: number; hang?: boolean; audioTracks?: number; webkitAudioDecodedByteCount?: number }): HTMLVideoElement {
  const listeners = new Map<string, Set<() => void>>();
  const el = {
    preload: '',
    muted: false,
    src: '',
    readyState: 0,
    duration: behaviour.duration ?? 0,
    videoWidth: behaviour.width ?? 0,
    videoHeight: behaviour.height ?? 0,
    currentTime: 0,
    // Only defined when the test asks for them, so the default fake mirrors Chrome: no
    // `audioTracks`, and a decoded-byte counter that is still 0 at probe time.
    ...(behaviour.audioTracks === undefined ? {} : { audioTracks: { length: behaviour.audioTracks } }),
    ...(behaviour.webkitAudioDecodedByteCount === undefined ? {} : { webkitAudioDecodedByteCount: behaviour.webkitAudioDecodedByteCount }),
    setAttribute() {},
    removeAttribute() {},
    load() {},
    addEventListener(event: string, fn: () => void) {
      const set = listeners.get(event) ?? new Set();
      set.add(fn);
      listeners.set(event, set);
      // Setting `src` is what starts a load; fire the outcome on the next microtask,
      // the way a real element would.
      if ((event === 'loadedmetadata' || event === 'error') && !behaviour.hang) {
        queueMicrotask(() => {
          if (behaviour.ok && event === 'loadedmetadata') fn();
          if (!behaviour.ok && event === 'error') fn();
        });
      }
      if (event === 'seeked') queueMicrotask(fn);
    },
    removeEventListener(event: string, fn: () => void) {
      listeners.get(event)?.delete(fn);
    },
  };
  return el as unknown as HTMLVideoElement;
}

const deps = (video: HTMLVideoElement) => ({
  createVideo: () => video,
  createUrl: () => 'blob:fake',
  revokeUrl: () => {},
  grabPoster: () => 'data:image/jpeg;base64,AAAA',
  timeoutMs: 50,
});

describe('the probe ladder', () => {
  it('rejects an empty file at the cheap gate, without touching the engine', async () => {
    const createVideo = vi.fn();
    const result = await probeVideoFile(new Blob([]), 'x.mp4', { createVideo });
    expect(result.ok).toBe(false);
    expect(result.reason).toContain('empty');
    expect(createVideo).not.toHaveBeenCalled();
  });

  it('accepts a file the engine can read, and reports what the rest of the tool needs', async () => {
    const result = await probeVideoFile(new Blob(['x'], { type: 'video/mp4' }), 'a.mp4', deps(fakeVideo({ ok: true, duration: 128.4, width: 1920, height: 1080 })));
    expect(result).toMatchObject({ ok: true, duration: 128.4, width: 1920, height: 1080, mime: 'video/mp4' });
    expect(result.poster).toContain('data:image/jpeg');
  });

  it('offers CONVERSION for a .mov rather than rejecting it', async () => {
    // The single most likely input failure: MOV is what a Mac screen-recording gives
    // you, and Chrome will not play video/quicktime.
    const result = await probeVideoFile(new Blob(['x'], { type: 'video/quicktime' }), 'demo.mov', deps(fakeVideo({ ok: false })));
    expect(result.ok).toBe(false);
    expect(result.convertible).toBe(true);
    expect(result.reason).toContain('QuickTime');
  });

  it('offers conversion for .mkv too', async () => {
    const result = await probeVideoFile(new Blob(['x']), 'demo.mkv', deps(fakeVideo({ ok: false })));
    expect(result.convertible).toBe(true);
    expect(result.reason).toContain('Matroska');
  });

  it('does NOT claim a genuinely foreign file is convertible', async () => {
    const result = await probeVideoFile(new Blob(['x'], { type: 'application/pdf' }), 'a.pdf', deps(fakeVideo({ ok: false })));
    expect(result.ok).toBe(false);
    expect(result.convertible).toBe(false);
    expect(result.reason).toContain('MP4');
  });

  it('rejects a container with metadata but NO VIDEO TRACK', async () => {
    // A metadata-only pass would accept this and the author would find out when a
    // learner watched a black rectangle.
    const result = await probeVideoFile(new Blob(['x'], { type: 'video/mp4' }), 'audio-only.mp4', deps(fakeVideo({ ok: true, duration: 60, width: 0, height: 0 })));
    expect(result.ok).toBe(false);
    expect(result.reason).toContain('no playable video track');
  });

  it('treats a hung load as unreadable rather than waiting forever', async () => {
    const result = await probeVideoFile(new Blob(['x'], { type: 'video/mp4' }), 'slow.mp4', deps(fakeVideo({ ok: true, hang: true })));
    expect(result.ok).toBe(false);
  });

  it('guesses a MIME from the extension when the Blob has none', async () => {
    const result = await probeVideoFile(new Blob(['x']), 'clip.webm', deps(fakeVideo({ ok: true, duration: 10, width: 640, height: 360 })));
    expect(result.mime).toBe('video/webm');
  });

  it('never fails the probe because a poster could not be grabbed', async () => {
    const result = await probeVideoFile(new Blob(['x'], { type: 'video/mp4' }), 'a.mp4', {
      ...deps(fakeVideo({ ok: true, duration: 10, width: 640, height: 360 })),
      grabPoster: () => undefined,
    });
    expect(result.ok).toBe(true);
    expect(result.poster).toBeUndefined();
  });
});

describe('warnings advise, never block', () => {
  const base: ProbeResult = { ok: true, duration: 300, width: 1280, height: 720, hasAudio: true, mime: 'video/mp4', bytes: 5_000_000, name: 'a.mp4' };

  it('says nothing about a sensible file', () => {
    expect(probeWarnings(base)).toEqual([]);
  });

  it('warns about a file an LMS will reject', () => {
    const w = probeWarnings({ ...base, bytes: LMS_FILE_WARN_BYTES + 1 });
    expect(w.map((x) => x.code)).toContain('large-file');
    expect(w[0].message).toContain('100 MB');
  });

  it('warns above 1080p, which costs the learner bandwidth for nothing', () => {
    expect(probeWarnings({ ...base, width: 3840, height: 2160 }).map((x) => x.code)).toContain('over-1080p');
  });

  it('warns when there is no audio track', () => {
    expect(probeWarnings({ ...base, hasAudio: false }).map((x) => x.code)).toContain('no-audio');
  });

  it('does NOT cry "no audio" over a normal narrated video', async () => {
    // THE BUG: Chrome implements `webkitAudioDecodedByteCount`, and it counts bytes decoded so
    // far — 0 at probe time, before anything has played. The old check returned `count > 0`, so
    // every file came back `hasAudio: false`. Confirmed in the loaded extension against an MP4
    // with a real AAC track (ffprobe: `1,aac,audio,1`), stored as hasAudio: false.
    const chromeLike = fakeVideo({ ok: true, duration: 3, width: 640, height: 360, webkitAudioDecodedByteCount: 0 });
    const result = await probeVideoFile(new Blob(['x'], { type: 'video/mp4' }), 'narrated.mp4', deps(chromeLike));
    expect(result.ok).toBe(true);
    expect(result.hasAudio).toBe(true);
    expect(probeWarnings(result).map((x) => x.code)).not.toContain('no-audio');
  });

  it('still believes audioTracks where an engine implements it', async () => {
    const silent = await probeVideoFile(new Blob(['x'], { type: 'video/mp4' }), 'silent.mp4', deps(fakeVideo({ ok: true, duration: 3, width: 640, height: 360, audioTracks: 0 })));
    expect(silent.hasAudio).toBe(false);
    expect(probeWarnings(silent).map((x) => x.code)).toContain('no-audio');

    const noisy = await probeVideoFile(new Blob(['x'], { type: 'video/mp4' }), 'noisy.mp4', deps(fakeVideo({ ok: true, duration: 3, width: 640, height: 360, audioTracks: 1 })));
    expect(noisy.hasAudio).toBe(true);
  });

  it('suggests splitting a very long section', () => {
    const w = probeWarnings({ ...base, duration: LONG_UNIT_SECONDS + 1 });
    expect(w.map((x) => x.code)).toContain('very-long');
    // The reason matters more than the number: one quiz after 40 minutes tests memory.
    expect(w.find((x) => x.code === 'very-long')?.message).toContain('chapters');
  });
});
