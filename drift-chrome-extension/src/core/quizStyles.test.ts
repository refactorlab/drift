import { describe, expect, it } from 'vitest';
import {
  QZ_SCOPE,
  buildStylesheet,
  contrastRatio,
  darken,
  fitVars,
  inkOnBrand,
  isDarkTheme,
  luminance,
  optionsClasses,
  parseHex,
  questionClasses,
  rgba,
  themeTokens,
  tokensToInlineStyle,
} from './quizStyles';
import { DEFAULT_THEME, type CourseTheme } from './quizCourse';
import { fitPlan } from './quizLayout';

const theme: CourseTheme = DEFAULT_THEME;

describe('colour helpers', () => {
  it('parses both hex forms and rejects anything else', () => {
    expect(parseHex('#D6006E')).toEqual([214, 0, 110]);
    expect(parseHex('fff')).toEqual([255, 255, 255]);
    expect(parseHex('rebeccapurple')).toBeNull();
  });

  it('falls back to the input rather than emitting rgba(NaN…)', () => {
    expect(rgba('not-a-colour', 0.5)).toBe('not-a-colour');
  });

  it('derives a darker press shade', () => {
    expect(darken('#808080', 0.5)).toBe('#404040');
    expect(darken('#000000', 0.5)).toBe('#000000');
  });

  it('computes WCAG luminance and contrast', () => {
    expect(luminance('#ffffff')).toBeCloseTo(1, 3);
    expect(luminance('#000000')).toBeCloseTo(0, 3);
    // The canonical extreme: 21:1.
    expect(contrastRatio('#000000', '#ffffff')).toBe(21);
    expect(contrastRatio('#ffffff', '#ffffff')).toBe(1);
  });

  it('the reference palette’s body text clears 4.5:1 on its cards', () => {
    expect(contrastRatio(theme.ink, theme.surface)).toBeGreaterThanOrEqual(4.5);
  });

  it('picks a legible ink for a filled brand button', () => {
    expect(inkOnBrand('#D6006E')).toBe('#ffffff');
    expect(inkOnBrand('#FFE400')).toBe('#141414');
  });

  it('detects a dark palette from its backdrop, so cards lighten instead of darkening', () => {
    expect(isDarkTheme(theme)).toBe(false);
    expect(isDarkTheme({ backdrop: { stops: ['#0d1117', '#161b22'], highlight: false } })).toBe(true);
  });
});

describe('tokens', () => {
  const tokens = themeTokens(theme);

  it('exposes every colour as a custom property, which is what lets a colour drag skip a rebuild', () => {
    expect(tokens['--qz-brand']).toBe(theme.brand);
    expect(tokens['--qz-ink']).toBe(theme.ink);
    expect(tokens['--qz-success']).toBe(theme.success);
    expect(tokens['--qz-danger']).toBe(theme.danger);
  });

  it('derives the press shade when the theme does not set one', () => {
    const derived = themeTokens({ ...theme, brandStrong: undefined });
    expect(derived['--qz-brand-strong']).toMatch(/^#[0-9a-f]{6}$/);
    expect(derived['--qz-brand-strong']).not.toBe(theme.brand);
  });

  it('emits type sizes as clamps, so they are fluid but floored', () => {
    expect(tokens['--qz-fs-prompt']).toMatch(/^clamp\([\d.]+px, [\d.]+cqw, [\d.]+px\)$/);
    expect(tokens['--qz-fs-option']).toMatch(/^clamp\(/);
  });

  it('scales type by the CONTAINER, never the viewport', () => {
    // Measured in a real browser: with `vw`, a 319px panel and a 788px panel in the same
    // 1400px window both rendered the prompt at 34px while their frames correctly differed.
    // Type and frame have to answer to the same box or the design system has two opinions.
    for (const key of ['--qz-fs-prompt', '--qz-fs-option', '--qz-fs-meta', '--qz-fs-detail']) {
      expect(tokens[key], key).toContain('cqw');
      expect(tokens[key], key).not.toContain('vw,');
    }
  });

  it('takes the 8% frame from the CONTAINER, not the viewport', () => {
    // `cqw` is why an embedded 380px preview composes correctly instead of taking its
    // margin from the whole window.
    expect(tokens['--qz-frame']).toContain('cqw');
  });

  it('builds the backdrop with the highlight in front of the gradient', () => {
    expect(tokens['--qz-backdrop']).toContain('radial-gradient');
    expect(tokens['--qz-backdrop']).toContain('linear-gradient(135deg');
    expect(themeTokens({ ...theme, backdrop: { ...theme.backdrop, highlight: false } })['--qz-backdrop']).not.toContain('radial-gradient');
  });

  it('survives a single-stop backdrop rather than emitting a broken gradient', () => {
    const one = themeTokens({ ...theme, backdrop: { stops: ['#ffffff'], highlight: false } });
    expect(one['--qz-backdrop']).toContain('linear-gradient');
    expect(one['--qz-backdrop']).not.toContain('NaN');
  });

  it('serialises to an inline style for a static export', () => {
    expect(tokensToInlineStyle({ '--a': '1', '--b': '2' })).toBe('--a: 1; --b: 2');
  });
});

describe('the stylesheet', () => {
  const css = buildStylesheet({ theme, screen: 'quiz', optionCount: 4 });

  it('scopes every rule so it cannot restyle the studio around a preview', () => {
    const scope = `.${QZ_SCOPE}`;
    for (const line of css.split('\n')) {
      const trimmed = line.trim();
      // Skip at-rules, keyframe steps, declarations and closers.
      if (!trimmed || !trimmed.includes('{') || trimmed.startsWith('@') || /^(from|to|\d+%)/.test(trimmed)) continue;
      expect(trimmed).toContain(scope);
    }
  });

  it('has no bare element or universal selector at the top level', () => {
    expect(css).not.toMatch(/^\s*(body|html|\*|button|input)\s*\{/m);
  });

  it('declares a container so cqw/cqh units mean the panel', () => {
    expect(css).toContain('container-type: inline-size');
  });

  it('caps the prompt measure and the panel width', () => {
    expect(css).toMatch(/max-width: \d+ch/);
    expect(css).toMatch(/max-width: \d+px/);
  });

  it('scrolls the option list rather than letting it push the submit button away', () => {
    expect(css).toContain('.qz-options.scrolls');
    expect(css).toContain('overflow-y: auto');
  });

  it('puts the focus ring on the option CARD, not the hidden radio', () => {
    // Without :has(), a keyboard user sees no ring at all — the commonest way a
    // custom radio fails WCAG 2.4.7.
    expect(css).toContain(':has(input:focus-visible)');
  });

  it('ends with the reduced-motion block so its equal-specificity rules win', () => {
    const reducedAt = css.indexOf('prefers-reduced-motion');
    expect(reducedAt).toBeGreaterThan(-1);
    expect(reducedAt).toBeGreaterThan(css.indexOf('@keyframes qz-option-in'));
  });

  it('honours the author’s unconditional reduce-motion', () => {
    const forced = buildStylesheet({ theme: { ...theme, motion: { ...theme.motion, reduceMotion: true } } });
    expect(forced).toContain('animation-duration: 1ms !important');
    expect(forced).not.toContain('@media (prefers-reduced-motion');
  });

  it('gives the video screen no entrance under auto', () => {
    expect(buildStylesheet({ theme, screen: 'video' })).toContain('animation: none');
  });

  it('collapses a narration reveal to a stagger instead of doing nothing', () => {
    const css2 = buildStylesheet({ theme, look: { screenTransition: 'auto', reveal: 'narration', staggerMs: 90, feedback: 'none' }, screen: 'quiz', optionCount: 3 });
    expect(css2).toContain('@keyframes qz-option-in');
  });

  it('emits a per-question style for every layout it claims to draw', () => {
    for (const layout of ['hero', 'duo', 'compact', 'aside']) {
      expect(css).toContain(`.qz-q.layout-${layout}`);
    }
  });
});

describe('per-question inline values', () => {
  it('exposes the fit plan as custom properties, so a re-fit never rebuilds the sheet', () => {
    const vars = fitVars(fitPlan('grid', 4, 20));
    expect(vars['--qz-cols']).toBe('2');
    expect(vars['--qz-gap']).toMatch(/px$/);
    expect(vars['--qz-opt-scale']).toBe('1');
  });

  it('names the question container by layout', () => {
    expect(questionClasses('grid')).toBe('qz-q layout-grid');
    expect(questionClasses('custom')).toBe('qz-q layout-custom');
  });

  it('names the option list by style, and flags a scrolling list', () => {
    expect(optionsClasses('pill', fitPlan('stack', 3, 20))).toBe('qz-options style-pill');
    expect(optionsClasses('card', fitPlan('stack', 6, 30))).toContain('scrolls');
  });
});
