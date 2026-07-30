// THE RESAMPLER, WHICH HAD NO TESTS AT ALL.
//
// It is 20 lines of pure arithmetic sitting under EVERY voice interaction: the
// mic's context-rate PCM is resampled here to 16 kHz for ASR and to 24 kHz for the
// duplex FSM's framing. That makes it the highest-leverage untested file in the
// tree — a fault here does not throw, it quietly changes the pitch and length of
// what the model hears, and the symptom surfaces three layers away as "the
// transcription is bad" or "the FSM won't leave Listening".
//
// It is also the JS twin of Rust's `resample_linear` in drift-static-profiler's
// voice module, so the properties below are the contract BOTH sides owe.

import { describe, it, expect } from 'vitest';
import { resampleLinear, concatFloat32 } from './resample';

/** A sine at `hz`, sampled at `rate` for `seconds`. Real audio, not a ramp: a
 *  resampler can pass a straight line perfectly and still mangle a waveform. */
function sine(hz: number, rate: number, seconds: number): Float32Array {
  const n = Math.round(rate * seconds);
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) out[i] = Math.sin((2 * Math.PI * hz * i) / rate);
  return out;
}

describe('resampleLinear', () => {
  // The two conversions the app actually performs.
  const MIC = 48000;
  const ASR = 16000;
  const FSM = 24000;

  it('returns the input untouched when the rates already match', () => {
    const input = sine(440, MIC, 0.01);
    // Identity, and the SAME object — the capture path calls this on every audio
    // frame, so a needless copy per frame is a real cost.
    expect(resampleLinear(input, MIC, MIC)).toBe(input);
  });

  it('returns empty for empty input rather than throwing', () => {
    expect(resampleLinear(new Float32Array(0), MIC, ASR)).toHaveLength(0);
  });

  it('downsamples 48k → 16k to a third of the length', () => {
    const out = resampleLinear(sine(440, MIC, 1), MIC, ASR);
    expect(out).toHaveLength(ASR);
  });

  it('downsamples 48k → 24k to half the length', () => {
    expect(resampleLinear(sine(440, MIC, 1), MIC, FSM)).toHaveLength(FSM);
  });

  it('upsamples 16k → 48k to three times the length', () => {
    expect(resampleLinear(sine(440, ASR, 1), ASR, MIC)).toHaveLength(MIC);
  });

  // Length is the property everything downstream indexes against: the FSM frames
  // in fixed windows and the ASR pads to a fixed input size, so an off-by-one in
  // the output length shifts every subsequent window.
  it('length is round(input × ratio) for any rate pair', () => {
    for (const [inRate, outRate] of [[48000, 16000], [44100, 16000], [48000, 24000], [22050, 24000], [16000, 24000]]) {
      const input = sine(300, inRate, 0.25);
      const expected = Math.max(1, Math.round(input.length * (outRate / inRate)));
      expect(resampleLinear(input, inRate, outRate), `${inRate}→${outRate}`).toHaveLength(expected);
    }
  });

  it('never emits a zero-length buffer, even for a single sample downsampled hard', () => {
    // `Math.max(1, …)` in the implementation: one sample at 48k → 16k rounds to 0,
    // and a zero-length frame is what stalls a consumer that waits for audio.
    const out = resampleLinear(new Float32Array([0.5]), 48000, 16000);
    expect(out.length).toBeGreaterThanOrEqual(1);
    expect(out[0]).toBeCloseTo(0.5, 5);
  });

  it('preserves the waveform: a 440 Hz tone stays a 440 Hz tone through 48k → 16k', () => {
    const hz = 440;
    const out = resampleLinear(sine(hz, MIC, 0.5), MIC, ASR);
    // Count zero crossings — a cheap frequency estimate that does not need an FFT,
    // and the one that catches the classic resampler faults (wrong ratio, dropped
    // or duplicated samples) because each shows up as a changed crossing count.
    let crossings = 0;
    for (let i = 1; i < out.length; i++) if (out[i - 1] < 0 !== out[i] < 0) crossings++;
    // 0.5s of a 440Hz tone crosses zero ~2 × 440 × 0.5 = 440 times.
    expect(crossings).toBeGreaterThan(430);
    expect(crossings).toBeLessThan(450);
  });

  it('stays inside the input\'s amplitude range — linear interpolation cannot overshoot', () => {
    // Clipping is the other silent failure: a sample outside [-1, 1] is distortion
    // the model hears as noise. Interpolation between two in-range samples is
    // in-range by construction, so this is a guard on the arithmetic, not the maths.
    const out = resampleLinear(sine(1000, MIC, 0.2), MIC, ASR);
    for (const v of out) {
      expect(v).toBeGreaterThanOrEqual(-1.0001);
      expect(v).toBeLessThanOrEqual(1.0001);
    }
  });

  it('interpolates rather than picking the nearest sample', () => {
    // 2 samples at 1Hz → 3 samples at 2Hz. The middle output sits BETWEEN the two
    // inputs; a nearest-neighbour implementation would return one of them exactly.
    const out = resampleLinear(new Float32Array([0, 1]), 1, 2);
    expect(out).toHaveLength(4);
    expect(out[1]).toBeCloseTo(0.5, 5);
  });

  it('holds the last sample rather than reading past the end', () => {
    // `input[i0 + 1] ?? a` — the final output samples have no right-hand neighbour,
    // and a NaN or 0 there is an audible click at every frame boundary.
    const out = resampleLinear(new Float32Array([1, 1, 1]), 1, 3);
    for (const v of out) expect(Number.isFinite(v)).toBe(true);
    expect(out[out.length - 1]).toBeCloseTo(1, 5);
  });
});

describe('concatFloat32', () => {
  it('joins chunks in order, preserving every sample', () => {
    const out = concatFloat32([new Float32Array([1, 2]), new Float32Array([3]), new Float32Array([4, 5])]);
    expect([...out]).toEqual([1, 2, 3, 4, 5]);
  });

  it('handles the empty and single-chunk cases', () => {
    expect(concatFloat32([])).toHaveLength(0);
    expect([...concatFloat32([new Float32Array([7])])]).toEqual([7]);
  });

  it('skips empty chunks without shifting the rest', () => {
    // A capture buffer legitimately yields empty frames; dropping a sample here
    // would desynchronise the transcript from the audio it came from.
    const out = concatFloat32([new Float32Array([1]), new Float32Array(0), new Float32Array([2])]);
    expect([...out]).toEqual([1, 2]);
  });

  it('accumulates a realistic capture: 100 × 10ms frames at 48k is exactly 1 second', () => {
    const frame = 480; // 10ms at 48kHz
    const out = concatFloat32(Array.from({ length: 100 }, () => new Float32Array(frame)));
    expect(out).toHaveLength(48000);
  });
});
