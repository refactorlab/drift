import { describe, it, expect } from 'vitest';
import {
  affordableTransitions,
  autoTransition,
  resolveTransition,
  AUTO_FLOOR,
  MAX_TRANSITION_SHARE,
  TRANSITION_SETTLE,
} from './slideTransitions';
import { TRANSITIONS, type SlideLayout } from './presentation';
import { DEFAULT_THEME, resolveSlideStyle } from './slideTheme';

const ctx = (over: Partial<Parameters<typeof autoTransition>[0]> = {}) => ({
  layout: 'feature-grid' as SlideLayout,
  duration: 8,
  index: 0,
  narrated: true,
  ...over,
});

describe('TRANSITION_SETTLE', () => {
  it('prices every transition the renderer can draw', () => {
    // Exhaustiveness is enforced by the Record type at compile time; this catches
    // the runtime half — a transition added with a placeholder cost of undefined.
    for (const t of TRANSITIONS) {
      expect(TRANSITION_SETTLE[t]).toBeTypeOf('number');
      expect(TRANSITION_SETTLE[t]).toBeGreaterThanOrEqual(0);
    }
  });

  it("only 'none' is free", () => {
    for (const t of TRANSITIONS) {
      if (t !== 'none') expect(TRANSITION_SETTLE[t]).toBeGreaterThan(0);
    }
    expect(TRANSITION_SETTLE.none).toBe(0);
  });
});

describe('affordableTransitions', () => {
  it('is ordered cheapest first — the invariant the degradation path relies on', () => {
    const costs = affordableTransitions(999).map((t) => TRANSITION_SETTLE[t]);
    expect(costs).toEqual([...costs].sort((a, b) => a - b));
  });

  it('never offers a transition that outlives its share of the slide', () => {
    for (const duration of [0.5, 1.5, 2, 3, 5, 8, 20]) {
      for (const t of affordableTransitions(duration)) {
        // The floor is exempt: something must always be on the menu.
        if (t === AUTO_FLOOR) continue;
        expect(TRANSITION_SETTLE[t]).toBeLessThanOrEqual(duration * MAX_TRANSITION_SHARE);
      }
    }
  });

  it('never offers a hard cut — auto always produces motion', () => {
    for (const duration of [0.1, 1, 4, 30]) {
      expect(affordableTransitions(duration)).not.toContain('none');
    }
  });

  it('gives a longer slide strictly more to choose from', () => {
    // The budget only bites below ~2.8s (the priciest entrance is 0.85s and the
    // share is 0.3). Above that every option is affordable, which is intended:
    // a 3-second slide really can carry a page-turn.
    expect(affordableTransitions(3).length).toBeGreaterThan(affordableTransitions(2).length);
    expect(affordableTransitions(2).length).toBeGreaterThan(affordableTransitions(1.5).length);
  });

  it('affords everything once a slide is comfortably long', () => {
    expect(affordableTransitions(3)).toEqual(affordableTransitions(999));
  });

  it('falls back to the floor when nothing else fits', () => {
    expect(affordableTransitions(0.2)).toEqual([AUTO_FLOOR]);
    expect(affordableTransitions(0)).toEqual([AUTO_FLOOR]);
  });

  it('treats an UNKNOWN duration as unbounded, not as short', () => {
    // An untimed slide must not make the studio preview show a gentler
    // transition than the finished deck uses.
    expect(affordableTransitions(undefined).length).toBeGreaterThan(1);
    expect(affordableTransitions(undefined)).toEqual(affordableTransitions(999));
  });
});

describe('autoTransition — the budget always wins', () => {
  it('never picks something the slide cannot afford', () => {
    for (const duration of [0.5, 1.2, 1.5, 2, 3, 4, 6, 10, 30]) {
      for (const layout of ['minimal-hero', 'comparison', 'data-focus', 'process-flow', 'feature-grid'] as const) {
        for (const narrated of [true, false]) {
          const picked = autoTransition(ctx({ duration, layout, narrated }));
          expect(affordableTransitions(duration)).toContain(picked);
        }
      }
    }
  });

  it('prices a heavy entrance out of a short slide', () => {
    // rotate-flip costs 0.85s; a 1.5s heading card cannot spend that.
    expect(autoTransition(ctx({ duration: 1.5, layout: 'feature-grid' }))).toBe(AUTO_FLOOR);
  });

  it('degrades to the RICHEST affordable option, not the cheapest', () => {
    // A 2.4s data-focus wants zoom-in (0.7) but can only spend 0.72... so it
    // just fits; at 2s the budget is 0.6 and it must drop to something cheaper —
    // and should take the most expensive thing that still fits.
    const fits = affordableTransitions(2);
    const picked = autoTransition(ctx({ duration: 2, layout: 'data-focus' }));
    expect(picked).toBe(fits[fits.length - 1]);
  });
});

describe('autoTransition — preferences', () => {
  it('gives process-flow a left-to-right entrance, matching its arrows', () => {
    expect(autoTransition(ctx({ layout: 'process-flow', duration: 10 }))).toBe('slide-left');
  });

  it('does not bias either side of a comparison with a directional move', () => {
    expect(autoTransition(ctx({ layout: 'comparison', duration: 10 }))).toBe('fade-zoom');
  });

  it('pushes in on a data-focus slide', () => {
    expect(autoTransition(ctx({ layout: 'data-focus', duration: 10 }))).toBe('zoom-in');
  });

  it('treats an unnarrated title card as a chapter marker, overriding layout affinity', () => {
    // minimal-hero would normally rise; a silent title card announces instead.
    expect(autoTransition(ctx({ layout: 'minimal-hero', duration: 10, narrated: true }))).toBe('slide-up');
    expect(autoTransition(ctx({ layout: 'minimal-hero', duration: 10, narrated: false }))).toBe('zoom-in');
  });

  it('rotates by index for layouts with no inherent direction', () => {
    const picks = [0, 1, 2, 3].map((index) => autoTransition(ctx({ layout: 'feature-grid', index, duration: 30 })));
    expect(new Set(picks).size).toBe(4); // all different
  });

  it('gives neighbouring slides different entrances', () => {
    for (let i = 0; i < 8; i++) {
      const a = autoTransition(ctx({ layout: 'split-columns', index: i, duration: 30 }));
      const b = autoTransition(ctx({ layout: 'split-columns', index: i + 1, duration: 30 }));
      expect(a).not.toBe(b);
    }
  });

  it('is DETERMINISTIC — the export must reproduce the preview', () => {
    const c = ctx({ layout: 'feature-grid', index: 5, duration: 7.3 });
    expect(autoTransition(c)).toBe(autoTransition(c));
  });

  it('survives a negative or missing index', () => {
    expect(() => autoTransition(ctx({ index: -3 }))).not.toThrow();
    expect(TRANSITIONS).toContain(autoTransition({ layout: 'feature-grid' }));
  });
});

describe('resolveTransition', () => {
  it('passes a pinned value straight through, budget be damned', () => {
    // An explicit choice is the user's to make, even a bad one.
    expect(resolveTransition('rotate-flip', ctx({ duration: 0.5 }))).toBe('rotate-flip');
    expect(resolveTransition('none', ctx({ duration: 30 }))).toBe('none');
  });

  it("only 'auto' consults the slide", () => {
    expect(resolveTransition('auto', ctx({ layout: 'process-flow', duration: 10 }))).toBe('slide-left');
  });
});

describe('resolveSlideStyle — precedence', () => {
  const slide = { layout: 'process-flow' as const, overrides: {}, index: 0, duration: 10, narrated: true };

  it('auto-picks per slide when the deck is on auto', () => {
    expect(resolveSlideStyle(slide, DEFAULT_THEME).transition).toBe('slide-left');
  });

  it('a deck-wide pin beats auto', () => {
    expect(resolveSlideStyle(slide, { ...DEFAULT_THEME, transition: 'iris' }).transition).toBe('iris');
  });

  it('a per-slide override beats everything', () => {
    const pinned = { ...slide, overrides: { transition: 'blinds' as const } };
    expect(resolveSlideStyle(pinned, { ...DEFAULT_THEME, transition: 'iris' }).transition).toBe('blinds');
  });

  it('auto keys off the RESOLVED layout, not the slide\'s suggested one', () => {
    // Pinning the slide to process-flow should get process-flow's entrance too.
    const pinned = { ...slide, layout: 'feature-grid' as const, overrides: { layout: 'process-flow' as const } };
    expect(resolveSlideStyle(pinned, DEFAULT_THEME).transition).toBe('slide-left');
  });

  it('resolves an untimed slide without throwing', () => {
    const untimed = { layout: 'feature-grid' as const, overrides: {} };
    expect(TRANSITIONS).toContain(resolveSlideStyle(untimed, DEFAULT_THEME).transition);
  });

  it('short slides across a deck all collapse to the floor', () => {
    // The regression this whole module exists to prevent: a heading card whose
    // entrance outlives it. At DEFAULT_MIN_SLIDE_SECONDS (1.5s) the budget is
    // 0.45s — exactly the floor's own cost — so every minimum-length slide gets
    // the floor and nothing heavier, whatever its layout or index.
    for (let i = 0; i < 12; i++) {
      const short = { layout: 'minimal-hero' as const, overrides: {}, index: i, duration: 1.5, narrated: false };
      expect(resolveSlideStyle(short, DEFAULT_THEME).transition).toBe(AUTO_FLOOR);
    }
  });

  it('a slide with room gets something richer than the floor', () => {
    const roomy = { layout: 'feature-grid' as const, overrides: {}, index: 3, duration: 12, narrated: true };
    const t = resolveSlideStyle(roomy, DEFAULT_THEME).transition;
    expect(TRANSITION_SETTLE[t]).toBeGreaterThan(TRANSITION_SETTLE[AUTO_FLOOR]);
  });
});
