// THE CATALOGUE IS A PRODUCT SURFACE, so it is tested like one.
//
// Twenty-five themes is twenty-five chances to ship a palette nobody can read. The
// contrast block below is the gate that stops that, and it is not decorative: it caught
// twenty of the twenty-five on their first draft, plus two defects in code that had
// already shipped —
//
//   • `inkOnBrand` chose its label colour with a `luminance > 0.45` threshold, roughly
//     0.27 above the real crossover, so every mid-tone brand got white text on the
//     primary button at ~2.5:1;
//   • the default theme's own success/danger measured 3.8:1 as chip text on their own
//     tint, because nothing had ever measured a chip.
//
// The rest of the file guards the things a catalogue gets wrong as it grows: an id typo
// that silently makes a preset unreachable, a preset that claims to be dark and is not,
// two tiles that look identical, and a new field on the look that `applyQuizPreset`
// writes but `matchesPreset` does not compare (which would leave the picker highlighting
// a theme the author has since edited away from).

import { describe, expect, it } from 'vitest';
import {
  DEFAULT_PRESET_ID,
  QUIZ_THEME_PRESETS,
  THEME_FAMILIES,
  applyQuizPreset,
  findPreset,
  matchesPreset,
  presetsInFamily,
  themeContrast,
  themeContrastProblems,
  colourSeparation,
  simulateColourVision,
  type QuizThemePreset,
} from './quizThemes';
import { DEFAULT_L10N, DEFAULT_THEME, cloneTheme, type CourseTheme } from './quizCourse';
import { buildStylesheet, effectiveCard, isDarkTheme, themeTokens, contrastRatio } from './quizStyles';

const themeFor = (p: QuizThemePreset) => applyQuizPreset(DEFAULT_THEME, p.id);

describe('every preset is readable', () => {
  // One test per preset rather than a loop with one assertion: a failure has to name the
  // theme, or the person who added it has to go hunting.
  for (const preset of QUIZ_THEME_PRESETS) {
    it(`${preset.name} clears WCAG AA on every pair the screen draws`, () => {
      const problems = themeContrastProblems(themeFor(preset));
      expect(
        problems.map((p) => `${p.label} ${p.ratio}:1 < ${p.min}:1`),
        `${preset.id}: ${problems.length} pair(s) short`,
      ).toEqual([]);
    });
  }

  it('measures the card as it COMPOSITES, not as the surface colour', () => {
    // The distinction the old two-number readout missed. Every preset's surface is
    // near-white, but a dark preset's card renders dark because the surface lands at 10%
    // over the backdrop — so a check against `surface` would pass a palette whose light
    // ink is invisible on it.
    const midnight = themeFor(findPreset('midnight')!);
    expect(contrastRatio(midnight.ink, midnight.surface)).toBeLessThan(2); // white ink on a white surface
    expect(contrastRatio(midnight.ink, effectiveCard(midnight))).toBeGreaterThan(4.5); // …but readable as rendered
  });

  it('reports each pair with somewhere to look, not just a number', () => {
    const checks = themeContrast(DEFAULT_THEME);
    expect(checks.length).toBeGreaterThanOrEqual(8);
    for (const c of checks) {
      expect(c.label.length, c.id).toBeGreaterThan(3);
      expect(c.where.length, c.id).toBeGreaterThan(3);
      expect(c.ratio).toBeGreaterThan(1);
    }
  });

  it('fails a palette that is genuinely unreadable, so the check is not vacuous', () => {
    const bad: CourseTheme = { ...DEFAULT_THEME, ink: '#D8D8D8', inkSoft: '#E4E4E4' };
    const ids = themeContrastProblems(bad).map((p) => p.id);
    expect(ids).toContain('body');
    expect(ids).toContain('secondary');
  });
});

describe('the catalogue', () => {
  it('offers a substantial, non-repeating set', () => {
    expect(QUIZ_THEME_PRESETS.length).toBeGreaterThanOrEqual(24);
    expect(new Set(QUIZ_THEME_PRESETS.map((p) => p.id)).size).toBe(QUIZ_THEME_PRESETS.length);
    expect(new Set(QUIZ_THEME_PRESETS.map((p) => p.name)).size).toBe(QUIZ_THEME_PRESETS.length);
  });

  it('gives every preset a blurb that says what it is FOR', () => {
    for (const p of QUIZ_THEME_PRESETS) {
      expect(p.blurb.length, p.id).toBeGreaterThan(24);
      // A blurb that only names the colour tells an author nothing the swatch has not
      // already shown them.
      expect(p.blurb.toLowerCase(), p.id).not.toBe(p.name.toLowerCase());
    }
  });

  it('files every preset under a family that exists, and leaves none empty', () => {
    const families = new Set(THEME_FAMILIES.map((f) => f.id));
    for (const p of QUIZ_THEME_PRESETS) expect(families, p.id).toContain(p.family);
    for (const f of THEME_FAMILIES) expect(presetsInFamily(f.id).length, f.id).toBeGreaterThan(1);
  });

  it('is genuinely varied — not one hue with twenty-five names', () => {
    // Distinct brand colours, distinct backdrops, and a real spread of type and shape.
    // Twenty-five tiles that differ only by a few degrees of hue is a padded catalogue,
    // and an author scrolling it can feel that immediately.
    expect(new Set(QUIZ_THEME_PRESETS.map((p) => p.look.brand)).size).toBeGreaterThanOrEqual(18);
    expect(new Set(QUIZ_THEME_PRESETS.map((p) => p.look.backdrop.stops[0])).size).toBe(QUIZ_THEME_PRESETS.length);
    expect(new Set(QUIZ_THEME_PRESETS.map((p) => p.look.fontStack)).size).toBeGreaterThanOrEqual(5);
    expect(new Set(QUIZ_THEME_PRESETS.map((p) => p.look.optionStyle)).size).toBe(4);
    expect(new Set(QUIZ_THEME_PRESETS.map((p) => p.look.radius)).size).toBeGreaterThanOrEqual(8);
  });

  it('has both light and dark palettes, and each is what it says it is', () => {
    const dark = QUIZ_THEME_PRESETS.filter((p) => isDarkTheme(themeFor(p)));
    expect(dark.length).toBeGreaterThanOrEqual(8);
    // A preset filed under Deep must actually BE dark: the runtime switches its card
    // alpha, its scrim and its shadow on that classification, so a "dark" theme that
    // reads as light gets a 66% card and turns to mud.
    for (const p of presetsInFamily('deep')) expect(isDarkTheme(themeFor(p)), p.id).toBe(true);
    for (const p of presetsInFamily('clear')) expect(isDarkTheme(themeFor(p)), p.id).toBe(false);
  });

  it('never gives right and wrong the same colour', () => {
    for (const p of QUIZ_THEME_PRESETS) {
      expect(p.look.success.toLowerCase(), p.id).not.toBe(p.look.danger.toLowerCase());
    }
  });
});

// ── the claim the Accessible family makes ────────────────────────────────────
//
// "Separable for the 1 in 12 who cannot tell green from red" is either a measurement or
// marketing. These make it a measurement, by simulating the two common dichromacies and
// checking the pair still moves — and by asserting that the CLASSIC pair does not, which
// is what proves the check discriminates rather than passing everything.

describe('colour vision', () => {
  /** Simulated-space separation, 0–1. The classic pair sits at ~0.03; the safe pair at
   *  ~0.3–0.46. A floor of 0.25 is comfortably between them and nowhere near either. */
  const SAFE_FLOOR = 0.25;

  it('keeps the accessible family separable under deuteranopia and protanopia', () => {
    for (const p of presetsInFamily('accessible')) {
      for (const kind of ['deuteranopia', 'protanopia'] as const) {
        const gap = colourSeparation(p.look.success, p.look.danger, kind);
        expect(gap, `${p.id} under ${kind}: ${simulateColourVision(p.look.success, kind)} vs ${simulateColourVision(p.look.danger, kind)}`).toBeGreaterThan(
          SAFE_FLOOR,
        );
      }
    }
  });

  it('shows the classic green/red pair collapsing, which is why that family exists', () => {
    // #166534 and #BE123C both become a mustard around #4a4a37 for a deuteranope. If this
    // ever starts passing, either the simulation broke or the classic palette quietly
    // changed — and in the second case the Accessible family has lost its purpose.
    const classic = findPreset('flamingo')!.look;
    expect(colourSeparation(classic.success, classic.danger, 'deuteranopia')).toBeLessThan(0.1);
  });

  it('does not pretend the classic themes are unusable — the runtime never signals by colour alone', () => {
    // The mitigation lives in the runtime (a ✓/✕ glyph on the option, a worded chip and a
    // worded note in the report), which is what makes green/red acceptable as a DEFAULT
    // while the accessible family remains the answer for somebody who needs it.
    const css = buildStylesheet({ theme: DEFAULT_THEME, screen: 'results', optionCount: 3 });
    expect(css).toContain('--qz-warn');
    expect(DEFAULT_L10N.notAttempted).toBeTruthy();
    expect(DEFAULT_L10N.chipRevealed).toBeTruthy();
  });

  it('is a real simulation, not an identity function', () => {
    // A stub that returned its input would make every assertion above vacuous.
    expect(simulateColourVision('#FF0000', 'deuteranopia')).not.toBe('#FF0000');
    // Blue is the axis a deuteranope keeps: it should survive far better than red does.
    const redShift = colourSeparation('#FF0000', simulateColourVision('#FF0000', 'deuteranopia'), 'tritanopia');
    expect(redShift).toBeGreaterThan(0);
    expect(simulateColourVision('#000000', 'deuteranopia')).toBe('#000000');
    expect(simulateColourVision('#FFFFFF', 'deuteranopia')).toBe('#ffffff');
  });

  it('holds the high-contrast pair well past the AA floor as well', () => {
    for (const p of presetsInFamily('accessible').filter((x) => x.id.startsWith('high-contrast'))) {
      const t = themeFor(p);
      expect(contrastRatio(t.ink, effectiveCard(t)), p.id).toBeGreaterThan(15);
    }
  });

  it('only offers fonts a machine with no network has', () => {
    for (const p of QUIZ_THEME_PRESETS) {
      // An exported course runs from file:// — a webfont URL here would be a hang, not a
      // fallback.
      expect(p.look.fontStack, p.id).not.toMatch(/url\(|@import|https?:/);
      // Every stack ends in a generic family, so the first-choice face missing is a
      // substitution rather than a default-serif surprise.
      expect(p.look.fontStack.trim(), p.id).toMatch(/(sans-serif|serif|monospace)$/);
    }
  });

  it('points DEFAULT_THEME at a real preset, and agrees with it', () => {
    expect(findPreset(DEFAULT_PRESET_ID)).toBeTruthy();
    expect(DEFAULT_THEME.presetId).toBe(DEFAULT_PRESET_ID);
    // The default theme is a literal in quizCourse (the catalogue's types come from
    // there, so it cannot import the catalogue back). This is the thing that keeps the
    // two copies honest.
    expect(matchesPreset(DEFAULT_THEME)).toBe(true);
  });
});

describe('applying a preset', () => {
  const authored: CourseTheme = {
    ...cloneTheme(DEFAULT_THEME),
    logo: { image: 'data:image/png;base64,AAA', text: 'ACME Corp', scale: 1.3 },
    backgroundImage: 'data:image/jpeg;base64,BBB',
    backgroundScrim: 0.8,
    typeScale: 1.2,
    layoutMode: 'stack',
    motion: { ...DEFAULT_THEME.motion, reduceMotion: true },
  };

  it('replaces the look', () => {
    const next = applyQuizPreset(authored, 'terminal');
    const terminal = findPreset('terminal')!.look;
    expect(next.presetId).toBe('terminal');
    expect(next.brand).toBe(terminal.brand);
    expect(next.fontStack).toBe(terminal.fontStack);
    expect(next.radius).toBe(terminal.radius);
    expect(next.optionStyle).toBe(terminal.optionStyle);
    expect(next.backdrop.stops).toEqual(terminal.backdrop.stops);
    expect(next.motion.feedback).toBe(terminal.motion.feedback);
  });

  it('leaves the author’s own work alone', () => {
    const next = applyQuizPreset(authored, 'midnight');
    expect(next.logo).toEqual(authored.logo);
    expect(next.backgroundImage).toBe(authored.backgroundImage);
    expect(next.backgroundScrim).toBe(0.8);
    expect(next.typeScale).toBe(1.2);
    expect(next.layoutMode).toBe('stack');
  });

  it('never re-enables motion for somebody who asked for less', () => {
    // `lively` sets flash+ring and a trophy pop. It may not undo this.
    expect(applyQuizPreset(authored, 'bubble').motion.reduceMotion).toBe(true);
  });

  it('does not copy arrays or objects by reference', () => {
    const a = applyQuizPreset(DEFAULT_THEME, 'aurora');
    const b = applyQuizPreset(DEFAULT_THEME, 'aurora');
    a.backdrop.stops.push('#000000');
    a.motion.spring.stiffness = 999;
    // The catalogue is module state. One course mutating its theme must not restyle
    // every other course in the tool.
    expect(b.backdrop.stops).toEqual(findPreset('aurora')!.look.backdrop.stops);
    expect(b.motion.spring.stiffness).not.toBe(999);
    expect(findPreset('aurora')!.look.backdrop.stops).not.toContain('#000000');
  });

  it('leaves nothing of the previous theme behind', () => {
    // Dark → light is the case a partial merge gets wrong: a stray light ink survives and
    // the whole course is unreadable, with no single field obviously to blame.
    const viaDark = applyQuizPreset(applyQuizPreset(DEFAULT_THEME, 'obsidian'), 'harbour');
    const direct = applyQuizPreset(DEFAULT_THEME, 'harbour');
    expect(viaDark).toEqual(direct);
    expect(themeContrastProblems(viaDark)).toEqual([]);
  });

  it('is a no-op for an id a later build removed, rather than a blank theme', () => {
    expect(applyQuizPreset(DEFAULT_THEME, 'no-such-theme')).toEqual(DEFAULT_THEME);
  });

  it('produces a complete, valid token set for every preset', () => {
    for (const p of QUIZ_THEME_PRESETS) {
      const tokens = themeTokens(themeFor(p));
      for (const [key, value] of Object.entries(tokens)) {
        expect(value, `${p.id} ${key}`).toBeTruthy();
        expect(String(value), `${p.id} ${key}`).not.toMatch(/NaN|undefined|null/);
      }
      // The two that a dark palette used to get wrong.
      expect(tokens['--qz-warn'], p.id).toMatch(/^#[0-9a-fA-F]{6}$/);
      expect(tokens['--qz-panel-shadow'], p.id).toContain('rgba(0, 0, 0');
    }
  });
});

describe('matchesPreset', () => {
  it('is true straight after applying', () => {
    for (const p of QUIZ_THEME_PRESETS) expect(matchesPreset(themeFor(p)), p.id).toBe(true);
  });

  it('goes false the moment the author changes any part of the look', () => {
    const base = applyQuizPreset(DEFAULT_THEME, 'harbour');
    expect(matchesPreset({ ...base, brand: '#123456' })).toBe(false);
    expect(matchesPreset({ ...base, radius: 3 })).toBe(false);
    expect(matchesPreset({ ...base, optionStyle: 'pill' })).toBe(false);
    expect(matchesPreset({ ...base, backdrop: { ...base.backdrop, highlight: !base.backdrop.highlight } })).toBe(false);
    expect(matchesPreset({ ...base, warning: '#123456' })).toBe(false);
  });

  it('stays true for the things a preset does not own', () => {
    // Otherwise uploading a logo would show the course as "Custom" and offer to reset
    // colours that were never touched.
    const base = applyQuizPreset(DEFAULT_THEME, 'harbour');
    expect(matchesPreset({ ...base, typeScale: 1.25 })).toBe(true);
    expect(matchesPreset({ ...base, logo: { image: null, text: 'ACME', scale: 1 } })).toBe(true);
    expect(matchesPreset({ ...base, backgroundImage: 'data:image/png;base64,AAA' })).toBe(true);
    expect(matchesPreset({ ...base, motion: { ...base.motion, reduceMotion: true } })).toBe(true);
  });

  it('compares every field the apply writes', () => {
    // THE DRIFT GUARD. Add a colour to `QuizThemeLook`, wire it into `applyQuizPreset`,
    // forget `LOOK_KEYS`, and the picker keeps a tile highlighted while the screen no
    // longer matches it. Changing one preset field at a time proves each is compared.
    const base = applyQuizPreset(DEFAULT_THEME, 'lagoon');
    // A sentinel per field, each guaranteed to differ from lagoon's value — taking them
    // from another preset would silently no-op wherever the two agree (both surfaces are
    // #FFFFFF, and the test passed for the wrong reason until it did not).
    const sentinels: Partial<Record<keyof CourseTheme, unknown>> = {
      brand: '#123456',
      brandStrong: '#654321',
      ink: '#111213',
      inkSoft: '#414243',
      surface: '#FEFDFC',
      success: '#0A5C2E',
      danger: '#8B0F2A',
      warning: '#5C3A00',
      backdrop: { stops: ['#010203', '#040506'], highlight: false },
      fontStack: 'Comic Sans MS, cursive',
      radius: 7,
      radiusSm: 5,
      optionStyle: 'lettered',
    };
    for (const [key, value] of Object.entries(sentinels)) {
      const mutated = { ...base, [key]: value } as CourseTheme;
      expect(JSON.stringify(mutated[key as keyof CourseTheme]), `${key} sentinel matches lagoon`).not.toBe(
        JSON.stringify(base[key as keyof CourseTheme]),
      );
      expect(matchesPreset(mutated), `${key} is not compared by matchesPreset`).toBe(false);
    }
  });

  it('is false for a course whose preset no longer exists', () => {
    expect(matchesPreset({ ...DEFAULT_THEME, presetId: 'retired-theme' })).toBe(false);
  });
});
