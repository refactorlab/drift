// THE DESIGN CHECK — the ruleset, live, beside the words being written.
//
// WHY IN THE EDITOR AND NOT ONLY IN THE RENDERER: the layout half of the ruleset
// (margins, gutters, the type scale) is geometry, and geometry can be DERIVED —
// a renderer that composes through slideDesignSystem cannot get it wrong. The
// other half is not geometry at all. A fourteen-word title, a point that is
// really a paragraph, a line that ends on one stranded word: no renderer can fix
// those, because the fix is to write it differently. The only useful moment to
// say so is while it is being typed.
//
// So this panel is deliberately not a linter's error list. It is the design
// system talking back:
//   • it says what is wrong in the ruleset's own units ("14 words — the limit is
//     10"), never "invalid input";
//   • it offers the fix it can actually make (the title), and refuses to invent
//     the ones it cannot (splitting a point is a judgement about meaning);
//   • it draws the frame it is talking about, because a margin rule you can SEE
//     stops being a rule you argue with.
//
// It owns no state beyond its own disclosure. Findings are recomputed from the
// draft content on every render — the audit is pure arithmetic over a handful of
// strings, so there is nothing here worth memoising against the risk of showing
// a stale verdict on the words currently under the cursor.

import { useMemo, useState, type ReactNode } from 'react';
import {
  RULE_SECTION,
  auditSlideFull,
  ruleBook,
  suggestFixes,
  summarize,
  type AuditableSlide,
  type DesignFinding,
  type DesignPatch,
} from '../../core/slideDesignAudit';
import { CANVAS, SAFE, composeFrame, contentCaps } from '../../core/slideDesignSystem';
import { CheckCircleIcon, ChevronRightIcon, WarningIcon, XCircleIcon } from '../../ui/icons';
import { Toggle } from '../../ui/controls';

/** The field an author can be sent to, so the panel can drive the editor's focus. */
export type DesignField = DesignFinding['field'];

export interface DesignCheckPanelProps {
  /** The DRAFT content — what is in the editor's fields right now, not what was
   *  last committed. Checking the committed copy would mark a violation the
   *  author is halfway through fixing. */
  slide: AuditableSlide;
  /** Position in the deck, for messages that name the slide. */
  slideIndex?: number;
  /**
   * Paint one frame of this slide into the audit's recording surface — normally
   * `(s) => renderFrame(s as CanvasRenderingContext2D, [slide], t, assets)`.
   *
   * Passed IN rather than imported so this panel never depends on the renderer:
   * it is the same seam auditRender uses, and it keeps the component renderable
   * in a test with a two-line fake. Omit it to check the text only — which is
   * the right thing to do while a field is mid-edit and the preview has not
   * settled.
   */
  probe?: (surface: Record<string, unknown>) => void;
  /** Apply a fix the panel can make on its own. Omit to show findings read-only. */
  onApplyFix?: (patch: DesignPatch) => void;
  /** Put the caret in the offending field. Omit to render findings unclickable. */
  onFocusField?: (field: DesignField, bulletIndex?: number) => void;
  /** Safe-frame overlay state. Owned by the parent because the overlay is drawn
   *  over the PREVIEW, which the parent lays out. */
  guides?: boolean;
  onGuidesChange?: (on: boolean) => void;
}

const SEVERITY_ICON = {
  error: <XCircleIcon size={14} />,
  warning: <WarningIcon size={14} />,
} as const;

/** Errors first — a breach of the frame outranks a stylistic straggler, and a
 *  panel that lists them in audit order buries the one that matters. */
function bySeverity(a: DesignFinding, b: DesignFinding): number {
  if (a.severity === b.severity) return 0;
  return a.severity === 'error' ? -1 : 1;
}

export function DesignCheckPanel({
  slide,
  slideIndex = -1,
  probe,
  onApplyFix,
  onFocusField,
  guides = false,
  onGuidesChange,
}: DesignCheckPanelProps) {
  const [showRules, setShowRules] = useState(false);

  const findings = useMemo(
    () => auditSlideFull(slide, probe ?? null, slideIndex).sort(bySeverity),
    [slide, probe, slideIndex],
  );
  const summary = summarize(findings);
  const patch = useMemo(() => suggestFixes(slide), [slide]);
  const caps = useMemo(() => contentCaps(), []);
  const firstTitleFinding = findings.findIndex((f) => f.field === 'title');

  // One chip, three states. "Clear" is worth saying out loud: a check that only
  // ever speaks up when something is wrong reads as broken when it is silent.
  const status: { tone: 'ok' | 'warn' | 'error'; label: string; icon: ReactNode } = summary.errors
    ? { tone: 'error', label: `${summary.errors} to fix`, icon: <XCircleIcon size={13} /> }
    : summary.warnings
      ? { tone: 'warn', label: `${summary.warnings} to look at`, icon: <WarningIcon size={13} /> }
      : { tone: 'ok', label: 'Holds the grid', icon: <CheckCircleIcon size={13} /> };

  const toneColour =
    status.tone === 'error'
      ? 'var(--drift-danger, #e5484d)'
      : status.tone === 'warn'
        ? 'var(--drift-warn, #eab308)'
        : 'var(--drift-ok, #22a06b)';

  return (
    <section aria-label="Design check">
      <h4 className="pv-group-title" style={{ justifyContent: 'space-between' }}>
        <span>Design check</span>
        <span
          data-testid="design-check-status"
          data-tone={status.tone}
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            gap: 5,
            color: toneColour,
            textTransform: 'none',
            letterSpacing: 0,
            fontWeight: 600,
          }}
        >
          {status.icon}
          {status.label}
        </span>
      </h4>

      {findings.length === 0 ? (
        <p className="pv-note">
          Title, headline, subhead and points all sit inside the frame and the type scale. Nothing to change.
        </p>
      ) : (
        <ul style={{ listStyle: 'none', margin: '0 0 10px', padding: 0, display: 'grid', gap: 8 }}>
          {findings.map((f, i) => {
            // ONE fix button, on the first finding it answers. A long title
            // trips both the word rule and the character rule, and offering the
            // same shortened title twice reads as two different fixes.
            const fixable = Boolean(onApplyFix) && patch.title != null && i === firstTitleFinding;
            const focusable = Boolean(onFocusField) && f.field !== 'slide';
            return (
              <li
                key={`${f.rule}-${f.bulletIndex ?? f.field}-${i}`}
                data-testid="design-finding"
                data-rule={f.rule}
                data-severity={f.severity}
                style={{
                  display: 'grid',
                  gridTemplateColumns: 'auto 1fr',
                  gap: 8,
                  padding: '8px 10px',
                  borderRadius: 8,
                  border: '1px solid var(--drift-border)',
                  borderLeft: `3px solid ${f.severity === 'error' ? 'var(--drift-danger, #e5484d)' : 'var(--drift-warn, #eab308)'}`,
                  background: 'color-mix(in srgb, var(--drift-bg-elev) 60%, transparent)',
                }}
              >
                <span
                  aria-hidden="true"
                  style={{
                    color: f.severity === 'error' ? 'var(--drift-danger, #e5484d)' : 'var(--drift-warn, #eab308)',
                    lineHeight: 1,
                    marginTop: 1,
                  }}
                >
                  {SEVERITY_ICON[f.severity]}
                </span>
                <div style={{ display: 'grid', gap: 3 }}>
                  {/* The section is what turns a complaint into a rule: the author
                      can go and read exactly which one they broke. */}
                  <span className="pv-note" style={{ fontSize: 10, textTransform: 'uppercase', letterSpacing: '0.04em' }}>
                    {RULE_SECTION[f.rule]}
                  </span>
                  {focusable ? (
                    <button
                      type="button"
                      className="btn ghost"
                      style={{ justifyContent: 'flex-start', textAlign: 'left', padding: 0, border: 0, background: 'none', font: 'inherit' }}
                      onClick={() => onFocusField?.(f.field, f.bulletIndex)}
                    >
                      {f.message}
                    </button>
                  ) : (
                    <span>{f.message}</span>
                  )}
                  {f.fix && <span className="pv-note">{f.fix}</span>}
                  {fixable && (
                    <span>
                      <button type="button" className="btn ghost" onClick={() => onApplyFix?.({ title: patch.title })}>
                        Shorten to “{patch.title}”
                      </button>
                    </span>
                  )}
                </div>
              </li>
            );
          })}
        </ul>
      )}

      {onGuidesChange && (
        <Toggle checked={guides} onChange={onGuidesChange}>
          Show the 8% frame on the preview
        </Toggle>
      )}

      <p style={{ margin: '10px 0 0' }}>
        <button
          type="button"
          className="btn ghost"
          aria-expanded={showRules}
          onClick={() => setShowRules((v) => !v)}
          style={{ padding: 0, border: 0, background: 'none' }}
        >
          <span
            aria-hidden="true"
            style={{ display: 'inline-flex', transform: showRules ? 'rotate(90deg)' : 'none', transition: 'transform var(--dur-2, 120ms)' }}
          >
            <ChevronRightIcon size={13} />
          </span>{' '}
          The rules
        </button>
      </p>
      {showRules && (
        <ul className="pv-note" style={{ margin: '6px 0 0', paddingLeft: 16, display: 'grid', gap: 3 }}>
          {ruleBook(caps).map((line) => (
            <li key={line}>{line}</li>
          ))}
        </ul>
      )}
    </section>
  );
}

// ── The frame, drawn ─────────────────────────────────────────────────────────

export interface SafeMarginGuidesProps {
  /** Show the readable-column guide (where 75 characters of body copy end). */
  showColumn?: boolean;
  /** Guide colour. Defaults to the deck accent variable, falling back to a
   *  neutral so the overlay is visible on any background. */
  colour?: string;
}

/**
 * The 8% frame and the readable column, as an overlay for the preview stage.
 *
 * Percentages, not pixels, and that is the entire point: the same overlay is
 * correct over a 280px thumbnail, a 900px expanded preview and a 1280px export
 * frame, because the rule it draws is itself a percentage. It is decorative and
 * inert — `aria-hidden`, `pointer-events: none` — so it can be laid over an
 * interactive preview (image dragging, click-to-seek) without swallowing input.
 *
 * The parent positions it: give the preview stage `position: relative` and drop
 * this inside it.
 */
export function SafeMarginGuides({ showColumn = true, colour = 'var(--drift-accent, #6366f1)' }: SafeMarginGuidesProps) {
  const margin = `${SAFE.x / CANVAS.width * 100}%`;
  const marginY = `${SAFE.y / CANVAS.height * 100}%`;
  // Where the body column ends: the 75-character cap, as a fraction of the stage.
  const columnRight = `${((SAFE.x + composeFrame().body.w) / CANVAS.width) * 100}%`;

  return (
    <div
      aria-hidden="true"
      data-testid="safe-margin-guides"
      style={{ position: 'absolute', inset: 0, pointerEvents: 'none', zIndex: 3 }}
    >
      <div
        style={{
          position: 'absolute',
          left: margin,
          right: margin,
          top: marginY,
          bottom: marginY,
          border: `1px dashed ${colour}`,
          opacity: 0.55,
          borderRadius: 2,
        }}
      />
      {showColumn && (
        <div
          data-testid="safe-margin-column"
          style={{
            position: 'absolute',
            left: columnRight,
            top: marginY,
            bottom: marginY,
            width: 0,
            borderLeft: `1px dotted ${colour}`,
            opacity: 0.4,
          }}
        />
      )}
    </div>
  );
}
