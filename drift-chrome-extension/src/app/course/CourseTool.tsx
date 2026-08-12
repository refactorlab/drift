// TRAINING COURSE — the studio.
//
// A course is one repeating pair: a video, then its questions, then the next. That
// sentence is the whole information architecture of this screen, and it is why there
// is no top-level "Quizzes" step: questions belong to a unit, so they are edited
// inside the unit. A separate quiz list would say quizzes exist independently of
// videos, which is exactly the misconception the 1:1 rule exists to prevent.
//
// FIVE STEPS, in the order the work actually happens:
//   ① Sections — the pairs. Both halves visible on one row (§7.6 of the spec), so a
//     missing half is visible without opening anything.
//   ② Welcome  — the copy on the screen before the first video. A step of its own and
//     not a Design tab, because it is WORDS a learner reads: the moment it sits beside
//     the colour pickers it starts being treated as decoration. See CoverEditor.
//   ③ Design   — colours, motion, and how the iteration is displayed.
//   ④ Readiness — every blocker, each one clickable.
//   ⑤ Publish  — "Start quiz with the videos" (the real thing, in a tab) and export.
//
// NOTHING IS GENERATED HERE. No model, no speech synthesis, no transcription. Videos
// are uploaded or picked from the presentation library; questions are imported or
// typed. That is what makes this tool instant, offline and deterministic — and why a
// compliance quiz built with it contains only sentences a person wrote.
//
// EDITS ARE STAGED. Opening a course to look at it never changes it: every edit lands
// in a draft within ~700ms, and the library card only moves on ⌘S.

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  DEFAULT_THEME,
  newCourse,
  newUnit,
  questionCount,
  readiness,
  touchCourse,
  unitDuration,
  type CourseUnit,
  type QuizCourse,
  type VideoRef,
} from '../../core/quizCourse';
import { OPTION_STYLES, OPTION_STYLE_INFO, ALL_QUESTION_LAYOUTS, LAYOUT_INFO } from '../../core/quizLayout';
import { QUIZ_TRANSITIONS } from '../../core/quizMotion';
import {
  applyQuizPreset,
  findPreset,
  matchesPreset,
  themeContrastProblems,
  type ContrastCheck,
} from '../../core/quizThemes';
import { ThemeGallery } from './ThemeGallery';
import { IMPORT_FORMATS, parseQuestions, proposeMapping, sniffFormat, toQuizBank, unmappedQuizzes, type ImportResult, type QuizUnitMapping } from '../../core/quizImport';
import { probeVideoFile, probeWarnings, convertToPlayable } from '../../core/mediaProbe';
import { parseCaptions, parseChapters, chaptersToClips } from '../../core/captions';
import {
  MAX_COURSES,
  deleteCourse,
  getCourseIndex,
  getCurrentCourseId,
  openCourse,
  putMedia,
  saveCourse,
  saveDraft,
  setCurrentCourseId,
  storageEstimate,
  type CourseIndexEntry,
} from '../../state/courseStore';
import { getIndex as getDeckIndex, type DeckIndexEntry } from '../../state/presentationStore';
import { saveTextFile } from '../../core/saveFile';
import { exportCoursePackage, importCoursePackage, type TransferProgress } from '../../state/courseTransfer';
import { PACKAGE_EXTENSION, planPackage } from '../../core/coursePackage';
import { Segmented, Tabs, tabPanelId, ProgressBar, Toggle } from '../../ui/controls';
import { CoverEditor } from './CoverEditor';
import {
  CheckCircleIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  CloseIcon,
  DownloadIcon,
  FilmIcon,
  PlayIcon,
  PlusIcon,
  PresentationIcon,
  QuizIcon,
  TrashIcon,
  UploadIcon,
  WarningIcon,
} from '../../ui/icons';
import { QuestionList } from './QuestionList';
import { ImageField } from './ImageField';
import { CoursePreview } from './CoursePreview';
import { clock } from '../../core/quizRuntime';

/** Debounce before an edit reaches the draft store. Long enough that typing does not
 *  thrash IndexedDB, short enough that a closed side panel cannot lose a sentence. */
const DRAFT_DEBOUNCE_MS = 700;

type SourceMode = 'files' | 'chapters';

export function CourseTool() {
  const [course, setCourse] = useState<QuizCourse | null>(null);
  const [library, setLibrary] = useState<CourseIndexEntry[]>([]);
  const [libraryOpen, setLibraryOpen] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [savedAt, setSavedAt] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [editingUnit, setEditingUnit] = useState<string | null>(null);
  const [previewAt, setPreviewAt] = useState<{ unitIndex: number; screen: 'quiz' | 'video' | 'cover' | 'results'; questionIndex?: number } | null>(null);
  const [sourceMode, setSourceMode] = useState<SourceMode>('files');
  const [importState, setImportState] = useState<{ result: ImportResult; mapping: QuizUnitMapping[] } | null>(null);
  const [pressure, setPressure] = useState<number>(0);
  const [transfer, setTransfer] = useState<TransferProgress | null>(null);

  const draftTimer = useRef<number | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const questionsInput = useRef<HTMLInputElement>(null);
  const packageInput = useRef<HTMLInputElement>(null);

  const check = useMemo(() => (course ? readiness(course) : null), [course]);

  // ── boot: restore the course you were on ──
  useEffect(() => {
    void (async () => {
      const [entries, currentId, est] = await Promise.all([getCourseIndex(), getCurrentCourseId(), storageEstimate()]);
      setLibrary(entries);
      if (est) setPressure(est.fraction);
      if (currentId) {
        const opened = await openCourse(currentId);
        if (opened) {
          // A draft is the unsaved edit — restoring it is what makes a closed side
          // panel non-destructive.
          setCourse(opened.draft?.course ?? opened.course);
          setDirty(Boolean(opened.draft));
          setSavedAt(opened.course.updatedAt);
          return;
        }
      }
      setLibraryOpen(entries.length > 0);
    })();
  }, []);

  // ── every edit goes through here ──
  /** Pure: it only produces the next course. The draft write is a consequence, handled by
   *  the effect below — a `setState` updater that also sets other state and starts a
   *  timer runs twice under StrictMode and schedules two of them. */
  const patch = useCallback((fn: (c: QuizCourse) => QuizCourse) => {
    setCourse((c) => (c ? fn(c) : c));
    setDirty(true);
  }, []);

  // Debounced draft write, driven by the course itself. `savedRef` holds what is already
  // committed so a fresh open (or a Save) does not immediately re-write a draft.
  const savedRef = useRef<QuizCourse | null>(null);
  useEffect(() => {
    if (!course || course === savedRef.current) return;
    if (draftTimer.current) window.clearTimeout(draftTimer.current);
    draftTimer.current = window.setTimeout(() => void saveDraft(course).catch(() => {}), DRAFT_DEBOUNCE_MS);
    return () => {
      if (draftTimer.current) window.clearTimeout(draftTimer.current);
    };
  }, [course]);

  const save = useCallback(async () => {
    if (!course) return;
    const stamped = touchCourse(course, Date.now());
    const entries = await saveCourse(stamped, readiness(stamped).readyUnits);
    savedRef.current = stamped;
    setCourse(stamped);
    setLibrary(entries);
    setDirty(false);
    setSavedAt(stamped.updatedAt);
  }, [course]);

  // ⌘S saves, ⌘⏎ runs. Registered on the window rather than a form so it works
  // wherever focus happens to be in a long panel.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!(e.metaKey || e.ctrlKey)) return;
      if (e.key === 's') {
        e.preventDefault();
        void save();
      } else if (e.key === 'Enter') {
        e.preventDefault();
        void openLearnerRun();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
    // `openLearnerRun` is deliberately not a dep: it closes over `course`, which is
    // already listed, and adding it would re-register the listener on every keystroke.
  }, [save, course, dirty]);

  // ── THE BUTTON: open the real course in a tab ──
  /**
   * "Start quiz with the videos."
   *
   * Saves the draft FIRST, then opens the player at `#draft=<id>` — so the tab plays
   * exactly what is on screen, including edits that have not been committed with ⌘S.
   * Opening the saved payload instead would make every unsaved change appear to do
   * nothing, which is the single most confusing thing a preview can do.
   *
   * `preview=1` is deliberate even though the author is "running it for real": this
   * run must not write a completion record, or the compliance log fills up with the
   * author testing their own quiz.
   */
  const openLearnerRun = useCallback(async () => {
    if (!course) return;
    if (!course.units.length) {
      setError('Add a section first — a course needs at least one video and its questions.');
      return;
    }
    setError(null);
    await saveDraft(course).catch(() => {});
    const url = `${chromeUrl('src/course/index.html')}#draft=${encodeURIComponent(course.id)}&preview=1`;
    if (typeof chrome !== 'undefined' && chrome.tabs?.create) chrome.tabs.create({ url });
    else window.open(url, '_blank');
  }, [course]);

  // ── units ──
  function addUnitFromVideo(video: VideoRef, title: string, poster?: string): void {
    patch((c) => {
      const unit = newUnit(title || `${cap(c.display.videoLabel)} ${c.units.length + 1}`, video);
      unit.poster = poster;
      unit.quiz.topic = unit.title;
      return { ...c, units: [...c.units, unit] };
    });
  }

  function updateUnit(next: CourseUnit): void {
    patch((c) => ({ ...c, units: c.units.map((u) => (u.id === next.id ? next : u)) }));
  }

  function removeUnit(id: string): void {
    patch((c) => ({ ...c, units: c.units.filter((u) => u.id !== id) }));
    if (editingUnit === id) setEditingUnit(null);
  }

  function moveUnit(id: string, delta: number): void {
    patch((c) => {
      const i = c.units.findIndex((u) => u.id === id);
      const j = i + delta;
      if (i < 0 || j < 0 || j >= c.units.length) return c;
      const units = [...c.units];
      [units[i], units[j]] = [units[j], units[i]];
      return { ...c, units };
    });
  }

  /** Videos in. Multi-select becomes one unit each, in filename order — a numeric
   *  prefix (`01-…`) is respected because that is how people name section files. */
  async function onVideoFiles(files: File[]): Promise<void> {
    if (!course) return;
    setError(null);
    const sorted = [...files].sort((a, b) => a.name.localeCompare(b.name, 'en', { numeric: true }));
    for (const [i, file] of sorted.entries()) {
      setBusy(`Checking ${file.name} (${i + 1} of ${sorted.length})…`);
      let probe = await probeVideoFile(file, file.name);
      let blob: Blob = file;

      if (!probe.ok && probe.convertible) {
        setBusy(`Converting ${file.name}…`);
        const converted = await convertToPlayable(file, file.name, (p) =>
          setBusy(`Converting ${file.name}${p.fraction != null ? ` · ${Math.round(p.fraction * 100)}%` : '…'}`),
        );
        if ('error' in converted) {
          setError(`${file.name}: ${probe.reason} ${converted.error}`);
          continue;
        }
        blob = converted.blob;
        probe = await probeVideoFile(converted.blob, converted.name);
      }

      if (!probe.ok) {
        setError(`${file.name}: ${probe.reason ?? 'could not be read.'}`);
        continue;
      }

      const mediaId = `m_${Date.now().toString(36)}_${i}`;
      await putMedia({
        id: mediaId,
        blob,
        name: file.name,
        mime: probe.mime || blob.type,
        bytes: blob.size,
        duration: probe.duration,
        width: probe.width,
        height: probe.height,
        hasAudio: probe.hasAudio,
      });

      const ref: VideoRef = {
        kind: 'stored',
        mediaId,
        name: file.name,
        mime: probe.mime || blob.type,
        bytes: blob.size,
        duration: probe.duration,
        width: probe.width,
        height: probe.height,
        hasAudio: probe.hasAudio,
      };

      if (sourceMode === 'chapters' && sorted.length === 1) {
        // One long recording: keep it as a single unit for now and let the author
        // import chapters, which splits it. Splitting on upload would guess.
        addUnitFromVideo(ref, stripExt(file.name), probe.poster);
      } else {
        addUnitFromVideo(ref, stripExt(file.name), probe.poster);
      }

      const warnings = probeWarnings(probe);
      if (warnings.length) setError(`${file.name}: ${warnings.map((w) => w.message).join(' ')}`);
    }
    setBusy(null);
    const est = await storageEstimate();
    if (est) setPressure(est.fraction);
  }

  /** Chapters split ONE unit into many, gaplessly. */
  async function importChapters(unitId: string, text: string, fileName: string): Promise<void> {
    if (!course) return;
    const unit = course.units.find((u) => u.id === unitId);
    if (!unit || !unit.video || unit.video.kind === 'embed') return;
    const parsed = parseChapters(text, fileName);
    const duration = unit.clip ? unit.clip.end : unit.video.kind === 'stored' || unit.video.kind === 'deck' ? unit.video.duration : 0;
    const clips = chaptersToClips(parsed.cues, duration || 0);
    if (clips.length < 2) {
      setError('That chapter list produced fewer than two sections — check the timestamps.');
      return;
    }
    patch((c) => {
      const i = c.units.findIndex((u) => u.id === unitId);
      const made = clips.map((clipRange, n) => {
        const u = newUnit(clipRange.title || `${cap(c.display.videoLabel)} ${n + 1}`, unit.video);
        u.clip = { start: clipRange.start, end: clipRange.end };
        u.quiz.topic = u.title;
        u.poster = n === 0 ? unit.poster : undefined;
        u.captions = unit.captions;
        return u;
      });
      return { ...c, units: [...c.units.slice(0, i), ...made, ...c.units.slice(i + 1)] };
    });
    if (parsed.problems.length) setError(parsed.problems.join(' '));
  }

  /** Questions in. Never applied blind: the mapping table is confirmed first, because
   *  an off-by-one between quiz k and unit k is invisible and catastrophic. */
  function onQuestionsFile(text: string, fileName: string): void {
    if (!course) return;
    const result = parseQuestions(text, sniffFormat(text, fileName), fileName);
    if (!result.quizzes.length) {
      setError(result.problems[0]?.message ?? 'No questions found in that file.');
      return;
    }
    setError(null);
    setImportState({ result, mapping: proposeMapping(course.units, result.quizzes) });
  }

  function applyImport(): void {
    if (!course || !importState) return;
    const { result, mapping } = importState;
    patch((c) => ({
      ...c,
      units: c.units.map((unit) => {
        const row = mapping.find((m) => m.unitId === unit.id);
        if (!row || row.quizIndex == null) return unit;
        const quiz = result.quizzes[row.quizIndex];
        // The quiz's own id and gating stay with the UNIT; only the content arrives,
        // so re-importing a corrected bank does not reset a per-unit gating override.
        return { ...unit, quiz: { ...unit.quiz, topic: quiz.topic || unit.title, questions: quiz.questions } };
      }),
    }));
    setImportState(null);
  }

  /**
   * Write the whole course to one shareable file.
   *
   * Saved FIRST. The package is built from the committed course, so exporting mid-edit would
   * hand somebody a file that does not match what is on screen — and a shared file is the
   * one artefact you cannot correct after the fact.
   */
  async function shareAsFile(): Promise<void> {
    if (!course) return;
    setError(null);
    const stamped = touchCourse(course, Date.now());
    await saveCourse(stamped, readiness(stamped).readyUnits);
    savedRef.current = stamped;
    setCourse(stamped);
    setDirty(false);
    setSavedAt(stamped.updatedAt);

    try {
      const result = await exportCoursePackage(stamped, setTransfer);
      if (!result.cancelled && result.problems.length) setError(`Exported, with notes: ${result.problems.join(' ')}`);
    } catch (e) {
      setError(`Could not write the course file: ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setTransfer(null);
    }
  }

  /** Read a shared file and add it as a NEW course. Nothing existing is touched. */
  async function importFromFile(file: File): Promise<void> {
    setError(null);
    try {
      const result = await importCoursePackage(file, setTransfer);
      if (!result.ok || !result.course) {
        setError(result.error ?? 'That file could not be imported.');
        return;
      }
      setCourse(result.course);
      setDirty(false);
      setSavedAt(result.course.updatedAt);
      setLibrary(await getCourseIndex());
      setLibraryOpen(false);
      if (result.problems.length) setError(`Imported, with notes: ${result.problems.join(' ')}`);
    } catch (e) {
      setError(`Could not read that course file: ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setTransfer(null);
    }
  }

  /** The hidden input every import path shares, so drop/browse cannot drift. */
  const packagePicker = (
    <input
      ref={packageInput}
      type="file"
      accept={`${PACKAGE_EXTENSION},.zip`}
      hidden
      onChange={(e) => {
        const file = e.target.files?.[0];
        e.target.value = '';
        if (file) void importFromFile(file);
      }}
    />
  );

  // ── render ──
  if (!course) {
    return (
      <div className="pg-panel">
        <p className="pg-lede">
          Build a <strong>video + quiz</strong> course: each section plays a video, then its own questions — and the next section stays locked
          until every one is answered correctly. Nothing is generated: you bring the videos and the questions.
        </p>
        {library.length > 0 && <CourseLibrary entries={library} onOpen={(id) => void openFromLibrary(id)} onDelete={(id) => void removeFromLibrary(id)} />}
        {packagePicker}
        <button
          className="btn block pg-generate"
          onClick={() => {
            const created = newCourse('Untitled training', Date.now());
            setCourse(created);
            setLibraryOpen(false);
          }}
        >
          <PlusIcon size={15} /> New training course
        </button>
        {/* The other way in: somebody sent you a course. Given equal billing with "new",
            because for most people receiving one is the first thing that happens. */}
        <button className="btn ghost block" onClick={() => packageInput.current?.click()}>
          <UploadIcon size={15} /> Open a shared course file ({PACKAGE_EXTENSION})
        </button>
        {transfer && <ProgressBar fraction={transfer.fraction} message={transferMessage(transfer)} />}
        {error && (
          <div className="pg-error" role="alert">
            <WarningIcon size={16} /> {error}
          </div>
        )}
      </div>
    );
  }

  const totalQuestions = questionCount(course);

  return (
    <div className="pg-panel cq-tool">
      {/* header: title, save state */}
      <div className="cq-head">
        <input
          className="pv-input cq-title"
          value={course.title}
          aria-label="Course title"
          onChange={(e) => patch((c) => ({ ...c, title: e.target.value }))}
        />
        <span className={`cq-savestate ${dirty ? 'dirty' : ''}`}>
          {dirty ? 'Unsaved changes' : savedAt ? `Saved ${new Date(savedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}` : 'Not saved'}
        </span>
        <button className="btn ghost" onClick={() => void save()} title="Save (⌘S)">
          Save
        </button>
      </div>

      {library.length > 0 && (
        <button className="pv-disclosure" aria-expanded={libraryOpen} onClick={() => setLibraryOpen((v) => !v)}>
          <span className="pv-disclosure-caret">{libraryOpen ? <ChevronDownIcon size={13} /> : <ChevronRightIcon size={13} />}</span>
          Library
          <span className="pv-disclosure-value">
            {library.length} course{library.length === 1 ? '' : 's'}
          </span>
        </button>
      )}
      {libraryOpen && <CourseLibrary entries={library} currentId={course.id} onOpen={(id) => void openFromLibrary(id)} onDelete={(id) => void removeFromLibrary(id)} />}

      {/* ── ① Sections ── */}
      <section className="pv-step">
        <h4 className="pv-step-title">
          Sections
          <span className="pv-step-hint">
            {check ? `${check.readyUnits} of ${check.totalUnits} ready` : ''} · {totalQuestions} question{totalQuestions === 1 ? '' : 's'}
          </span>
        </h4>

        <Segmented
          label="How the video arrives"
          options={[
            { id: 'files', label: 'Separate files', hint: 'One video per section' },
            { id: 'chapters', label: 'One video + chapters', hint: 'Split a long recording into sections' },
          ]}
          value={sourceMode}
          onChange={setSourceMode}
        />

        <UnitList
          course={course}
          onEdit={setEditingUnit}
          onRemove={removeUnit}
          onMove={moveUnit}
          onPreviewUnit={(i) => setPreviewAt({ unitIndex: i, screen: 'video' })}
        />

        <div className="cq-addrow">
          <input
            ref={fileInput}
            type="file"
            accept="video/*,.mp4,.webm,.mov,.m4v,.mkv"
            multiple
            hidden
            onChange={(e) => {
              const files = Array.from(e.target.files ?? []);
              e.target.value = '';
              if (files.length) void onVideoFiles(files);
            }}
          />
          <button className="btn ghost" onClick={() => fileInput.current?.click()} disabled={Boolean(busy)}>
            <UploadIcon size={14} /> Add video
          </button>
          <DeckPickerButton
            onPick={(deck) =>
              addUnitFromVideo(
                { kind: 'deck', deckId: deck.id, title: deck.title, duration: deck.durationSeconds, slideCount: deck.slideCount },
                deck.title,
                deck.thumbnail,
              )
            }
          />
          <button
            className="btn ghost"
            onClick={() => patch((c) => ({ ...c, units: [...c.units, newUnit(`${cap(c.display.videoLabel)} ${c.units.length + 1}`)] }))}
          >
            <PlusIcon size={14} /> Empty section
          </button>
          <input
            ref={questionsInput}
            type="file"
            accept=".json,.csv,.tsv,.txt,.xml,.gift"
            hidden
            onChange={(e) => {
              const file = e.target.files?.[0];
              e.target.value = '';
              if (!file) return;
              const reader = new FileReader();
              reader.onload = () => onQuestionsFile(String(reader.result ?? ''), file.name);
              reader.readAsText(file);
            }}
          />
          <button className="btn ghost" onClick={() => questionsInput.current?.click()} disabled={!course.units.length} title={course.units.length ? '' : 'Add a section first'}>
            <QuizIcon size={14} /> Import questions
          </button>
        </div>
        <p className="pv-note">
          Questions can come from {IMPORT_FORMATS.map((f) => f.label).join(', ')} — or type them in. A section needs a video <em>and</em> its
          questions before it can be published.
        </p>
      </section>

      {/* ── ② Welcome screen ──
          After Sections and before Design, which is the learner's journey read
          backwards on purpose: the substance first, then the screen that introduces
          it, then how the whole thing looks. Its own step rather than a Design tab
          because this is COPY — the words a learner reads — and the moment it sits
          beside the colour pickers it starts being treated as decoration. */}
      <CoverEditor
        course={course}
        onChange={(next) => patch(() => next)}
        onPreview={() => setPreviewAt({ unitIndex: 0, screen: 'cover' })}
      />

      {/* ── ③ Design ── */}
      <DesignStep course={course} onChange={(next) => patch(() => next)} />

      {/* ── ④ Readiness ── */}
      {check && !check.ok && (
        <section className="pv-step">
          <h4 className="pv-step-title">
            Readiness
            <span className="pv-step-hint">{check.problems.filter((p) => p.level === 'blocker').length} blocking</span>
          </h4>
          <ul className="cq-problems">
            {check.problems.map((p, i) => (
              <li key={i} className={p.level}>
                <button
                  className="cq-problem-jump"
                  onClick={() => {
                    if (p.unitId) setEditingUnit(p.unitId);
                  }}
                  disabled={!p.unitId}
                >
                  {p.level === 'blocker' ? <WarningIcon size={13} /> : <span className="cq-dot" />} {p.message}
                </button>
              </li>
            ))}
          </ul>
        </section>
      )}

      {/* ── ⑤ Publish ── */}
      <section className="pv-step">
        <h4 className="pv-step-title">
          Publish
          <span className="pv-step-hint">{check?.exportable ? 'Ready to export' : check?.playable ? 'Playable here' : 'Not ready'}</span>
        </h4>

        {/* THE BUTTON. Primary, full-width, and it says what it does — it opens the
            course, with the real videos, in a tab. */}
        <button className="btn block pg-generate" onClick={() => void openLearnerRun()} disabled={!course.units.length}>
          <PlayIcon size={15} /> Start quiz with the videos
        </button>
        <p className="pv-note">
          Opens the real course in a new tab: the actual videos, the real gate, and the keyboard and screen-reader behaviour a learner gets.
          Nothing is recorded — this is your run, not theirs.
        </p>

        {/* THE SHAREABLE FILE. One file, everything in it — videos, presentations,
            narration, images, questions, design. Second only to the run button, because it
            is how a course leaves this machine. */}
        {packagePicker}
        <button className="btn block cq-share" onClick={() => void shareAsFile()} disabled={!course.units.length}>
          <DownloadIcon size={15} /> Save as a shareable file ({PACKAGE_EXTENSION})
        </button>
        <p className="pv-note">{sharePackageNote(course)}</p>

        <div className="cq-addrow">
          <button className="btn ghost" onClick={() => packageInput.current?.click()}>
            <UploadIcon size={14} /> Open a shared file
          </button>
          <button className="btn ghost" onClick={() => void exportCourseJson(course)}>
            <DownloadIcon size={14} /> course.json
          </button>
          <button className="btn ghost" onClick={() => void exportQuizBank(course)} disabled={!totalQuestions}>
            <DownloadIcon size={14} /> Question bank
          </button>
        </div>
        {check && !check.exportable && check.playable && (
          <p className="pv-note">
            A standalone export needs every section to be a plain video file. Sections that play a presentation live must be rendered to video
            first.
          </p>
        )}
      </section>

      {/* ── preview ──
          Not rendered while a modal is open: it would be a second runtime instance,
          hidden behind the modal, doing the same work as the preview the author is
          actually looking at inside it. */}
      {!editingUnit && !importState && (
      <section className="pv-step">
        <h4 className="pv-step-title">
          Preview
          <span className="pv-step-hint">The real runtime</span>
        </h4>
        <CoursePreview
          course={course}
          startAt={previewAt ? { unitIndex: previewAt.unitIndex, screen: previewAt.screen, questionIndex: previewAt.questionIndex } : undefined}
          onOpenFullRun={() => void openLearnerRun()}
        />
      </section>
      )}

      {busy && <ProgressBar fraction={null} message={busy} />}
      {transfer && <ProgressBar fraction={transfer.fraction} message={transferMessage(transfer)} detail={transfer.detail} />}
      {pressure > 0.8 && (
        <div className="pg-error" role="status">
          <WarningIcon size={16} /> Storage is {Math.round(pressure * 100)}% full. Delete an old course to free space.
        </div>
      )}
      {error && (
        <div className="pg-error" role="alert">
          <WarningIcon size={16} /> {error}
          <button className="iconbtn" aria-label="Dismiss" onClick={() => setError(null)}>
            <CloseIcon size={14} />
          </button>
        </div>
      )}

      {/* ── modals ── */}
      {editingUnit && (
        <UnitEditor
          course={course}
          unit={course.units.find((u) => u.id === editingUnit)!}
          index={course.units.findIndex((u) => u.id === editingUnit)}
          onChange={updateUnit}
          onClose={() => setEditingUnit(null)}
          onImportChapters={(text, name) => void importChapters(editingUnit, text, name)}
          onPreviewQuestion={(qi) => {
            const ui = course.units.findIndex((u) => u.id === editingUnit);
            setPreviewAt({ unitIndex: ui, screen: 'quiz', questionIndex: qi });
          }}
        />
      )}

      {importState && (
        <ImportMappingDialog
          state={importState}
          onCancel={() => setImportState(null)}
          onChange={(mapping) => setImportState({ ...importState, mapping })}
          onApply={applyImport}
        />
      )}
    </div>
  );

  async function openFromLibrary(id: string): Promise<void> {
    const opened = await openCourse(id);
    if (!opened) return;
    setCourse(opened.draft?.course ?? opened.course);
    setDirty(Boolean(opened.draft));
    setSavedAt(opened.course.updatedAt);
    setLibraryOpen(false);
    await setCurrentCourseId(id);
  }

  async function removeFromLibrary(id: string): Promise<void> {
    const entries = await deleteCourse(id);
    setLibrary(entries);
    if (course?.id === id) setCourse(null);
  }
}

// ── the unit list: both halves of the pair on one row ────────────────────────

/**
 * One row per unit, with the VIDEO on the left and the QUESTION COUNT on the right.
 *
 * That layout is the point. The pairing is the product, so a missing half has to be
 * visible without opening anything — `▶ 04:12` and `✓ 8 Q` on the same line answer
 * "is this section finished?" in one glance across the whole course.
 *
 * Reordering moves the PAIR. There is deliberately no way to reorder videos
 * independently of their questions, because there is no such operation in the model.
 */
function UnitList({
  course,
  onEdit,
  onRemove,
  onMove,
  onPreviewUnit,
}: {
  course: QuizCourse;
  onEdit: (id: string) => void;
  onRemove: (id: string) => void;
  onMove: (id: string, delta: number) => void;
  onPreviewUnit: (index: number) => void;
}) {
  if (!course.units.length) {
    return (
      <div className="cq-empty">
        <FilmIcon size={26} />
        <p>
          No sections yet. Add a video — or pick a presentation you already built — and then give it questions.
        </p>
      </div>
    );
  }

  return (
    <ol className="cq-units">
      {course.units.map((unit, i) => {
        const qn = unit.quiz.questions.length;
        const hasVideo = Boolean(unit.video);
        const isDeck = unit.video?.kind === 'deck';
        const ready = hasVideo && qn > 0;
        return (
          <li key={unit.id} className={`cq-unit ${ready ? '' : 'incomplete'}`}>
            <button className="cq-unit-main" onClick={() => onEdit(unit.id)}>
              <span className="cq-unit-n">{i + 1}</span>
              {unit.poster ? <img className="cq-unit-poster" src={unit.poster} alt="" /> : <span className="cq-unit-poster empty">{isDeck ? <PresentationIcon size={16} /> : <FilmIcon size={16} />}</span>}
              <span className="cq-unit-body">
                <span className="cq-unit-title">{unit.title || `Section ${i + 1}`}</span>
                <span className="cq-unit-meta">
                  {hasVideo ? (
                    <>
                      <span className="cq-chip subtle" title={isDeck ? 'Plays a presentation from your library' : 'Video'}>
                        {isDeck ? <PresentationIcon size={11} /> : <PlayIcon size={11} />} {clock(unitDuration(unit))}
                      </span>
                      {unit.captions?.cues.length ? (
                        <span className="cq-chip subtle" title="Captions imported">
                          CC
                        </span>
                      ) : (
                        <span className="cq-chip warn" title="No captions — required for prerecorded training video (WCAG 1.2.2)">
                          no CC
                        </span>
                      )}
                    </>
                  ) : (
                    <span className="cq-chip err">no video</span>
                  )}
                  {qn > 0 ? (
                    <span className="cq-chip ok">
                      <CheckCircleIcon size={11} /> {qn} Q
                    </span>
                  ) : (
                    <span className="cq-chip err">0 Q</span>
                  )}
                </span>
              </span>
            </button>
            <span className="cq-unit-actions">
              <button className="iconbtn" title="Preview this section" aria-label={`Preview section ${i + 1}`} onClick={() => onPreviewUnit(i)}>
                <PlayIcon size={13} />
              </button>
              <button className="iconbtn" title="Move up" aria-label={`Move section ${i + 1} up`} disabled={i === 0} onClick={() => onMove(unit.id, -1)}>
                ↑
              </button>
              <button className="iconbtn" title="Move down" aria-label={`Move section ${i + 1} down`} disabled={i === course.units.length - 1} onClick={() => onMove(unit.id, 1)}>
                ↓
              </button>
              <button className="iconbtn" title="Delete section" aria-label={`Delete section ${i + 1}`} onClick={() => onRemove(unit.id)}>
                <TrashIcon size={13} />
              </button>
            </span>
          </li>
        );
      })}
    </ol>
  );
}

// ── the unit editor ─────────────────────────────────────────────────────────

const UNIT_TABS = [
  { id: 'video', label: 'Video' },
  { id: 'captions', label: 'Captions' },
  { id: 'questions', label: 'Questions' },
  { id: 'gating', label: 'Gating' },
] as const;
type UnitTab = (typeof UNIT_TABS)[number]['id'];

function UnitEditor({
  course,
  unit,
  index,
  onChange,
  onClose,
  onImportChapters,
  onPreviewQuestion,
}: {
  course: QuizCourse;
  unit: CourseUnit;
  index: number;
  onChange: (unit: CourseUnit) => void;
  onClose: () => void;
  onImportChapters: (text: string, fileName: string) => void;
  onPreviewQuestion: (questionIndex: number) => void;
}) {
  const [tab, setTab] = useState<UnitTab>(unit.quiz.questions.length === 0 ? 'questions' : 'video');
  const [cueFor, setCueFor] = useState<number | null>(null);
  const capInput = useRef<HTMLInputElement>(null);
  const chapInput = useRef<HTMLInputElement>(null);

  return (
    <div className="cq-modal" role="dialog" aria-modal="true" aria-label={`Edit ${unit.title || `section ${index + 1}`}`}>
      <div className="cq-modal-inner">
        <div className="cq-modal-head">
          <input className="pv-input" value={unit.title} aria-label="Section title" onChange={(e) => onChange({ ...unit, title: e.target.value })} />
          <button className="iconbtn" aria-label="Close" onClick={onClose}>
            <CloseIcon size={16} />
          </button>
        </div>

        <Tabs className="pg-seg" idPrefix="cq-unit" label="Section editor" options={UNIT_TABS} value={tab} onChange={setTab} />

        {tab === 'video' && (
          <div id={tabPanelId('cq-unit', 'video')} role="tabpanel" aria-labelledby="cq-unit-tab-video" className="cq-modal-body">
            {unit.video ? (
              <>
                <dl className="cq-facts">
                  <div>
                    <dt>Source</dt>
                    <dd>
                      {unit.video.kind === 'deck'
                        ? `Presentation · ${unit.video.title} (${unit.video.slideCount} slides)`
                        : unit.video.kind === 'stored'
                          ? unit.video.name
                          : unit.video.kind === 'url'
                            ? unit.video.src
                            : 'Embedded video'}
                    </dd>
                  </div>
                  <div>
                    <dt>Length</dt>
                    <dd>{clock(unitDuration(unit))}</dd>
                  </div>
                  {unit.video.kind === 'stored' && (
                    <>
                      <div>
                        <dt>Size</dt>
                        <dd>{Math.max(1, Math.round(unit.video.bytes / 1024 / 1024))} MB</dd>
                      </div>
                      <div>
                        <dt>Picture</dt>
                        <dd>
                          {unit.video.width}×{unit.video.height} {unit.video.hasAudio ? '· has audio' : '· no audio track'}
                        </dd>
                      </div>
                    </>
                  )}
                  {unit.clip && (
                    <div>
                      <dt>Clip</dt>
                      <dd>
                        {clock(unit.clip.start)} → {clock(unit.clip.end)}
                      </dd>
                    </div>
                  )}
                </dl>

                {unit.video.kind === 'deck' && (
                  <p className="pv-note">
                    This section draws the presentation live — no rendering, no waiting, and it follows any edits you make to the deck. To
                    export the course as a standalone file, render it to video first.
                  </p>
                )}

                <input
                  ref={chapInput}
                  type="file"
                  accept=".vtt,.txt"
                  hidden
                  onChange={(e) => {
                    const file = e.target.files?.[0];
                    e.target.value = '';
                    if (!file) return;
                    const reader = new FileReader();
                    reader.onload = () => onImportChapters(String(reader.result ?? ''), file.name);
                    reader.readAsText(file);
                  }}
                />
                <button className="btn ghost" onClick={() => chapInput.current?.click()}>
                  Split into sections by chapters
                </button>
                <p className="pv-note">
                  A chapters .vtt, or a pasted list like <code>04:12 Role &amp; Standards</code>. Each chapter becomes its own section with its
                  own questions.
                </p>
              </>
            ) : (
              <p className="pv-note">This section has no video yet. Close this and use “Add video” or “From presentations”.</p>
            )}
          </div>
        )}

        {tab === 'captions' && (
          <div id={tabPanelId('cq-unit', 'captions')} role="tabpanel" aria-labelledby="cq-unit-tab-captions" className="cq-modal-body">
            <input
              ref={capInput}
              type="file"
              accept=".vtt,.srt,.txt"
              hidden
              onChange={(e) => {
                const file = e.target.files?.[0];
                e.target.value = '';
                if (!file) return;
                const reader = new FileReader();
                reader.onload = () => {
                  const parsed = parseCaptions(String(reader.result ?? ''), file.name);
                  onChange({
                    ...unit,
                    captions: { lang: course.locale, label: 'Captions', cues: parsed.cues, reviewed: true },
                    transcript: parsed.cues,
                  });
                };
                reader.readAsText(file);
              }}
            />
            <button className="btn ghost" onClick={() => capInput.current?.click()}>
              <UploadIcon size={14} /> Import .vtt or .srt
            </button>
            <p className="pv-note">
              Prerecorded training video needs captions (WCAG 1.2.2) — and importing them gives you the transcript, which is how you point a
              question at the moment that answers it.
            </p>

            {unit.captions?.cues.length ? (
              <ol className="cq-cues">
                {unit.captions.cues.slice(0, 200).map((cue) => (
                  <li key={cue.index}>
                    <button
                      className="cq-cue"
                      onClick={() => {
                        if (cueFor == null) return;
                        const questions = unit.quiz.questions.map((q, i) => (i === cueFor ? { ...q, cue: { start: cue.start, end: cue.end } } : q));
                        onChange({ ...unit, quiz: { ...unit.quiz, questions } });
                        setCueFor(null);
                        setTab('questions');
                      }}
                      disabled={cueFor == null}
                      title={cueFor == null ? 'Pick “Set rewatch point” on a question first' : `Use this moment for question ${cueFor + 1}`}
                    >
                      <span className="cq-cue-time">{clock(cue.start)}</span>
                      <span className="cq-cue-text">{cue.text}</span>
                    </button>
                  </li>
                ))}
              </ol>
            ) : (
              <p className="pv-note">No captions imported for this section.</p>
            )}
          </div>
        )}

        {tab === 'questions' && (
          <div id={tabPanelId('cq-unit', 'questions')} role="tabpanel" aria-labelledby="cq-unit-tab-questions" className="cq-modal-body">
            <QuestionList
              unit={unit}
              onChange={onChange}
              course={course}
              onPreview={onPreviewQuestion}
              onPickCue={(qi) => {
                setCueFor(qi);
                setTab('captions');
              }}
            />
          </div>
        )}

        {tab === 'gating' && (
          <div id={tabPanelId('cq-unit', 'gating')} role="tabpanel" aria-labelledby="cq-unit-tab-gating" className="cq-modal-body">
            <p className="pv-note">Leave these alone to follow the course settings. Anything you change here applies to this section only.</p>
            <Toggle
              checked={unit.quiz.gating?.requireCorrect ?? course.gating.requireCorrect}
              onChange={(v) => onChange({ ...unit, quiz: { ...unit.quiz, gating: { ...unit.quiz.gating, requireCorrect: v } } })}
            >
              Must answer correctly to continue
            </Toggle>
            <Toggle
              checked={unit.quiz.gating?.rewatchOnWrong ?? course.gating.rewatchOnWrong}
              onChange={(v) => onChange({ ...unit, quiz: { ...unit.quiz, gating: { ...unit.quiz.gating, rewatchOnWrong: v } } })}
            >
              Offer “rewatch this bit” after a wrong answer
            </Toggle>
            {unit.quiz.gating && Object.keys(unit.quiz.gating).length > 0 && (
              <button className="btn ghost" onClick={() => onChange({ ...unit, quiz: { ...unit.quiz, gating: undefined } })}>
                Follow the course again
              </button>
            )}
          </div>
        )}

        <div className="cq-modal-foot">
          <button className="btn" onClick={onClose}>
            Done
          </button>
        </div>
      </div>
    </div>
  );
}

// ── design step ─────────────────────────────────────────────────────────────

const DESIGN_TABS = [
  { id: 'theme', label: 'Theme' },
  { id: 'colours', label: 'Colours' },
  { id: 'motion', label: 'Motion' },
  { id: 'display', label: 'Display' },
  { id: 'rules', label: 'Rules' },
] as const;
type DesignTab = (typeof DESIGN_TABS)[number]['id'];

function DesignStep({ course, onChange }: { course: QuizCourse; onChange: (course: QuizCourse) => void }) {
  // THEME FIRST, and it is the default tab. Choosing a whole look is the design decision
  // an author actually makes; individual colour pickers are the follow-up for the one in
  // ten who has a brand guideline to match. It used to open on six colour inputs, which
  // is a lot of work to arrive at something a preset would have given you outright.
  const [tab, setTab] = useState<DesignTab>('theme');
  const theme = course.theme;
  const setTheme = (patch: Partial<typeof theme>) => onChange({ ...course, theme: { ...theme, ...patch } });
  const setMotion = (patch: Partial<typeof theme.motion>) => setTheme({ motion: { ...theme.motion, ...patch } });

  const preset = findPreset(theme.presetId);
  const onPreset = matchesPreset(theme);
  const problems = themeContrastProblems(theme);

  return (
    <section className="pv-step">
      <h4 className="pv-step-title">
        Design
        <span className="pv-step-hint">
          {onPreset && preset ? preset.name : 'Custom'} · {OPTION_STYLE_INFO[theme.optionStyle].label}
        </span>
      </h4>
      <Tabs className="pg-seg" idPrefix="cq-design" label="Design" options={DESIGN_TABS} value={tab} onChange={setTab} />

      {tab === 'theme' && (
        <>
          <ThemeGallery theme={theme} onPick={(id) => onChange({ ...course, theme: applyQuizPreset(theme, id) })} />
          <p className="pv-note">
            A theme sets the colours, the type, the corner shape, the answer style and how the course moves. Your logo, background picture
            and text size are yours and are never changed by one — fine-tune anything on the <strong>Colours</strong> and{' '}
            <strong>Motion</strong> tabs.
          </p>
        </>
      )}

      {tab === 'colours' && (
        <div className="cq-grid2">
          {(
            [
              ['brand', 'Brand'],
              ['ink', 'Text'],
              ['inkSoft', 'Secondary text'],
              ['surface', 'Cards'],
              ['success', 'Correct'],
              ['danger', 'Wrong'],
            ] as const
          ).map(([key, label]) => (
            <label key={key} className="pg-ctl">
              <span>{label}</span>
              <input type="color" value={theme[key]} onChange={(e) => setTheme({ [key]: e.target.value } as Partial<typeof theme>)} />
            </label>
          ))}
          <label className="pg-ctl">
            <span>Background</span>
            <input
              type="color"
              value={theme.backdrop.stops[0] ?? '#ffffff'}
              onChange={(e) => setTheme({ backdrop: { ...theme.backdrop, stops: [e.target.value, ...theme.backdrop.stops.slice(1)] } })}
            />
          </label>
          <label className="pg-ctl">
            <span>Logo text</span>
            <input className="pv-input" value={theme.logo.text} onChange={(e) => setTheme({ logo: { ...theme.logo, text: e.target.value } })} />
          </label>
          <ImageField
            label="Logo"
            role="logo"
            value={theme.logo.image}
            onChange={(image) => setTheme({ logo: { ...theme.logo, image } })}
            previewBackground={theme.brand}
            hint="Sits in the header of every screen. Shown on the brand colour, so a white or transparent mark works best."
          />
          <ImageField
            label="Background"
            role="background"
            value={theme.backgroundImage}
            onChange={(backgroundImage) => setTheme({ backgroundImage })}
            hint="Cover-fit behind every screen, under a veil that keeps the text readable."
          />
          {theme.backgroundImage && (
            <label className="pg-ctl">
              <span>Veil over the picture · {Math.round(theme.backgroundScrim * 100)}%</span>
              <input
                type="range"
                min={0}
                max={0.95}
                step={0.05}
                value={theme.backgroundScrim}
                onChange={(e) => setTheme({ backgroundScrim: Number(e.target.value) })}
              />
            </label>
          )}
          <ContrastReport theme={theme} problems={problems} />
          <button
            className="btn ghost"
            onClick={() => setTheme(preset ? applyQuizPreset(theme, preset.id) : { ...DEFAULT_THEME })}
          >
            {preset ? `Back to ${preset.name}` : 'Reset colours'}
          </button>
        </div>
      )}

      {tab === 'motion' && (
        <div className="cq-grid2">
          <label className="pg-ctl">
            <span>Screen entrance</span>
            <select className="model-select" value={String(theme.motion.screenTransition)} onChange={(e) => setMotion({ screenTransition: e.target.value as typeof theme.motion.screenTransition })}>
              <option value="auto">Auto · by screen</option>
              {QUIZ_TRANSITIONS.map((id) => (
                <option key={id} value={id}>
                  {id}
                </option>
              ))}
            </select>
          </label>
          <label className="pg-ctl">
            <span>Answers appear</span>
            <select className="model-select" value={theme.motion.reveal} onChange={(e) => setMotion({ reveal: e.target.value as typeof theme.motion.reveal })}>
              <option value="stagger">One after another</option>
              <option value="instant">All at once</option>
            </select>
          </label>
          <label className="pg-ctl">
            <span>Stagger · {theme.motion.staggerMs}ms</span>
            <input type="range" min={0} max={160} step={10} value={theme.motion.staggerMs} onChange={(e) => setMotion({ staggerMs: Number(e.target.value) })} />
          </label>
          <label className="pg-ctl">
            <span>Answer feedback</span>
            <select className="model-select" value={theme.motion.feedback} onChange={(e) => setMotion({ feedback: e.target.value as typeof theme.motion.feedback })}>
              <option value="flash+ring">Flash and ring</option>
              <option value="flash">Full-screen flash</option>
              <option value="ring">Panel ring</option>
              <option value="shake">Shake on wrong</option>
              <option value="none">None</option>
            </select>
          </label>
          <Toggle checked={theme.motion.reduceMotion} onChange={(v) => setMotion({ reduceMotion: v })}>
            Reduce motion for everyone
          </Toggle>
          <p className="pv-note">
            Anyone whose system asks for reduced motion always gets it — that is not something these settings can switch off. Entrances are
            capped so an answer is never waiting on an animation.
          </p>
        </div>
      )}

      {tab === 'display' && (
        <div className="cq-grid2">
          <label className="pg-ctl">
            <span>Progress rail</span>
            <select className="model-select" value={course.display.rail} onChange={(e) => onChange({ ...course, display: { ...course.display, rail: e.target.value as typeof course.display.rail } })}>
              <option value="dots">Dots</option>
              <option value="numbers">Numbers</option>
              <option value="titles">Titles</option>
              <option value="none">Hidden</option>
            </select>
          </label>
          <label className="pg-ctl">
            <span>Call a section a…</span>
            <select className="model-select" value={course.display.videoLabel} onChange={(e) => onChange({ ...course, display: { ...course.display, videoLabel: e.target.value as typeof course.display.videoLabel } })}>
              <option value="section">Section</option>
              <option value="chapter">Chapter</option>
              <option value="module">Module</option>
              <option value="lesson">Lesson</option>
            </select>
          </label>
          <label className="pg-ctl">
            <span>Default layout</span>
            <select className="model-select" value={String(theme.layoutMode)} onChange={(e) => setTheme({ layoutMode: e.target.value as typeof theme.layoutMode })}>
              <option value="auto">Auto · from each question</option>
              {ALL_QUESTION_LAYOUTS.map((id) => (
                <option key={id} value={id}>
                  {LAYOUT_INFO[id].label}
                </option>
              ))}
            </select>
          </label>
          <label className="pg-ctl">
            <span>Answer style</span>
            <select className="model-select" value={theme.optionStyle} onChange={(e) => setTheme({ optionStyle: e.target.value as typeof theme.optionStyle })}>
              {OPTION_STYLES.map((id) => (
                <option key={id} value={id}>
                  {OPTION_STYLE_INFO[id].label}
                </option>
              ))}
            </select>
          </label>
          <Toggle checked={course.display.showQuestionCounter} onChange={(v) => onChange({ ...course, display: { ...course.display, showQuestionCounter: v } })}>
            Show “Question 3 of 8”
          </Toggle>
          <Toggle checked={course.display.unitCompleteBeat} onChange={(v) => onChange({ ...course, display: { ...course.display, unitCompleteBeat: v } })}>
            Show a “section complete” screen between sections
          </Toggle>
          <p className="pv-note">
            These only change what is shown. None of them can alter the gate, the scoring or the record.
          </p>
        </div>
      )}

      {tab === 'rules' && (
        <div className="cq-grid2">
          <Toggle checked={course.gating.requireCorrect} onChange={(v) => onChange({ ...course, gating: { ...course.gating, requireCorrect: v } })}>
            Must answer correctly to continue
          </Toggle>
          <Toggle checked={course.gating.lockWrongOptions} onChange={(v) => onChange({ ...course, gating: { ...course.gating, lockWrongOptions: v } })}>
            Rule out an answer once it is wrong
          </Toggle>
          <Toggle checked={course.gating.rewatchOnWrong} onChange={(v) => onChange({ ...course, gating: { ...course.gating, rewatchOnWrong: v } })}>
            Offer “rewatch this bit” after a wrong answer
          </Toggle>
          <Toggle checked={course.gating.shuffleOptions} onChange={(v) => onChange({ ...course, gating: { ...course.gating, shuffleOptions: v } })}>
            Shuffle the answers
          </Toggle>
          <label className="pg-ctl">
            <span>Skipping ahead in the video</span>
            <select className="model-select" value={course.gating.videoSeek} onChange={(e) => onChange({ ...course, gating: { ...course.gating, videoSeek: e.target.value as typeof course.gating.videoSeek } })}>
              <option value="watched-only">Rewind freely, no fast-forward</option>
              <option value="free">Anywhere</option>
              <option value="locked">Nowhere</option>
            </select>
          </label>
          <label className="pg-ctl">
            <span>Pass mark · {course.gating.passMark}% first try</span>
            <input type="range" min={0} max={100} step={5} value={course.gating.passMark} onChange={(e) => onChange({ ...course, gating: { ...course.gating, passMark: Number(e.target.value) } })} />
          </label>
          <p className="pv-note">
            The pass mark applies to <strong>first-try</strong> answers. With “must answer correctly” on, everyone finishes at 100% completion —
            so first-try accuracy is the number that means anything.
          </p>
        </div>
      )}
    </section>
  );
}

/**
 * The design check, as a list of what is SHORT rather than a pair of numbers.
 *
 * It used to print two ratios and leave the author to work out what they meant. Two
 * problems with that: the ratios were measured against the raw surface rather than the
 * card that actually renders (so they were optimistic), and they covered two of the eight
 * pairs on the screen — the results chips, the button label and text on the bare backdrop
 * were unchecked, and the chips are where every failure in this palette set turned out to
 * be. So: measure all eight, say nothing when they pass, and when one does not, name the
 * element, the ratio and the target.
 */
function ContrastReport({ theme, problems }: { theme: QuizCourse['theme']; problems: ContrastCheck[] }) {
  if (!problems.length) {
    return <p className="pv-note cq-contrast ok">Contrast ✓ — every text pair on the screen clears WCAG AA at this size.</p>;
  }
  return (
    <div className="pv-note cq-contrast cq-note-warn">
      <strong>
        {problems.length} contrast {problems.length === 1 ? 'problem' : 'problems'}
      </strong>
      <ul>
        {problems.map((p) => (
          <li key={p.id}>
            {p.label} — {p.ratio.toFixed(1)}:1, needs {p.min}:1 <span>({p.where})</span>
          </li>
        ))}
      </ul>
      <span className="cq-contrast-fix">
        {findPreset(theme.presetId)
          ? `The Theme tab’s presets all pass — “Back to ${findPreset(theme.presetId)!.name}” restores this one.`
          : 'Every preset on the Theme tab passes.'}
      </span>
    </div>
  );
}

// ── the deck picker ─────────────────────────────────────────────────────────

/**
 * Pick a presentation from the library to use as a section's video.
 *
 * The highest-value source in the tool: those decks are already narrated, already
 * timed and already on-brand, and they are the thing an author most likely wants to
 * teach from. It is a REFERENCE, so the section follows the deck if the deck is
 * edited — and it plays live, so choosing one costs nothing and needs no render.
 */
function DeckPickerButton({ onPick }: { onPick: (deck: DeckIndexEntry) => void }) {
  const [open, setOpen] = useState(false);
  const [decks, setDecks] = useState<DeckIndexEntry[] | null>(null);

  async function toggle(): Promise<void> {
    if (!open && decks == null) setDecks(await getDeckIndex());
    setOpen((v) => !v);
  }

  return (
    <>
      <button className="btn ghost" onClick={() => void toggle()}>
        <PresentationIcon size={14} /> From presentations
      </button>
      {open && (
        <div className="cq-modal" role="dialog" aria-modal="true" aria-label="Choose a presentation">
          <div className="cq-modal-inner narrow">
            <div className="cq-modal-head">
              <h4>Use a presentation as this section</h4>
              <button className="iconbtn" aria-label="Close" onClick={() => setOpen(false)}>
                <CloseIcon size={16} />
              </button>
            </div>
            <div className="cq-modal-body">
              {decks == null && <p className="pv-note">Loading your presentations…</p>}
              {decks?.length === 0 && <p className="pv-note">No presentations saved yet. Build one in the Generate Presentation tool first.</p>}
              {decks && decks.length > 0 && (
                <ul className="cq-decks">
                  {decks.map((deck) => (
                    <li key={deck.id}>
                      <button
                        className="cq-deck"
                        onClick={() => {
                          onPick(deck);
                          setOpen(false);
                        }}
                      >
                        {deck.thumbnail ? <img src={deck.thumbnail} alt="" /> : <span className="cq-unit-poster empty"><PresentationIcon size={16} /></span>}
                        <span>
                          <strong>{deck.title}</strong>
                          <small>
                            {deck.slideCount} slides · {clock(deck.durationSeconds)} · {deck.voice}
                          </small>
                        </span>
                      </button>
                    </li>
                  ))}
                </ul>
              )}
              <p className="pv-note">
                The presentation plays live from your library — no rendering and no copy, so it stays in step with any edits you make to the
                deck.
              </p>
            </div>
          </div>
        </div>
      )}
    </>
  );
}

// ── the import mapping dialog ───────────────────────────────────────────────

/**
 * Which imported quiz goes with which section.
 *
 * SHOWN, NEVER ASSUMED. An off-by-one here is invisible and catastrophic: section 3's
 * video with section 4's questions looks completely normal and is completely wrong.
 * So the proposal (match on title, then position) is rendered as a table the author
 * confirms, and any quiz with nowhere to go is called out rather than dropped.
 */
function ImportMappingDialog({
  state,
  onCancel,
  onChange,
  onApply,
}: {
  state: { result: ImportResult; mapping: QuizUnitMapping[] };
  onCancel: () => void;
  onChange: (mapping: QuizUnitMapping[]) => void;
  onApply: () => void;
}) {
  const { result, mapping } = state;
  const leftOver = unmappedQuizzes(mapping, result.quizzes.length);

  return (
    <div className="cq-modal" role="dialog" aria-modal="true" aria-label="Match questions to sections">
      <div className="cq-modal-inner">
        <div className="cq-modal-head">
          <h4>Match the questions to your sections</h4>
          <button className="iconbtn" aria-label="Close" onClick={onCancel}>
            <CloseIcon size={16} />
          </button>
        </div>
        <div className="cq-modal-body">
          <p className="pv-note">
            Found <strong>{result.counts.quizzes}</strong> quiz{result.counts.quizzes === 1 ? '' : 'zes'} and{' '}
            <strong>{result.counts.questions}</strong> questions
            {result.counts.skipped > 0 && <> · {result.counts.skipped} skipped</>}. Check each row before applying — questions attached to the
            wrong video look completely normal.
          </p>

          <ul className="cq-mapping">
            {mapping.map((row, i) => (
              <li key={row.unitId}>
                <span className="cq-map-unit">
                  {i + 1}. {row.unitTitle || `Section ${i + 1}`}
                </span>
                <select
                  className="model-select"
                  value={row.quizIndex ?? ''}
                  onChange={(e) => {
                    const value = e.target.value === '' ? null : Number(e.target.value);
                    onChange(mapping.map((m, j) => (j === i ? { ...m, quizIndex: value, quizTopic: value == null ? '' : result.quizzes[value].topic, questionCount: value == null ? 0 : result.quizzes[value].questions.length } : m)));
                  }}
                >
                  <option value="">Leave unchanged</option>
                  {result.quizzes.map((quiz, qi) => (
                    <option key={qi} value={qi}>
                      {quiz.topic || `Quiz ${qi + 1}`} ({quiz.questions.length} Q)
                    </option>
                  ))}
                </select>
              </li>
            ))}
          </ul>

          {leftOver.length > 0 && (
            <p className="pv-note cq-note-warn">
              {leftOver.length} quiz{leftOver.length === 1 ? '' : 'zes'} has nowhere to go:{' '}
              {leftOver.map((i) => result.quizzes[i].topic || `Quiz ${i + 1}`).join(', ')}. Add sections for them, or they will not be imported.
            </p>
          )}

          {result.problems.length > 0 && (
            <details className="cq-details">
              <summary>{result.problems.length} problem{result.problems.length === 1 ? '' : 's'} in that file</summary>
              <ul className="cq-problems">
                {result.problems.map((p, i) => (
                  <li key={i} className={p.severity === 'skipped' ? 'blocker' : 'warning'}>
                    {p.message}
                  </li>
                ))}
              </ul>
            </details>
          )}
        </div>
        <div className="cq-modal-foot">
          <button className="btn ghost" onClick={onCancel}>
            Cancel
          </button>
          <button className="btn" onClick={onApply}>
            Apply to {mapping.filter((m) => m.quizIndex != null).length} section
            {mapping.filter((m) => m.quizIndex != null).length === 1 ? '' : 's'}
          </button>
        </div>
      </div>
    </div>
  );
}

// ── library ─────────────────────────────────────────────────────────────────

function CourseLibrary({
  entries,
  currentId,
  onOpen,
  onDelete,
}: {
  entries: CourseIndexEntry[];
  currentId?: string;
  onOpen: (id: string) => void;
  onDelete: (id: string) => void;
}) {
  return (
    <ul className="cq-library">
      {entries.map((entry) => (
        <li key={entry.id} className={entry.id === currentId ? 'current' : ''}>
          <button className="cq-libcard" onClick={() => onOpen(entry.id)}>
            {entry.poster ? <img src={entry.poster} alt="" /> : <span className="cq-unit-poster empty" style={{ background: entry.colors.brand }} />}
            <span>
              <strong>{entry.title}</strong>
              <small>
                {entry.unitCount} section{entry.unitCount === 1 ? '' : 's'} · {entry.questionCount} Q · {clock(entry.durationSeconds)}
                {entry.readyUnits < entry.unitCount && ` · ${entry.unitCount - entry.readyUnits} incomplete`}
              </small>
            </span>
          </button>
          <button className="iconbtn" aria-label={`Delete ${entry.title}`} title="Delete" onClick={() => onDelete(entry.id)}>
            <TrashIcon size={13} />
          </button>
        </li>
      ))}
      {entries.length >= MAX_COURSES && <li className="pv-note">The library holds {MAX_COURSES} courses — the oldest is dropped when you save a new one.</li>}
    </ul>
  );
}

// ── helpers ─────────────────────────────────────────────────────────────────

function chromeUrl(path: string): string {
  return typeof chrome !== 'undefined' && chrome.runtime?.getURL ? chrome.runtime.getURL(path) : `/${path}`;
}

function cap(s: string): string {
  return s.charAt(0).toUpperCase() + s.slice(1);
}

function stripExt(name: string): string {
  return name.replace(/\.[^.]+$/, '').replace(/^[\d]+[-_. ]+/, '').replace(/[-_]+/g, ' ').trim();
}

async function exportCourseJson(course: QuizCourse): Promise<void> {
  await saveTextFile({
    suggestedName: `${safeName(course.title)}.course.json`,
    data: JSON.stringify(course, null, 2),
    mime: 'application/json',
    description: 'Training course JSON',
    extensions: ['.json'],
  }).catch(() => {});
}

async function exportQuizBank(course: QuizCourse): Promise<void> {
  // `positionalIds` because this is a FRESH bank being handed to a person, not a
  // round trip of somebody else's file — see toQuizBank.
  const bank = toQuizBank(
    course.units.map((u) => u.quiz),
    course.title,
    { positionalIds: true },
  );
  await saveTextFile({
    suggestedName: `${safeName(course.title)}.questions.json`,
    data: JSON.stringify(bank, null, 2),
    mime: 'application/json',
    description: 'Question bank JSON',
    extensions: ['.json'],
  }).catch(() => {});
}

/** One line describing what the shareable file will contain, and what it will not. */
function sharePackageNote(course: QuizCourse): string {
  const plan = planPackage(course);
  const parts: string[] = [];
  if (plan.mediaIds.length) parts.push(`${plan.mediaIds.length} video file${plan.mediaIds.length === 1 ? '' : 's'}`);
  if (plan.deckIds.length) parts.push(`${plan.deckIds.length} presentation${plan.deckIds.length === 1 ? '' : 's'} with narration`);
  const contents = parts.length ? parts.join(' and ') : 'the questions and design';
  const caveat = plan.problems.length ? ` ${plan.problems.length} section${plan.problems.length === 1 ? '' : 's'} need attention first — see below.` : '';
  return `Everything in one file: ${contents}, the questions, the pictures and the design. Whoever receives it opens it here — nothing of theirs is changed.${caveat}`;
}

function transferMessage(p: TransferProgress): string {
  if (p.phase === 'planning') return 'Working out what to include…';
  if (p.phase === 'writing') return 'Writing the course file…';
  if (p.phase === 'reading') return 'Reading the course file…';
  if (p.phase === 'installing') return 'Adding it to your library…';
  return 'Done';
}

function safeName(title: string): string {
  return title.replace(/[^\w.-]+/g, '_').slice(0, 50) || 'training';
}
