// The presentation LIBRARY — a browsable gallery of every deck you've generated,
// so a built deck survives a tab switch and any past deck can be reopened,
// replayed, renamed, duplicated or deleted. This is the landing view of the
// Generate-Presentation tool whenever there's no deck open (see PresentationTool).
//
// It is deliberately PRESENTATIONAL: it takes the lightweight index entries and a
// set of callbacks, and owns only its own transient UI state (which card is being
// renamed, which is confirming a delete). All persistence lives in the store.

import { useEffect, useRef, useState } from 'react';
import type { DeckIndexEntry } from '../../state/presentationStore';
import {
  PlayIcon,
  PlusIcon,
  PencilIcon,
  CopyIcon,
  TrashIcon,
  PresentationIcon,
} from '../../ui/icons';

export interface PresentationLibraryProps {
  decks: DeckIndexEntry[];
  /** The deck currently open in the studio, so its card reads as "Open". */
  currentId: string | null;
  /** Decks holding edits that were never saved. The card keeps showing the SAVED
   *  version (that's what it represents) and says so, so "reopen and keep going"
   *  and "this isn't what's stored" are both visible before you click. */
  draftIds?: Set<string>;
  /** Disables actions while an open/create is mid-flight. */
  busy?: boolean;
  onNew: () => void;
  onOpen: (id: string) => void;
  onPlay: (id: string) => void;
  onRename: (id: string, title: string) => void;
  onDuplicate: (id: string) => void;
  onDelete: (id: string) => void;
}

/** Coarse "x ago" — the card also shows the absolute-ish info, so this is a
 *  glanceable freshness cue, not a precise clock. Matches the app's other
 *  history rows (Settings / LivePipelineRun). */
function editedAgo(ts: number): string {
  const s = Math.max(0, Math.round((Date.now() - ts) / 1000));
  if (s < 45) return 'just now';
  const m = Math.round(s / 60);
  if (m < 60) return `${m}m ago`;
  const h = Math.round(m / 60);
  if (h < 24) return `${h}h ago`;
  const d = Math.round(h / 24);
  if (d === 1) return 'yesterday';
  if (d < 7) return `${d}d ago`;
  return `${Math.round(d / 7)}w ago`;
}

function fmtDuration(sec: number): string {
  const s = Math.max(0, Math.round(sec));
  const m = Math.floor(s / 60);
  return `${m}:${String(s % 60).padStart(2, '0')}`;
}

export function PresentationLibrary({
  decks,
  currentId,
  draftIds,
  busy = false,
  onNew,
  onOpen,
  onPlay,
  onRename,
  onDuplicate,
  onDelete,
}: PresentationLibraryProps) {
  return (
    <section className="pv-library" aria-label="Saved presentations">
      <div className="pv-library-head">
        <h3 className="pv-library-title">Your presentations</h3>
        <span className="pv-library-count">
          {decks.length === 0 ? 'None yet' : `${decks.length} saved`}
        </span>
      </div>
      <p className="pv-library-lede">
        Every deck you generate is kept here — reopen, replay, or keep editing where you left off. Edits you make
        afterwards are yours to <strong>Save</strong> (or discard); nothing overwrites a deck on its own.
        {decks.length === 0 && ' Start with a new one.'}
      </p>

      <div className="pv-deck-grid">
        {/* The primary action leads the grid so a first-time user (empty library)
            still has one obvious next click. */}
        <button className="pv-deck-new" onClick={onNew} disabled={busy}>
          <span className="pv-deck-new-icon" aria-hidden>
            <PlusIcon size={22} />
          </span>
          <span className="pv-deck-new-label">New presentation</span>
        </button>

        {decks.map((deck) => (
          <DeckCard
            key={deck.id}
            deck={deck}
            current={deck.id === currentId}
            unsaved={!!draftIds?.has(deck.id)}
            busy={busy}
            onOpen={onOpen}
            onPlay={onPlay}
            onRename={onRename}
            onDuplicate={onDuplicate}
            onDelete={onDelete}
          />
        ))}
      </div>
    </section>
  );
}

function DeckCard({
  deck,
  current,
  unsaved,
  busy,
  onOpen,
  onPlay,
  onRename,
  onDuplicate,
  onDelete,
}: {
  deck: DeckIndexEntry;
  current: boolean;
  unsaved: boolean;
  busy: boolean;
  onOpen: (id: string) => void;
  onPlay: (id: string) => void;
  onRename: (id: string, title: string) => void;
  onDuplicate: (id: string) => void;
  onDelete: (id: string) => void;
}) {
  const [renaming, setRenaming] = useState(false);
  const [draft, setDraft] = useState(deck.title);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (renaming) {
      inputRef.current?.focus();
      inputRef.current?.select();
    }
  }, [renaming]);

  function commitRename() {
    const next = draft.trim();
    if (next && next !== deck.title) onRename(deck.id, next);
    setRenaming(false);
  }

  const meta = `${deck.slideCount} slide${deck.slideCount === 1 ? '' : 's'} · ${deck.voice}`;

  return (
    <article className={`pv-deck-card${current ? ' current' : ''}`} aria-current={current ? 'true' : undefined}>
      <button
        className="pv-deck-thumb"
        onClick={() => onOpen(deck.id)}
        disabled={busy}
        title={`Open “${deck.title}”`}
        aria-label={`Open ${deck.title}`}
      >
        {deck.thumbnail ? (
          <img src={deck.thumbnail} alt="" className="pv-deck-thumb-img" draggable={false} />
        ) : (
          <span
            className="pv-deck-thumb-fallback"
            style={{
              background: `linear-gradient(135deg, ${deck.colors.background}, ${deck.colors.accent})`,
              color: deck.colors.foreground,
            }}
            aria-hidden
          >
            <PresentationIcon size={26} />
          </span>
        )}
        <span className="pv-deck-duration">{fmtDuration(deck.durationSeconds)}</span>
        {current && <span className="pv-deck-open-badge">Open</span>}
        {unsaved && (
          <span className="pv-deck-unsaved-badge" title="Has changes you haven't saved — reopen to Save or discard them">
            Unsaved
          </span>
        )}
        <span className="pv-deck-play" aria-hidden>
          <PlayIcon size={18} />
        </span>
      </button>

      <div className="pv-deck-body">
        {renaming ? (
          <input
            ref={inputRef}
            className="pv-deck-rename"
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onBlur={commitRename}
            onKeyDown={(e) => {
              if (e.key === 'Enter') commitRename();
              else if (e.key === 'Escape') {
                setDraft(deck.title);
                setRenaming(false);
              }
            }}
            aria-label="Presentation title"
            maxLength={80}
          />
        ) : (
          <button
            className="pv-deck-name"
            onClick={() => onOpen(deck.id)}
            disabled={busy}
            title={deck.title}
          >
            {deck.title}
          </button>
        )}
        <div className="pv-deck-meta">
          <span className="pv-deck-meta-main">{meta}</span>
          <span className="pv-deck-meta-time">edited {editedAgo(deck.updatedAt)}</span>
        </div>
      </div>

      {confirmDelete ? (
        <div className="pv-deck-confirm" role="group" aria-label="Confirm delete">
          <span className="pv-deck-confirm-text">Delete this deck?</span>
          <button
            className="pv-deck-confirm-yes"
            onClick={() => {
              setConfirmDelete(false);
              onDelete(deck.id);
            }}
          >
            Delete
          </button>
          <button className="pv-deck-confirm-no" onClick={() => setConfirmDelete(false)}>
            Cancel
          </button>
        </div>
      ) : (
        <div className="pv-deck-actions">
          <button
            className="pv-deck-action"
            onClick={() => onPlay(deck.id)}
            disabled={busy}
            title="Play"
            aria-label={`Play ${deck.title}`}
          >
            <PlayIcon size={15} />
          </button>
          <button
            className="pv-deck-action"
            onClick={() => {
              setDraft(deck.title);
              setRenaming(true);
            }}
            disabled={busy}
            title="Rename"
            aria-label={`Rename ${deck.title}`}
          >
            <PencilIcon size={15} />
          </button>
          <button
            className="pv-deck-action"
            onClick={() => onDuplicate(deck.id)}
            disabled={busy}
            title="Duplicate"
            aria-label={`Duplicate ${deck.title}`}
          >
            <CopyIcon size={15} />
          </button>
          <button
            className="pv-deck-action danger"
            onClick={() => setConfirmDelete(true)}
            disabled={busy}
            title="Delete"
            aria-label={`Delete ${deck.title}`}
          >
            <TrashIcon size={15} />
          </button>
        </div>
      )}
    </article>
  );
}
