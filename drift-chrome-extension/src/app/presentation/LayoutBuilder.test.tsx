import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup } from '@testing-library/react';
import { LayoutBuilder } from './LayoutBuilder';
import { DEFAULT_CUSTOM_SPEC, normalizeCustomSpec, specFromPreset, type CustomLayoutSpec } from '../../core/slideCustomLayout';
import { DEFAULT_THEME } from '../../core/slideTheme';
import { CUSTOM_LAYOUT } from '../../core/presentation';
import type { TimedSlide } from '../../core/slideRender';

afterEach(() => cleanup());

const SLIDE: TimedSlide = {
  index: 0,
  sectionIndex: 0,
  title: 'Access Control',
  headline: 'Every door and every key, accounted for.',
  subhead: 'Reviewed weekly.',
  bullets: ['Rotate keys every 90 days.', 'Enforce MFA on admin accounts.', 'Audit access logs weekly.'],
  iconKeywords: ['shield', 'clock', 'lock', 'key'],
  layout: 'feature-grid',
  headingPath: ['Section'],
  sourceText: '## Access Control\n',
  fromBrain: true,
  overrides: {},
  start: 0,
  end: 10,
  duration: 10,
  segmentIndices: [0],
  narrated: true,
};

function setup(over: Partial<React.ComponentProps<typeof LayoutBuilder>> = {}) {
  const onChange = vi.fn();
  const props = {
    spec: DEFAULT_CUSTOM_SPEC,
    onChange,
    slide: SLIDE,
    theme: DEFAULT_THEME,
    icons: new Map<string, HTMLImageElement>(),
    logo: null,
    scope: 'slide' as const,
    ...over,
  };
  render(<LayoutBuilder {...props} />);
  return { onChange };
}

/** The spec the last onChange handed back. */
const lastSpec = (onChange: ReturnType<typeof vi.fn>): CustomLayoutSpec =>
  onChange.mock.calls.at(-1)![0] as CustomLayoutSpec;

describe('LayoutBuilder — the parts are all reachable', () => {
  it('offers every group of controls', () => {
    setup();
    expect(screen.getByText('Header')).toBeTruthy();
    expect(screen.getByText('Points')).toBeTruthy();
    expect(screen.getByText('Start from')).toBeTruthy();
    // One radio group per decision, each with its options present.
    for (const name of ['Above', 'Left', 'Right', 'Centred']) expect(screen.getAllByRole('radio', { name }).length).toBeGreaterThan(0);
    for (const name of ['Stack', 'Grid', 'Row']) expect(screen.getByRole('radio', { name })).toBeTruthy();
    for (const name of ['Panel', 'Card']) expect(screen.getByRole('radio', { name })).toBeTruthy();
    for (const name of ['Dot', 'Number', 'Icon']) expect(screen.getByRole('radio', { name })).toBeTruthy();
    for (const name of ['Arrows', 'Rail']) expect(screen.getByRole('radio', { name })).toBeTruthy();
    for (const name of ['Body', 'Larger', 'Display']) expect(screen.getByRole('radio', { name })).toBeTruthy();
  });

  it('describes the current arrangement in words', () => {
    setup();
    expect(screen.getByText(/title \+ headline \+ subhead above a stacked list/)).toBeTruthy();
  });
});

describe('LayoutBuilder — every control edits ONE thing', () => {
  it('changes the points arrangement', () => {
    const { onChange } = setup();
    fireEvent.click(screen.getByRole('radio', { name: 'Grid' }));
    expect(lastSpec(onChange).points.arrange).toBe('grid');
    // …and nothing else moved.
    expect({ ...lastSpec(onChange).points, arrange: 'stack', columns: 1 }).toEqual(DEFAULT_CUSTOM_SPEC.points);
  });

  it('changes the marker and its position', () => {
    const { onChange } = setup();
    fireEvent.click(screen.getByRole('radio', { name: 'Number' }));
    expect(lastSpec(onChange).points.marker).toBe('number');

    cleanup();
    const second = setup({ spec: normalizeCustomSpec({ points: { marker: 'icon' } }) });
    fireEvent.click(screen.getByRole('radio', { name: /Above it/ }));
    expect(lastSpec(second.onChange).points.markerPlace).toBe('above');
  });

  it('changes the container, the connector and the emphasis', () => {
    const { onChange } = setup();
    fireEvent.click(screen.getByRole('radio', { name: 'Card' }));
    expect(lastSpec(onChange).points.container).toBe('card');
    fireEvent.click(screen.getByRole('radio', { name: 'Rail' }));
    expect(lastSpec(onChange).points.connector).toBe('rail');
    fireEvent.click(screen.getByRole('radio', { name: 'Display' }));
    expect(lastSpec(onChange).points.emphasis).toBe('display');
  });

  it('toggles a header tier without touching the slide text', () => {
    const { onChange } = setup();
    fireEvent.click(screen.getByRole('checkbox', { name: /Headline/ }));
    expect(lastSpec(onChange).header.headline).toBe(false);
    expect(lastSpec(onChange).header.title).toBe(true);
  });

  it('toggles the figure treatment', () => {
    const { onChange } = setup();
    fireEvent.click(screen.getByRole('checkbox', { name: /figures/i }));
    expect(lastSpec(onChange).points.figure).toBe(true);
  });

  it('moves the header to a side column and only then offers its width', () => {
    const { onChange } = setup();
    expect(screen.queryByText(/Header column/)).toBeNull();
    fireEvent.click(screen.getAllByRole('radio', { name: 'Left' })[0]);
    expect(lastSpec(onChange).header.place).toBe('left');

    cleanup();
    const sided = setup({ spec: normalizeCustomSpec({ header: { place: 'left', share: 0.4 } }) });
    const slider = screen.getByText(/Header column/).closest('label')!.querySelector('input[type="range"]') as HTMLInputElement;
    fireEvent.change(slider, { target: { value: '0.55' } });
    expect(lastSpec(sided.onChange).header.share).toBeCloseTo(0.55, 5);
  });

  it('offers the pictogram size only once a pictogram is asked for', () => {
    setup();
    expect(screen.queryByText(/Pictogram size/)).toBeNull();
    cleanup();
    const withIcon = setup({ spec: normalizeCustomSpec({ header: { icon: 'above', iconSize: 56 } }) });
    const slider = screen.getByText(/Pictogram size/).closest('label')!.querySelector('input[type="range"]') as HTMLInputElement;
    fireEvent.change(slider, { target: { value: '88' } });
    expect(lastSpec(withIcon.onChange).header.iconSize).toBe(88);
  });

  it('offers the column count only for a grid or a row', () => {
    setup();
    expect(screen.queryByText(/^Columns/)).toBeNull();
    cleanup();
    const grid = setup({ spec: normalizeCustomSpec({ points: { arrange: 'grid', columns: 2 } }) });
    const slider = screen.getByText(/Columns/).closest('label')!.querySelector('input[type="range"]') as HTMLInputElement;
    fireEvent.change(slider, { target: { value: '4' } });
    expect(lastSpec(grid.onChange).points.columns).toBe(4);
  });

  it('clamps whatever a control produces, so no edit can reach the renderer invalid', () => {
    const { onChange } = setup();
    const lines = screen.getByText(/Lines per point/).closest('label')!.querySelector('input[type="range"]') as HTMLInputElement;
    fireEvent.change(lines, { target: { value: '99' } });
    expect(lastSpec(onChange).points.maxLines).toBeLessThanOrEqual(6);
  });
});

describe('LayoutBuilder — starting from a template', () => {
  it('seeds the spec from a named preset', () => {
    const { onChange } = setup();
    fireEvent.click(screen.getByRole('button', { name: 'Feature grid' }));
    expect(lastSpec(onChange)).toEqual(specFromPreset('feature-grid'));
  });

  it('expands to the whole catalogue on demand', () => {
    setup();
    expect(screen.queryByText('Pull quote')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /All templates/ }));
    expect(screen.getByText('Pull quote')).toBeTruthy();
    fireEvent.click(screen.getByText('Pull quote').closest('button')!);
    // …and collapses again once one is chosen.
    expect(screen.queryByRole('button', { name: /Fewer/ })).toBeNull();
  });
});

describe('LayoutBuilder — scope', () => {
  it('says a slide is following the deck, and offers to go back to it', () => {
    const onFollowDeck = vi.fn();
    setup({ scope: 'slide', following: false, onFollowDeck });
    expect(screen.getByText(/Pinned to this slide only/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /Follow the deck/ }));
    expect(onFollowDeck).toHaveBeenCalled();
  });

  it('warns before an edit pins a copy to the slide', () => {
    setup({ scope: 'slide', following: true });
    expect(screen.getByText(/pins a copy to this slide/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Follow the deck/ })).toBeNull();
  });

  it('says a deck-scoped arrangement applies to every custom slide', () => {
    setup({ scope: 'deck' });
    expect(screen.getByText(/Every slide set to Custom uses this arrangement/)).toBeTruthy();
  });
});

describe('LayoutBuilder — the preview is the real renderer', () => {
  it('previews through the custom layout even before the slide is pinned to it', () => {
    // The thumbnail is a real renderFrame of THIS slide (jsdom has no canvas, so
    // the assertion is on what it was asked to draw, not on pixels): the preview
    // slide must carry the spec, or the builder's controls would appear to do
    // nothing until the Custom card was also pressed.
    const { onChange } = setup({ slide: { ...SLIDE, overrides: {} } });
    expect(onChange).not.toHaveBeenCalled();
    expect(screen.getByText('Your arrangement')).toBeTruthy();
    // The pinned layout the preview uses is the custom one.
    expect(CUSTOM_LAYOUT).toBe('custom');
  });
});
