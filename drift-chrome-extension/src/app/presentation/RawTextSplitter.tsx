// Raw-text → split-into-slides, in the slide editor.
//
// THE INTERACTION (grounded in the standard text-selection pattern: select →
// contextual action → accumulate → commit):
//   1. The slide's raw sourceText is shown in a read-only field.
//   2. You SELECT a span and click "Mark" — it becomes a highlight. Repeat for
//      as many spans as you want (the marks accumulate and are shown in place).
//   3. "Generate N slides" turns each highlight into a new slide, written from
//      that text, inserted after this one. The narration is untouched — the new
//      slides share this slide's audio window, in order (see core/slideSplit).
//
// WHY A READ-ONLY TEXTAREA for the source: its `selectionStart`/`selectionEnd`
// are exact CHARACTER offsets, which is precisely what slideSplit needs — no
// fragile DOM-range → offset walking, and it stays testable under jsdom. The
// coloured marks are shown in a separate, derived preview so you can SEE the
// highlights without the offset capture depending on how the DOM was chunked.

import { useRef, useState } from 'react';
import { normalizeSpans, type HighlightSpan } from '../../core/slideSplit';
import { PlusIcon, CloseIcon } from '../../ui/icons';

export interface RawTextSplitterProps {
  sourceText: string;
  disabled?: boolean;
  /** Commit the highlights: the parent splits into one child per span. */
  onSplit: (spans: HighlightSpan[]) => void;
}

export function RawTextSplitter({ sourceText, disabled, onSplit }: RawTextSplitterProps) {
  // Always stored normalised, so `spans` IS the clean, ordered, non-overlapping
  // set — the preview and the count can read it directly.
  const [spans, setSpans] = useState<HighlightSpan[]>([]);
  const taRef = useRef<HTMLTextAreaElement>(null);

  const addHighlight = () => {
    const ta = taRef.current;
    if (!ta) return;
    const start = ta.selectionStart;
    const end = ta.selectionEnd;
    if (start == null || end == null || end <= start) return; // nothing selected
    setSpans((prev) => normalizeSpans([...prev, { start, end }], sourceText.length));
  };

  const removeSpan = (i: number) => setSpans((prev) => prev.filter((_, k) => k !== i));
  const clearAll = () => setSpans([]);
  const generate = () => {
    if (spans.length === 0) return;
    onSplit(spans);
    setSpans([]);
  };

  // Derived marked preview: the source text broken into plain runs and <mark>ed
  // spans, so the highlights are visible in context. textContent stays === source.
  const segments: { text: string; mark: number | null }[] = [];
  {
    let cursor = 0;
    spans.forEach((s, i) => {
      if (s.start > cursor) segments.push({ text: sourceText.slice(cursor, s.start), mark: null });
      segments.push({ text: sourceText.slice(s.start, s.end), mark: i });
      cursor = s.end;
    });
    if (cursor < sourceText.length) segments.push({ text: sourceText.slice(cursor), mark: null });
  }

  const count = spans.length;

  return (
    <div className="pv-splitter">
      <p className="pv-note">
        Select text below and <strong>Mark</strong> it — each mark becomes a new slide, written from that text. The
        audio is untouched: the new slides share this slide's narration, in order, and you can retime each one.
      </p>
      <textarea
        ref={taRef}
        className="pg-textarea pv-splitter-src"
        value={sourceText}
        readOnly
        disabled={disabled}
        aria-label="Slide source text — select a range to mark"
      />
      <div className="pv-splitter-actions">
        <button className="btn ghost pv-reset" onClick={addHighlight} disabled={disabled}>
          <PlusIcon size={14} /> Mark selection
        </button>
        {count > 0 && (
          <button className="btn ghost pv-reset" onClick={clearAll} disabled={disabled}>
            Clear
          </button>
        )}
      </div>

      {count > 0 && (
        <>
          <div className="pv-splitter-preview" aria-label="Marked text preview">
            {segments.map((seg, i) =>
              seg.mark == null ? (
                <span key={i}>{seg.text}</span>
              ) : (
                <mark
                  key={i}
                  className="pv-splitter-mark"
                  role="button"
                  tabIndex={0}
                  title="Remove this highlight"
                  onClick={() => removeSpan(seg.mark as number)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      removeSpan(seg.mark as number);
                    }
                  }}
                >
                  <span className="pv-splitter-mark-n">{(seg.mark as number) + 1}</span>
                  {seg.text}
                </mark>
              ),
            )}
          </div>
          <button className="btn block pv-splitter-generate" onClick={generate} disabled={disabled}>
            <PlusIcon size={15} /> Generate {count} slide{count === 1 ? '' : 's'} from highlights
          </button>
          <p className="pv-note pv-splitter-hint">
            <CloseIcon size={11} /> Click a highlight to remove it. This slide stays first; the {count} new slide
            {count === 1 ? '' : 's'} follow it and can be edited or AI-refined.
          </p>
        </>
      )}
    </div>
  );
}
