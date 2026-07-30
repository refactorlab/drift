import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup } from '@testing-library/react';
import { DesignStudio } from './DesignStudio';
import { DEFAULT_THEME } from '../../core/slideTheme';
import { TITLE_MAX_WORDS, wordCount } from '../../core/slideDesignSystem';
import type { TimedSlide } from '../../core/slideRender';

// The design check IS WIRED — a separate file from DesignStudio.test.tsx, which
// owns scope routing, because this is a different claim: that the ruleset reaches
// the author while they type, and that the fix it offers actually lands in the
// draft the preview is drawing.

afterEach(() => cleanup());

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
  render(
    <DesignStudio
      slide={slide}
      theme={DEFAULT_THEME}
      icons={new Map()}
      logo={null}
      onApply={onApply}
      onClose={vi.fn()}
      {...over}
    />,
  );
  return { onApply };
}

const titleInput = () => screen.getByLabelText('Title') as HTMLInputElement;

describe('DesignStudio — the design check', () => {
  it('opens on the Content tab with the check beside the words', () => {
    mount();
    expect(screen.getByRole('region', { name: 'Design check' })).toBeTruthy();
    expect(screen.getByTestId('design-check-status').getAttribute('data-tone')).toBe('ok');
  });

  it('turns as the author types past the limit, without an Apply', () => {
    mount();
    fireEvent.change(titleInput(), {
      target: { value: 'A Title That Simply Keeps Going Well Past Any Reasonable Length For One Slide' },
    });
    expect(screen.getByTestId('design-check-status').getAttribute('data-tone')).toBe('error');
    expect(screen.getAllByTestId('design-finding')[0].getAttribute('data-rule')).toBe('title-words');
  });

  it('applies its fix to the DRAFT, so the preview shows it before Apply', () => {
    const { onApply } = mount();
    fireEvent.change(titleInput(), {
      target: { value: 'A Title That Simply Keeps Going Well Past Any Reasonable Length For One Slide' },
    });

    fireEvent.click(screen.getByRole('button', { name: /Shorten to/ }));

    // The field itself changed — the preview draws from this same draft.
    expect(wordCount(titleInput().value)).toBeLessThanOrEqual(TITLE_MAX_WORDS);
    expect(screen.getByTestId('design-check-status').getAttribute('data-tone')).toBe('ok');
    // And nothing was committed to the deck by the fix alone.
    expect(onApply).not.toHaveBeenCalled();
  });

  it('carries the fixed title through to Apply', () => {
    const { onApply } = mount();
    fireEvent.change(titleInput(), {
      target: { value: 'A Title That Simply Keeps Going Well Past Any Reasonable Length For One Slide' },
    });
    fireEvent.click(screen.getByRole('button', { name: /Shorten to/ }));
    fireEvent.click(screen.getByRole('button', { name: /Apply/i }));

    const content = onApply.mock.calls[0][2] as { title: string };
    expect(wordCount(content.title)).toBeLessThanOrEqual(TITLE_MAX_WORDS);
  });

  it('draws the 8% frame over the preview on request, and not before', () => {
    mount();
    expect(screen.queryByTestId('safe-margin-guides')).toBeNull();
    fireEvent.click(screen.getByLabelText(/8% frame/));
    expect(screen.getByTestId('safe-margin-guides')).toBeTruthy();
  });
});
