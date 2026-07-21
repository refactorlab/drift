import { describe, it, expect } from 'vitest';
import {
  VISUAL_STYLES,
  DEFAULT_STYLE_ID,
  AUTO_STYLE_ID,
  getVisualStyle,
  autoSelectStyle,
  pickStyleForContent,
  hashString,
  chooseStyleWithBrain,
  chooseDesignWithBrain,
} from './slideStyles';
import { TRANSITIONS, SLIDE_LAYOUTS } from './presentation';
import { DEFAULT_THEME, applyVisualStyle } from './slideTheme';
import { resolveVisualStyle } from './slideRender';

describe('the style catalogue', () => {
  it('has unique ids and no collision with the auto sentinel', () => {
    const ids = VISUAL_STYLES.map((s) => s.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids).not.toContain(AUTO_STYLE_ID);
  });

  it('names a transition that actually exists for every style', () => {
    // A style whose transition was renamed would fall through applyTransition's
    // default and silently animate as 'none' — visible only to whoever happened
    // to pick that style.
    for (const s of VISUAL_STYLES) {
      expect(TRANSITIONS, `${s.id} names a real transition`).toContain(s.transition);
    }
  });

  it('gives every style the copy the picker needs', () => {
    for (const s of VISUAL_STYLES) {
      expect(s.name.length, s.id).toBeGreaterThan(0);
      expect(s.blurb.length, s.id).toBeGreaterThan(10);
    }
  });

  it('uses parseable hex colours — withAlpha silently passes anything else through', () => {
    for (const s of VISUAL_STYLES) {
      for (const c of [s.background, s.accent, s.foreground]) {
        expect(c, `${s.id}: ${c}`).toMatch(/^#[0-9a-f]{6}$/i);
      }
    }
  });

  it('keeps intensities and alphas inside the range the painters assume', () => {
    for (const s of VISUAL_STYLES) {
      expect(s.backdropIntensity, s.id).toBeGreaterThanOrEqual(0);
      expect(s.backdropIntensity, s.id).toBeLessThanOrEqual(1);
      expect(s.grain, s.id).toBeGreaterThanOrEqual(0);
      expect(s.grain, s.id).toBeLessThanOrEqual(1);
      expect(s.surfaceFill, s.id).toBeGreaterThanOrEqual(0);
      expect(s.surfaceFill, s.id).toBeLessThanOrEqual(1);
    }
  });

  it('falls back to a real style for an unknown id, rather than undefined', () => {
    // Decks are user-editable JSON; a hand-typed id must not blank the renderer.
    expect(getVisualStyle('does-not-exist').id).toBe(VISUAL_STYLES[0].id);
    expect(getVisualStyle(DEFAULT_STYLE_ID).id).toBe(DEFAULT_STYLE_ID);
  });
});

describe('auto-select', () => {
  it('is STABLE for a document — rebuilding must not reshuffle the deck', () => {
    // The whole reason this is a hash and not Math.random(): a style that
    // changed under a rebuild would make every other setting feel unreliable,
    // and would break renderFrame's purity contract.
    const a = autoSelectStyle('the same document text');
    const b = autoSelectStyle('the same document text');
    expect(a.id).toBe(b.id);
  });

  it('spreads across the catalogue rather than favouring one style', () => {
    const seen = new Set(
      Array.from({ length: 300 }, (_, i) => autoSelectStyle(`document number ${i}`).id),
    );
    // Not asking for a perfect distribution — just that it isn't effectively constant.
    expect(seen.size).toBeGreaterThan(Math.min(5, VISUAL_STYLES.length));
  });

  it('always returns something renderable, even for degenerate input', () => {
    for (const seed of ['', ' ', '\n\n', '🎬🎬🎬']) {
      expect(VISUAL_STYLES).toContainEqual(autoSelectStyle(seed));
    }
  });

  it('honours an explicit hint over the hash', () => {
    expect(autoSelectStyle('anything', 'terminal').id).toBe('terminal');
    expect(autoSelectStyle('anything', 'TERMINAL').id).toBe('terminal');
  });

  it('ignores a hint that names no real style instead of rendering nothing', () => {
    const picked = autoSelectStyle('seed', 'style-from-a-hallucination');
    expect(VISUAL_STYLES).toContainEqual(picked);
  });

  it('hashes deterministically and stays in unsigned 32-bit range', () => {
    expect(hashString('abc')).toBe(hashString('abc'));
    expect(hashString('abc')).not.toBe(hashString('abd'));
    expect(hashString('anything at all')).toBeGreaterThanOrEqual(0);
    expect(hashString('anything at all')).toBeLessThan(2 ** 32);
  });
});

describe('content-aware style suggestion', () => {
  it('reads the subject rather than drawing from a hat', () => {
    expect(pickStyleForContent('# System architecture and topology')).toBe('blueprint');
    expect(pickStyleForContent('Our incident response to the security breach')).toBe('neon');
    expect(pickStyleForContent('A workshop brainstorm about ideas')).toBe('whiteboard');
  });

  it('returns undefined when nothing matches, so the caller can fall back', () => {
    expect(pickStyleForContent('Lorem ipsum dolor sit amet.')).toBeUndefined();
  });

  it('only reads the opening — a hint on page 40 is not what the deck is about', () => {
    const buried = `${'filler. '.repeat(2000)} security breach incident`;
    expect(pickStyleForContent(buried)).toBeUndefined();
  });

  it('suggests only ids the catalogue actually has', () => {
    const samples = ['architecture', 'terminal shell', 'brainstorm', 'heritage archive', 'launch campaign', 'kids game', 'nature calm', 'security threat'];
    for (const s of samples) {
      const id = pickStyleForContent(s);
      if (id) expect(VISUAL_STYLES.map((v) => v.id)).toContain(id);
    }
  });
});

describe('style ↔ theme precedence', () => {
  it('seeds the palette from the style when one is adopted', () => {
    const style = getVisualStyle('whiteboard');
    const theme = applyVisualStyle(DEFAULT_THEME, style);
    expect(theme.styleId).toBe('whiteboard');
    expect(theme.background).toBe(style.background);
    expect(theme.accent).toBe(style.accent);
  });

  it('lets a hand-edited colour WIN over the style it came from', () => {
    // This is the behaviour that makes the Colours tab meaningful: adopting a
    // style seeds the palette, then the copy on the theme is the user's.
    const theme = { ...applyVisualStyle(DEFAULT_THEME, getVisualStyle('whiteboard')), accent: '#ff0000' };
    expect(resolveVisualStyle(theme).accent).toBe('#ff0000');
    // …but the ART DIRECTION still comes from the style.
    expect(resolveVisualStyle(theme).backdrop).toBe(getVisualStyle('whiteboard').backdrop);
    expect(resolveVisualStyle(theme).surface).toBe('sketch');
  });

  it('renders a pre-styles deck as Classic instead of blanking', () => {
    // Decks exported before this feature have no styleId at all.
    const legacy = { ...DEFAULT_THEME };
    delete (legacy as { styleId?: string }).styleId;
    expect(resolveVisualStyle(legacy).id).toBe('classic');
  });

  it('does not let an unknown persisted styleId break rendering', () => {
    expect(resolveVisualStyle({ ...DEFAULT_THEME, styleId: 'nope' }).id).toBe(VISUAL_STYLES[0].id);
  });
});

// #4 of the brief — "the AI should choose it". The keyword table and the hash
// are the FLOOR; this is the rung above them, and its whole design is that the
// model's answer is never load-bearing.
describe('chooseStyleWithBrain', () => {
  const brainSaying = (reply: string) => ({ complete: async () => reply });

  it('uses the style the brain names', async () => {
    const picked = await chooseStyleWithBrain('anything', brainSaying('blueprint'));
    expect(picked.id).toBe('blueprint');
  });

  it('finds the id inside a chatty reply — small models rarely answer bare', async () => {
    const picked = await chooseStyleWithBrain('anything', brainSaying("I'd go with terminal for this."));
    expect(picked.id).toBe('terminal');
  });

  it('falls back to the keyword table when the brain invents a style', async () => {
    const picked = await chooseStyleWithBrain('A system architecture overview', brainSaying('vaporwave-deluxe'));
    expect(picked.id).toBe('blueprint');
  });

  it('falls back to the seeded hash when the brain says nothing useful', async () => {
    const picked = await chooseStyleWithBrain('Lorem ipsum dolor.', brainSaying(''));
    expect(picked.id).toBe(autoSelectStyle('Lorem ipsum dolor.').id);
  });

  it('survives a brain that throws — a style is never worth failing a build over', async () => {
    const angry = {
      complete: async () => {
        throw new Error('model died');
      },
    };
    const picked = await chooseStyleWithBrain('A system architecture overview', angry);
    expect(picked.id).toBe('blueprint');
  });

  it('works with no brain at all — the offline/deterministic path', async () => {
    const picked = await chooseStyleWithBrain('A workshop brainstorm', null);
    expect(picked.id).toBe('whiteboard');
  });
});

// #3 of the brief — the style has to reach the WRITER, not only the painter.
describe('every style can steer the slide writer', () => {
  it('carries a tone and a layout preference', () => {
    for (const s of VISUAL_STYLES) {
      expect(s.tone.length, s.id).toBeGreaterThan(10);
      expect(s.preferredLayouts?.length, s.id).toBeGreaterThan(0);
    }
  });

  it('only prefers layouts the renderer can actually draw', () => {
    for (const s of VISUAL_STYLES) {
      for (const l of s.preferredLayouts ?? []) {
        expect(SLIDE_LAYOUTS, `${s.id} prefers ${l}`).toContain(l);
      }
    }
  });
});

// ── One prompt decides the whole design (style + colour effect) ──────────────
// The build's auto-select path makes exactly ONE brain call and gets back both
// a style and a colour effect, each from its catalogue. The load-bearing
// property is PER-FIELD fallback: a reply that nails one and garbles the other
// must not throw away the good half.
describe('chooseDesignWithBrain — style + effect in one call', () => {
  const brainSaying = (reply: string) => {
    const calls: unknown[][] = [];
    return {
      calls,
      brain: {
        async complete(messages: unknown[]) {
          calls.push(messages);
          return reply;
        },
      },
    };
  };

  it('makes exactly ONE brain call', async () => {
    const { brain, calls } = brainSaying('blueprint spotlight');
    await chooseDesignWithBrain('anything', brain);
    expect(calls).toHaveLength(1);
  });

  it('reads both a style and an effect from the reply', async () => {
    const design = await chooseDesignWithBrain('anything', brainSaying('blueprint spotlight').brain);
    expect(design.style.id).toBe('blueprint');
    expect(design.colorEffect.id).toBe('spotlight');
  });

  it('finds both ids inside a chatty sentence', async () => {
    const design = await chooseDesignWithBrain(
      'anything',
      brainSaying("I'd use the terminal style with a drift effect.").brain,
    );
    expect(design.style.id).toBe('terminal');
    expect(design.colorEffect.id).toBe('drift');
  });

  it('keeps the good style when the effect is garbage', async () => {
    const design = await chooseDesignWithBrain('anything', brainSaying('neon fizzbuzz-effect').brain);
    expect(design.style.id).toBe('neon');
    expect(design.colorEffect.id).toBe('none'); // safe default, not a crash
  });

  it('keeps a real effect when the style is garbage — falls the style back', async () => {
    const design = await chooseDesignWithBrain('A system architecture overview', brainSaying('nonsense aurora').brain);
    expect(design.style.id).toBe('blueprint'); // keyword fallback still fires
    expect(design.colorEffect.id).toBe('aurora');
  });

  it('defaults the effect to none when the model does not name one', async () => {
    const design = await chooseDesignWithBrain('anything', brainSaying('kawaii').brain);
    expect(design.style.id).toBe('kawaii');
    expect(design.colorEffect.id).toBe('none');
  });

  it('never lets a thrown brain fail the design', async () => {
    const angry = {
      async complete() {
        throw new Error('model died');
      },
    };
    const design = await chooseDesignWithBrain('A workshop brainstorm', angry);
    expect(design.style.id).toBe('whiteboard'); // keyword fallback
    expect(design.colorEffect.id).toBe('none');
  });

  it('works with no brain — deterministic style, no effect', async () => {
    const a = await chooseDesignWithBrain('A system architecture overview', null);
    const b = await chooseDesignWithBrain('A system architecture overview', null);
    expect(a.style.id).toBe('blueprint');
    expect(a.colorEffect.id).toBe('none');
    expect(b.style.id).toBe(a.style.id); // stable for the same text
  });
});
