import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup } from '@testing-library/react';
import { DesignStudio } from './DesignStudio';
import { DEFAULT_THEME } from '../../core/slideTheme';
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
/** The modal opens on Style now; layout choices live one tab over. Naming this
 *  keeps the tests reading as intent ("go to layouts") rather than as a stray
 *  click, and means a future tab reshuffle is a one-line fix here. */
function goToLayouts() {
  fireEvent.click(screen.getByRole('tab', { name: /Layout/i }));
}

const applyBtn = () => screen.getByRole('button', { name: /^Apply( changes)?$/ });
const apply = () => fireEvent.click(applyBtn());
const dismiss = () => fireEvent.click(screen.getByRole('button', { name: /^(Cancel|Discard|Close)$/ }));

describe('DesignStudio', () => {
  afterEach(() => cleanup());

  it('opens on deck scope with Apply disabled until something changes', () => {
    mount();
    expect(screen.getByRole('tab', { name: /Whole deck/i }).getAttribute('aria-selected')).toBe('true');
    expect((applyBtn() as HTMLButtonElement).disabled).toBe(true);
  });

  it('names the slide being edited in the scope switch', () => {
    mount();
    expect(screen.getByRole('tab', { name: /Slide 3 only/i })).toBeTruthy();
  });

  it('writes a template choice to the DECK theme at deck scope', () => {
    const { onApply } = mount();
    goToLayouts();
    fireEvent.click(screen.getByRole('button', { name: /Comparison/i }));
    apply();

    const [theme, overrides] = onApply.mock.calls[0];
    expect(theme.layoutMode).toBe('comparison');
    expect(overrides.layout).toBeUndefined(); // the slide stays unpinned
  });

  it('writes a template choice to the SLIDE overrides at slide scope', () => {
    const { onApply } = mount();
    fireEvent.click(screen.getByRole('tab', { name: /Slide 3 only/i }));
    goToLayouts();
    fireEvent.click(screen.getByRole('button', { name: /Process flow/i }));
    apply();

    const [theme, overrides] = onApply.mock.calls[0];
    expect(overrides.layout).toBe('process-flow');
    expect(theme.layoutMode).toBe(DEFAULT_THEME.layoutMode); // deck untouched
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
    fireEvent.click(screen.getByRole('tab', { name: /Colours/i }));
    fireEvent.click(screen.getByRole('button', { name: /Minimal Light/i }));
    apply();

    const [theme] = onApply.mock.calls[0];
    expect(theme.presetId).toBe('minimal-light');
    expect(theme.background).toBe('#f8fafc');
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
    // Exact match: "Follow deck again" (un-pin the whole slide) also exists.
    fireEvent.click(screen.getByRole('button', { name: /^Follow deck$/ }));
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

  it('tells the user branding is deck-wide when on slide scope', () => {
    mount();
    fireEvent.click(screen.getByRole('tab', { name: /Slide 3 only/i }));
    fireEvent.click(screen.getByRole('tab', { name: /Branding/i }));
    expect(screen.getByText(/Branding is deck-wide/i)).toBeTruthy();
  });

  it('explains what the active scope will affect', () => {
    mount();
    expect(screen.getByText(/Applies everywhere/i)).toBeTruthy();
    fireEvent.click(screen.getByRole('tab', { name: /Slide 3 only/i }));
    expect(screen.getByText(/currently follows the deck/i)).toBeTruthy();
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
    // identity check treated every click as a change.
    mount();
    goToLayouts();
    fireEvent.click(screen.getByRole('button', { name: /Auto · per section/i }));
    expect((applyBtn() as HTMLButtonElement).disabled).toBe(true);
  });

  it('goes back to clean when a change is reverted', () => {
    mount();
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

// ── Background image (Branding tab) ──────────────────────────────────────────
// The upload's dimension validation is unit-tested in slideBackground.test.ts;
// here we cover the UI wiring around it, none of which needs a real image decode.
describe('DesignStudio — background image', () => {
  afterEach(() => cleanup());

  const goToBranding = () => fireEvent.click(screen.getByRole('tab', { name: /Branding/i }));

  it('offers a background drop zone on the Branding tab', () => {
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
    goToColours();
    fireEvent.click(screen.getByRole('button', { name: /Drift/ }));
    fireEvent.click(screen.getByRole('button', { name: /^Apply( changes)?$/ }));
    expect(onApply.mock.calls[0][0].colorEffectId).toBe('drift');
  });

  it('shows the effect only at deck scope — a per-slide wash reads as a glitch', () => {
    mount();
    fireEvent.click(screen.getByRole('tab', { name: /Slide 1 only|This slide|Slide \d+ only/i }));
    goToColours();
    expect(screen.queryByRole('button', { name: /Drift/ })).toBeNull();
  });
});
