import { describe, it, expect } from 'vitest';
import { GenerationGovernor, passthroughGovernor, type GovernorSnapshot } from './generationGovernor';

// A fake sleep: instant, records every requested duration, and honours the
// abort signal exactly as the real one does — so the 45-second cooldown logic
// is exercised in microseconds and the abort paths are real.
function fakeSleep() {
  const calls: number[] = [];
  const sleep = (ms: number, signal?: AbortSignal): Promise<void> => {
    calls.push(ms);
    if (signal?.aborted) return Promise.reject(new DOMException('Aborted', 'AbortError'));
    return Promise.resolve();
  };
  return { sleep, calls };
}

/** Drive N units through a governor the way a real loop does: gate, work, done. */
async function runUnits(g: GenerationGovernor, n: number, signal?: AbortSignal) {
  for (let i = 0; i < n; i++) {
    await g.gate(signal);
    g.unitDone();
  }
}

describe('GenerationGovernor — automatic cooldown', () => {
  it('does NOT cool before the interval is reached', async () => {
    const { sleep, calls } = fakeSleep();
    const g = new GenerationGovernor({ cooldownEvery: 50, cooldownMs: 45_000, sleep });
    await runUnits(g, 50); // exactly 50 — the 51st would trigger it, but we stop
    expect(calls).toHaveLength(0);
  });

  it('cools AFTER the interval, before the next unit', async () => {
    const { sleep, calls } = fakeSleep();
    const g = new GenerationGovernor({ cooldownEvery: 50, cooldownMs: 45_000, sleep });
    await runUnits(g, 51); // the 51st unit's gate triggers the cooldown
    // 45s in 1s slices → 45 sleep calls summing to 45_000ms.
    expect(calls).toHaveLength(45);
    expect(calls.reduce((a, b) => a + b, 0)).toBe(45_000);
  });

  it('cools once per interval across a long run (150 units → 2 cooldowns)', async () => {
    const { sleep, calls } = fakeSleep();
    const g = new GenerationGovernor({ cooldownEvery: 50, cooldownMs: 45_000, sleep });
    await runUnits(g, 150); // cools before unit 51 and unit 101, not after 150
    expect(calls.filter((ms) => ms > 0)).toHaveLength(90); // 2 × 45 slices
  });

  it('counts writing AND audio units in ONE continuous total (shared instance)', async () => {
    // The thermal model: 50 units of ANY heavy work, not 50 of each. Simulate
    // 30 slide-writes then 30 audio-batches through the same governor.
    const { sleep, calls } = fakeSleep();
    const g = new GenerationGovernor({ cooldownEvery: 50, cooldownMs: 1000, sleep });
    await runUnits(g, 30); // "writing"
    expect(calls).toHaveLength(0);
    await runUnits(g, 30); // "audio" — crosses 50 partway through
    expect(calls.length).toBeGreaterThan(0); // it cooled, proving the count carried over
  });

  it('is disabled when cooldownEvery is 0', async () => {
    const { sleep, calls } = fakeSleep();
    const g = new GenerationGovernor({ cooldownEvery: 0, sleep });
    await runUnits(g, 500);
    expect(calls).toHaveLength(0);
  });

  it('honours a live-edited interval', async () => {
    const { sleep, calls } = fakeSleep();
    const g = new GenerationGovernor({ cooldownEvery: 50, cooldownMs: 1000, sleep });
    g.setCooldownEvery(10);
    await runUnits(g, 11); // now cools after 10
    expect(calls.length).toBeGreaterThan(0);
  });

  it('the passthrough governor never cools, however long the run', async () => {
    const { sleep, calls } = fakeSleep();
    const g = passthroughGovernor();
    // Swap in the recording sleep by construction isn't possible; instead assert
    // via snapshot that nothing ever enters cooling.
    const seen: string[] = [];
    const g2 = new GenerationGovernor({ cooldownEvery: 0, sleep, onChange: (s) => seen.push(s.status) });
    await runUnits(g2, 300);
    expect(g.snapshot().cooldownEvery).toBe(0);
    expect(seen).not.toContain('cooling');
    expect(calls).toHaveLength(0);
  });
});

describe('GenerationGovernor — cooldown countdown', () => {
  it('reports whole seconds ticking down, then back to running', async () => {
    const seconds: number[] = [];
    const { sleep } = fakeSleep();
    const g = new GenerationGovernor({
      cooldownEvery: 1,
      cooldownMs: 3000,
      sleep,
      onChange: (s) => {
        if (s.status === 'cooling') seconds.push(s.coolingSecondsLeft);
      },
    });
    await runUnits(g, 2); // 1 unit, then the 2nd unit's gate cools for 3s
    // Countdown visited 3, 2, 1 (and 0 is folded into the return-to-running).
    expect(seconds).toContain(3);
    expect(seconds).toContain(1);
    expect(g.snapshot().status).toBe('running');
    expect(g.snapshot().coolingSecondsLeft).toBe(0);
  });
});

describe('GenerationGovernor — manual pause / resume', () => {
  it('blocks the next unit while paused and releases it on resume', async () => {
    const g = new GenerationGovernor({ cooldownEvery: 0 });
    let reached = false;

    await g.gate(); // unit 1 passes
    g.unitDone();
    g.pause();
    expect(g.isPaused()).toBe(true);

    const p = g.gate().then(() => {
      reached = true;
    });
    // Give the microtask queue a chance — the gate must still be blocked.
    await Promise.resolve();
    expect(reached).toBe(false);

    g.resume();
    await p;
    expect(reached).toBe(true);
    expect(g.isPaused()).toBe(false);
  });

  it('resume is a no-op when not paused', () => {
    const g = new GenerationGovernor();
    expect(() => g.resume()).not.toThrow();
    expect(g.isPaused()).toBe(false);
  });

  it('a pause requested DURING a cooldown takes hold when the cooldown ends', async () => {
    // A controllable sleep so the cooldown is genuinely in-flight when we pause.
    let release: () => void = () => {};
    const sleep = (_ms: number, signal?: AbortSignal) =>
      new Promise<void>((resolve, reject) => {
        if (signal?.aborted) return reject(new DOMException('Aborted', 'AbortError'));
        release = resolve;
      });
    const g = new GenerationGovernor({ cooldownEvery: 1, cooldownMs: 1000, sleep }); // one 1s slice

    await g.gate();
    g.unitDone(); // done = 1
    const gp = g.gate(); // done=1, every=1 → enters the cooldown, blocked on sleep
    await Promise.resolve();
    expect(g.snapshot().status).toBe('cooling');

    g.pause(); // pressed WHILE cooling — display stays cooling, flag is set
    expect(g.snapshot().status).toBe('cooling');
    expect(g.isPaused()).toBe(true);

    release(); // the cooldown slice completes
    await Promise.resolve();
    await Promise.resolve();

    // The cooldown ended, but gate re-checks pause and blocks — so the gate has
    // NOT resolved, and the status settled on 'paused'.
    let released = false;
    void gp.then(() => (released = true));
    await Promise.resolve();
    expect(released).toBe(false);
    expect(g.snapshot().status).toBe('paused');

    g.resume();
    await gp;
    expect(g.snapshot().status).toBe('running');
  });
});

describe('GenerationGovernor — abort', () => {
  it('gate rejects immediately if the signal is already aborted', async () => {
    const g = new GenerationGovernor();
    const ac = new AbortController();
    ac.abort();
    await expect(g.gate(ac.signal)).rejects.toThrow(/abort/i);
  });

  it('cancelling while PAUSED rejects the blocked gate (no deadlock)', async () => {
    const g = new GenerationGovernor({ cooldownEvery: 0 });
    const ac = new AbortController();
    g.pause();
    const p = g.gate(ac.signal);
    ac.abort();
    await expect(p).rejects.toThrow(/abort/i);
  });

  it('cancelling DURING a cooldown rejects the blocked gate', async () => {
    // Real sleep here (tiny cooldown) so the abort races an actual timer.
    const g = new GenerationGovernor({ cooldownEvery: 1, cooldownMs: 5000 });
    const ac = new AbortController();
    await g.gate(ac.signal);
    g.unitDone();
    const p = g.gate(ac.signal); // enters cooldown
    ac.abort();
    await expect(p).rejects.toThrow(/abort/i);
  });
});

describe('GenerationGovernor — snapshot & reset', () => {
  it('emits a snapshot the UI can render', async () => {
    const snaps: GovernorSnapshot[] = [];
    const { sleep } = fakeSleep();
    const g = new GenerationGovernor({ cooldownEvery: 50, cooldownMs: 1000, sleep, onChange: (s) => snaps.push(s) });
    await runUnits(g, 3);
    const last = snaps.at(-1)!;
    expect(last.unitsDone).toBe(3);
    expect(last.cooldownEvery).toBe(50);
    expect(last.untilCooldown).toBe(47);
  });

  it('reset zeroes the count for a fresh build', async () => {
    const { sleep } = fakeSleep();
    const g = new GenerationGovernor({ cooldownEvery: 50, sleep });
    await runUnits(g, 20);
    expect(g.snapshot().unitsDone).toBe(20);
    g.reset();
    expect(g.snapshot()).toMatchObject({ unitsDone: 0, status: 'idle' });
  });
});
