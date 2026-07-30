import { useLayoutEffect, useRef, type TextareaHTMLAttributes } from 'react';

/**
 * A text field that is exactly as tall as its own text.
 *
 * The headline is a paragraph, and a paragraph in a single-line `<input>` is a
 * character limit by other means: the writer can only ever see a dozen words of
 * what they wrote, so they write to the width of the box rather than to the
 * slide. Growing the field removes that pressure at the source — the editor
 * shows the whole sentence, and the renderer (which reflows the headline) is
 * then the only thing with an opinion about length.
 *
 * The height is MEASURED, not guessed from a character count: reset to `auto` so
 * `scrollHeight` reports the content height rather than the current box, then
 * adopt it. `maxRows` is a scroll threshold, not a limit on the text — past it
 * the field scrolls instead of growing without end, and nothing is lost.
 */
type Props = Omit<TextareaHTMLAttributes<HTMLTextAreaElement>, 'rows'> & {
  /** Grow up to this many lines, then scroll. */
  maxRows?: number;
};

export function AutoTextarea({ maxRows = 8, value, className, ...rest }: Props) {
  const ref = useRef<HTMLTextAreaElement | null>(null);

  // A layout effect, so the resize lands in the same frame as the keystroke and
  // the field never visibly jumps a line behind what was typed.
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.style.height = 'auto';
    // jsdom reports 0 for scrollHeight — leaving the height as `auto` there is
    // the honest outcome (the CSS min-height holds) rather than a fake number.
    if (!el.scrollHeight) return;
    const cs = getComputedStyle(el);
    const line = parseFloat(cs.lineHeight) || parseFloat(cs.fontSize) * 1.4 || 18;
    const padding = parseFloat(cs.paddingTop) + parseFloat(cs.paddingBottom);
    const ceiling = line * maxRows + padding;
    el.style.height = `${Math.min(el.scrollHeight, ceiling)}px`;
    el.style.overflowY = el.scrollHeight > ceiling ? 'auto' : 'hidden';
  }, [value, maxRows]);

  return (
    <textarea
      ref={ref}
      rows={1}
      value={value}
      className={['pv-input', 'pv-input-grow', className].filter(Boolean).join(' ')}
      {...rest}
    />
  );
}
