// The Narration editor — a studio tab for what each slide SAYS, not how it looks.
//
// After a build, the slide's on-screen text is editable (SlideEditor) but the
// spoken line was frozen. This tab thaws it. Following the "edit like a document"
// model of transcript-based audio editors, the timed spoken lines ARE the editor:
// you see the exact sentences the narrator speaks with their timings (karaoke-
// synced to the playhead, click a line to jump there), and you edit any one of
// them IN PLACE — double-click it, hit the pencil, or press F2/Enter — then Apply,
// which re-synthesises ONLY this slide and re-times the whole deck. A slide can
// also be held longer, or rewritten wholesale (Rewrite / Refine), for the rarer
// case where per-line tweaks aren't enough.
//
// WHY PER-LINE EDITING IS LOSSLESS. Each transcript segment carries the verbatim
// slice of the source it came from (`raw`); concatenating every slice reproduces
// the slide's spoken script exactly (a tested invariant of ttsBatch). So an edit
// rebuilds the script from the lines, substituting new words ONLY into the edited
// line and keeping every other line byte-identical — which means untouched lines
// are never re-synthesised, and the on-screen text is never touched at all. Only
// the audio changes.
//
// DRAFT-THEN-APPLY, exactly like DesignStudio: edits are local until Apply, dirty
// is compared BY VALUE (so re-typing the same words doesn't arm Apply), and the
// draft re-seeds whenever the selected slide — or its just-applied script —
// changes. The costly part (TTS) happens only on Apply, gated by the same
// overheating governor a build uses.

import { useEffect, useState } from 'react';
import type { TimedSlide } from '../../core/slideRender';
import type { TranscriptSegment, BatchProgress } from '../../core/ttsBatch';
import type { NarrationEdit } from '../../core/narrationEdit';
import { formatTimecode } from '../../core/slideTiming';
import type { GovernorSnapshot } from '../../core/generationGovernor';
import { ProgressBar } from '../../ui/controls';
import {
  SparkleIcon,
  VolumeIcon,
  PauseIcon,
  PlayIcon,
  SnowflakeIcon,
  PencilIcon,
  CheckIcon,
  CloseIcon,
  FileTextIcon,
} from '../../ui/icons';

export interface NarrationEditorProps {
  /** The slide being edited (the studio's active slide). */
  slide: TimedSlide;
  /** The whole-deck transcript; this slide's spoken lines are
   *  `slide.segmentIndices` (0-based positions) into it. */
  transcript: TranscriptSegment[];
  /** Live playhead, seconds — highlights the line currently being spoken. */
  playheadSeconds: number;
  /** Whether the on-device brain is available (gates Refine). */
  brainReady: boolean;
  /** True while an Apply (re-synthesis + re-time) is running. */
  applying: boolean;
  /** Apply progress, or null when idle. */
  progress: BatchProgress | null;
  /** Governor status during Apply (cooldown countdown / paused), or null. */
  governorSnap: GovernorSnapshot | null;
  /** Whether Apply is even possible (per-section audio retained). False only for
   *  a deck with no cached audio — an older import — where re-synthesis can't run. */
  canReapply: boolean;
  /** Seek the deck to an exact time — a karaoke line's start. */
  onSeek: (seconds: number) => void;
  /** Commit this slide's pending edit (runs the re-synth + re-time). */
  onApply: (edit: NarrationEdit) => void;
  /** Cancel a running Apply. */
  onCancel: () => void;
  /** Pause/resume a running Apply (the overheating brake). */
  onPauseToggle: () => void;
  /** Refine this slide with the brain: the parent applies the new CONTENT to the
   *  preview live and resolves to the new spoken script (or null on failure / no
   *  brain / cancel), which seeds the draft for Apply. */
  onRefine: (instruction: string) => Promise<string | null>;
}

const MAX_HOLD_SECONDS = 15;

/** Replace the CORE of a raw source slice with new spoken words, preserving the
 *  slice's original leading/trailing whitespace. This is what keeps a rebuilt
 *  script well-formed: joining every slice back together yields clean spacing, and
 *  — crucially — an UNEDITED line contributes its `raw` verbatim, so the join is
 *  byte-identical to the original for every line the user didn't touch. */
function spliceCore(raw: string, core: string): string {
  const m = raw.match(/^(\s*)[\s\S]*?(\s*)$/);
  return (m?.[1] ?? '') + core + (m?.[2] ?? '');
}

/** mm:ss for a karaoke line (formatTimecode is h:mm:ss). */
const clock = (seconds: number) => formatTimecode(seconds).slice(3, 8);

export function NarrationEditor({
  slide,
  transcript,
  playheadSeconds,
  brainReady,
  applying,
  progress,
  governorSnap,
  canReapply,
  onSeek,
  onApply,
  onCancel,
  onPauseToggle,
  onRefine,
}: NarrationEditorProps) {
  const committed = slide.sourceText ?? '';

  // The spoken lines of THIS slide, with their timings. This is the primary
  // editing surface — the draft lives as a per-line overlay on top of them.
  const rows = slide.segmentIndices.map((i) => transcript[i]).filter(Boolean);

  // ── Draft state ─────────────────────────────────────────────────────────
  // Two mutually-exclusive editing modes over one committed script:
  //   'lines'  — the default. `overlay[i]` holds new spoken words for line i;
  //              absent means "unchanged" (its verbatim `raw` is reused).
  //   'script' — a wholesale rewrite (opt-in, or the landing spot for Refine).
  //              `freeText` is the entire new script as one block.
  const [mode, setMode] = useState<'lines' | 'script'>('lines');
  const [overlay, setOverlay] = useState<Record<number, string>>({});
  const [freeText, setFreeText] = useState('');
  const [editingRow, setEditingRow] = useState<number | null>(null);
  const [editingValue, setEditingValue] = useState('');
  const [holdSeconds, setHoldSeconds] = useState(0);
  const [instruction, setInstruction] = useState('');
  const [refining, setRefining] = useState(false);

  // Re-seed to a clean draft when the SELECTED slide changes, or after an Apply
  // updated this slide's committed script (sourceText) — both must reset.
  useEffect(() => {
    setMode('lines');
    setOverlay({});
    setFreeText('');
    setEditingRow(null);
    setEditingValue('');
    setHoldSeconds(0);
    setInstruction('');
  }, [slide.index, committed]);

  // The words shown (and edited) for a line: the pending edit, else what it says.
  const lineText = (i: number) => overlay[i] ?? rows[i].text;
  // The seed for a wholesale rewrite — the current spoken words, carrying any
  // per-line edits forward so switching to a rewrite never loses work.
  const spokenBaseline = rows.map((_, i) => lineText(i)).join(' ');
  // The markdown-free spoken form of the COMMITTED script (no pending edits). A
  // rewrite equal to this — or to the raw committed script — produces the same
  // speech, so it isn't "dirty"; but a rewrite that carried line edits in is.
  const committedSpoken = rows.map((r) => r.text).join(' ');
  // Rebuild the full spoken script from the lines + overlay. Byte-identical to
  // `committed` when the overlay is empty (the raw-join invariant), so an
  // untouched slide is never dirty and never re-synthesised.
  const rebuilt = rows.map((r, i) => (overlay[i] != null ? spliceCore(r.raw, overlay[i]) : r.raw)).join('');

  const draftText = mode === 'script' ? freeText : rebuilt;
  // Which line is being spoken right now (for the karaoke highlight).
  const activeRow = rows.findIndex((r) => playheadSeconds >= r.start && playheadSeconds < r.end);

  // BY VALUE, like DesignStudio. In 'lines' mode a change exists iff the rebuilt
  // script differs from committed; in 'script' mode iff the rewrite differs from
  // both the committed script and the (markdown-free) spoken baseline — so a
  // rewrite that only strips markdown, producing identical speech, isn't "dirty".
  const textDirty =
    mode === 'script'
      ? freeText.trim().length > 0 && freeText !== committed && freeText !== committedSpoken
      : draftText !== committed && draftText.trim().length > 0;
  const dirty = textDirty || holdSeconds > 0;
  const editable = canReapply && !applying && !refining;

  // ── Inline line editing ───────────────────────────────────────────────────
  const startEdit = (i: number) => {
    if (!editable || mode !== 'lines') return;
    setEditingValue(lineText(i));
    setEditingRow(i);
  };
  const cancelEdit = () => {
    setEditingRow(null);
    setEditingValue('');
  };
  const commitEdit = () => {
    if (editingRow == null) return;
    const i = editingRow;
    const next = editingValue.trim();
    setOverlay((prev) => {
      const copy = { ...prev };
      // Empty is not a supported line (can't speak nothing) → keep the original.
      // Matching what the line already says → drop the overlay so it stays exact.
      if (!next || next === rows[i].text) delete copy[i];
      else copy[i] = next;
      return copy;
    });
    setEditingRow(null);
    setEditingValue('');
  };
  const revertLine = (i: number) =>
    setOverlay((prev) => {
      const copy = { ...prev };
      delete copy[i];
      return copy;
    });

  // ── Wholesale rewrite / Refine ──────────────────────────────────────────────
  const openRewrite = () => {
    if (!editable) return;
    setFreeText(spokenBaseline);
    setEditingRow(null);
    setMode('script');
  };
  const backToLines = () => {
    setFreeText('');
    setMode('lines');
  };
  const doRefine = async () => {
    if (!instruction.trim() || refining) return;
    setRefining(true);
    try {
      const narration = await onRefine(instruction);
      if (narration != null) {
        // A refine rewrites the whole thing → land in rewrite mode with the
        // result, superseding any per-line edits.
        setOverlay({});
        setFreeText(narration);
        setMode('script');
        setInstruction('');
      }
    } finally {
      setRefining(false);
    }
  };

  const apply = () => {
    if (!dirty) return;
    onApply({
      text: textDirty ? draftText : undefined,
      holdSeconds: holdSeconds > 0 ? holdSeconds : undefined,
    });
  };

  const busy = applying || refining;
  const editCount = Object.keys(overlay).length;

  return (
    <div className="pv-narration">
      <div className="pv-narration-intro">
        <VolumeIcon size={14} />
        <span>
          What slide {slide.index + 1} says. Double-click any line to edit just those words — or rewrite the whole
          script — then Apply to re-voice this slide. Your on-screen text stays as it is.
        </span>
      </div>

      <div className="pv-narration-head">
        <span className="pv-narration-label">Spoken script</span>
        {mode === 'lines' && editCount > 0 && (
          <span className="pv-narration-count" aria-live="polite">
            {editCount} line{editCount > 1 ? 's' : ''} edited
          </span>
        )}
      </div>

      {mode === 'lines' ? (
        /* ── The timed spoken lines — the editor ──────────────────────────── */
        <div className="pv-karaoke" role="list" aria-label="Spoken lines">
          {rows.length === 0 ? (
            <p className="pv-note pv-karaoke-empty">This slide has no narration — it is a silent title card.</p>
          ) : (
            rows.map((r, i) =>
              editingRow === i ? (
                <div key={i} role="listitem" className="pv-karaoke-row editing">
                  <textarea
                    className="pv-karaoke-input"
                    value={editingValue}
                    aria-label={`Spoken line ${i + 1}`}
                    autoFocus
                    onFocus={(e) => e.currentTarget.select()}
                    onChange={(e) => setEditingValue(e.target.value)}
                    onBlur={commitEdit}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' && !e.shiftKey) {
                        e.preventDefault();
                        commitEdit();
                      } else if (e.key === 'Escape') {
                        e.preventDefault();
                        cancelEdit();
                      }
                    }}
                  />
                  <div className="pv-karaoke-editactions">
                    {/* preventDefault on mousedown so the textarea's blur-save
                        doesn't fire before the button's own click. */}
                    <button
                      type="button"
                      className="pv-iconbtn save"
                      title="Save line (Enter)"
                      aria-label="Save line"
                      onMouseDown={(e) => e.preventDefault()}
                      onClick={commitEdit}
                    >
                      <CheckIcon size={14} />
                    </button>
                    <button
                      type="button"
                      className="pv-iconbtn"
                      title="Cancel (Esc)"
                      aria-label="Cancel edit"
                      onMouseDown={(e) => e.preventDefault()}
                      onClick={cancelEdit}
                    >
                      <CloseIcon size={14} />
                    </button>
                  </div>
                  <span className="pv-karaoke-hint">Enter to save · Esc to cancel</span>
                </div>
              ) : (
                <div
                  key={i}
                  role="listitem"
                  className={`pv-karaoke-row ${i === activeRow ? 'active' : ''} ${overlay[i] != null ? 'edited' : ''}`}
                >
                  <button
                    type="button"
                    className="pv-karaoke-seek"
                    onClick={() => onSeek(r.start)}
                    onDoubleClick={() => startEdit(i)}
                    onKeyDown={(e) => {
                      // F2 — the conventional "start editing" key — opens inline
                      // editing; Enter/Space keep the button's native seek.
                      if (e.key === 'F2') {
                        e.preventDefault();
                        startEdit(i);
                      }
                    }}
                    disabled={busy}
                    aria-label={`Play from ${clock(r.start)}${overlay[i] != null ? ' (edited — re-voices on Apply)' : ''}`}
                    title={overlay[i] != null ? 'Edited — timing updates when you Apply' : 'Jump to this line'}
                  >
                    <span className="pv-karaoke-time">{clock(r.start)}</span>
                    <span className="pv-karaoke-text">{lineText(i)}</span>
                  </button>
                  {overlay[i] != null && (
                    <button
                      type="button"
                      className="pv-karaoke-badge"
                      title="Revert this line to the current voice"
                      aria-label={`Revert spoken line ${i + 1}`}
                      onClick={() => revertLine(i)}
                    >
                      edited
                    </button>
                  )}
                  <button
                    type="button"
                    className="pv-iconbtn pv-karaoke-edit"
                    onClick={() => startEdit(i)}
                    disabled={!editable}
                    aria-label={`Edit spoken line ${i + 1}`}
                    title="Edit these words"
                  >
                    <PencilIcon size={13} />
                  </button>
                </div>
              ),
            )
          )}
        </div>
      ) : (
        /* ── Wholesale rewrite (opt-in, or the Refine result) ─────────────── */
        <div className="pv-narration-rewrite">
          <textarea
            id="pv-narration-script"
            className="pg-textarea pv-narration-script"
            value={freeText}
            disabled={busy}
            aria-label="Spoken script"
            autoFocus
            onChange={(e) => setFreeText(e.target.value)}
            placeholder="What the narrator says for this slide…"
          />
          <button type="button" className="btn ghost pv-narration-back" onClick={backToLines} disabled={busy}>
            ← Back to line editing
          </button>
        </div>
      )}

      {/* ── Refine with the brain ──────────────────────────────────────────── */}
      <div className="pv-narration-refine">
        <input
          className="pv-input"
          type="text"
          value={instruction}
          disabled={!brainReady || busy}
          placeholder={brainReady ? 'Refine — e.g. “make it warmer”, “shorten”' : 'Refine needs the on-device brain'}
          onChange={(e) => setInstruction(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              void doRefine();
            }
          }}
          aria-label="Refine instruction"
        />
        <button
          className="btn ghost pv-narration-refine-btn"
          onClick={() => void doRefine()}
          disabled={!brainReady || busy || !instruction.trim()}
        >
          <SparkleIcon size={14} /> {refining ? 'Refining…' : 'Refine'}
        </button>
      </div>
      <div className="pv-narration-subrow">
        <p className="pv-note pv-narration-note">
          Refine rewrites the whole script with the brain; edits and refines only change the voice, never the slide.
        </p>
        {mode === 'lines' && rows.length > 0 && (
          <button type="button" className="pv-linkbtn" onClick={openRewrite} disabled={!editable}>
            <FileTextIcon size={12} /> Rewrite entire script
          </button>
        )}
      </div>

      {/* ── Hold longer (appended silence) ─────────────────────────────────── */}
      <label className="pv-field wide pv-narration-hold">
        <span>Hold this slide {holdSeconds > 0 ? `+ ${holdSeconds.toFixed(1)}s` : '(no extra time)'}</span>
        <input
          type="range"
          min={0}
          max={MAX_HOLD_SECONDS}
          step={0.5}
          value={holdSeconds}
          disabled={busy}
          onChange={(e) => setHoldSeconds(Number(e.target.value))}
          aria-label="Hold this slide longer, in seconds"
        />
      </label>

      {/* ── Apply / progress ───────────────────────────────────────────────── */}
      {applying ? (
        <ProgressBar
          fraction={progress?.fraction ?? null}
          message={
            governorSnap?.status === 'cooling' ? (
              <>
                <SnowflakeIcon size={14} /> Cooling down · {governorSnap.coolingSecondsLeft}s
              </>
            ) : governorSnap?.paused ? (
              <>
                <PauseIcon size={14} /> Paused
              </>
            ) : (
              (progress?.message ?? 'Updating narration…')
            )
          }
          action={
            <span className="pv-narration-actions">
              <button className="btn ghost pv-pause" onClick={onPauseToggle}>
                {governorSnap?.paused ? (
                  <>
                    <PlayIcon size={13} /> Resume
                  </>
                ) : (
                  <>
                    <PauseIcon size={13} /> Pause
                  </>
                )}
              </button>
              <button className="btn ghost pv-reset" onClick={onCancel}>
                Cancel
              </button>
            </span>
          }
        />
      ) : (
        <div className="pv-narration-foot">
          <span className={`pv-dirty ${dirty ? 'on' : ''}`} aria-live="polite">
            {dirty ? '● Unsaved narration' : 'Narration up to date'}
          </span>
          <button
            className="btn"
            onClick={apply}
            disabled={!dirty || !canReapply}
            title={canReapply ? undefined : 'This deck has no cached audio to re-voice.'}
          >
            Apply narration
          </button>
        </div>
      )}
      {!canReapply && (
        <p className="pv-note">Re-voicing isn't available for this deck (no cached audio). Rebuild to edit the narration.</p>
      )}
    </div>
  );
}
