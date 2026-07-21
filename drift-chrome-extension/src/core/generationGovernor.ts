// Thermal governor for the presentation build — the piece that keeps a long
// generation from cooking the laptop.
//
// A deck build is a run of heavy GPU units: one on-device LLM call per slide
// (the "writing") and one Kokoro synth per audio batch (the "synthesising").
// A 200-slide manual is minutes of the GPU pinned at 100%, and on a thin laptop
// that means the fans max out and the chassis gets hot. This governor sits
// between the loops and the hardware and gives the user two brakes:
//
//   • MANUAL PAUSE — stop before the next unit, resume when ready. Nothing is
//     lost; the in-flight unit finishes (you cannot cleanly interrupt a single
//     GPU call mid-flight) and the loop then blocks at the next checkpoint.
//   • AUTOMATIC COOLDOWN — after every `cooldownEvery` units (default 50), wait
//     `cooldownMs` (default 45s) so the GPU idles and temperatures drop. Both
//     numbers are the user's to change.
//
// ── Why this is a pure, injected object ──────────────────────────────────────
// The two loops it governs live in different modules (presentation.generateSlides
// and ttsBatch.synthesizeToMp3), and the SAME instance is shared across both so
// the unit count is continuous — 50 units of work total, writing OR audio, is
// what heats the machine, not 50 of each. Keeping it framework-free with an
// injected `sleep` means the 45-second wait is a fake, instant timer in tests:
// the cooldown logic is verified without a test that actually sleeps 45s.
//
// ── The two-call contract ────────────────────────────────────────────────────
// A loop calls `await gate(signal)` at the TOP of each unit (this is where a
// pause blocks and a cooldown happens) and `unitDone()` after the unit's work.
// They are separate on purpose: `gate` must not capture the loop's control flow
// (generateSlides early-returns on abort from inside its body), and if either
// call is ever dropped the governor degrades to a no-op rather than misbehaving.

/** Canonical AbortError, matching the rest of the pipeline. */
function abortError(): DOMException {
  return new DOMException('Aborted', 'AbortError');
}

/** Abortable sleep. The default; injected in tests so nothing waits for real. */
export function realSleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    if (signal?.aborted) return reject(abortError());
    const onAbort = () => {
      clearTimeout(timer);
      reject(abortError());
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

export type GovernorStatus = 'idle' | 'running' | 'paused' | 'cooling';

/** What the UI renders. A plain snapshot, emitted on every change. */
export interface GovernorSnapshot {
  status: GovernorStatus;
  /** Whether a pause is IN EFFECT — true even while `status` still shows
   *  'cooling' (a pause pressed mid-cooldown takes hold when it ends). The
   *  Pause/Resume toggle keys off this, not off `status`. */
  paused: boolean;
  /** Heavy units completed this run (slides written + audio batches). */
  unitsDone: number;
  /** Cool down after this many units; 0 = disabled. */
  cooldownEvery: number;
  /** Units remaining before the next cooldown (0 when disabled). */
  untilCooldown: number;
  /** Whole seconds left in the CURRENT cooldown; 0 unless status is 'cooling'. */
  coolingSecondsLeft: number;
}

export interface GovernorOptions {
  /** Units between cooldowns. Default 50. ≤0 disables the automatic cooldown. */
  cooldownEvery?: number;
  /** Cooldown duration, ms. Default 45_000. */
  cooldownMs?: number;
  /** Injected abortable sleep (tests pass an instant fake). */
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
  /** Fired on every state change, for a live UI. */
  onChange?: (s: GovernorSnapshot) => void;
}

/**
 * The shared brake. One instance per build, handed to both generation loops.
 *
 * Safe to keep even when the feature is "off": construct with `cooldownEvery: 0`
 * and never call `pause()`, and `gate()` resolves instantly forever — the
 * passthrough the build uses when no UI is driving it.
 */
export class GenerationGovernor {
  private status: GovernorStatus = 'idle';
  private done = 0;
  private every: number;
  private readonly cooldownMs: number;
  private readonly sleep: (ms: number, signal?: AbortSignal) => Promise<void>;
  private readonly onChange?: (s: GovernorSnapshot) => void;
  private coolingLeftMs = 0;
  /** The single source of truth for "should a unit block?" — set by pause(),
   *  cleared by resume(). `status` is display-only; blocking keys off THIS, so a
   *  pause pressed mid-cooldown still takes hold when the cooldown ends. */
  private wantPause = false;
  /** Resolvers for loops currently blocked in `gate` on a manual pause. */
  private resumeWaiters: Array<() => void> = [];

  constructor(opts: GovernorOptions = {}) {
    this.every = Math.max(0, Math.floor(opts.cooldownEvery ?? 50));
    this.cooldownMs = Math.max(0, opts.cooldownMs ?? 45_000);
    this.sleep = opts.sleep ?? realSleep;
    this.onChange = opts.onChange;
  }

  snapshot(): GovernorSnapshot {
    return {
      status: this.status,
      paused: this.wantPause,
      unitsDone: this.done,
      cooldownEvery: this.every,
      untilCooldown: this.every > 0 ? this.every - (this.done % this.every) : 0,
      coolingSecondsLeft: Math.ceil(this.coolingLeftMs / 1000),
    };
  }

  private emit(): void {
    this.onChange?.(this.snapshot());
  }

  /**
   * Block at the top of a unit. Two gates in order:
   *   1. a manual pause — wait until resumed (or abort);
   *   2. a cooldown — if `every` units have completed since the last one, wait
   *      `cooldownMs`, THEN re-check pause (the user may have paused mid-cooldown).
   *
   * Never counts — that is `unitDone`'s job. Cheap when idle: a running,
   * not-yet-due governor returns a resolved promise without awaiting anything.
   */
  async gate(signal?: AbortSignal): Promise<void> {
    if (signal?.aborted) throw abortError();
    if (this.status === 'idle' && !this.wantPause) this.setStatus('running');

    await this.waitWhilePaused(signal);

    // Cool AFTER `every` units, before the next one: gate for unit K sees
    // done = K-1, so `done % every === 0` (and done > 0) fires once per interval.
    if (this.every > 0 && this.done > 0 && this.done % this.every === 0) {
      await this.cool(signal);
      // Re-check pause: the user may have pressed it during the cooldown.
      await this.waitWhilePaused(signal);
    }
  }

  /** Count one completed unit. Drives both the cooldown cadence and the UI. */
  unitDone(): void {
    this.done += 1;
    this.emit();
  }

  /** Request a pause. Takes effect at the next `gate` (the in-flight unit, if
   *  any, finishes first — a single GPU call is not cleanly interruptible). */
  pause(): void {
    if (this.wantPause) return;
    this.wantPause = true;
    // Show 'paused' immediately UNLESS a cooldown is already idling the GPU —
    // then the display stays 'cooling' and the pause takes hold when it ends.
    if (this.status !== 'cooling') this.setStatus('paused');
    else this.emit();
  }

  /** Resume from a manual pause. No-op if not paused. */
  resume(): void {
    if (!this.wantPause) return;
    this.wantPause = false;
    if (this.status === 'paused') this.setStatus('running');
    const waiters = this.resumeWaiters;
    this.resumeWaiters = [];
    for (const w of waiters) w();
  }

  isPaused(): boolean {
    return this.wantPause;
  }

  /** Change the cooldown interval live (the user editing the field). ≤0 disables. */
  setCooldownEvery(n: number): void {
    this.every = Math.max(0, Math.floor(n));
    this.emit();
  }

  /** Zero the counter and status for a fresh build. Does NOT clear pause waiters —
   *  a build in flight must be aborted (via its signal), not reset out from under. */
  reset(): void {
    this.done = 0;
    this.coolingLeftMs = 0;
    this.wantPause = false;
    this.status = 'idle';
    this.emit();
  }

  private setStatus(s: GovernorStatus): void {
    if (this.status === s) return;
    this.status = s;
    this.emit();
  }

  private waitWhilePaused(signal?: AbortSignal): Promise<void> {
    if (!this.wantPause) return Promise.resolve();
    return new Promise<void>((resolve, reject) => {
      if (signal?.aborted) return reject(abortError());
      const onResume = () => {
        cleanup();
        resolve();
      };
      const onAbort = () => {
        cleanup();
        reject(abortError());
      };
      const cleanup = () => {
        this.resumeWaiters = this.resumeWaiters.filter((w) => w !== onResume);
        signal?.removeEventListener('abort', onAbort);
      };
      this.resumeWaiters.push(onResume);
      signal?.addEventListener('abort', onAbort, { once: true });
    });
  }

  /** Idle the GPU for `cooldownMs`, counting down in 1s slices so the UI can
   *  show the remaining time. Abortable at any slice. */
  private async cool(signal?: AbortSignal): Promise<void> {
    if (this.cooldownMs <= 0) return;
    this.setStatus('cooling');
    this.coolingLeftMs = this.cooldownMs;
    this.emit();
    const SLICE = 1000;
    try {
      while (this.coolingLeftMs > 0) {
        const chunk = Math.min(SLICE, this.coolingLeftMs);
        await this.sleep(chunk, signal);
        this.coolingLeftMs -= chunk;
        this.emit();
      }
    } finally {
      this.coolingLeftMs = 0;
    }
    // If the user paused during the cooldown, land on paused; else resume.
    this.setStatus(this.wantPause ? 'paused' : 'running');
  }
}

/** A do-nothing governor for callers that don't want thermal control (the
 *  deterministic build, the plain TTS tool). `cooldownEvery: 0` + never paused
 *  ⇒ `gate` is always an instant resolve. */
export function passthroughGovernor(): GenerationGovernor {
  return new GenerationGovernor({ cooldownEvery: 0 });
}
