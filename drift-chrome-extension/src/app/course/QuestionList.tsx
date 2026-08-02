// One unit's questions: create, import, edit, reorder, delete — and the same data as
// JSON at three scopes.
//
// AN AUTHOR ARRIVES IN ONE OF THREE STATES, and this screen has to serve all three
// without making any of them feel like the odd one out:
//
//   1. "I have a file of questions."   → Import, into THIS unit, no mapping needed.
//   2. "I have questions in my head."  → Add, by type, repeatedly, fast.
//   3. "These questions are wrong."    → Fix them in place.
//
// The first cut of this list served (3) well, (2) with a single append-only button, and
// (1) not at all — import was a course-level action that demanded a mapping table even
// when the target was one obvious unit. So the toolbar now leads with all three.
//
// FIVE DECISIONS WORTH NAMING:
//
//  1. ADD INSERTS AFTER THE SELECTED ROW, not at the end. Writing a follow-up to Q3 and
//     finding it at Q9 is a reorder you should not have had to do.
//  2. ADD IS TYPED. Multiple choice / true-false / select-several are created as
//     themselves; create-then-convert is a step that exists only because a menu didn't.
//  3. DELETE IS UNDOABLE. An editor holding 78 hand-typed questions with an
//     irreversible ⌫ is a data-loss hazard. The snapshot is the WHOLE list, so single
//     and bulk delete undo identically and the restored position cannot be wrong.
//  4. THE UNDO BAR OUTLIVES A TIMER. It clears on the next structural change, not after
//     N seconds — a countdown that expires while the author is still reading the row
//     they deleted is exactly when they needed it.
//  5. REORDER IS DISABLED WHILE FILTERING. "Move up" in a filtered list is ambiguous
//     (up past what?), and guessing is worse than saying so.

import { useEffect, useMemo, useRef, useState } from 'react';
import {
  DEFAULT_OPTION_COUNT,
  OPTION_LETTERS,
  correctIndices,
  newId,
  newQuestion,
  optionTexts,
  validateQuestion,
  type CourseUnit,
  type Question,
  type QuizCourse,
} from '../../core/quizCourse';
import { LAYOUT_INFO, autoLayout, questionShape } from '../../core/quizLayout';
import { parseQuestions, quizFromJson, quizToJson, sniffFormat } from '../../core/quizImport';
import { Segmented, Tabs, tabPanelId } from '../../ui/controls';
import { CheckCircleIcon, CopyIcon, PencilIcon, PlusIcon, ResetIcon, SearchIcon, TrashIcon, UploadIcon, WarningIcon } from '../../ui/icons';
import { clock } from '../../core/quizRuntime';
import { QuestionEditor } from './QuestionEditor';

const TABS = [
  { id: 'list', label: 'Questions' },
  { id: 'json', label: 'JSON' },
] as const;
type TabId = (typeof TABS)[number]['id'];

/** What a new question is. Typed at creation so nobody has to create-then-convert. */
const ADD_KINDS = [
  { id: 'single', label: 'Multiple choice', hint: 'One right answer out of several' },
  { id: 'true-false', label: 'True or false', hint: 'Two fixed answers' },
  { id: 'multi', label: 'Select several', hint: 'More than one right answer' },
] as const;
type AddKind = (typeof ADD_KINDS)[number]['id'];

export interface QuestionListProps {
  unit: CourseUnit;
  onChange: (unit: CourseUnit) => void;
  /** The whole course — the Design tab needs it for the "follow course" fallbacks, and
   *  the JSON tab needs it for the whole-course scope. */
  course: QuizCourse;
  onPreview?: (index: number) => void;
  onPickCue?: (index: number) => void;
}

export function QuestionList({ unit, onChange, course, onPreview, onPickCue }: QuestionListProps) {
  // The preview inside the editor needs to point at this unit's screen.
  const unitIndex = Math.max(0, course.units.findIndex((u) => u.id === unit.id));
  const [tab, setTab] = useState<TabId>('list');
  const [editing, setEditing] = useState<string | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [filter, setFilter] = useState('');
  const [addOpen, setAddOpen] = useState(false);
  const [importOpen, setImportOpen] = useState(false);
  /** The whole list as it was before the last destructive change. One level, which is
   *  the level that matters: the mistake you want back is the one you just made. */
  const [undoable, setUndoable] = useState<{ questions: Question[]; label: string } | null>(null);

  const questions = unit.quiz.questions;
  const filtering = filter.trim().length > 0;

  const visible = useMemo(() => {
    if (!filtering) return questions.map((q, i) => ({ q, i }));
    const needle = filter.trim().toLowerCase();
    return questions
      .map((q, i) => ({ q, i }))
      .filter(({ q }) => q.prompt.toLowerCase().includes(needle) || optionTexts(q).some((o) => o.toLowerCase().includes(needle)));
  }, [questions, filter, filtering]);

  const invalid = useMemo(() => questions.filter((q) => validateQuestion(q, unit).some((p) => p.level === 'blocker')), [questions, unit]);

  function commit(next: Question[], undo?: string): void {
    // Any structural change retires the undo offer — keeping it would let an author
    // "undo" past three edits they made since, restoring something they never meant.
    setUndoable(undo ? { questions, label: undo } : null);
    onChange({ ...unit, quiz: { ...unit.quiz, questions: next } });
  }

  function patchQuestion(id: string, patch: Partial<Question>): void {
    // Not a structural change, so the undo offer survives a typo fix.
    onChange({ ...unit, quiz: { ...unit.quiz, questions: questions.map((q) => (q.id === id ? ({ ...q, ...patch } as Question) : q)) } });
  }

  /** Where a new question goes: after the last SELECTED row, else at the end. */
  function insertionIndex(): number {
    if (!selected.size) return questions.length;
    const positions = questions.map((q, i) => (selected.has(q.id) ? i : -1)).filter((i) => i >= 0);
    return positions.length ? Math.max(...positions) + 1 : questions.length;
  }

  function add(kind: AddKind): void {
    const base = newQuestion('', DEFAULT_OPTION_COUNT);
    const q: Question =
      kind === 'true-false'
        ? { id: base.id, kind: 'true-false', prompt: '', correct: true }
        : kind === 'multi'
          ? { ...base, kind: 'multi', correct: [0] }
          : base;
    const at = insertionIndex();
    commit([...questions.slice(0, at), q, ...questions.slice(at)]);
    setEditing(q.id);
    setSelected(new Set([q.id]));
    setAddOpen(false);
    setFilter('');
  }

  function duplicate(ids: string[]): void {
    const next: Question[] = [];
    for (const q of questions) {
      next.push(q);
      // A NEW id: a duplicate is a different question, and sharing an id would make two
      // rows share one recorded answer.
      if (ids.includes(q.id)) next.push({ ...q, id: newId('q') } as Question);
    }
    commit(next);
  }

  function remove(ids: string[]): void {
    const label = ids.length === 1 ? 'Question deleted' : `${ids.length} questions deleted`;
    commit(
      questions.filter((q) => !ids.includes(q.id)),
      label,
    );
    setSelected(new Set());
    if (editing && ids.includes(editing)) setEditing(null);
  }

  function undo(): void {
    if (!undoable) return;
    onChange({ ...unit, quiz: { ...unit.quiz, questions: undoable.questions } });
    setUndoable(null);
  }

  function move(id: string, delta: number): void {
    const i = questions.findIndex((q) => q.id === id);
    const j = i + delta;
    if (i < 0 || j < 0 || j >= questions.length) return;
    const next = [...questions];
    [next[i], next[j]] = [next[j], next[i]];
    commit(next);
  }

  function toggleSelected(id: string, only = false): void {
    setSelected((prev) => {
      if (only) return new Set([id]);
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  /** Jump to the next question with a blocking problem, and open it. The point of a
   *  "2 need attention" counter is that it is a destination, not a statistic. */
  function goToNextProblem(): void {
    const current = editing ? questions.findIndex((q) => q.id === editing) : -1;
    const after = invalid.find((q) => questions.indexOf(q) > current) ?? invalid[0];
    if (!after) return;
    setFilter('');
    setEditing(after.id);
    setSelected(new Set([after.id]));
  }

  return (
    <div className="cq-questions">
      <Tabs className="pg-seg" idPrefix="cq-qtab" label="How to edit the questions" options={TABS} value={tab} onChange={setTab} />

      {tab === 'list' && (
        <div id={tabPanelId('cq-qtab', 'list')} role="tabpanel" aria-labelledby="cq-qtab-tab-list">
          {/* ── toolbar: count, attention, filter, import, add ── */}
          <div className="cq-qtoolbar">
            <span className="cq-qcount">
              {questions.length} question{questions.length === 1 ? '' : 's'}
            </span>
            {invalid.length > 0 && (
              <button className="cq-attention" onClick={goToNextProblem} title="Go to the next question that needs attention">
                <WarningIcon size={13} /> {invalid.length} need{invalid.length === 1 ? 's' : ''} attention
              </button>
            )}
            <span className="cq-spacer" />
            {questions.length > 4 && (
              <label className="cq-qsearch">
                <SearchIcon size={13} />
                <input value={filter} onChange={(e) => setFilter(e.target.value)} placeholder="Filter" aria-label="Filter questions" />
              </label>
            )}
            <button className="btn ghost" onClick={() => setImportOpen(true)}>
              <UploadIcon size={13} /> Import
            </button>
            <div className="cq-addmenu">
              <button className="btn" aria-expanded={addOpen} aria-haspopup="menu" onClick={() => setAddOpen((v) => !v)}>
                <PlusIcon size={13} /> Add
              </button>
              {addOpen && (
                <div className="cq-menu" role="menu">
                  {ADD_KINDS.map((k) => (
                    <button key={k.id} role="menuitem" className="cq-menuitem" onClick={() => add(k.id)}>
                      <strong>{k.label}</strong>
                      <small>{k.hint}</small>
                    </button>
                  ))}
                </div>
              )}
            </div>
          </div>

          {/* ── bulk bar, only when a selection exists ── */}
          {selected.size > 0 && (
            <div className="cq-bulkbar">
              <span>{selected.size} selected</span>
              <button className="btn ghost" onClick={() => duplicate([...selected])}>
                <CopyIcon size={13} /> Duplicate
              </button>
              <button className="btn ghost" onClick={() => remove([...selected])}>
                <TrashIcon size={13} /> Delete
              </button>
              <button className="btn ghost" onClick={() => setSelected(new Set())}>
                Clear
              </button>
            </div>
          )}

          {questions.length === 0 ? (
            <EmptyQuestions onAdd={() => add('single')} onImport={() => setImportOpen(true)} />
          ) : visible.length === 0 ? (
            <div className="cq-empty">
              <p>No question matches “{filter}”.</p>
              <button className="btn ghost" onClick={() => setFilter('')}>
                Clear filter
              </button>
            </div>
          ) : (
            <ol className="cq-qlist">
              {visible.map(({ q, i }) => (
                <QuestionRow
                  key={q.id}
                  index={i}
                  total={questions.length}
                  question={q}
                  unit={unit}
                  course={course}
                  unitIndex={unitIndex}
                  editing={editing === q.id}
                  selected={selected.has(q.id)}
                  reorderable={!filtering}
                  onToggleSelected={(only) => toggleSelected(q.id, only)}
                  onEdit={() => setEditing(editing === q.id ? null : q.id)}
                  onClose={() => setEditing(null)}
                  onPatch={(patch) => patchQuestion(q.id, patch)}
                  onDuplicate={() => duplicate([q.id])}
                  onRemove={() => remove([q.id])}
                  onMove={(d) => move(q.id, d)}
                  onPreview={onPreview ? () => onPreview(i) : undefined}
                  onPickCue={onPickCue ? () => onPickCue(i) : undefined}
                />
              ))}
            </ol>
          )}

          {filtering && questions.length > visible.length && (
            <p className="pv-note">
              Showing {visible.length} of {questions.length}. Reordering is off while filtering — clear the filter to move questions.
            </p>
          )}

          {/* ── undo ── */}
          {undoable && (
            <div className="cq-undobar" role="status">
              <span>{undoable.label}</span>
              <button className="btn ghost" onClick={undo}>
                <ResetIcon size={13} /> Undo
              </button>
              <button className="iconbtn" aria-label="Dismiss" onClick={() => setUndoable(null)}>
                ×
              </button>
            </div>
          )}
        </div>
      )}

      {tab === 'json' && (
        <div id={tabPanelId('cq-qtab', 'json')} role="tabpanel" aria-labelledby="cq-qtab-tab-json">
          <JsonView unit={unit} course={course} onChange={onChange} editingId={editing} />
        </div>
      )}

      {importOpen && (
        <ImportIntoUnit
          unit={unit}
          onClose={() => setImportOpen(false)}
          onApply={(imported, mode) => {
            commit(mode === 'replace' ? imported : [...questions, ...imported], mode === 'replace' ? 'Questions replaced' : undefined);
            setImportOpen(false);
          }}
        />
      )}
    </div>
  );
}

// ── empty state ─────────────────────────────────────────────────────────────

/** The empty state OFFERS THE TWO PATHS rather than describing the problem. "No
 *  questions yet" alone leaves the author to go hunting for the button. */
function EmptyQuestions({ onAdd, onImport }: { onAdd: () => void; onImport: () => void }) {
  return (
    <div className="cq-empty">
      <p>This section has no questions yet, so it cannot be published. Write the first one, or bring in a set you already have.</p>
      <div className="cq-addrow">
        <button className="btn" onClick={onAdd}>
          <PlusIcon size={14} /> Write a question
        </button>
        <button className="btn ghost" onClick={onImport}>
          <UploadIcon size={14} /> Import questions
        </button>
      </div>
    </div>
  );
}

// ── one row ─────────────────────────────────────────────────────────────────

interface RowProps {
  index: number;
  total: number;
  question: Question;
  unit: CourseUnit;
  course: QuizCourse;
  unitIndex: number;
  editing: boolean;
  selected: boolean;
  reorderable: boolean;
  onToggleSelected: (only: boolean) => void;
  onEdit: () => void;
  onClose: () => void;
  onPatch: (patch: Partial<Question>) => void;
  onDuplicate: () => void;
  onRemove: () => void;
  onMove: (delta: number) => void;
  onPreview?: () => void;
  onPickCue?: () => void;
}

function QuestionRow({
  index,
  total,
  question,
  unit,
  course,
  unitIndex,
  editing,
  selected,
  reorderable,
  onToggleSelected,
  onEdit,
  onClose,
  onPatch,
  onDuplicate,
  onRemove,
  onMove,
  onPreview,
  onPickCue,
}: RowProps) {
  const problems = useMemo(() => validateQuestion(question, unit), [question, unit]);
  const blockers = problems.filter((p) => p.level === 'blocker');
  const options = optionTexts(question);
  const correct = correctIndices(question);
  const auto = autoLayout(question);
  const shape = questionShape(question);
  const rowRef = useRef<HTMLLIElement>(null);

  // Bring a row opened from elsewhere (the "needs attention" jump) into view. Without
  // this, jumping to question 34 of 78 looks like nothing happened.
  useEffect(() => {
    if (editing) rowRef.current?.scrollIntoView?.({ block: 'nearest' });
  }, [editing]);

  return (
    <li ref={rowRef} className={`cq-qrow ${editing ? 'editing' : ''} ${selected ? 'selected' : ''} ${blockers.length ? 'invalid' : ''}`}>
      <div className="cq-qsummary">
        <input
          type="checkbox"
          className="cq-qcheck"
          checked={selected}
          aria-label={`Select question ${index + 1}`}
          onChange={() => onToggleSelected(false)}
        />
        <button
          className="cq-qopen"
          aria-expanded={editing}
          onClick={() => {
            onToggleSelected(true);
            onEdit();
          }}
          onKeyDown={(e) => {
            if (e.key === 'F2') {
              e.preventDefault();
              onEdit();
            } else if (e.altKey && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) {
              e.preventDefault();
              if (reorderable) onMove(e.key === 'ArrowUp' ? -1 : 1);
            }
          }}
        >
          <span className="cq-qn">Q{index + 1}</span>
          <span className="cq-qtext">{question.prompt || <em>Untitled question</em>}</span>
          <span className="cq-qmeta">
            {blockers.length > 0 ? (
              <span className="cq-flag err" title={blockers.map((p) => p.message).join('\n')}>
                <WarningIcon size={13} /> {blockers.length}
              </span>
            ) : (
              <span className="cq-flag ok" title="Ready">
                <CheckCircleIcon size={13} />
              </span>
            )}
            <span className="cq-chip" title="Correct answer">
              {question.kind === 'true-false' ? (question.correct ? 'True' : 'False') : correct.map((i) => OPTION_LETTERS[i]).join('')}
            </span>
            <span className="cq-chip subtle" title={`${shape} · ${LAYOUT_INFO[question.layout ?? auto].label} layout`}>
              {options.length} opt
            </span>
            {question.media && (
              <span className="cq-chip subtle" title="Has a picture">
                img
              </span>
            )}
            {question.cue && (
              <span className="cq-chip subtle" title="Rewatch point">
                {clock(question.cue.start)}
              </span>
            )}
          </span>
        </button>
        <span className="cq-qactions">
          <button className="iconbtn" title="Edit (F2)" aria-label={`Edit question ${index + 1}`} onClick={onEdit}>
            <PencilIcon size={14} />
          </button>
          <button className="iconbtn" title="Duplicate" aria-label={`Duplicate question ${index + 1}`} onClick={onDuplicate}>
            <CopyIcon size={14} />
          </button>
          <button className="iconbtn" title="Delete" aria-label={`Delete question ${index + 1}`} onClick={onRemove}>
            <TrashIcon size={14} />
          </button>
        </span>
      </div>

      {editing && (
        <QuestionEditor
          question={question}
          index={index}
          total={total}
          course={course}
          unit={unit}
          unitIndex={unitIndex}
          onPatch={onPatch}
          onMove={onMove}
          onClose={onClose}
          onPreview={onPreview}
          onPickCue={onPickCue}
        />
      )}
    </li>
  );
}

// ── import into this unit ───────────────────────────────────────────────────

/**
 * Import straight into ONE unit.
 *
 * The course-level importer exists for a multi-quiz bank and asks you to confirm a
 * mapping, which is right when the target is ambiguous. Here it is not: you opened this
 * section, so these questions go in this section. Asking for a mapping table anyway
 * would be ceremony.
 *
 * Two modes, and the destructive one is not the default: APPEND adds to what is there;
 * REPLACE swaps it — and is undoable, because it is a delete wearing a different word.
 */
function ImportIntoUnit({
  unit,
  onClose,
  onApply,
}: {
  unit: CourseUnit;
  onClose: () => void;
  onApply: (questions: Question[], mode: 'append' | 'replace') => void;
}) {
  const [text, setText] = useState('');
  const [mode, setMode] = useState<'append' | 'replace'>('append');
  const fileRef = useRef<HTMLInputElement>(null);

  const parsed = useMemo(() => (text.trim() ? parseQuestions(text) : null), [text]);
  const found = parsed?.quizzes.flatMap((q) => q.questions) ?? [];
  const format = text.trim() ? sniffFormat(text) : null;

  return (
    <div className="cq-modal" role="dialog" aria-modal="true" aria-label={`Import questions into ${unit.title || 'this section'}`}>
      <div className="cq-modal-inner">
        <div className="cq-modal-head">
          <h4>Import into “{unit.title || 'this section'}”</h4>
          <button className="iconbtn" aria-label="Close" onClick={onClose}>
            ×
          </button>
        </div>
        <div className="cq-modal-body">
          <p className="pv-note">
            Paste a question bank, CSV, GIFT, Aiken or Moodle XML — or choose a file. The format is detected from the content, so you do not have
            to say which it is.
          </p>

          <input
            ref={fileRef}
            type="file"
            accept=".json,.csv,.tsv,.txt,.xml,.gift"
            hidden
            onChange={(e) => {
              const file = e.target.files?.[0];
              e.target.value = '';
              if (!file) return;
              const reader = new FileReader();
              reader.onload = () => setText(String(reader.result ?? ''));
              reader.readAsText(file);
            }}
          />
          <button className="btn ghost" onClick={() => fileRef.current?.click()}>
            <UploadIcon size={13} /> Choose a file
          </button>

          <textarea
            className="pg-textarea cq-jsonarea"
            spellCheck={false}
            value={text}
            aria-label="Questions to import"
            onChange={(e) => setText(e.target.value)}
            placeholder={'Paste here. For example:\n\nWhere is it based?\nA. Regina\nB. Winnipeg\nANSWER: B'}
          />

          {/* The count is live as you paste — "did it understand my file?" is answered
              before you commit, not after. */}
          {parsed && (
            <p className={`pv-note ${found.length ? '' : 'cq-note-warn'}`}>
              {found.length ? (
                <>
                  <CheckCircleIcon size={13} /> {found.length} question{found.length === 1 ? '' : 's'} read as {format}
                  {parsed.counts.skipped > 0 && ` · ${parsed.counts.skipped} skipped`}
                </>
              ) : (
                <>
                  <WarningIcon size={13} /> Nothing recognised yet.
                </>
              )}
            </p>
          )}

          {parsed && parsed.problems.length > 0 && (
            <details className="cq-details">
              <summary>
                {parsed.problems.length} problem{parsed.problems.length === 1 ? '' : 's'}
              </summary>
              <ul className="cq-problems">
                {parsed.problems.map((p, i) => (
                  <li key={i} className={p.severity === 'skipped' ? 'blocker' : 'warning'}>
                    {p.message}
                  </li>
                ))}
              </ul>
            </details>
          )}

          {unit.quiz.questions.length > 0 && (
            <Segmented
              label="What to do with the questions already here"
              options={[
                { id: 'append', label: `Keep the ${unit.quiz.questions.length} already here` },
                { id: 'replace', label: 'Replace them' },
              ]}
              value={mode}
              onChange={setMode}
            />
          )}
        </div>
        <div className="cq-modal-foot">
          <button className="btn ghost" onClick={onClose}>
            Cancel
          </button>
          <button className="btn" disabled={!found.length} onClick={() => onApply(found, mode)}>
            {mode === 'replace' ? 'Replace with' : 'Add'} {found.length || ''} question{found.length === 1 ? '' : 's'}
          </button>
        </div>
      </div>
    </div>
  );
}

// ── the JSON view, at three scopes ──────────────────────────────────────────

const SCOPES = [
  { id: 'question', label: 'This question' },
  { id: 'quiz', label: 'This section' },
  { id: 'course', label: 'Whole course' },
] as const;
type Scope = (typeof SCOPES)[number]['id'];

/**
 * The same data as text, at the scope you are thinking at.
 *
 * THREE SCOPES, because "show me the JSON" means three different things depending on
 * what you are doing: checking one question's shape, power-editing a section's set, or
 * reviewing the whole course before it goes out.
 *
 * The question and section scopes are EDITABLE — that is the point of a JSON view. The
 * whole-course scope is READ-ONLY, deliberately: it carries video references, stored
 * media ids and a content hash, and hand-editing those in a textarea is a way to produce
 * a course that looks fine and cannot play. Reviewing is what it is for; Export writes
 * the file.
 *
 * IT RE-SEEDS WHENEVER THE MODEL MOVES, which is the two-way half of the sync: an edit
 * made in the list tab shows up here immediately instead of the two views telling
 * different stories.
 */
function JsonView({
  unit,
  course,
  onChange,
  editingId,
}: {
  unit: CourseUnit;
  course: QuizCourse;
  onChange: (unit: CourseUnit) => void;
  editingId: string | null;
}) {
  const [scope, setScope] = useState<Scope>('quiz');
  const [text, setText] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [applied, setApplied] = useState(false);

  const focusId = editingId ?? unit.quiz.questions[0]?.id ?? null;
  const focused = unit.quiz.questions.find((q) => q.id === focusId) ?? null;

  /** What the current scope's text SHOULD be, from the model. */
  const canonical = useMemo(() => {
    if (scope === 'question') return focused ? JSON.stringify(focused, null, 2) : '';
    if (scope === 'quiz') return quizToJson(unit.quiz);
    return JSON.stringify(course, null, 2);
  }, [scope, focused, unit.quiz, course]);

  const lastCanonical = useRef('');
  useEffect(() => {
    if (canonical !== lastCanonical.current) {
      lastCanonical.current = canonical;
      setText(canonical);
      setError(null);
    }
  }, [canonical]);

  const readOnly = scope === 'course';

  function apply(): void {
    if (readOnly) return;
    if (scope === 'quiz') {
      const parsed = quizFromJson(text, unit.title);
      if (!parsed.quiz) {
        setError(parsed.error);
        return;
      }
      lastCanonical.current = quizToJson(parsed.quiz);
      onChange({ ...unit, quiz: parsed.quiz });
    } else {
      let one: Question;
      try {
        one = JSON.parse(text) as Question;
      } catch (e) {
        setError(e instanceof Error ? e.message : String(e));
        return;
      }
      if (!one || typeof one !== 'object' || typeof one.prompt !== 'string') {
        setError('Expected a question object with a "prompt".');
        return;
      }
      // An id in the text wins if present (so a deliberate re-id is possible); otherwise
      // the row keeps the one it had, and its recorded answers stay attached.
      const id = one.id || focusId;
      if (!id) {
        setError('That question has no id, and there is no row to apply it to.');
        return;
      }
      onChange({ ...unit, quiz: { ...unit.quiz, questions: unit.quiz.questions.map((q) => (q.id === focusId ? ({ ...one, id } as Question) : q)) } });
    }
    setError(null);
    setApplied(true);
    window.setTimeout(() => setApplied(false), 1600);
  }

  return (
    <div className="cq-json">
      <Segmented label="How much to show" options={SCOPES} value={scope} onChange={setScope} />

      <p className="pv-note">
        {scope === 'question' && 'One question, exactly as stored — including its layout, answer style and rewatch point.'}
        {scope === 'quiz' &&
          'Every question in this section — this is the data structure. Add an object to create a question, delete one to remove it, reorder to reorder. Ids are kept, so recorded answers stay attached.'}
        {scope === 'course' &&
          'The whole course, for review — sections, video references, gating, theme and the content version. Read-only; use Export to get the file.'}
      </p>

      <textarea
        className="pg-textarea cq-jsonarea"
        spellCheck={false}
        readOnly={readOnly}
        value={text}
        aria-label={`Course JSON, ${scope} scope`}
        onChange={(e) => {
          setText(e.target.value);
          setError(null);
        }}
        onKeyDown={(e) => {
          if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
            e.preventDefault();
            apply();
          }
        }}
      />

      <div className="cq-json-foot">
        {!readOnly && (
          <>
            <button className="btn" onClick={apply}>
              Apply
            </button>
            <button
              className="btn ghost"
              onClick={() => {
                setText(canonical);
                setError(null);
              }}
            >
              Revert
            </button>
          </>
        )}
        <button className="btn ghost" onClick={() => void navigator.clipboard?.writeText(text).catch(() => {})}>
          <CopyIcon size={13} /> Copy
        </button>
        {applied && (
          <span className="cq-flag ok">
            <CheckCircleIcon size={14} /> Applied
          </span>
        )}
        {error && (
          <span className="cq-flag err" role="alert">
            <WarningIcon size={14} /> {error}
          </span>
        )}
      </div>
    </div>
  );
}
