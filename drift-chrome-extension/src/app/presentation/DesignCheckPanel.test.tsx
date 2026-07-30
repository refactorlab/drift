import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup, within } from '@testing-library/react';
import { DesignCheckPanel, SafeMarginGuides } from './DesignCheckPanel';
import { CANVAS, SAFE, TITLE_MAX_WORDS, wordCount } from '../../core/slideDesignSystem';

afterEach(() => cleanup());

const CLEAN = {
  title: 'Rendering On A Strict Grid',
  headline: 'Every block derives from one type scale.',
  bullets: ['Margins are 8% on all four sides', 'Body copy caps at 75 characters'],
};

const LONG_TITLE = 'A Title That Simply Keeps Going Well Past Any Reasonable Length For One Slide';

/** A fake "renderer" that paints one run of text wherever it is told — the same
 *  seam the real preview uses, so the panel is testable without a canvas. */
const paintAt = (text: string, x: number, y: number) => (surface: Record<string, unknown>) => {
  const s = surface as unknown as { font: string; fillText: (t: string, x: number, y: number) => void };
  s.font = '700 24px Inter';
  s.fillText(text, x, y);
};

describe('DesignCheckPanel', () => {
  it('says so out loud when the slide holds the grid', () => {
    render(<DesignCheckPanel slide={CLEAN} />);
    expect(screen.getByTestId('design-check-status').getAttribute('data-tone')).toBe('ok');
    expect(screen.getByTestId('design-check-status').textContent).toMatch(/Holds the grid/);
    expect(screen.queryAllByTestId('design-finding')).toHaveLength(0);
  });

  it('reports a long title in the ruleset’s own units, under its section', () => {
    expect(wordCount(LONG_TITLE)).toBeGreaterThan(TITLE_MAX_WORDS);
    render(<DesignCheckPanel slide={{ ...CLEAN, title: LONG_TITLE }} />);

    const finding = screen.getAllByTestId('design-finding')[0];
    expect(finding.getAttribute('data-rule')).toBe('title-words');
    expect(finding.getAttribute('data-severity')).toBe('error');
    expect(within(finding).getByText(/Typographic hierarchy/)).toBeTruthy();
    expect(within(finding).getByText(/Title runs 14 words — the limit is 10\./)).toBeTruthy();
    expect(screen.getByTestId('design-check-status').getAttribute('data-tone')).toBe('error');
  });

  it('offers the one fix it can make, and hands back a patch', () => {
    const onApplyFix = vi.fn();
    render(<DesignCheckPanel slide={{ ...CLEAN, title: LONG_TITLE }} onApplyFix={onApplyFix} />);

    fireEvent.click(screen.getByRole('button', { name: /Shorten to/ }));
    expect(onApplyFix).toHaveBeenCalledTimes(1);
    const patch = onApplyFix.mock.calls[0][0] as { title: string };
    expect(wordCount(patch.title)).toBeLessThanOrEqual(TITLE_MAX_WORDS);
    expect(patch.title).not.toContain('…');
  });

  it('does not offer a fix it cannot make', () => {
    // A point that is really a paragraph has to be SPLIT, and where is a
    // judgement about meaning — so the panel says so and offers no button.
    const bullets = ['A single point that carries three separate claims, each with its own qualifier, and then finishes by repeating the first claim in different words entirely'];
    render(<DesignCheckPanel slide={{ ...CLEAN, bullets }} onApplyFix={() => {}} />);
    expect(screen.getAllByTestId('design-finding')[0].getAttribute('data-rule')).toBe('body-length');
    expect(screen.queryByRole('button', { name: /Shorten to/ })).toBeNull();
    expect(screen.getByText(/Split it into two points/)).toBeTruthy();
  });

  it('sends the author to the field that broke the rule', () => {
    const onFocusField = vi.fn();
    render(
      <DesignCheckPanel
        slide={{ ...CLEAN, bullets: ['fine', 'x'.repeat(400)] }}
        onFocusField={onFocusField}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: /Point 2 is 400 characters/ }));
    expect(onFocusField).toHaveBeenCalledWith('bullet', 1);
  });

  it('audits what was actually painted when a probe is supplied', () => {
    const { rerender } = render(<DesignCheckPanel slide={CLEAN} probe={paintAt('Inside the frame', SAFE.x + 10, 300)} />);
    expect(screen.queryAllByTestId('design-finding')).toHaveLength(0);

    rerender(<DesignCheckPanel slide={CLEAN} probe={paintAt('A run that overshoots the right edge', 1100, 300)} />);
    const finding = screen.getAllByTestId('design-finding')[0];
    expect(finding.getAttribute('data-rule')).toBe('safe-margin');
    expect(within(finding).getByText(/right safe margin/)).toBeTruthy();
  });

  it('lists the frame breach above the wording problem', () => {
    render(
      <DesignCheckPanel
        slide={{ ...CLEAN, title: LONG_TITLE }}
        probe={paintAt('A run that overshoots the right edge', 1100, 300)}
      />,
    );
    const rules = screen.getAllByTestId('design-finding').map((n) => n.getAttribute('data-rule'));
    expect(rules[0]).toBe('safe-margin');
    expect(rules).toContain('title-words');
  });

  it('offers the frame overlay only when the parent can draw it', () => {
    const onGuidesChange = vi.fn();
    const { rerender } = render(<DesignCheckPanel slide={CLEAN} />);
    expect(screen.queryByLabelText(/8% frame/)).toBeNull();

    rerender(<DesignCheckPanel slide={CLEAN} guides={false} onGuidesChange={onGuidesChange} />);
    fireEvent.click(screen.getByLabelText(/8% frame/));
    expect(onGuidesChange).toHaveBeenCalledWith(true);
  });

  it('keeps the rule book one click away rather than in the way', () => {
    render(<DesignCheckPanel slide={CLEAN} />);
    expect(screen.queryByText(/8% safe margin on all four sides/)).toBeNull();

    const disclosure = screen.getByRole('button', { name: /The rules/ });
    expect(disclosure.getAttribute('aria-expanded')).toBe('false');
    fireEvent.click(disclosure);
    expect(disclosure.getAttribute('aria-expanded')).toBe('true');
    expect(screen.getByText(/8% safe margin on all four sides/)).toBeTruthy();
    expect(screen.getByText(/characters per line/)).toBeTruthy();
  });

  it('re-checks as the words change', () => {
    const { rerender } = render(<DesignCheckPanel slide={{ ...CLEAN, title: LONG_TITLE }} />);
    expect(screen.getByTestId('design-check-status').getAttribute('data-tone')).toBe('error');
    rerender(<DesignCheckPanel slide={CLEAN} />);
    expect(screen.getByTestId('design-check-status').getAttribute('data-tone')).toBe('ok');
  });
});

describe('SafeMarginGuides', () => {
  it('draws the frame in percentages, so it is right at any preview size', () => {
    render(<SafeMarginGuides />);
    const overlay = screen.getByTestId('safe-margin-guides');
    const frame = overlay.firstElementChild as HTMLElement;
    // Percentages so the overlay is correct over a 280px thumbnail and a 1280px
    // export frame alike — but NOT the same percentage on both axes, because the
    // rule is one BAND OF AIR (8% of the width, 102.4px) spent equally on four
    // sides. On a 16:9 stage that band is 8% across and 14.2% down. Asserting "8%
    // everywhere" was asserting the defect: a frame twice as wide at the sides as
    // at the top and bottom.
    expect(frame.style.left).toBe('8%');
    expect(frame.style.right).toBe('8%');
    expect(frame.style.top).toBe(`${(SAFE.y / CANVAS.height) * 100}%`);
    expect(frame.style.bottom).toBe(`${(SAFE.y / CANVAS.height) * 100}%`);
  });

  it('draws the same band of air on all four sides', () => {
    render(<SafeMarginGuides />);
    const frame = screen.getByTestId('safe-margin-guides').firstElementChild as HTMLElement;
    const px = (v: string, axis: number) => (Number.parseFloat(v) / 100) * axis;
    const bands = [
      px(frame.style.left, CANVAS.width),
      px(frame.style.right, CANVAS.width),
      px(frame.style.top, CANVAS.height),
      px(frame.style.bottom, CANVAS.height),
    ];
    for (const b of bands) expect(b).toBeCloseTo(SAFE.x, 5);
  });

  it('stays out of the way of the preview underneath it', () => {
    render(<SafeMarginGuides />);
    const overlay = screen.getByTestId('safe-margin-guides');
    expect(overlay.getAttribute('aria-hidden')).toBe('true');
    expect(overlay.style.pointerEvents).toBe('none');
  });

  it('marks where the readable column ends, and can be told not to', () => {
    const { rerender } = render(<SafeMarginGuides />);
    const column = screen.getByTestId('safe-margin-column');
    const left = Number.parseFloat(column.style.left);
    expect(left).toBeGreaterThan(8);
    expect(left).toBeLessThan(92); // inside the frame, not on it

    rerender(<SafeMarginGuides showColumn={false} />);
    expect(screen.queryByTestId('safe-margin-column')).toBeNull();
  });
});
