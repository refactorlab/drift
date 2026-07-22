import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup, within } from '@testing-library/react';
import { Segmented, Tabs, ProgressBar, tabPanelId } from './controls';

// These two controls look identical and behave identically to a mouse, which is
// exactly why the keyboard and ARIA contracts need pinning down: the first cut
// shipped BOTH as `role="tab"` with no arrow keys, so a three-way setting cost
// three tab stops and announced as though it revealed a panel.

afterEach(() => cleanup());

const MODES = [
  { id: 'char', label: 'Fast · chars' },
  { id: 'token', label: 'Precise · tokens' },
  { id: 'sentence', label: 'Smart · sentences' },
] as const;

describe('Segmented — a radio group, not a tablist', () => {
  it('announces as a radio group with one checked option', () => {
    render(<Segmented options={MODES} value="sentence" onChange={() => {}} label="Batching" />);

    const group = screen.getByRole('radiogroup', { name: 'Batching' });
    expect(within(group).getAllByRole('radio')).toHaveLength(3);
    expect(screen.getByRole('radio', { name: /Smart/ }).getAttribute('aria-checked')).toBe('true');
    // It must NOT claim to control a panel — nothing appears or disappears.
    expect(screen.queryByRole('tab')).toBeNull();
  });

  it('is ONE tab stop: only the selected option is tabbable', () => {
    render(<Segmented options={MODES} value="token" onChange={() => {}} />);

    expect(screen.getByRole('radio', { name: /Precise/ }).getAttribute('tabindex')).toBe('0');
    expect(screen.getByRole('radio', { name: /Fast/ }).getAttribute('tabindex')).toBe('-1');
    expect(screen.getByRole('radio', { name: /Smart/ }).getAttribute('tabindex')).toBe('-1');
  });

  it('selects with the arrow keys, and wraps at both ends', () => {
    const onChange = vi.fn();
    const { rerender } = render(<Segmented options={MODES} value="char" onChange={onChange} />);
    const group = screen.getByRole('radiogroup');

    fireEvent.keyDown(group, { key: 'ArrowRight' });
    expect(onChange).toHaveBeenLastCalledWith('token');

    // Wrapping backwards off the first option lands on the last.
    rerender(<Segmented options={MODES} value="char" onChange={onChange} />);
    fireEvent.keyDown(screen.getByRole('radiogroup'), { key: 'ArrowLeft' });
    expect(onChange).toHaveBeenLastCalledWith('sentence');
  });

  it('jumps to the ends with Home and End', () => {
    const onChange = vi.fn();
    render(<Segmented options={MODES} value="token" onChange={onChange} />);
    const group = screen.getByRole('radiogroup');

    fireEvent.keyDown(group, { key: 'Home' });
    expect(onChange).toHaveBeenLastCalledWith('char');
    fireEvent.keyDown(group, { key: 'End' });
    expect(onChange).toHaveBeenLastCalledWith('sentence');
  });

  it('ignores arrow keys while disabled', () => {
    const onChange = vi.fn();
    render(<Segmented options={MODES} value="char" onChange={onChange} disabled />);
    fireEvent.keyDown(screen.getByRole('radiogroup'), { key: 'ArrowRight' });
    expect(onChange).not.toHaveBeenCalled();
  });

  it('leaves keys it does not own alone, so the panel can still scroll', () => {
    const onChange = vi.fn();
    render(<Segmented options={MODES} value="char" onChange={onChange} />);
    const evt = fireEvent.keyDown(screen.getByRole('radiogroup'), { key: 'PageDown' });
    expect(onChange).not.toHaveBeenCalled();
    expect(evt).toBe(true); // not defaultPrevented
  });
});

describe('Tabs — a real tablist', () => {
  const PANELS = [
    { id: 'export', label: 'Export' },
    { id: 'slide', label: 'Slide' },
  ] as const;

  it('points each tab at the panel it reveals', () => {
    render(<Tabs idPrefix="t" options={PANELS} value="export" onChange={() => {}} label="Panel" />);

    const tab = screen.getByRole('tab', { name: 'Export' });
    expect(tab.getAttribute('aria-selected')).toBe('true');
    // aria-controls has to resolve to the id the panel actually renders with,
    // which is what tabPanelId guarantees for both sides.
    expect(tab.getAttribute('aria-controls')).toBe(tabPanelId('t', 'export'));
    expect(tab.id).toBe('t-tab-export');
  });

  it('moves between panels with the arrow keys', () => {
    const onChange = vi.fn();
    render(<Tabs idPrefix="t" options={PANELS} value="export" onChange={onChange} />);

    fireEvent.keyDown(screen.getByRole('tablist'), { key: 'ArrowRight' });
    expect(onChange).toHaveBeenLastCalledWith('slide');
  });

  it('wears a different skin without forking the keyboard behaviour', () => {
    const onChange = vi.fn();
    render(
      <Tabs idPrefix="t" options={PANELS} value="export" onChange={onChange} className="pg-tabs" itemClassName="pg-tab" />,
    );

    expect(screen.getByRole('tablist').className).toContain('pg-tabs');
    expect(screen.getByRole('tab', { name: 'Export' }).className).toContain('pg-tab');
    fireEvent.keyDown(screen.getByRole('tablist'), { key: 'End' });
    expect(onChange).toHaveBeenLastCalledWith('slide');
  });

  it('renders scroll-button chrome only when scrollable, outside the tab order', () => {
    const { container, rerender } = render(
      <Tabs idPrefix="t" options={PANELS} value="export" onChange={() => {}} />,
    );
    // Default: no wrapper, no arrows.
    expect(container.querySelector('.pg-tabs-scroll')).toBeNull();
    expect(container.querySelectorAll('.pg-tabs-arrow').length).toBe(0);

    rerender(<Tabs idPrefix="t" options={PANELS} value="export" onChange={() => {}} scrollable />);
    const arrows = container.querySelectorAll<HTMLButtonElement>('.pg-tabs-arrow');
    expect(container.querySelector('.pg-tabs-scroll')).toBeTruthy();
    expect(arrows.length).toBe(2);
    // Not focusable by Tab — they scroll, they don't select (arrow keys do that).
    arrows.forEach((a) => expect(a.tabIndex).toBe(-1));
    // Nothing to scroll in jsdom (zero-width), so both start hidden.
    arrows.forEach((a) => expect(a.hidden).toBe(true));
  });
});

describe('ProgressBar', () => {
  it('reports a real percentage to assistive tech', () => {
    render(<ProgressBar fraction={0.42} message="Synthesising 3 of 12…" />);
    const bar = screen.getByRole('progressbar');
    expect(bar.getAttribute('aria-valuenow')).toBe('42');
    expect(screen.getByText('42%')).toBeTruthy();
  });

  it('claims NO value when the size is unknown — 0 would read as stuck', () => {
    render(<ProgressBar fraction={null} message="Starting…" />);
    expect(screen.getByRole('progressbar').hasAttribute('aria-valuenow')).toBe(false);
  });

  it('clamps a fraction that overshoots rather than rendering past 100%', () => {
    render(<ProgressBar fraction={1.4} message="Finishing…" />);
    expect(screen.getByRole('progressbar').getAttribute('aria-valuenow')).toBe('100');
  });

  it('announces phase changes politely, so a long job never sounds hung', () => {
    render(<ProgressBar fraction={0.1} message="Encoding…" />);
    expect(screen.getByText('Encoding…').getAttribute('aria-live')).toBe('polite');
  });
});
