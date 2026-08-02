// ONE question, edited the way a slide is edited.
//
// THE SHAPE OF THIS SCREEN, and why it is these three tabs:
//
//   Content  — the words. What you are asking, and what you say once they answer.
//   Answers  — the options, and WHICH ONE IS RIGHT. Marked by selecting it.
//   Design   — arrangement, answer dressing, colours, motion. The slide half.
//
// The split is not decorative. Writing a question and designing it are different jobs
// done at different times: an author drafts eight questions in a row and then, once,
// decides how they look. Putting all of it in one long column means scrolling past
// colour pickers to reach the next prompt, every time.
//
// THE CORRECT ANSWER IS SET BY SELECTING IT — the same gesture the learner will use.
// Not a dropdown that says "C". A dropdown and an option list are two representations
// of one fact, and when they disagree the quiz is silently wrong in a way nobody sees
// until a learner fails a question they answered correctly.
//
// DESIGN OVERRIDES ALL HAVE A "FOLLOW COURSE" STATE, and it is the default. That is
// what makes a per-question override safe: the author can always get back to "look like
// everything else" without knowing what everything else looks like.

import { useState } from 'react';
import {
  MAX_OPTIONS,
  MIN_OPTIONS,
  OPTION_LETTERS,
  correctIndices,
  validateQuestion,
  type CourseUnit,
  type Question,
  type QuestionOverrides,
  type QuizCourse,
  type SingleChoice,
} from '../../core/quizCourse';
import {
  ALL_QUESTION_LAYOUTS,
  LAYOUT_INFO,
  OPTION_STYLES,
  OPTION_STYLE_INFO,
  autoLayout,
  questionShape,
  type OptionStyle,
  type RenderQuestionLayout,
} from '../../core/quizLayout';
import { QUIZ_TRANSITIONS } from '../../core/quizMotion';
import { Segmented, Tabs, tabPanelId } from '../../ui/controls';
import { PlusIcon, TrashIcon } from '../../ui/icons';
import { clock } from '../../core/quizRuntime';
import { ImageField } from './ImageField';
import { CoursePreview } from './CoursePreview';

const TABS = [
  { id: 'content', label: 'Content' },
  { id: 'answers', label: 'Answers' },
  { id: 'design', label: 'Design' },
] as const;
type TabId = (typeof TABS)[number]['id'];

export interface QuestionEditorProps {
  question: Question;
  index: number;
  total: number;
  course: QuizCourse;
  unit: CourseUnit;
  /** Where this unit sits in the course, so the preview can point at this exact
   *  question. Derived by the caller, which already knows. */
  unitIndex?: number;
  onPatch: (patch: Partial<Question>) => void;
  onMove: (delta: number) => void;
  onClose: () => void;
  onPreview?: () => void;
  onPickCue?: () => void;
}

export function QuestionEditor({ question, index, total, course, unit, unitIndex = 0, onPatch, onMove, onClose, onPreview, onPickCue }: QuestionEditorProps) {
  const [tab, setTab] = useState<TabId>('content');
  /** The live preview, on by default. Collapsible because the modal is not tall and an
   *  author writing eight prompts in a row may want the room back — but the default is
   *  ON, because the whole point of a design control is seeing what it does. */
  const [showPreview, setShowPreview] = useState(true);
  const problems = validateQuestion(question, unit);
  const auto = autoLayout(question);
  const shape = questionShape(question);

  return (
    <div
      className="cq-qedit"
      onKeyDown={(e) => {
        // Esc closes, ⌘↩ commits-and-closes. Both stopped from bubbling so a modal
        // above cannot also close on the same keystroke — a single Esc should shut one
        // thing, and the innermost thing is the one the author was looking at.
        if (e.key === 'Escape') {
          e.stopPropagation();
          onClose();
        } else if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
          e.preventDefault();
          onClose();
        }
      }}
    >
      {/* THE LIVE PREVIEW OF THIS QUESTION.
          Above the tabs, so it is visible whichever tab you are on — a design control
          whose effect is off-screen is a control you have to guess at. It is the same
          runtime the learner gets, pointed at this exact question, and it re-renders in
          place on every edit (see CourseHandle.update). */}
      <div className="cq-qe-preview">
        <button className="cq-qe-previewtoggle" aria-expanded={showPreview} onClick={() => setShowPreview((v) => !v)}>
          {showPreview ? '▾' : '▸'} Preview
        </button>
        {showPreview && (
          <CoursePreview
            course={course}
            startAt={{ unitIndex, screen: 'quiz', questionIndex: index }}
            height={260}
            compact
          />
        )}
      </div>

      <Tabs className="pg-seg" idPrefix={`cq-qe-${question.id}`} label={`Question ${index + 1} editor`} options={TABS} value={tab} onChange={setTab} />

      {tab === 'content' && (
        <div id={tabPanelId(`cq-qe-${question.id}`, 'content')} role="tabpanel" className="cq-qe-panel">
          <label className="pg-ctl">
            <span>Question</span>
            {/* A plain textarea that grows via CSS (`field-sizing: content`), NOT the
                measuring one used elsewhere. Auto-height by JS costs two forced layouts per
                keystroke, and this is the single most typed-into field in the tool. */}
            <textarea
              className="pv-input cq-grow"
              value={question.prompt}
              rows={2}
              autoFocus
              onChange={(e) => onPatch({ prompt: e.target.value })}
              placeholder="What do you want them to know?"
            />
          </label>

          <label className="pg-ctl">
            <span>Explanation · shown after they answer</span>
            <textarea
              className="pv-input cq-grow"
              value={question.explanation ?? ''}
              rows={2}
              onChange={(e) => onPatch({ explanation: e.target.value || undefined })}
              placeholder="Optional — the teaching moment, not a repeat of the answer."
            />
          </label>

          {/* A picture in the prompt. Its presence is what makes 'aside' the automatic
              layout, since no other arrangement has anywhere to put it. */}
          <ImageField
            label="Picture"
            role="question"
            value={question.media?.src ?? null}
            onChange={(src) => onPatch({ media: src ? { kind: 'image', src, alt: question.media?.alt ?? '' } : undefined })}
            hint="Optional. A question with a picture is laid out side-by-side automatically."
          />
          {question.media && (
            <label className="pg-ctl">
              <span>Describe the picture · for screen readers</span>
              <input
                className="pv-input"
                value={question.media.alt}
                onChange={(e) => onPatch({ media: { ...question.media!, alt: e.target.value } })}
                placeholder="What the picture shows"
              />
              {/* Not optional in spirit: an image that carries meaning in an assessment
                  and has no description is an unanswerable question for a screen-reader
                  user. Empty is legal and means "decorative" — a claim, made on purpose. */}
              {!question.media.alt && <span className="cq-inline-warn">Without a description this picture is invisible to a screen reader.</span>}
            </label>
          )}

          <div className="cq-qe-cue">
            {onPickCue && (
              <button className="btn ghost" onClick={onPickCue} title="Choose the moment in the video that answers this">
                {question.cue ? `Rewatch point · ${clock(question.cue.start)}` : 'Set rewatch point'}
              </button>
            )}
            {question.cue && (
              <button className="btn ghost" onClick={() => onPatch({ cue: undefined })}>
                Clear
              </button>
            )}
            <span className="pv-note">
              Where the video answers this. It is what the “Rewatch 04:12” button seeks to after a wrong answer.
            </span>
          </div>
        </div>
      )}

      {tab === 'answers' && (
        <div id={tabPanelId(`cq-qe-${question.id}`, 'answers')} role="tabpanel" className="cq-qe-panel">
          <AnswersEditor question={question} onPatch={onPatch} />
        </div>
      )}

      {tab === 'design' && (
        <div id={tabPanelId(`cq-qe-${question.id}`, 'design')} role="tabpanel" className="cq-qe-panel">
          <div className="cq-grid2">
            <label className="pg-ctl">
              <span>Layout</span>
              <select
                className="model-select"
                value={question.layout ?? ''}
                onChange={(e) => onPatch({ layout: (e.target.value || undefined) as RenderQuestionLayout | undefined })}
              >
                {/* Auto FIRST, and it names what it would choose plus why. Showing the
                    system's reasoning ("Grid, from terse") is what lets an author trust
                    it — or disagree with it on purpose. */}
                <option value="">Auto · {LAYOUT_INFO[auto].label} (from {shape})</option>
                {ALL_QUESTION_LAYOUTS.map((id) => (
                  <option key={id} value={id}>
                    {LAYOUT_INFO[id].label}
                  </option>
                ))}
              </select>
            </label>
            <label className="pg-ctl">
              <span>Answer style</span>
              <select
                className="model-select"
                value={question.optionStyle ?? ''}
                onChange={(e) => onPatch({ optionStyle: (e.target.value || undefined) as OptionStyle | undefined })}
              >
                <option value="">Follow course · {OPTION_STYLE_INFO[course.theme.optionStyle].label}</option>
                {OPTION_STYLES.map((id) => (
                  <option key={id} value={id}>
                    {OPTION_STYLE_INFO[id].label}
                  </option>
                ))}
              </select>
            </label>
          </div>
          <p className="pv-note">{LAYOUT_INFO[question.layout ?? auto].hint}</p>

          <OverrideFields course={course} overrides={question.overrides} onPatch={(overrides) => onPatch({ overrides })} />
        </div>
      )}

      {/* The footer is the same wherever you are: position, the destructive-free
          actions, and the way out. */}
      <div className="cq-qe-foot">
        <span className="cq-qe-pos">
          {index + 1} of {total}
        </span>
        <button className="iconbtn" title="Move up (⌥↑)" aria-label="Move question up" disabled={index === 0} onClick={() => onMove(-1)}>
          ↑
        </button>
        <button className="iconbtn" title="Move down (⌥↓)" aria-label="Move question down" disabled={index === total - 1} onClick={() => onMove(1)}>
          ↓
        </button>
        <span className="cq-spacer" />
        {onPreview && (
          <button className="btn ghost" onClick={onPreview}>
            Preview this question
          </button>
        )}
        <button className="btn" onClick={onClose}>
          Done
        </button>
      </div>

      {problems.length > 0 && (
        <ul className="cq-problems">
          {problems.map((p, i) => (
            <li key={i} className={p.level}>
              {p.message}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

// ── answers ─────────────────────────────────────────────────────────────────

/**
 * The options, and the one that is right.
 *
 * Three operations that all have to keep `correct` pointing at the same TEXT rather
 * than the same index — remove, and move up/down. Getting any of them wrong moves the
 * right answer to a different option, which is the worst silent bug this editor can
 * produce, so each one recomputes the index explicitly.
 */
function AnswersEditor({ question, onPatch }: { question: Question; onPatch: (patch: Partial<Question>) => void }) {
  if (question.kind === 'true-false') {
    return (
      <>
        <Segmented
          label="Correct answer"
          options={[
            { id: 'true', label: 'True' },
            { id: 'false', label: 'False' },
          ]}
          value={question.correct ? 'true' : 'false'}
          onChange={(v) => onPatch({ correct: v === 'true' } as Partial<Question>)}
        />
        <p className="pv-note">A true/false question has its two answers built in. Switch to multiple choice to write your own.</p>
        <button
          className="btn ghost"
          onClick={() => onPatch({ kind: 'single', options: ['', '', ''], correct: 0 } as unknown as Partial<Question>)}
        >
          Change to multiple choice
        </button>
      </>
    );
  }

  const q = question as SingleChoice;
  const multi = question.kind === 'multi';
  const correct = correctIndices(question);

  function setOption(i: number, value: string): void {
    const options = [...q.options];
    options[i] = value;
    onPatch({ options } as Partial<Question>);
  }

  function addOption(): void {
    if (q.options.length >= MAX_OPTIONS) return;
    onPatch({ options: [...q.options, ''] } as Partial<Question>);
  }

  function removeOption(i: number): void {
    if (q.options.length <= MIN_OPTIONS) return;
    const options = q.options.filter((_, j) => j !== i);
    // Keep the answer on the same TEXT: deleting option B must not slide the answer
    // from C to B.
    const nextCorrect = multi
      ? correct.filter((c) => c !== i).map((c) => (c > i ? c - 1 : c))
      : correct[0] === i
        ? 0
        : correct[0] > i
          ? correct[0] - 1
          : correct[0];
    onPatch({ options, correct: nextCorrect } as unknown as Partial<Question>);
  }

  function moveOption(i: number, delta: number): void {
    const j = i + delta;
    if (j < 0 || j >= q.options.length) return;
    const options = [...q.options];
    [options[i], options[j]] = [options[j], options[i]];
    // …and the answer travels WITH the option it belongs to.
    const remap = (c: number) => (c === i ? j : c === j ? i : c);
    const nextCorrect = multi ? correct.map(remap).sort((a, b) => a - b) : remap(correct[0]);
    onPatch({ options, correct: nextCorrect } as unknown as Partial<Question>);
  }

  function markCorrect(i: number): void {
    if (!multi) {
      onPatch({ correct: i } as Partial<Question>);
      return;
    }
    const next = correct.includes(i) ? correct.filter((c) => c !== i) : [...correct, i].sort((a, b) => a - b);
    onPatch({ correct: next } as unknown as Partial<Question>);
  }

  return (
    <div className="cq-options">
      <div className="cq-options-head">
        <span>Click the circle to mark the correct answer</span>
        <Segmented
          label="Answer type"
          options={[
            { id: 'single', label: 'One answer' },
            { id: 'multi', label: 'Several' },
          ]}
          value={multi ? 'multi' : 'single'}
          onChange={(v) =>
            onPatch(
              v === 'multi'
                ? ({ kind: 'multi', correct } as unknown as Partial<Question>)
                : ({ kind: 'single', correct: correct[0] ?? 0 } as unknown as Partial<Question>),
            )
          }
        />
      </div>

      {q.options.map((option, i) => (
        <div key={i} className={`cq-option ${correct.includes(i) ? 'is-correct' : ''}`}>
          <button
            className="cq-optmark"
            role={multi ? 'checkbox' : 'radio'}
            aria-checked={correct.includes(i)}
            aria-label={`Mark option ${OPTION_LETTERS[i]} correct`}
            title="Mark correct"
            onClick={() => markCorrect(i)}
          >
            {OPTION_LETTERS[i]}
          </button>
          <textarea
            className="pv-input cq-grow one-line"
            value={option}
            rows={1}
            onChange={(e) => setOption(i, e.target.value)}
            placeholder={i === 0 ? 'The correct answer' : `Answer ${OPTION_LETTERS[i]} — plausible, but wrong`}
          />
          <span className="cq-option-tools">
            <button className="iconbtn" title="Move up" aria-label={`Move answer ${OPTION_LETTERS[i]} up`} disabled={i === 0} onClick={() => moveOption(i, -1)}>
              ↑
            </button>
            <button
              className="iconbtn"
              title="Move down"
              aria-label={`Move answer ${OPTION_LETTERS[i]} down`}
              disabled={i === q.options.length - 1}
              onClick={() => moveOption(i, 1)}
            >
              ↓
            </button>
            <button
              className="iconbtn"
              title="Remove"
              aria-label={`Remove answer ${OPTION_LETTERS[i]}`}
              disabled={q.options.length <= MIN_OPTIONS}
              onClick={() => removeOption(i)}
            >
              <TrashIcon size={13} />
            </button>
          </span>
        </div>
      ))}

      <div className="cq-options-foot">
        <button className="btn ghost" disabled={q.options.length >= MAX_OPTIONS} onClick={addOption}>
          <PlusIcon size={13} /> Add answer
        </button>
        {/* Said once, where the decision is made. The instinct to pad to four is strong,
            and the evidence is that the fourth option is usually a distractor nobody
            picks — which makes the question easier without making it fairer. */}
        {q.options.length === 3 && <span className="pv-note">Three answers is enough. Add a fourth only if it is genuinely tempting.</span>}
        {q.options.length >= MAX_OPTIONS && <span className="pv-note">{MAX_OPTIONS} is the most a card can hold and stay scannable.</span>}
      </div>
    </div>
  );
}

// ── per-question colour + motion overrides ──────────────────────────────────

/**
 * The narrow tier of the look: this question only.
 *
 * Every field has an explicit "Follow course" — and that is the default, so an author
 * who opens this tab and closes it again has changed nothing. Without it, a colour
 * input has no empty state (an `<input type=color>` always has a value), and "unset"
 * becomes unreachable once touched.
 */
function OverrideFields({
  course,
  overrides,
  onPatch,
}: {
  course: QuizCourse;
  overrides: QuestionOverrides | undefined;
  onPatch: (overrides: QuestionOverrides | undefined) => void;
}) {
  const o = overrides ?? {};
  const has = Object.keys(o).length > 0;

  /** Set or CLEAR one field. Clearing deletes the key rather than storing a null, so
   *  `resolveLook`'s `??` chain sees a genuine absence and falls through. */
  function set<K extends keyof QuestionOverrides>(key: K, value: QuestionOverrides[K] | undefined): void {
    const next: QuestionOverrides = { ...o };
    if (value === undefined) delete next[key];
    else next[key] = value;
    onPatch(Object.keys(next).length ? next : undefined);
  }

  return (
    <div className="cq-overrides">
      <div className="cq-overrides-head">
        <span>This question only</span>
        {has && (
          <button className="btn ghost" onClick={() => onPatch(undefined)}>
            Follow the course again
          </button>
        )}
      </div>

      <div className="cq-grid2">
        {(
          [
            ['brand', 'Accent', course.theme.brand],
            ['ink', 'Text', course.theme.ink],
            ['surface', 'Cards', course.theme.surface],
          ] as const
        ).map(([key, label, fallback]) => (
          <div key={key} className="cq-override">
            <span>{label}</span>
            <input type="color" value={o[key] ?? fallback} onChange={(e) => set(key, e.target.value)} aria-label={`${label} for this question`} />
            {o[key] && (
              <button className="cq-clear" onClick={() => set(key, undefined)} title="Follow the course">
                clear
              </button>
            )}
          </div>
        ))}

        <label className="pg-ctl">
          <span>Entrance</span>
          <select
            className="model-select"
            value={String(o.screenTransition ?? '')}
            onChange={(e) => set('screenTransition', (e.target.value || undefined) as QuestionOverrides['screenTransition'])}
          >
            <option value="">Follow course</option>
            <option value="auto">Auto</option>
            {QUIZ_TRANSITIONS.map((id) => (
              <option key={id} value={id}>
                {id}
              </option>
            ))}
          </select>
        </label>

        <label className="pg-ctl">
          <span>Answers appear</span>
          <select className="model-select" value={o.reveal ?? ''} onChange={(e) => set('reveal', (e.target.value || undefined) as QuestionOverrides['reveal'])}>
            <option value="">Follow course</option>
            <option value="stagger">One after another</option>
            <option value="instant">All at once</option>
          </select>
        </label>

        <label className="pg-ctl">
          <span>Feedback</span>
          <select className="model-select" value={o.feedback ?? ''} onChange={(e) => set('feedback', (e.target.value || undefined) as QuestionOverrides['feedback'])}>
            <option value="">Follow course</option>
            <option value="flash+ring">Flash and ring</option>
            <option value="flash">Flash</option>
            <option value="ring">Ring</option>
            <option value="shake">Shake</option>
            <option value="none">None</option>
          </select>
        </label>
      </div>

      <p className="pv-note">
        Use this sparingly. A question that looks different from its neighbours reads as a different kind of question — which is worth doing on
        purpose and confusing by accident.
      </p>
    </div>
  );
}
