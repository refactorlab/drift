// ── THE WELCOME SCREEN, MADE EDITABLE ────────────────────────────────────────
//
// The cover is the first thing a learner sees and it was the only screen in the
// course with no way to change a word of it. `CoverSpec` has existed since the model
// was written — eyebrow, intro, button label, three info cards — and every course
// ever built shipped `DEFAULT_COVER` verbatim, because nothing rendered a control for
// it. An author could restyle the cover, translate every other screen, and still be
// stuck telling their learners "Each section has a short quiz" on a course with one
// section and no quizzes.
//
// ── WHY THIS IS A STEP AND NOT A MODAL ──────────────────────────────────────
//
// The tool already has both idioms and they divide on a real line: a UNIT opens a
// modal (video + captions + questions + gating — four surfaces, each with its own
// depth), DESIGN is inline (a panel of small controls). The cover is ten short
// strings. Putting it behind a modal would cost a click to reach and, worse, would
// cover the live preview underneath — and the preview is the entire reason a copy
// edit is legible. You are writing the words WHILE looking at the screen they land
// on. So: inline, and focusing any field points the preview at the cover.
//
// What is a list gets the list idiom. The info cards reorder, delete and add exactly
// the way questions do (buttons plus alt+arrow), because they are the same kind of
// thing and an author should not have to learn a second gesture.

import { useMemo, useRef } from 'react';
import {
  DEFAULT_COVER,
  coverMeta,
  type QuizCourse,
} from '../../core/quizCourse';
import { Toggle } from '../../ui/controls';
import { PlusIcon, TrashIcon, ResetIcon, PlayIcon } from '../../ui/icons';
import { AutoTextarea } from '../presentation/AutoTextarea';

/**
 * How many info cards the cover will hold.
 *
 * Not a storage limit — a LAYOUT one. The cards are a single column beside the
 * heading on a wide screen and stacked under it on a phone, so the sixth card is the
 * one that pushes the button below the fold on the screen whose only job is to get
 * the button pressed. Three is the reference design; six is where it stops working.
 */
export const MAX_COVER_CARDS = 6;

/** Is this cover still the shipped default wording? Drives the reset affordance —
 *  a "reset" that is always offered teaches the author it does nothing. */
export function isDefaultCover(cover: QuizCourse['cover']): boolean {
  return (
    cover.eyebrow === DEFAULT_COVER.eyebrow &&
    cover.body === DEFAULT_COVER.body &&
    cover.ctaLabel === DEFAULT_COVER.ctaLabel &&
    cover.showMeta !== false &&
    cover.bullets.length === DEFAULT_COVER.bullets.length &&
    cover.bullets.every((b, i) => b.title === DEFAULT_COVER.bullets[i].title && b.detail === DEFAULT_COVER.bullets[i].detail)
  );
}

/** A fresh copy of the default cover. Deep, because the caller is about to hand it
 *  to setState and the bullets must not alias the module-level constant. */
export function freshDefaultCover(): QuizCourse['cover'] {
  return { ...DEFAULT_COVER, bullets: DEFAULT_COVER.bullets.map((b) => ({ ...b })) };
}

export interface CoverEditorProps {
  course: QuizCourse;
  onChange: (course: QuizCourse) => void;
  /** Point the preview at the cover. Called when the author starts editing, so the
   *  screen they are writing for is the screen they are looking at. */
  onPreview: () => void;
}

export function CoverEditor({ course, onChange, onPreview }: CoverEditorProps) {
  const cover = course.cover;
  const isDefault = useMemo(() => isDefaultCover(cover), [cover]);
  // The line the learner will actually read, rendered by the same function the
  // runtime calls — so the editor cannot promise a different summary than the player
  // shows. Null when the author has switched it off.
  const meta = useMemo(() => coverMeta(course), [course]);
  const cardsRef = useRef<HTMLOListElement>(null);

  const setCover = (patch: Partial<QuizCourse['cover']>) => onChange({ ...course, cover: { ...cover, ...patch } });
  const setCard = (i: number, patch: Partial<QuizCourse['cover']['bullets'][number]>) =>
    setCover({ bullets: cover.bullets.map((b, n) => (n === i ? { ...b, ...patch } : b)) });

  const addCard = () => {
    if (cover.bullets.length >= MAX_COVER_CARDS) return;
    setCover({ bullets: [...cover.bullets, { title: '', detail: '' }] });
    // Focus the thing that was just created. A row that appears with the caret still
    // in the Add button is a row you have to go and find.
    requestAnimationFrame(() => {
      const inputs = cardsRef.current?.querySelectorAll<HTMLInputElement>('input.cq-cover-cardtitle');
      inputs?.[inputs.length - 1]?.focus();
    });
  };

  const removeCard = (i: number) => setCover({ bullets: cover.bullets.filter((_, n) => n !== i) });

  const moveCard = (i: number, delta: number) => {
    const to = i + delta;
    if (to < 0 || to >= cover.bullets.length) return;
    const next = [...cover.bullets];
    [next[i], next[to]] = [next[to], next[i]];
    setCover({ bullets: next });
    // Follow the row that moved, so alt+arrow can be held down.
    requestAnimationFrame(() => {
      cardsRef.current?.querySelectorAll<HTMLInputElement>('input.cq-cover-cardtitle')[to]?.focus();
    });
  };

  return (
    <section className="pv-step" onFocusCapture={onPreview}>
      <h4 className="pv-step-title">
        Welcome screen
        <span className="pv-step-hint">{isDefault ? 'Default wording' : 'Edited'}</span>
      </h4>
      <p className="pv-note">
        The screen before the first video. It is the only place you get to set expectations — what this is, how long it takes, and what
        happens if they get one wrong.
      </p>

      <div className="cq-cover-fields">
        <label className="pv-field wide">
          <span>
            Heading <em className="pv-note-inline">· also the course name</em>
          </span>
          <input
            className="pv-input"
            value={course.title}
            aria-label="Heading"
            placeholder="Untitled course"
            onChange={(e) => onChange({ ...course, title: e.target.value })}
          />
        </label>

        <label className="pv-field wide">
          <span>Eyebrow</span>
          <input
            className="pv-input"
            value={cover.eyebrow}
            aria-label="Eyebrow"
            placeholder="Before you start"
            onChange={(e) => setCover({ eyebrow: e.target.value })}
          />
        </label>

        <label className="pv-field wide">
          <span>Intro</span>
          <AutoTextarea
            className="pv-input"
            value={cover.body}
            aria-label="Intro"
            maxRows={6}
            placeholder="What the learner should know before they start."
            onChange={(e) => setCover({ body: e.target.value })}
          />
        </label>

        <label className="pv-field wide">
          <span>Button</span>
          <input
            className="pv-input"
            value={cover.ctaLabel}
            aria-label="Button label"
            // The runtime falls back to the l10n `start` string when this is empty,
            // so the placeholder is not decoration — it is what will be rendered.
            placeholder="Start training"
            onChange={(e) => setCover({ ctaLabel: e.target.value })}
          />
        </label>

        <div className="pv-field wide">
          <Toggle checked={cover.showMeta !== false} onChange={(on) => setCover({ showMeta: on })}>
            Summary line
          </Toggle>
          <p className="pv-note">
            {meta ? (
              <>
                Counted from your sections: <strong>{meta}</strong>. The minutes are an estimate — video length plus about 12 seconds a
                question.
              </>
            ) : (
              'Hidden. It is counted from your sections, so it cannot be edited — only shown or not.'
            )}
          </p>
        </div>
      </div>

      {/* ── The info cards ──
          The reference design's three "here is how this works" cards. A list, so it
          gets the list idiom: add, reorder, delete, and alt+arrow to move without
          leaving the keyboard. */}
      <h5 className="cq-cover-subtitle">
        Cards
        <span className="pv-step-hint">
          {cover.bullets.length} of {MAX_COVER_CARDS}
        </span>
      </h5>

      {cover.bullets.length === 0 ? (
        <p className="pv-note">No cards — the heading and intro carry the screen on their own.</p>
      ) : (
        <ol className="cq-cover-cards" ref={cardsRef}>
          {cover.bullets.map((b, i) => (
            <li key={i} className="cq-cover-card">
              <span className="cq-cover-dot" aria-hidden="true" />
              <div className="cq-cover-cardtext">
                <input
                  className="pv-input cq-cover-cardtitle"
                  value={b.title}
                  aria-label={`Card ${i + 1} title`}
                  placeholder="Title"
                  onChange={(e) => setCard(i, { title: e.target.value })}
                  onKeyDown={(e) => {
                    if (e.altKey && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) {
                      e.preventDefault();
                      moveCard(i, e.key === 'ArrowUp' ? -1 : 1);
                    }
                  }}
                />
                <input
                  className="pv-input cq-cover-carddetail"
                  value={b.detail}
                  aria-label={`Card ${i + 1} detail`}
                  placeholder="One supporting line"
                  onChange={(e) => setCard(i, { detail: e.target.value })}
                />
              </div>
              <span className="cq-cover-cardactions">
                <button
                  className="iconbtn"
                  title="Move up (alt+↑)"
                  aria-label={`Move card ${i + 1} up`}
                  disabled={i === 0}
                  onClick={() => moveCard(i, -1)}
                >
                  ↑
                </button>
                <button
                  className="iconbtn"
                  title="Move down (alt+↓)"
                  aria-label={`Move card ${i + 1} down`}
                  disabled={i === cover.bullets.length - 1}
                  onClick={() => moveCard(i, 1)}
                >
                  ↓
                </button>
                <button className="iconbtn" title="Delete" aria-label={`Delete card ${i + 1}`} onClick={() => removeCard(i)}>
                  <TrashIcon size={14} />
                </button>
              </span>
            </li>
          ))}
        </ol>
      )}

      <div className="cq-addrow">
        <button
          className="btn ghost"
          onClick={addCard}
          disabled={cover.bullets.length >= MAX_COVER_CARDS}
          title={cover.bullets.length >= MAX_COVER_CARDS ? `${MAX_COVER_CARDS} cards is as many as the screen holds` : ''}
        >
          <PlusIcon size={14} /> Add card
        </button>
        <button className="btn ghost" onClick={onPreview} title="Show this screen in the preview below">
          <PlayIcon size={14} /> Preview
        </button>
        {/* Only once there is something to reset — see isDefaultCover. */}
        {!isDefault && (
          <button className="btn ghost" onClick={() => setCover(freshDefaultCover())}>
            <ResetIcon size={14} /> Reset wording
          </button>
        )}
      </div>
    </section>
  );
}
