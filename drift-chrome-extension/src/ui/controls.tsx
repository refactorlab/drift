// Shared form controls for the Playground's tools.
//
// These patterns were hand-rolled at every call site — the segmented picker six
// times, the progress bar three, the labelled checkbox three — which is how they
// drifted apart: some carried `role="tab"`/`aria-selected` and some didn't, so
// the same visual control was a different thing to a screen reader depending on
// which panel you were in. Owning them here makes the accessible behaviour a
// property of the control rather than of whoever last copied it.
//
// ── Two controls, not one ───────────────────────────────────────────────────
// They look identical — a row of joined buttons — but they are different things
// and the difference is not cosmetic:
//
//   <Segmented>  PICKS A VALUE. "Slide density", "Voice", "Batching". Nothing
//                appears or disappears; a setting changes. That is a radio
//                group, and it announces as one.
//   <Tabs>       SWITCHES A PANEL. "Export / Slide". Content is swapped in and
//                out. That is a tablist, and it wires aria-controls to the
//                panel it reveals.
//
// Shipping both as `role="tab"` (the first cut of this file) told screen-reader
// users that changing the voice would reveal a panel, and left six tab stops
// where one choice was being made. Both patterns also REQUIRE arrow-key
// navigation with a roving tabindex — a `role="tab"` you can only reach by
// tabbing through every option is a spec violation, not a shortcut.
//
// Deliberately unopinionated about layout: each renders the existing `pg-*`
// classes so the visual language is unchanged and the CSS stays in one place.

import { useRef, type ReactNode } from 'react';

export interface SegmentedOption<T extends string> {
  id: T;
  /** What the user reads on the segment. */
  label: ReactNode;
  /** Optional `title` — use for the detail that doesn't fit the label. */
  hint?: string;
}

/**
 * Move focus within a roving-tabindex group. Home/End jump to the ends; the
 * arrows wrap, which is what both the radio-group and tablist patterns specify.
 *
 * Returns the index to select, or null when the key isn't ours to handle.
 */
function nextIndex(key: string, current: number, count: number): number | null {
  switch (key) {
    case 'ArrowRight':
    case 'ArrowDown':
      return (current + 1) % count;
    case 'ArrowLeft':
    case 'ArrowUp':
      return (current - 1 + count) % count;
    case 'Home':
      return 0;
    case 'End':
      return count - 1;
    default:
      return null;
  }
}

export interface SegmentedProps<T extends string> {
  options: readonly SegmentedOption<T>[];
  value: T;
  onChange: (id: T) => void;
  disabled?: boolean;
  /** Names the group for assistive tech (the visible heading is separate). */
  label?: string;
}

/**
 * A one-of-N VALUE picker — a radio group wearing a segmented control's clothes.
 *
 * The whole group is ONE tab stop (roving tabindex); arrows move between and
 * select options, matching every native radio group and the ARIA authoring
 * practice. Tabbing past a three-way choice should cost one Tab, not three.
 */
export function Segmented<T extends string>({ options, value, onChange, disabled, label }: SegmentedProps<T>) {
  const ref = useRef<HTMLDivElement>(null);
  const index = Math.max(0, options.findIndex((o) => o.id === value));

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (disabled) return;
    const to = nextIndex(e.key, index, options.length);
    if (to == null) return;
    e.preventDefault(); // arrows would otherwise scroll the panel
    onChange(options[to].id);
    // Selection follows focus here, so move the tab stop with it.
    ref.current?.querySelectorAll<HTMLButtonElement>('button')[to]?.focus();
  };

  return (
    <div className="pg-seg" role="radiogroup" aria-label={label} ref={ref} onKeyDown={onKeyDown}>
      {options.map((o, i) => (
        <button
          key={o.id}
          type="button"
          className={`pg-seg-btn ${value === o.id ? 'active' : ''}`}
          role="radio"
          aria-checked={value === o.id}
          // Only the selected option is tabbable; the rest are arrow-reachable.
          tabIndex={i === index ? 0 : -1}
          title={o.hint}
          disabled={disabled}
          onClick={() => onChange(o.id)}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

export interface TabsProps<T extends string> {
  options: readonly SegmentedOption<T>[];
  value: T;
  onChange: (id: T) => void;
  disabled?: boolean;
  label?: string;
  /** Shared prefix for the generated tab/panel ids — must be unique per tablist
   *  on the page, so `aria-controls` points somewhere real. Pair with
   *  {@link tabPanelId} on the panel you render. */
  idPrefix: string;
  /** Classes on the strip. Defaults to the segmented-control skin. */
  className?: string;
  /** Classes on each tab. Defaults to the segmented-control skin; the top-level
   *  tool switcher passes `pg-tab` to wear the underlined-strip skin instead.
   *  Two looks, ONE keyboard implementation — the roving tabindex and arrow
   *  handling are the part that must not be re-typed per strip. */
  itemClassName?: string;
}

/** The `id` a {@link Tabs} panel must carry so `aria-controls` resolves. */
export function tabPanelId(idPrefix: string, id: string): string {
  return `${idPrefix}-panel-${id}`;
}

/**
 * A panel switcher. Same look as {@link Segmented}, different contract: this one
 * reveals and hides content, so it announces as a tablist and points at the
 * panel it controls.
 */
export function Tabs<T extends string>({
  options,
  value,
  onChange,
  disabled,
  label,
  idPrefix,
  className = 'pg-seg',
  itemClassName = 'pg-seg-btn',
}: TabsProps<T>) {
  const ref = useRef<HTMLDivElement>(null);
  const index = Math.max(0, options.findIndex((o) => o.id === value));

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (disabled) return;
    const to = nextIndex(e.key, index, options.length);
    if (to == null) return;
    e.preventDefault();
    onChange(options[to].id);
    ref.current?.querySelectorAll<HTMLButtonElement>('button')[to]?.focus();
  };

  return (
    <div className={className} role="tablist" aria-label={label} ref={ref} onKeyDown={onKeyDown}>
      {options.map((o, i) => (
        <button
          key={o.id}
          type="button"
          id={`${idPrefix}-tab-${o.id}`}
          className={`${itemClassName} ${value === o.id ? 'active' : ''}`}
          role="tab"
          aria-selected={value === o.id}
          aria-controls={tabPanelId(idPrefix, o.id)}
          tabIndex={i === index ? 0 : -1}
          title={o.hint}
          disabled={disabled}
          onClick={() => onChange(o.id)}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

export interface ProgressBarProps {
  /** 0–1, or null for work whose size isn't known yet (renders indeterminate). */
  fraction: number | null;
  /** The line under the bar — what is happening right now. */
  message?: ReactNode;
  /** Second line, for detail that would crowd `message`. */
  detail?: ReactNode;
  /** Rendered at the end of the message row — the Cancel button, normally. */
  action?: ReactNode;
}

/**
 * Progress for a long job: bar, a live message, and a slot for the control that
 * stops it.
 *
 * The message row is `aria-live="polite"` so a screen-reader user hears the
 * phase change ("Synthesising 3 of 12…") without polling the panel — for a job
 * that can run for minutes, silence reads as a hang.
 */
export function ProgressBar({ fraction, message, detail, action }: ProgressBarProps) {
  const pct = fraction == null ? null : Math.round(Math.max(0, Math.min(1, fraction)) * 100);
  return (
    <div className="pg-progress">
      <div
        className="pg-bar"
        role="progressbar"
        aria-valuemin={0}
        aria-valuemax={100}
        // An indeterminate bar must not claim a value — omit it entirely rather
        // than sending 0, which would announce "0%" and read as stuck.
        aria-valuenow={pct ?? undefined}
      >
        <div className={`pg-bar-fill ${pct == null ? 'indet' : ''}`} style={pct == null ? undefined : { width: `${pct}%` }} />
      </div>
      <div className="pg-progress-row">
        <span className="pg-progress-msg" aria-live="polite">
          {message}
        </span>
        {pct != null && <span className="pg-progress-pct">{pct}%</span>}
        {action}
      </div>
      {detail ? <div className="pg-progress-sub">{detail}</div> : null}
    </div>
  );
}

export interface ToggleProps {
  checked: boolean;
  onChange: (checked: boolean) => void;
  disabled?: boolean;
  children: ReactNode;
}

/** A checkbox with its label as one click target. */
export function Toggle({ checked, onChange, disabled, children }: ToggleProps) {
  return (
    <label className="pv-check">
      <input type="checkbox" checked={checked} disabled={disabled} onChange={(e) => onChange(e.target.checked)} />
      <span>{children}</span>
    </label>
  );
}
