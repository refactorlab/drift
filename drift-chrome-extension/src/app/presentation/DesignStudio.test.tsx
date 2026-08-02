import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup } from '@testing-library/react';
import { DesignStudio } from './DesignStudio';
import { DEFAULT_THEME } from '../../core/slideTheme';
import { specFromPreset } from '../../core/slideCustomLayout';
import type { TimedSlide } from '../../core/slideRender';

// The modal's job is SCOPE ROUTING: the same control writes to the deck theme
// or to one slide's overrides depending on the scope switch, and "follow deck"
// must CLEAR an override rather than copy the deck's current value (copying
// would silently un-link the slide from future theme changes). None of that is
// visible in the rendering, so it is pinned here.

const slide: TimedSlide = {
  index: 2,
  sectionIndex: 2,
  title: 'Access Control',
  headline: 'Credentials expire on a schedule.',
  bullets: ['Rotate keys every 90 days.', 'Enforce MFA everywhere.'],
  iconKeywords: ['shield', 'key'],
  layout: 'feature-grid',
  headingPath: ['Security'],
  sourceText: '## Access Control\n',
  fromBrain: true,
  overrides: {},
  start: 10,
  end: 20,
  duration: 10,
  segmentIndices: [3],
  narrated: true,
};

function mount(over: Partial<React.ComponentProps<typeof DesignStudio>> = {}) {
  const onApply = vi.fn();
  const onClose = vi.fn();
  render(
    <DesignStudio
      slide={slide}
      theme={DEFAULT_THEME}
      icons={new Map()}
      logo={null}
      onApply={onApply}
      onClose={onClose}
      {...over}
    />,
  );
  return { onApply, onClose };
}

// The footer relabels itself to signal pending work: Apply → "Apply changes",
// Cancel → "Discard". Match either so these read as intent, not as copy.
/** The modal opens on the Content tab; layout choices live a few tabs over.
 *  Naming this keeps the tests reading as intent ("go to layouts") rather than
 *  as a stray click, and means a future tab reshuffle is a one-line fix here. */
function goToLayouts() {
  fireEvent.click(screen.getByRole('tab', { name: /Layout/i }));
}

// Scope switches. The editor now DEFAULTS to the clicked slide's scope, so any
// test that means to change the whole DECK must switch there first — `toDeck()`
// makes that intent explicit. `toSlideScope()` reads as "be explicit we're at
// slide scope" (clicking the already-active scope is a harmless no-op).
const toDeck = () => fireEvent.click(screen.getByRole('tab', { name: /Whole deck/i }));
const toSlideScope = () => fireEvent.click(screen.getByRole('tab', { name: /Slide \d+ only/i }));

const applyBtn = () => screen.getByRole('button', { name: /^Apply( changes)?$/ });
const apply = () => fireEvent.click(applyBtn());
const dismiss = () => fireEvent.click(screen.getByRole('button', { name: /^(Cancel|Discard|Close)$/ }));

describe('DesignStudio', () => {
  afterEach(() => cleanup());

  it("opens on the CLICKED SLIDE's scope by default, Apply disabled until something changes", () => {
    // The editor is opened per-slide (from "Edit slide"), so the expected first
    // move is to change THAT slide — the scope switch defaults to it, not the
    // deck. This is the behaviour the whole file's routing hangs off.
    mount();
    expect(screen.getByRole('tab', { name: /Slide 3 only/i }).getAttribute('aria-selected')).toBe('true');
    expect(screen.getByRole('tab', { name: /Whole deck/i }).getAttribute('aria-selected')).toBe('false');
    expect((applyBtn() as HTMLButtonElement).disabled).toBe(true);
  });

  it('names the slide being edited in the scope switch', () => {
    mount();
    expect(screen.getByRole('tab', { name: /Slide 3 only/i })).toBeTruthy();
  });

  it('switching to Whole deck selects it, so edits can target the whole deck', () => {
    mount();
    toDeck();
    expect(screen.getByRole('tab', { name: /Whole deck/i }).getAttribute('aria-selected')).toBe('true');
    expect(screen.getByRole('tab', { name: /Slide 3 only/i }).getAttribute('aria-selected')).toBe('false');
  });

  it('a design change at the DEFAULT scope pins the slide, leaving the deck untouched', () => {
    // Without touching the scope switch at all, a layout pick must land in the
    // slide's overrides (not the deck theme) — proving the default really is
    // slide scope end to end, from mount through onApply.
    const { onApply } = mount();
    goToLayouts();
    fireEvent.click(screen.getByRole('button', { name: /Comparison/i }));
    apply();

    const [theme, overrides] = onApply.mock.calls[0];
    expect(overrides.layout).toBe('comparison');
    expect(theme.layoutMode).toBe(DEFAULT_THEME.layoutMode); // deck untouched
  });

  it('writes a template choice to the DECK theme at deck scope', () => {
    const { onApply } = mount();
    toDeck();
    goToLayouts();
    fireEvent.click(screen.getByRole('button', { name: /Comparison/i }));
    apply();

    const [theme, overrides] = onApply.mock.calls[0];
    expect(theme.layoutMode).toBe('comparison');
    expect(overrides.layout).toBeUndefined(); // the slide stays unpinned
  });

  it('writes a template choice to the SLIDE overrides at slide scope', () => {
    // Slide scope is the default; being explicit keeps the intent legible.
    const { onApply } = mount();
    toSlideScope();
    goToLayouts();
    fireEvent.click(screen.getByRole('button', { name: /Process flow/i }));
    apply();

    const [theme, overrides] = onApply.mock.calls[0];
    expect(overrides.layout).toBe('process-flow');
    expect(theme.layoutMode).toBe(DEFAULT_THEME.layoutMode); // deck untouched
  });

  // ── The custom arrangement ────────────────────────────────────────────────
  // The fifteenth card in the Layout tab opens the builder, and the builder writes
  // to whichever scope is active — the same routing every other control here obeys.
  // Seeding matters as much as routing: choosing Custom must start from the
  // arrangement the slide is ALREADY showing, or the card would read as a reset.

  it('pins a CUSTOM arrangement to the slide, seeded from the layout it was showing', () => {
    const { onApply } = mount();
    toSlideScope();
    goToLayouts();
    fireEvent.click(screen.getByRole('button', { name: /Custom…/ }));
    apply();

    const [theme, overrides] = onApply.mock.calls[0];
    expect(overrides.layout).toBe('custom');
    // Seeded from feature-grid (what this slide renders with), not from a blank slate.
    expect(overrides.customLayout).toEqual(specFromPreset('feature-grid'));
    expect(theme.layoutMode).toBe(DEFAULT_THEME.layoutMode);
  });

  it('writes a custom arrangement to the DECK at deck scope', () => {
    const { onApply } = mount();
    toDeck();
    goToLayouts();
    fireEvent.click(screen.getByRole('button', { name: /Custom…/ }));
    apply();

    const [theme, overrides] = onApply.mock.calls[0];
    expect(theme.layoutMode).toBe('custom');
    expect(theme.customLayout).toBeTruthy();
    expect(overrides.layout).toBeUndefined();
  });

  it('opens the builder on Custom, and its controls edit the pinned spec', () => {
    const { onApply } = mount();
    toSlideScope();
    goToLayouts();
    fireEvent.click(screen.getByRole('button', { name: /Custom…/ }));
    // The builder is now on screen…
    expect(screen.getByText('Start from')).toBeTruthy();
    // …and a control writes through to the override.
    fireEvent.click(screen.getByRole('radio', { name: 'Rail' }));
    apply();

    const [, overrides] = onApply.mock.calls[0];
    expect(overrides.layout).toBe('custom');
    expect(overrides.customLayout.points.connector).toBe('rail');
  });

  it('does not show the builder until Custom is chosen', () => {
    mount();
    goToLayouts();
    expect(screen.queryByText('Start from')).toBeNull();
  });

  it('CLEARS an override rather than copying the deck value', () => {
    const pinned: TimedSlide = { ...slide, overrides: { layout: 'data-focus', accent: '#ff0000' } };
    const { onApply } = mount({ slide: pinned });

    fireEvent.click(screen.getByRole('tab', { name: /Slide 3 only/i }));
    fireEvent.click(screen.getByRole('button', { name: /Follow deck again/i }));
    apply();

    const [, overrides] = onApply.mock.calls[0];
    // Cleared, not set to the theme's current layout — so the slide will follow
    // any FUTURE deck change too.
    expect(overrides).toEqual({});
  });

  it('applies a colour theme preset at deck scope', () => {
    const { onApply } = mount();
    toDeck();
    fireEvent.click(screen.getByRole('tab', { name: /Colours/i }));
    fireEvent.click(screen.getByRole('button', { name: /Minimal Light/i }));
    apply();

    const [theme] = onApply.mock.calls[0];
    expect(theme.presetId).toBe('minimal-light');
    expect(theme.background).toBe('#f8fafc');
  });

  it('hides deck-wide colour presets at slide scope, showing them once on Whole deck', () => {
    // A palette preset is a deck decision; at the default slide scope it must not
    // be offered (only per-slide fine-tuning is). Switching to Whole deck reveals it.
    mount();
    fireEvent.click(screen.getByRole('tab', { name: /Colours/i }));
    expect(screen.queryByRole('button', { name: /Minimal Light/i })).toBeNull();
    toDeck();
    expect(screen.getByRole('button', { name: /Minimal Light/i })).toBeTruthy();
  });

  it('scopes an accent colour to the slide when slide scope is active', () => {
    const { onApply } = mount();
    fireEvent.click(screen.getByRole('tab', { name: /Slide 3 only/i }));
    fireEvent.click(screen.getByRole('tab', { name: /Colours/i }));

    const accent = screen.getByText('Accent').parentElement!.querySelector('input[type=color]')!;
    fireEvent.change(accent, { target: { value: '#00ff00' } });
    apply();

    const [theme, overrides] = onApply.mock.calls[0];
    expect(overrides.accent).toBe('#00ff00');
    expect(theme.accent).toBe(DEFAULT_THEME.accent);
  });

  it('sets a transition at deck scope', () => {
    const { onApply } = mount();
    toDeck();
    fireEvent.click(screen.getByRole('tab', { name: /Motion/i }));
    fireEvent.click(screen.getByRole('button', { name: /^Zoom in$/ }));
    apply();

    expect(onApply.mock.calls[0][0].transition).toBe('zoom-in');
  });

  it('offers Follow deck for a slide transition and clears it', () => {
    const pinned: TimedSlide = { ...slide, overrides: { transition: 'rotate-flip' } };
    const { onApply } = mount({ slide: pinned });
    fireEvent.click(screen.getByRole('tab', { name: /Slide 3 only/i }));
    fireEvent.click(screen.getByRole('tab', { name: /Motion/i }));
    // The Motion tab now carries several "Follow deck" affordances (transition,
    // reveal, and the motion-feel reset). The FIRST in the DOM is the transition
    // group's, which is the one this asserts. ("Follow deck again" — un-pin the
    // whole slide — lives in the preview and doesn't match the exact name.)
    fireEvent.click(screen.getAllByRole('button', { name: /^Follow deck$/ })[0]);
    apply();

    expect(onApply.mock.calls[0][1].transition).toBeUndefined();
  });

  it('discards the draft on Cancel', () => {
    const { onApply, onClose } = mount();
    goToLayouts();
    fireEvent.click(screen.getByRole('button', { name: /Comparison/i }));
    dismiss();

    expect(onApply).not.toHaveBeenCalled();
    expect(onClose).toHaveBeenCalled();
  });

  it('closes on Escape', () => {
    const { onClose } = mount();
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(onClose).toHaveBeenCalled();
  });

  it('closes when the backdrop is clicked', () => {
    const { onClose } = mount();
    const backdrop = screen.getByRole('presentation');
    fireEvent.mouseDown(backdrop);
    expect(onClose).toHaveBeenCalled();
  });

  it('does not close when the dialog itself is clicked', () => {
    const { onClose } = mount();
    fireEvent.mouseDown(screen.getByRole('dialog'));
    expect(onClose).not.toHaveBeenCalled();
  });

  it('tells the user media is deck-wide when on the default slide scope', () => {
    // Slide scope is the default; Media (logo + background) is deck-wide, so it
    // must say so and point at Whole deck rather than silently doing nothing.
    mount();
    fireEvent.click(screen.getByRole('tab', { name: /Media/i }));
    expect(screen.getByText(/deck-wide/i)).toBeTruthy();
    // And it becomes editable once you switch to Whole deck.
    toDeck();
    expect(screen.getByRole('button', { name: /background image/i })).toBeTruthy();
  });

  it('tells the user visual style is deck-wide when on the default slide scope', () => {
    mount();
    fireEvent.click(screen.getByRole('tab', { name: /Style/i }));
    expect(screen.getByText(/deck-wide/i)).toBeTruthy();
  });

  it('explains what the active scope will affect', () => {
    mount();
    // Default (slide) scope: this slide currently follows the deck until pinned.
    expect(screen.getByText(/currently follows the deck/i)).toBeTruthy();
    // Whole deck scope: applies everywhere except individually-pinned slides.
    toDeck();
    expect(screen.getByText(/Applies everywhere/i)).toBeTruthy();
  });
});

// ---------------------------------------------------------------------------
// Studio layout. The export actions were originally rendered BELOW a long
// inline theme panel, inside a scroll container that also held a 1280×720
// canvas — so the last row of buttons fell off the bottom and could not be
// reached. jsdom does no layout, so these assert the STRUCTURE that made it
// unreachable: order in the DOM, and no oversized element in the panel.
// ---------------------------------------------------------------------------
describe('PresentationTool — export actions are reachable', () => {
  afterEach(() => cleanup());

  it('does not mount an oversized export canvas inside the scrolling panel', async () => {
    const { installChromeMock } = await import('../../test/chromeMock');
    const { Playground } = await import('../Playground');
    installChromeMock();
    render(<Playground onBack={() => {}} />);
    fireEvent.click(screen.getByRole('tab', { name: /Generate Presentation/i }));
    await screen.findByRole('button', { name: /Build presentation/i });

    // The recording canvas is created detached; nothing 1280px wide is in the DOM.
    for (const c of Array.from(document.querySelectorAll('canvas'))) {
      expect(c.className).not.toContain('pv-export-canvas');
    }
  });
});

describe('DesignStudio — pending-change signalling', () => {
  afterEach(() => cleanup());

  it('starts clean: Apply disabled, footer says so', () => {
    mount();
    expect(screen.getByText(/No changes yet/i)).toBeTruthy();
    expect((applyBtn() as HTMLButtonElement).disabled).toBe(true);
  });

  it('flags unsaved changes and enables Apply the moment something changes', () => {
    mount();
    goToLayouts();
    fireEvent.click(screen.getByRole('button', { name: /Comparison/i }));
    expect(screen.getByText(/Unsaved changes/i)).toBeTruthy();
    expect((applyBtn() as HTMLButtonElement).disabled).toBe(false);
    expect(screen.getByRole('button', { name: /^Discard$/ })).toBeTruthy();
  });

  it('compares by VALUE — re-picking the current template is not a change', () => {
    // layoutMode starts at 'auto'; choosing Auto again must stay clean. The old
    // identity check treated every click as a change. "Auto · per section" is a
    // deck-scope control, so switch there first.
    mount();
    toDeck();
    goToLayouts();
    fireEvent.click(screen.getByRole('button', { name: /Auto · per section/i }));
    expect((applyBtn() as HTMLButtonElement).disabled).toBe(true);
  });

  it('goes back to clean when a change is reverted', () => {
    mount();
    toDeck();
    goToLayouts();
    fireEvent.click(screen.getByRole('button', { name: /Comparison/i }));
    expect((applyBtn() as HTMLButtonElement).disabled).toBe(false);
    goToLayouts();
    fireEvent.click(screen.getByRole('button', { name: /Auto · per section/i }));
    expect((applyBtn() as HTMLButtonElement).disabled).toBe(true);
  });

  it('is not permanently dirty when the slide has no overrides object', () => {
    const noOverrides = { ...slide, overrides: undefined } as unknown as TimedSlide;
    mount({ slide: noOverrides });
    expect((applyBtn() as HTMLButtonElement).disabled).toBe(true);
  });
});

// `role="dialog" aria-modal="true"` is a PROMISE that the rest of the page is
// out of play. It was only half kept: Escape closed the modal, but Tab walked
// straight out of it into the studio behind the dimmed backdrop — visible,
// focusable, and unreachable by mouse.
describe('DesignStudio — focus is contained and handed back', () => {
  afterEach(() => cleanup());

  it('takes focus on open so the keyboard starts inside the dialog', () => {
    mount();
    const dialog = screen.getByRole('dialog');
    expect(document.activeElement).toBe(dialog);
    // The dialog itself must not become a lasting tab stop.
    expect(dialog.getAttribute('tabindex')).toBe('-1');
  });

  it('wraps Tab from the last control back to the first', () => {
    mount();
    const dialog = screen.getByRole('dialog');
    const focusable = [...dialog.querySelectorAll<HTMLElement>('button:not([disabled]), input:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])')];
    const first = focusable[0];
    const last = focusable[focusable.length - 1];

    last.focus();
    fireEvent.keyDown(window, { key: 'Tab' });
    expect(document.activeElement).toBe(first);
  });

  it('wraps Shift+Tab from the first control round to the last', () => {
    mount();
    const dialog = screen.getByRole('dialog');
    const focusable = [...dialog.querySelectorAll<HTMLElement>('button:not([disabled]), input:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])')];
    const first = focusable[0];
    const last = focusable[focusable.length - 1];

    first.focus();
    fireEvent.keyDown(window, { key: 'Tab', shiftKey: true });
    expect(document.activeElement).toBe(last);
  });

  it('returns focus to whatever opened it, not to <body>', () => {
    // Stand in for the studio's "Design" button.
    const opener = document.createElement('button');
    opener.textContent = 'Design';
    document.body.appendChild(opener);
    opener.focus();
    expect(document.activeElement).toBe(opener);

    const { unmount } = render(
      <DesignStudio
        slide={slide}
        theme={DEFAULT_THEME}
        icons={new Map()}
        logo={null}
        onApply={vi.fn()}
        onClose={vi.fn()}
      />,
    );
    expect(document.activeElement).not.toBe(opener);

    unmount();
    // Without this, focus resets to <body> and the next Tab restarts from the
    // top of the panel — the user loses their place every time they close it.
    expect(document.activeElement).toBe(opener);
    opener.remove();
  });
});

// ── Background image (Media tab) ─────────────────────────────────────────────
// The upload's dimension validation is unit-tested in slideBackground.test.ts;
// here we cover the UI wiring around it, none of which needs a real image decode.
describe('DesignStudio — background image', () => {
  afterEach(() => cleanup());

  // Media (logo + background) is a deck-wide decision, so reach it from the deck
  // scope — the editor now opens on the current slide's scope by default.
  const goToBranding = () => {
    fireEvent.click(screen.getByRole('tab', { name: /Whole deck/i }));
    fireEvent.click(screen.getByRole('tab', { name: /Media/i }));
  };

  it('offers a background drop zone on the Media tab', () => {
    mount();
    goToBranding();
    expect(screen.getByRole('button', { name: /background image/i })).toBeTruthy();
  });

  it('shows the dimming slider and Remove only once an image is set', () => {
    mount();
    goToBranding();
    // Nothing set → no controls yet.
    expect(screen.queryByRole('button', { name: /Remove background image/i })).toBeNull();

    cleanup();
    mount({ theme: { ...DEFAULT_THEME, backgroundImage: 'data:image/png;base64,AAAA' } });
    goToBranding();
    expect(screen.getByRole('button', { name: /Remove background image/i })).toBeTruthy();
    expect(screen.getByText(/Image dimming/i)).toBeTruthy();
    // A pre-set image reports its status rather than sitting silent.
    expect(screen.getByRole('status')).toBeTruthy();
  });

  it('clears the image on Remove, taking the controls with it', () => {
    mount({ theme: { ...DEFAULT_THEME, backgroundImage: 'data:image/png;base64,AAAA' } });
    goToBranding();
    fireEvent.click(screen.getByRole('button', { name: /Remove background image/i }));
    expect(screen.queryByRole('button', { name: /Remove background image/i })).toBeNull();
  });

  it('applying a removed background hands back a theme with no image', () => {
    const { onApply } = mount({ theme: { ...DEFAULT_THEME, backgroundImage: 'data:image/png;base64,AAAA' } });
    goToBranding();
    fireEvent.click(screen.getByRole('button', { name: /Remove background image/i }));
    fireEvent.click(screen.getByRole('button', { name: /^Apply( changes)?$/ }));
    expect(onApply.mock.calls[0][0].backgroundImage).toBeNull();
  });
});

// ── Colour effect (Colours tab) ──────────────────────────────────────────────
describe('DesignStudio — colour effect', () => {
  afterEach(() => cleanup());
  const goToColours = () => fireEvent.click(screen.getByRole('tab', { name: /Colours/i }));

  it('offers the effect chips including directional and animated ones', () => {
    mount();
    goToColours();
    expect(screen.getByRole('button', { name: /^None/ })).toBeTruthy();
    expect(screen.getByRole('button', { name: /Diagonal/ })).toBeTruthy();
    expect(screen.getByRole('button', { name: /Spotlight/ })).toBeTruthy();
    expect(screen.getByRole('button', { name: /Drift/ })).toBeTruthy();
  });

  it('applies the chosen effect to the deck theme', () => {
    const { onApply } = mount();
    toDeck();
    goToColours();
    fireEvent.click(screen.getByRole('button', { name: /Drift/ }));
    fireEvent.click(screen.getByRole('button', { name: /^Apply( changes)?$/ }));
    expect(onApply.mock.calls[0][0].colorEffectId).toBe('drift');
  });

  it('lets a single slide pin its own colour effect', () => {
    const { onApply } = mount();
    fireEvent.click(screen.getByRole('tab', { name: /Slide \d+ only/i }));
    goToColours();
    // The wash is available per-slide now, with a Follow-deck clear alongside it.
    expect(screen.getByRole('button', { name: /^Follow deck$/ })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /Drift/ }));
    apply();
    expect(onApply.mock.calls[0][1].colorEffectId).toBe('drift');
  });

  it('clears a per-slide effect back to the deck with Follow deck', () => {
    const pinned: TimedSlide = { ...slide, overrides: { colorEffectId: 'drift' } };
    const { onApply } = mount({ slide: pinned });
    fireEvent.click(screen.getByRole('tab', { name: /Slide \d+ only/i }));
    goToColours();
    fireEvent.click(screen.getByRole('button', { name: /^Follow deck$/ }));
    apply();
    expect(onApply.mock.calls[0][1].colorEffectId).toBeUndefined();
  });
});

// Background/accent + transition were always per-slide; these lock in the newly
// added ones — text colour (Colours) and the motion "feel" (Motion) — so a single
// slide can be fully re-coloured and re-timed, and cleared back to the deck.
describe('DesignStudio — per-slide colour & motion', () => {
  afterEach(() => cleanup());
  const toSlide = () => fireEvent.click(screen.getByRole('tab', { name: /Slide \d+ only/i }));
  const toTab = (name: RegExp) => fireEvent.click(screen.getByRole('tab', { name }));

  it('pins a single slide’s text colour', () => {
    const { onApply } = mount();
    toSlide();
    toTab(/Colours/i);
    const text = screen.getByText('Text').parentElement!.querySelector('input[type=color]') as HTMLInputElement;
    fireEvent.change(text, { target: { value: '#00ff00' } });
    apply();
    expect(onApply.mock.calls[0][1].foreground).toBe('#00ff00');
  });

  it('clears a single slide’s motion feel back to the deck', () => {
    // Pre-pinned so the reset has something to remove; the motion "Follow deck"
    // is the LAST of the tab's Follow-deck controls (after transition + reveal).
    const pinned: TimedSlide = {
      ...slide,
      overrides: { revealMode: 'instant', staggerFrames: 2, spring: { stiffness: 200, damping: 10, mass: 0.6 } },
    };
    const { onApply } = mount({ slide: pinned });
    toSlide();
    toTab(/Motion/i);
    const clears = screen.getAllByRole('button', { name: /^Follow deck$/ });
    fireEvent.click(clears[clears.length - 1]);
    apply();
    const ov = onApply.mock.calls[0][1];
    expect(ov.revealMode).toBeUndefined();
    expect(ov.staggerFrames).toBeUndefined();
    expect(ov.spring).toBeUndefined();
  });
});

// The modal is now the unified slide EDITOR: a Content tab (default) edits the
// on-screen text live, applied as a third onApply argument; a bridge routes to
// the Narration tab for the SPOKEN script (which re-voices via TTS + realigns).
describe('DesignStudio — content editing (unified editor)', () => {
  afterEach(() => cleanup());

  it('opens on Content and applies an edited title as a content patch', () => {
    const { onApply } = mount();
    fireEvent.change(screen.getByDisplayValue('Access Control'), { target: { value: 'Rewritten title' } });
    apply();
    expect(onApply.mock.calls[0][2]?.title).toBe('Rewritten title');
  });

  it('edits a bullet and applies it', () => {
    const { onApply } = mount();
    fireEvent.change(screen.getByDisplayValue('Enforce MFA everywhere.'), {
      target: { value: 'Enforce MFA for admins.' },
    });
    apply();
    expect(onApply.mock.calls[0][2]?.bullets).toEqual(['Rotate keys every 90 days.', 'Enforce MFA for admins.']);
  });

  it('sends NO content patch when only the design changed', () => {
    const { onApply } = mount();
    fireEvent.click(screen.getByRole('tab', { name: /Motion/i }));
    fireEvent.click(screen.getByRole('button', { name: /Zoom in/i }));
    apply();
    expect(onApply.mock.calls[0][2]).toBeUndefined();
  });

  it('bridges to the narration editor for the spoken script', () => {
    const onEditNarration = vi.fn();
    mount({ onEditNarration });
    fireEvent.click(screen.getByRole('button', { name: /Edit narration/i }));
    expect(onEditNarration).toHaveBeenCalledTimes(1);
  });

  it('shows an Audio tab that renders the narration (TTS) panel in the same editor', () => {
    mount({ narrationPanel: <div data-testid="narr">audio editor</div> });
    expect(screen.queryByTestId('narr')).toBeNull(); // not mounted until selected
    fireEvent.click(screen.getByRole('tab', { name: /Audio/i }));
    expect(screen.getByTestId('narr')).toBeTruthy();
  });

  it('routes the Content → narration bridge to the in-editor Audio tab', () => {
    mount({ narrationPanel: <div data-testid="narr">audio editor</div> });
    // Opens on Content; the bridge switches to Audio within the same modal.
    fireEvent.click(screen.getByRole('button', { name: /Edit narration/i }));
    expect(screen.getByTestId('narr')).toBeTruthy();
  });

  it('hides the Audio tab when no narration panel is supplied', () => {
    mount();
    expect(screen.queryByRole('tab', { name: /^Audio$/i })).toBeNull();
  });

  it('hides Content and Audio at Whole deck scope — they belong to one slide', () => {
    mount({ narrationPanel: <div data-testid="narr">audio</div> });
    // Slide scope (the default): both slide-only tabs are present.
    expect(screen.getByRole('tab', { name: /^Content$/i })).toBeTruthy();
    expect(screen.getByRole('tab', { name: /^Audio$/i })).toBeTruthy();
    // Whole deck: a deck has no single slide's words or narration, so they go —
    // leaving the deck-wide menu (Style, Layout, Colours, Motion, Media).
    fireEvent.click(screen.getByRole('tab', { name: /Whole deck/i }));
    expect(screen.queryByRole('tab', { name: /^Content$/i })).toBeNull();
    expect(screen.queryByRole('tab', { name: /^Audio$/i })).toBeNull();
    expect(screen.getByRole('tab', { name: /^Style$/i })).toBeTruthy();
    expect(screen.getByRole('tab', { name: /^Media$/i })).toBeTruthy();
  });

  it('redirects off Content to Style when switching to Whole deck (no blank body)', () => {
    mount();
    // Opens on Content at slide scope.
    expect(screen.getByRole('tab', { name: /^Content$/i }).getAttribute('aria-selected')).toBe('true');
    // Switching to Whole deck drops Content, so the editor lands on Style with a
    // populated panel rather than showing nothing.
    fireEvent.click(screen.getByRole('tab', { name: /Whole deck/i }));
    expect(screen.getByRole('tab', { name: /^Style$/i }).getAttribute('aria-selected')).toBe('true');
    expect(screen.getByText(/Sets the texture, shapes and type/i)).toBeTruthy();
  });

  // Regression: the preview must render the DRAFT logo, so a logo that is set
  // shows a draggable box on the Media tab. Before the fix the modal only saw
  // the parent's committed bitmap, so a freshly-added logo was invisible and had
  // nothing to drag or resize.
  describe('logo placement', () => {
    const fakeLogo = () => ({ width: 300, height: 60 }) as HTMLImageElement;
    // Media is deck-wide; switch to the deck scope before opening the tab.
    const goToBranding = () => {
      fireEvent.click(screen.getByRole('tab', { name: /Whole deck/i }));
      fireEvent.click(screen.getByRole('tab', { name: /Media/i }));
    };

    it('shows a draggable grab box when an image logo is present', () => {
      mount({ theme: { ...DEFAULT_THEME, logoImage: 'data:image/png;base64,AAAA' }, logo: fakeLogo() });
      goToBranding();
      expect(document.querySelector('.pv-logo-grab')).toBeTruthy();
      expect(screen.getByRole('slider', { name: /Resize logo/i })).toBeTruthy();
    });

    it('offers eight named anchors plus a custom cell', () => {
      mount({ theme: { ...DEFAULT_THEME, logoText: 'ACME' } });
      goToBranding();
      const group = screen.getByRole('group', { name: /Logo position/i });
      expect(group.querySelectorAll('button').length).toBe(9);
      expect(screen.getByRole('button', { name: /Custom placement/i })).toBeTruthy();
    });

    it('writes the chosen anchor and logo size to the deck theme', () => {
      const { onApply } = mount({ theme: { ...DEFAULT_THEME, logoText: 'ACME' } });
      goToBranding();
      fireEvent.click(screen.getByRole('button', { name: /Bottom centre/i }));
      fireEvent.change(screen.getByRole('slider'), { target: { value: '2' } });
      apply();
      expect(onApply.mock.calls[0][0].logoPosition).toBe('bottom-center');
      expect(onApply.mock.calls[0][0].logoScale).toBe(2);
    });
  });
});

// ── Per-slide images (Content tab) ───────────────────────────────────────────
// The upload path (FileReader → data URL) is exercised by the geometry + render
// suites; here we pin the modal's own contract with images that already exist on
// the slide, so no async file mocking is needed: the add bar sits UNDER the
// preview, the thumbnail strip + on-preview handles appear, removal flows through
// Apply, and the bigger-preview toggle works.
describe('DesignStudio — slide images', () => {
  afterEach(() => cleanup());

  const withImage: TimedSlide = {
    ...slide,
    images: [{ id: 'im1', src: 'data:image/png;base64,AAAA', x: 0.3, y: 0.3, w: 0.4, h: 0.3, aspect: 1.33 }],
  };

  it('offers the add bar under the preview (not an overlay on the slide)', () => {
    mount();
    // The add affordance is a toolbar button under the preview…
    expect(screen.getByRole('button', { name: /Add an image/i })).toBeTruthy();
    // …and nothing is painted over the slide itself.
    expect(screen.queryByText(/Drop or paste an image here/i)).toBeNull();
  });

  it('shows a thumbnail chip; selecting it arms the on-preview resize handle', () => {
    mount({ slide: withImage });
    expect(screen.queryByRole('slider', { name: /Resize image/i })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /Select image 1/i }));
    expect(screen.getByRole('slider', { name: /Resize image/i })).toBeTruthy();
  });

  it('removing the image flows through Apply as an empty images list', () => {
    const { onApply } = mount({ slide: withImage });
    fireEvent.click(screen.getByRole('button', { name: /Remove image 1/i }));
    fireEvent.click(screen.getByRole('button', { name: /^Apply( changes)?$/ }));
    // onApply(theme, overrides, content) — the content patch carries images.
    const content = onApply.mock.calls.at(-1)?.[2];
    expect(content?.images).toEqual([]);
  });

  it('toggles the bigger-preview mode via the icon button', () => {
    mount({ slide: withImage });
    const expand = screen.getByRole('button', { name: /Expand preview/i });
    fireEvent.click(expand);
    expect(screen.getByRole('button', { name: /Collapse preview/i })).toBeTruthy();
  });
});

// ── The third text tier, and the control over the locked scale ───────────────
//
// Two fields could not express three levels, so the same `headline` came out bold
// and underlined on one layout and small and grey on another — the treatment
// belonged to the LAYOUT rather than to the writing. The Content tab now offers all
// three tiers, and the Type tab offers the one dial that used to be fourteen
// separate hard-coded title sizes.

const goToType = () => fireEvent.click(screen.getByRole('tab', { name: /^Type$/i }));

describe('the three text tiers', () => {
  afterEach(() => cleanup());

  it('offers a Subhead field beside the Title and the Headline', () => {
    mount();
    for (const label of [/^Title$/, /^Headline$/, /^Subhead$/]) {
      expect(screen.getByText(label), `no ${label} field`).toBeTruthy();
    }
  });

  it('carries an edited subhead through Apply as content, not as an override', () => {
    const { onApply } = mount();
    const field = screen.getByText(/^Subhead$/).parentElement!.querySelector('textarea')!;
    fireEvent.change(field, { target: { value: 'Applies on every shift.' } });
    apply();
    const [, overrides, content] = onApply.mock.calls.at(-1)!;
    expect(content.subhead).toBe('Applies on every shift.');
    // Words are the slide's own text, never a style pin — a subhead must not make
    // the slide stop following the deck theme.
    expect(overrides.typeSizing).toBeUndefined();
  });

  it('does not report a subhead-less slide as edited on open', () => {
    // The draft seeds `subhead: ''` while the stored slide has none at all. If the
    // dirty check compared those two directly, every deck authored before the third
    // tier existed would open with Apply already lit.
    mount();
    expect((applyBtn() as HTMLButtonElement).disabled).toBe(true);
  });
});

describe('the Type tab', () => {
  afterEach(() => cleanup());

  it('writes a size preset to the DECK theme at deck scope', () => {
    const { onApply } = mount();
    toDeck();
    goToType();
    fireEvent.click(screen.getByRole('button', { name: /^XL$/ }));
    apply();
    const [theme, overrides] = onApply.mock.calls.at(-1)!;
    expect(theme.typeSizing?.scale).toBeGreaterThan(1);
    expect(overrides.typeSizing).toBeUndefined(); // slide untouched
  });

  it('pins ONE slide at slide scope, leaving the deck alone', () => {
    const { onApply } = mount();
    toSlideScope();
    goToType();
    fireEvent.click(screen.getByRole('button', { name: /^XS$/ }));
    apply();
    const [theme, overrides] = onApply.mock.calls.at(-1)!;
    expect(overrides.typeSizing?.scale).toBeLessThan(1);
    expect(theme.typeSizing).toBeUndefined();
  });

  it('"Follow deck" CLEARS the pin rather than copying the deck value', () => {
    // Copying would silently un-link the slide from later theme changes, which is
    // the whole reason overrides are undefined-means-inherit.
    const pinned = { ...slide, overrides: { typeSizing: { scale: 0.82 } } };
    const { onApply } = mount({ slide: pinned });
    goToType();
    // Three groups on this tab offer a "Follow deck" chip (size, ink, and the reset
    // at the foot); the first belongs to the OVERALL SIZE group this test pins.
    fireEvent.click(screen.getAllByRole('button', { name: /Follow deck/i })[0]);
    apply();
    const [, overrides] = onApply.mock.calls.at(-1)!;
    expect(overrides.typeSizing).toBeUndefined();
  });

  it('shows the px each tier will actually render at', () => {
    mount();
    goToType();
    // The readout comes from the same tierScale() the renderer calls, so these are
    // the pixels the canvas uses — not a label that can drift from them.
    expect(screen.getByText(/Title · 44px/)).toBeTruthy();
    expect(screen.getByText(/Headline · 27px/)).toBeTruthy();
    expect(screen.getByText(/Subhead · 19px/)).toBeTruthy();
    expect(screen.getByText(/Bullets · 17px/)).toBeTruthy();
  });

  it('moves the readout when a tier is trimmed, and only that tier', () => {
    mount();
    goToType();
    fireEvent.change(screen.getByRole('slider', { name: /Title size/i }), { target: { value: '1.3' } });
    expect(screen.queryByText(/Title · 44px/)).toBeNull();
    expect(screen.getByText(/Headline · 27px/)).toBeTruthy(); // untouched
  });

  // A tier pushed past the one above it stops moving — the hierarchy working, and
  // indistinguishable from a broken slider, since from then on the only thing that
  // changes its size is the OTHER tier's dial. That is what "why is the bullet points
  // increasing in size when I slide their size down" looks like from the outside.
  it('says which tier is holding another at its ceiling', () => {
    mount();
    goToType();
    expect(screen.queryByText(/held at the/i)).toBeNull();
    fireEvent.change(screen.getByRole('slider', { name: /Bullets size/i }), { target: { value: '1.3' } });
    expect(screen.getByText(/held at the subhead/i)).toBeTruthy();
    // Raise the ceiling and the dial is live again.
    fireEvent.change(screen.getByRole('slider', { name: /Subhead size/i }), { target: { value: '1.3' } });
    expect(screen.queryByText(/held at the/i)).toBeNull();
  });

  it('routes the title ink through the theme, so every layout agrees on it', () => {
    const { onApply } = mount();
    toDeck();
    goToType();
    fireEvent.click(screen.getByRole('button', { name: /^Accent$/ }));
    apply();
    expect(onApply.mock.calls.at(-1)![0].titleInk).toBe('accent');
  });

  it('offers a reset back to the locked scale once something is off it', () => {
    mount();
    toDeck();
    goToType();
    // Absent while the deck is already on the locked scale — a reset button with
    // nothing to reset is a control that teaches you it does nothing.
    expect(screen.queryByRole('button', { name: /locked scale/i })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /^XL$/ }));
    expect((applyBtn() as HTMLButtonElement).disabled).toBe(false);

    fireEvent.click(screen.getByRole('button', { name: /locked scale/i }));
    // APPLY GOES BACK TO DISABLED, and that is the load-bearing assertion: it can
    // only happen if the reset CLEARED the sizing rather than storing a row of
    // 1.00× multipliers. "The locked scale" is the absence of a departure from it,
    // and an all-ones object would leave the deck permanently dirty — and the
    // "customised" badge permanently lit — while rendering identically.
    expect((applyBtn() as HTMLButtonElement).disabled).toBe(true);
    expect(screen.queryByRole('button', { name: /locked scale/i })).toBeNull();
  });
});

// ── The two dials this round added ──────────────────────────────────────────
//
// Both are per-slide AND deck-wide, because both are judgements about one slide's
// copy as often as about the whole deck. These assert the UI leg of that: the
// control writes to the right scope, "follow the layout" is reachable again (a
// one-way door would be a trap), and a pin lights the Apply button — which is how
// the user knows the work will survive the modal.

describe('the Type tab — text alignment per tier', () => {
  it('pins ONE tier on THIS slide, leaving the others to the layout', () => {
    const { onApply } = mount();
    toSlideScope();
    goToType();
    fireEvent.click(screen.getByRole('button', { name: /Title aligned Centre/i }));
    apply();
    expect(onApply.mock.calls.at(-1)![1].tierAlign).toEqual({ title: 'center' });
  });

  it('offers all FOUR tiers, points included', () => {
    mount();
    toSlideScope();
    goToType();
    for (const tier of ['Title', 'Headline', 'Subhead', 'Bullets']) {
      expect(screen.getByRole('button', { name: new RegExp(`${tier} aligned Centre`, 'i') }), tier).toBeTruthy();
    }
  });

  it('pins the POINTS tier, which is the one that also moves its markers', () => {
    const { onApply } = mount();
    toSlideScope();
    goToType();
    fireEvent.click(screen.getByRole('button', { name: /Bullets aligned Right/i }));
    apply();
    expect(onApply.mock.calls.at(-1)![1].tierAlign).toEqual({ body: 'right' });
  });

  it('writes to the DECK at deck scope', () => {
    const { onApply } = mount();
    toDeck();
    goToType();
    fireEvent.click(screen.getByRole('button', { name: /Headline aligned Right/i }));
    apply();
    expect(onApply.mock.calls.at(-1)![0].tierAlign).toEqual({ headline: 'right' });
  });

  it('lets a tier go back to following the layout — the door opens both ways', () => {
    mount();
    toSlideScope();
    goToType();
    fireEvent.click(screen.getByRole('button', { name: /Subhead aligned Centre/i }));
    expect((applyBtn() as HTMLButtonElement).disabled).toBe(false);

    fireEvent.click(screen.getAllByRole('button', { name: /^Follow layout$/ })[2]);
    // APPLY GOES BACK TO DISABLED, and that is the load-bearing assertion: it can only
    // happen if clearing the last pinned tier cleared the whole RECORD rather than
    // leaving `{ subhead: undefined }` behind. An empty-but-present object renders
    // identically and would keep the slide badged as customised forever — the same
    // trap the locked-scale reset above exists to avoid.
    expect((applyBtn() as HTMLButtonElement).disabled).toBe(true);
  });
});

describe('the Type tab — space between points', () => {
  it('pins the point spacing on THIS slide', () => {
    const { onApply } = mount();
    toSlideScope();
    goToType();
    fireEvent.change(screen.getByLabelText('Space between points'), { target: { value: '2' } });
    apply();
    expect(onApply.mock.calls.at(-1)![1].typeSizing.pointGap).toBe(2);
  });

  it('pins it deck-wide at deck scope, and the reset clears it', () => {
    const { onApply } = mount();
    toDeck();
    goToType();
    fireEvent.change(screen.getByLabelText('Space between points'), { target: { value: '0.5' } });
    expect((applyBtn() as HTMLButtonElement).disabled).toBe(false);
    apply();
    expect(onApply.mock.calls.at(-1)![0].typeSizing.pointGap).toBe(0.5);

    // …and the reset puts the deck back on the canonical rhythm, which — the same
    // argument as the locked scale — means CLEARING the sizing, not storing a 1.00×.
    fireEvent.change(screen.getByLabelText('Space between points'), { target: { value: '1.75' } });
    fireEvent.click(screen.getByRole('button', { name: /locked scale/i }));
    expect((applyBtn() as HTMLButtonElement).disabled).toBe(true);
  });
});
