// Getting questions IN, from the six shapes they actually arrive in — and back
// out again unchanged.
//
// THE CONTRACT THIS MODULE OWES ITS CALLERS: nothing throws, and nothing is
// silently dropped. A 78-question paste with one typo on question 61 must import
// 77 questions and TELL you about 61 — the alternative (reject the file) means the
// author fixes a typo in Notepad, re-pastes, and hits the next one. Every parser
// therefore returns `{ quizzes, problems }` and the UI renders the problems as a
// fix-list.
//
// THE ONE CONVERSION THAT MATTERS: the author-facing format keys options by
// LETTER (`"answer": "C"`), and the model stores an INDEX. A letter is a position,
// so the moment options shuffle the letter is a lie. That conversion happens here,
// exactly once, at the boundary — and `toQuizBank(parseQuizBank(file))` must be
// deep-equal to `file`, which is the test that keeps it honest.
//
// NO MODEL IS INVOLVED IN ANY OF THIS. These are parsers.
//
// Pure + framework-free → unit-tested directly.

import {
  DEFAULT_OPTION_COUNT,
  MAX_OPTIONS,
  MIN_OPTIONS,
  OPTION_LETTERS,
  emptyQuiz,
  newId,
  type Question,
  type Quiz,
  type SingleChoice,
} from './quizCourse';

// ── the author-facing bank format (what was supplied) ────────────────────────

export interface QuizBankQuestion {
  number?: number;
  question: string;
  /** Letter-keyed: { A: "…", B: "…", … }. */
  options: Record<string, string>;
  /** A single letter. */
  answer: string;
  explanation?: string;
}

export interface QuizBankQuiz {
  id?: number | string;
  topic: string;
  questions: QuizBankQuestion[];
}

export interface QuizBankFile {
  title?: string;
  quizzes: QuizBankQuiz[];
}

// ── results ──────────────────────────────────────────────────────────────────

export interface ImportProblem {
  code: string;
  message: string;
  /** 1-based indices into the source, so the message can point at a real place. */
  quizIndex?: number;
  questionIndex?: number;
  /** 'skipped' means the item did not make it in; 'repaired' means it did, with a
   *  documented assumption. The distinction drives the fix-list's tone. */
  severity: 'skipped' | 'repaired';
}

export interface ImportResult {
  /** Title from the file, when it carries one. */
  title?: string;
  quizzes: Quiz[];
  problems: ImportProblem[];
  /** Everything counted, so the summary strip can say "11 quizzes · 78 questions". */
  counts: { quizzes: number; questions: number; skipped: number };
}

export type ImportFormat = 'bank-json' | 'csv' | 'gift' | 'aiken' | 'moodle-xml' | 'plain';

/** Formats offered in the import picker, with what each is for. */
export const IMPORT_FORMATS: Array<{ id: ImportFormat; label: string; hint: string; ext: string[] }> = [
  { id: 'bank-json', label: 'Quiz bank JSON', hint: 'The A–D question bank format, as supplied.', ext: ['.json'] },
  { id: 'csv', label: 'CSV / spreadsheet', hint: 'question, a, b, c, d, answer — exported from Excel or Sheets.', ext: ['.csv', '.tsv'] },
  { id: 'gift', label: 'GIFT', hint: "Moodle's text format: {=correct ~wrong}.", ext: ['.txt', '.gift'] },
  { id: 'aiken', label: 'Aiken', hint: 'A. option lines with ANSWER: C.', ext: ['.txt'] },
  { id: 'moodle-xml', label: 'Moodle XML', hint: 'Moodle question-bank export.', ext: ['.xml'] },
  { id: 'plain', label: 'Plain text', hint: 'Q:/A) style notes — best effort.', ext: ['.txt', '.md'] },
];

function emptyResult(): ImportResult {
  return { quizzes: [], problems: [], counts: { quizzes: 0, questions: 0, skipped: 0 } };
}

function finish(result: ImportResult): ImportResult {
  result.counts.quizzes = result.quizzes.length;
  result.counts.questions = result.quizzes.reduce((n, q) => n + q.questions.length, 0);
  result.counts.skipped = result.problems.filter((p) => p.severity === 'skipped').length;
  return result;
}

// ── format sniffing ──────────────────────────────────────────────────────────

/**
 * Guess the format from the bytes, not the extension.
 *
 * `.txt` is legitimately GIFT, Aiken or freeform notes, and every LMS exports
 * `.json` differently — so an extension-driven picker would be wrong a third of
 * the time. The author can still override the guess; this just means they usually
 * do not have to.
 */
export function sniffFormat(text: string, fileName = ''): ImportFormat {
  const head = text.slice(0, 4000);
  const trimmed = head.trimStart();

  if (trimmed.startsWith('{') || trimmed.startsWith('[')) return 'bank-json';
  if (/<\?xml|<quiz>/i.test(trimmed)) return 'moodle-xml';
  // GIFT's answer block is unmistakable; check it before Aiken because a GIFT file
  // can also contain "A." at the start of a line inside prose.
  if (/\{\s*[=~]/.test(head)) return 'gift';
  if (/^\s*ANSWER\s*:\s*[A-F]\s*$/im.test(head)) return 'aiken';
  if (/\.csv$|\.tsv$/i.test(fileName)) return 'csv';
  // A CSV needs a delimiter on the first line AND a header that looks like one.
  const firstLine = head.split(/\r?\n/, 1)[0] ?? '';
  if (/[,;\t]/.test(firstLine) && /question/i.test(firstLine)) return 'csv';
  return 'plain';
}

/** Parse `text` as `format` (sniffed when omitted). The single entry point the UI
 *  calls, so adding a format never means touching the UI. */
export function parseQuestions(text: string, format?: ImportFormat, fileName = ''): ImportResult {
  const fmt = format ?? sniffFormat(text, fileName);
  switch (fmt) {
    case 'bank-json':
      return parseBankJson(text);
    case 'csv':
      return parseCsv(text);
    case 'gift':
      return parseGift(text);
    case 'aiken':
      return parseAiken(text);
    case 'moodle-xml':
      return parseMoodleXml(text);
    default:
      return parsePlain(text);
  }
}

// ── 1 · the bank JSON (the round-trip format) ────────────────────────────────

export function parseBankJson(text: string): ImportResult {
  const out = emptyResult();
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch (e) {
    out.problems.push({
      code: 'json-parse',
      severity: 'skipped',
      message: `That file is not valid JSON: ${e instanceof Error ? e.message : String(e)}`,
    });
    return finish(out);
  }
  return parseQuizBank(data);
}

/**
 * The bank object → quizzes.
 *
 * Accepts three shapes, because all three exist in the wild and refusing two of
 * them just makes the author reshape JSON by hand:
 *   • `{ title, quizzes: [ { topic, questions } ] }`  — the supplied shape
 *   • `{ topic, questions }`                          — one quiz on its own
 *   • `[ … ]`                                         — a bare question array
 */
export function parseQuizBank(data: unknown): ImportResult {
  const out = emptyResult();
  if (!data || typeof data !== 'object') {
    out.problems.push({ code: 'not-an-object', severity: 'skipped', message: 'The file does not contain a quiz bank.' });
    return finish(out);
  }

  const asFile = data as Partial<QuizBankFile> & Partial<QuizBankQuiz> & { questions?: unknown };
  if (typeof asFile.title === 'string') out.title = asFile.title;

  let raw: QuizBankQuiz[];
  if (Array.isArray(asFile.quizzes)) {
    raw = asFile.quizzes as QuizBankQuiz[];
  } else if (Array.isArray(asFile.questions)) {
    raw = [{ topic: (asFile as QuizBankQuiz).topic ?? '', questions: asFile.questions as QuizBankQuestion[] }];
  } else if (Array.isArray(data)) {
    raw = [{ topic: '', questions: data as QuizBankQuestion[] }];
  } else {
    out.problems.push({ code: 'no-quizzes', severity: 'skipped', message: 'No `quizzes` or `questions` array found.' });
    return finish(out);
  }

  raw.forEach((rawQuiz, qi) => {
    const quiz = emptyQuiz(typeof rawQuiz?.topic === 'string' ? rawQuiz.topic : '');
    // Preserve the source's own id (or its absence) so the round trip is byte-faithful.
    if (rawQuiz?.id !== undefined) quiz.sourceId = rawQuiz.id;
    const list = Array.isArray(rawQuiz?.questions) ? rawQuiz.questions : [];
    if (!Array.isArray(rawQuiz?.questions)) {
      out.problems.push({
        code: 'quiz-no-questions',
        severity: 'skipped',
        quizIndex: qi + 1,
        message: `Quiz ${qi + 1}${rawQuiz?.topic ? ` (${rawQuiz.topic})` : ''} has no questions array.`,
      });
    }
    list.forEach((rawQ, ii) => {
      const parsed = bankQuestionToModel(rawQ, out.problems, qi + 1, ii + 1);
      if (parsed) quiz.questions.push(parsed);
    });
    out.quizzes.push(quiz);
  });

  return finish(out);
}

/** One bank question → one model question, or null with a problem recorded. */
function bankQuestionToModel(
  raw: QuizBankQuestion | undefined,
  problems: ImportProblem[],
  quizIndex: number,
  questionIndex: number,
): Question | null {
  const at = { quizIndex, questionIndex };
  const skip = (code: string, message: string) => {
    problems.push({ code, severity: 'skipped', message: `Q${quizIndex}.${questionIndex}: ${message}`, ...at });
    return null;
  };

  if (!raw || typeof raw !== 'object') return skip('q-not-object', 'is not a question object.');
  const prompt = typeof raw.question === 'string' ? raw.question.trim() : '';
  if (!prompt) return skip('q-no-prompt', 'has no question text.');

  const optionsRecord = raw.options;
  if (!optionsRecord || typeof optionsRecord !== 'object') return skip('q-no-options', `"${clip(prompt)}" has no options.`);

  // Sort the letter keys so { B:…, A:… } imports in the order a human reads, not
  // in whatever order the JSON happened to be written.
  const letters = Object.keys(optionsRecord)
    .filter((k) => typeof optionsRecord[k] === 'string')
    .sort((a, b) => a.localeCompare(b, 'en'));
  const options = letters.map((k) => String(optionsRecord[k]));

  if (options.length < MIN_OPTIONS) return skip('q-too-few-options', `"${clip(prompt)}" has fewer than ${MIN_OPTIONS} options.`);
  if (options.length > MAX_OPTIONS) return skip('q-too-many-options', `"${clip(prompt)}" has more than ${MAX_OPTIONS} options.`);

  const answer = typeof raw.answer === 'string' ? raw.answer.trim().toUpperCase() : '';
  if (!answer) return skip('q-no-answer', `"${clip(prompt)}" has no answer.`);
  const correct = letters.findIndex((l) => l.trim().toUpperCase() === answer);
  if (correct < 0) {
    return skip('q-answer-unknown', `"${clip(prompt)}" answers "${answer}", which is not one of its options (${letters.join(', ')}).`);
  }

  const q: SingleChoice = {
    id: newId('q'),
    kind: 'single',
    prompt,
    options,
    correct,
    // Preserve the source letters ONLY when they are not the canonical A,B,C…
    // sequence. A bank keyed A–D round-trips through position; a bank keyed
    // "1,2,3" or "a,c,d" would otherwise come back out relabelled, which is a
    // silent edit to somebody else's file.
    ...(isCanonicalLetters(letters) ? {} : { sourceLetters: letters }),
  };

  if (typeof raw.explanation === 'string' && raw.explanation.trim()) q.explanation = raw.explanation.trim();
  return q;
}

function isCanonicalLetters(letters: string[]): boolean {
  return letters.every((l, i) => l === OPTION_LETTERS[i]);
}

/**
 * Model → the bank format, for hand-off and round-trip.
 *
 * LOSSY BY DESIGN, and the losses are the point: the bank format has nowhere to
 * put a cue, a layout, an override or a media reference, so those stay in
 * `course.json`. What it MUST preserve exactly is what it brought in — topic,
 * prompt, option order, option letters, answer letter, and the quiz's own id or its
 * absence — which is what the round-trip test asserts.
 *
 * FIDELITY IS THE DEFAULT: nothing is invented. `positionalIds` is how a course
 * authored in the UI (which has no source ids) gets the 1,2,3… a fresh bank should
 * carry — an explicit request, never a silent addition to somebody else's file.
 */
export function toQuizBank(
  quizzes: Quiz[],
  title?: string,
  opts: { numbered?: boolean; positionalIds?: boolean } = {},
): QuizBankFile {
  const numbered = opts.numbered !== false;
  return {
    ...(title ? { title } : {}),
    quizzes: quizzes.map((quiz, qi) => ({
      // Only emit an id when the source had one — see Quiz.sourceId. A course
      // authored in the UI (no source id) exports positional ids, which is what a
      // fresh bank should look like.
      ...(quiz.sourceId !== undefined ? { id: quiz.sourceId } : opts.positionalIds ? { id: qi + 1 } : {}),
      topic: quiz.topic,
      questions: quiz.questions.map((q, ii) => {
        const letters: readonly string[] = q.sourceLetters ?? OPTION_LETTERS;
        const options: Record<string, string> = {};
        const texts = q.kind === 'true-false' ? ['True', 'False'] : q.options;
        texts.forEach((text, i) => {
          options[letters[i] ?? OPTION_LETTERS[i] ?? String(i)] = text;
        });
        const correctIdx = q.kind === 'true-false' ? (q.correct ? 0 : 1) : q.kind === 'multi' ? q.correct[0] : q.correct;
        return {
          ...(numbered ? { number: ii + 1 } : {}),
          question: q.prompt,
          options,
          answer: String(letters[correctIdx] ?? OPTION_LETTERS[correctIdx] ?? 'A'),
          ...(q.explanation ? { explanation: q.explanation } : {}),
        };
      }),
    })),
  };
}

// ── 2 · CSV ──────────────────────────────────────────────────────────────────

/**
 * Delimiter-sniffing, quote-aware CSV.
 *
 * Hand-rolled rather than a dependency: this is ~40 lines, the dependency would be
 * bytes in a bundle that has a hard size budget, and the failure mode we care
 * about (a comma inside a quoted option — extremely common in this content:
 * "customer satisfaction, repeat business, …") is exactly what the 40 lines
 * handle.
 */
export function parseCsv(text: string): ImportResult {
  const out = emptyResult();
  const rows = splitCsvRows(text);
  if (rows.length < 2) {
    out.problems.push({ code: 'csv-empty', severity: 'skipped', message: 'That CSV has no data rows.' });
    return finish(out);
  }

  const header = rows[0].map((h) => h.trim().toLowerCase());
  const col = (...names: string[]) => header.findIndex((h) => names.includes(h));
  const iPrompt = col('question', 'prompt', 'q');
  const iAnswer = col('answer', 'correct', 'key');
  const iTopic = col('topic', 'section', 'quiz', 'unit');
  const iExpl = col('explanation', 'feedback', 'rationale');
  // Option columns: a,b,c,d… or option1,option2… Accept both, in order.
  const optionCols = header
    .map((h, i) => ({ h, i }))
    .filter(({ h }) => /^(?:option\s*\d+|[a-f])$/.test(h))
    .map(({ i }) => i);

  if (iPrompt < 0 || optionCols.length < MIN_OPTIONS || iAnswer < 0) {
    out.problems.push({
      code: 'csv-header',
      severity: 'skipped',
      message: 'Expected a header with "question", at least two option columns (a, b, c… or option1, option2…) and "answer".',
    });
    return finish(out);
  }

  const byTopic = new Map<string, Quiz>();
  rows.slice(1).forEach((row, r) => {
    if (row.every((c) => !c.trim())) return; // a blank line is not an error
    const prompt = (row[iPrompt] ?? '').trim();
    if (!prompt) {
      out.problems.push({ code: 'csv-no-prompt', severity: 'skipped', questionIndex: r + 2, message: `Row ${r + 2} has no question text.` });
      return;
    }
    const options = optionCols.map((c) => (row[c] ?? '').trim()).filter((v) => v.length > 0);
    if (options.length < MIN_OPTIONS) {
      out.problems.push({ code: 'csv-too-few-options', severity: 'skipped', questionIndex: r + 2, message: `Row ${r + 2} ("${clip(prompt)}") has fewer than ${MIN_OPTIONS} options.` });
      return;
    }
    const correct = answerToIndex((row[iAnswer] ?? '').trim(), options);
    if (correct < 0) {
      out.problems.push({ code: 'csv-answer-unknown', severity: 'skipped', questionIndex: r + 2, message: `Row ${r + 2} ("${clip(prompt)}") has an answer that matches no option.` });
      return;
    }
    const topic = iTopic >= 0 ? (row[iTopic] ?? '').trim() : '';
    const quiz = byTopic.get(topic) ?? emptyQuiz(topic);
    byTopic.set(topic, quiz);
    const q: SingleChoice = { id: newId('q'), kind: 'single', prompt, options, correct };
    const expl = iExpl >= 0 ? (row[iExpl] ?? '').trim() : '';
    if (expl) q.explanation = expl;
    quiz.questions.push(q);
  });

  out.quizzes = [...byTopic.values()];
  return finish(out);
}

/** An answer cell → an option index. Accepts a letter (`C`), a 1-based number
 *  (`3`), or the option's own text — all three appear in real exports. */
function answerToIndex(cell: string, options: string[]): number {
  const v = cell.trim();
  if (!v) return -1;
  const upper = v.toUpperCase();
  const byLetter = OPTION_LETTERS.indexOf(upper as (typeof OPTION_LETTERS)[number]);
  if (byLetter >= 0 && byLetter < options.length) return byLetter;
  const asNum = Number(v);
  if (Number.isInteger(asNum) && asNum >= 1 && asNum <= options.length) return asNum - 1;
  const byText = options.findIndex((o) => o.trim().toLowerCase() === v.toLowerCase());
  return byText;
}

/** Rows of cells. Handles quoted fields, escaped quotes, CRLF, and sniffs the
 *  delimiter from the header line. */
export function splitCsvRows(text: string): string[][] {
  const firstLine = text.split(/\r?\n/, 1)[0] ?? '';
  const delim = countOutsideQuotes(firstLine, '\t') > countOutsideQuotes(firstLine, ',') ? '\t' : countOutsideQuotes(firstLine, ';') > countOutsideQuotes(firstLine, ',') ? ';' : ',';

  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          cell += '"';
          i++;
        } else quoted = false;
      } else cell += ch;
      continue;
    }
    if (ch === '"') {
      quoted = true;
    } else if (ch === delim) {
      row.push(cell);
      cell = '';
    } else if (ch === '\n') {
      row.push(cell);
      rows.push(row);
      row = [];
      cell = '';
    } else if (ch !== '\r') {
      cell += ch;
    }
  }
  if (cell.length || row.length) {
    row.push(cell);
    rows.push(row);
  }
  return rows;
}

function countOutsideQuotes(line: string, ch: string): number {
  let n = 0;
  let quoted = false;
  for (const c of line) {
    if (c === '"') quoted = !quoted;
    else if (c === ch && !quoted) n++;
  }
  return n;
}

// ── 3 · GIFT ─────────────────────────────────────────────────────────────────

/**
 * Moodle's GIFT format, the subset that maps onto our question kinds:
 *
 *     ::title:: The prompt {=right ~wrong ~wrong #feedback}
 *     The prompt {T}          → true/false
 *
 * `$CATEGORY:` lines become quiz boundaries, which is how a GIFT export of a
 * multi-section bank keeps its sections.
 */
export function parseGift(text: string): ImportResult {
  const out = emptyResult();
  let current = emptyQuiz('');
  const push = () => {
    if (current.questions.length) out.quizzes.push(current);
  };

  // Split on blank lines, honouring the fact that a { } block may span lines.
  const blocks = splitGiftBlocks(text);
  blocks.forEach((block, bi) => {
    const catMatch = /^\$CATEGORY\s*:\s*(.+)$/im.exec(block);
    if (catMatch) {
      push();
      current = emptyQuiz(catMatch[1].trim().split('/').pop()?.trim() ?? '');
      return;
    }
    const open = block.indexOf('{');
    const close = block.lastIndexOf('}');
    if (open < 0 || close < open) return; // prose or a comment, not a question

    let prompt = block.slice(0, open).trim();
    const titled = /^::(.*?)::([\s\S]*)$/.exec(prompt);
    if (titled) prompt = titled[2].trim() || titled[1].trim();
    prompt = stripGiftEscapes(prompt);
    if (!prompt) {
      out.problems.push({ code: 'gift-no-prompt', severity: 'skipped', questionIndex: bi + 1, message: `A GIFT entry has no question text.` });
      return;
    }

    const body = block.slice(open + 1, close).trim();

    // True/false shorthand.
    if (/^(T|TRUE|F|FALSE)$/i.test(body)) {
      current.questions.push({ id: newId('q'), kind: 'true-false', prompt, correct: /^t/i.test(body) });
      return;
    }

    const options: string[] = [];
    let correct = -1;
    let feedback = '';
    // Answers are `=right` / `~wrong`, each optionally followed by `#feedback`.
    for (const m of body.matchAll(/([=~])\s*((?:[^=~#\\]|\\.)*)(?:#\s*((?:[^=~\\]|\\.)*))?/g)) {
      const textPart = stripGiftEscapes(m[2] ?? '').trim();
      if (!textPart) continue;
      // A weighted answer (`~%50%text`) is not a shape we score, so take it as a
      // plain distractor rather than dropping the question.
      const clean = textPart.replace(/^%-?\d+(?:\.\d+)?%/, '').trim();
      if (m[1] === '=' && correct < 0) correct = options.length;
      options.push(clean);
      if (m[3] && !feedback) feedback = stripGiftEscapes(m[3]).trim();
    }

    if (options.length < MIN_OPTIONS || correct < 0) {
      out.problems.push({
        code: 'gift-unsupported',
        severity: 'skipped',
        questionIndex: bi + 1,
        message: `"${clip(prompt)}" is a GIFT type we cannot score (no single correct choice).`,
      });
      return;
    }
    if (options.length > MAX_OPTIONS) {
      out.problems.push({ code: 'gift-too-many-options', severity: 'skipped', questionIndex: bi + 1, message: `"${clip(prompt)}" has more than ${MAX_OPTIONS} options.` });
      return;
    }
    const q: SingleChoice = { id: newId('q'), kind: 'single', prompt, options, correct };
    if (feedback) q.explanation = feedback;
    current.questions.push(q);
  });

  push();
  if (!out.quizzes.length) {
    out.problems.push({ code: 'gift-empty', severity: 'skipped', message: 'No GIFT questions found.' });
  }
  return finish(out);
}

function splitGiftBlocks(text: string): string[] {
  const lines = text.split(/\r?\n/);
  const blocks: string[] = [];
  let buf: string[] = [];
  let depth = 0;
  for (const line of lines) {
    if (/^\s*\/\//.test(line)) continue; // comment
    const opens = (line.match(/\{/g) ?? []).length;
    const closes = (line.match(/\}/g) ?? []).length;
    if (!line.trim() && depth === 0) {
      if (buf.length) blocks.push(buf.join('\n'));
      buf = [];
      continue;
    }
    buf.push(line);
    depth += opens - closes;
    if (depth <= 0 && /\}/.test(line)) {
      blocks.push(buf.join('\n'));
      buf = [];
      depth = 0;
    }
  }
  if (buf.length) blocks.push(buf.join('\n'));
  return blocks.filter((b) => b.trim().length > 0);
}

function stripGiftEscapes(s: string): string {
  return s.replace(/\\([=~#{}:])/g, '$1');
}

// ── 4 · Aiken ────────────────────────────────────────────────────────────────

/**
 * Aiken: the simplest format there is, and therefore the one people actually
 * hand-write.
 *
 *     What is the capital of Manitoba?
 *     A. Regina
 *     B. Winnipeg
 *     ANSWER: B
 */
export function parseAiken(text: string): ImportResult {
  const out = emptyResult();
  const quiz = emptyQuiz('');
  const lines = text.split(/\r?\n/);

  let prompt = '';
  let options: string[] = [];
  let letters: string[] = [];

  const flush = (answer: string, lineNo: number) => {
    const idx = letters.findIndex((l) => l === answer);
    if (!prompt) {
      out.problems.push({ code: 'aiken-no-prompt', severity: 'skipped', questionIndex: lineNo, message: `Line ${lineNo}: an ANSWER with no question above it.` });
    } else if (options.length < MIN_OPTIONS) {
      out.problems.push({ code: 'aiken-too-few-options', severity: 'skipped', questionIndex: lineNo, message: `Line ${lineNo}: "${clip(prompt)}" has fewer than ${MIN_OPTIONS} options.` });
    } else if (idx < 0) {
      out.problems.push({ code: 'aiken-answer-unknown', severity: 'skipped', questionIndex: lineNo, message: `Line ${lineNo}: "${clip(prompt)}" answers "${answer}", which is not one of its options.` });
    } else {
      quiz.questions.push({ id: newId('q'), kind: 'single', prompt, options: [...options], correct: idx });
    }
    prompt = '';
    options = [];
    letters = [];
  };

  lines.forEach((line, i) => {
    const answerMatch = /^\s*ANSWER\s*:\s*([A-Fa-f])\s*$/.exec(line);
    if (answerMatch) {
      flush(answerMatch[1].toUpperCase(), i + 1);
      return;
    }
    const optMatch = /^\s*([A-Fa-f])[.)]\s+(.*)$/.exec(line);
    if (optMatch && prompt) {
      letters.push(optMatch[1].toUpperCase());
      options.push(optMatch[2].trim());
      return;
    }
    const t = line.trim();
    if (!t) return;
    // A non-option, non-answer line while options are open starts a new question.
    if (options.length) flush('', i + 1);
    prompt = prompt ? `${prompt} ${t}` : t;
  });

  if (prompt && options.length) {
    out.problems.push({ code: 'aiken-no-answer', severity: 'skipped', message: `"${clip(prompt)}" has no ANSWER line.` });
  }
  if (quiz.questions.length) out.quizzes.push(quiz);
  else out.problems.push({ code: 'aiken-empty', severity: 'skipped', message: 'No Aiken questions found.' });
  return finish(out);
}

// ── 5 · Moodle XML ───────────────────────────────────────────────────────────

/**
 * Moodle XML, via DOMParser.
 *
 * The one format here that carries images, so it is the one an author with a
 * picture-based bank will reach for. We import the text and any `<img src>` in the
 * prompt; base64 `<file>` payloads are noted as repaired-with-loss rather than
 * silently dropped.
 *
 * Guarded on `DOMParser` because this module is also imported by pure Node tests.
 */
export function parseMoodleXml(text: string): ImportResult {
  const out = emptyResult();
  if (typeof DOMParser === 'undefined') {
    out.problems.push({ code: 'xml-unsupported', severity: 'skipped', message: 'XML import needs a browser environment.' });
    return finish(out);
  }
  const doc = new DOMParser().parseFromString(text, 'application/xml');
  if (doc.querySelector('parsererror')) {
    out.problems.push({ code: 'xml-parse', severity: 'skipped', message: 'That XML could not be parsed.' });
    return finish(out);
  }

  let current = emptyQuiz('');
  const push = () => {
    if (current.questions.length) out.quizzes.push(current);
  };

  const nodes = [...doc.querySelectorAll('question')];
  nodes.forEach((node, i) => {
    const type = node.getAttribute('type') ?? '';
    const nameText = textOf(node.querySelector(':scope > name > text'));

    if (type === 'category') {
      push();
      current = emptyQuiz(nameText.split('/').pop()?.trim() ?? '');
      return;
    }
    if (type !== 'multichoice' && type !== 'truefalse') {
      out.problems.push({ code: 'xml-unsupported-type', severity: 'skipped', questionIndex: i + 1, message: `Question ${i + 1} is a "${type || 'unknown'}" type we cannot score.` });
      return;
    }

    const promptHtml = textOf(node.querySelector(':scope > questiontext > text'));
    const prompt = htmlToPlain(promptHtml);
    if (!prompt) {
      out.problems.push({ code: 'xml-no-prompt', severity: 'skipped', questionIndex: i + 1, message: `Question ${i + 1} has no text.` });
      return;
    }

    const answers = [...node.querySelectorAll(':scope > answer')];
    if (type === 'truefalse') {
      const trueIsRight = answers.some((a) => /true/i.test(htmlToPlain(textOf(a.querySelector('text')))) && Number(a.getAttribute('fraction') ?? '0') > 0);
      current.questions.push({ id: newId('q'), kind: 'true-false', prompt, correct: trueIsRight });
      return;
    }

    const options: string[] = [];
    let correct = -1;
    for (const a of answers) {
      const optText = htmlToPlain(textOf(a.querySelector('text')));
      if (!optText) continue;
      if (Number(a.getAttribute('fraction') ?? '0') > 0 && correct < 0) correct = options.length;
      options.push(optText);
    }
    if (options.length < MIN_OPTIONS || correct < 0 || options.length > MAX_OPTIONS) {
      out.problems.push({ code: 'xml-bad-options', severity: 'skipped', questionIndex: i + 1, message: `"${clip(prompt)}" does not have between ${MIN_OPTIONS} and ${MAX_OPTIONS} options with one correct.` });
      return;
    }
    const q: SingleChoice = { id: newId('q'), kind: 'single', prompt, options, correct };
    const feedback = htmlToPlain(textOf(node.querySelector(':scope > generalfeedback > text')));
    if (feedback) q.explanation = feedback;

    const img = /<img[^>]+src\s*=\s*"([^"]+)"/i.exec(promptHtml);
    if (img) {
      const src = img[1];
      if (/^@@PLUGINFILE@@/.test(src)) {
        out.problems.push({
          code: 'xml-embedded-file',
          severity: 'repaired',
          questionIndex: i + 1,
          message: `"${clip(prompt)}" references an embedded image we could not extract — add the picture by hand.`,
        });
      } else {
        q.media = { kind: 'image', src, alt: '' };
      }
    }
    current.questions.push(q);
  });

  push();
  if (!out.quizzes.length) out.problems.push({ code: 'xml-empty', severity: 'skipped', message: 'No importable questions in that XML.' });
  return finish(out);
}

function textOf(el: Element | null): string {
  return el?.textContent ?? '';
}

/** HTML → plain text, without a parser: Moodle wraps everything in `<p>`, and we
 *  store plain strings because the runtime renders with `textContent` (see
 *  quizRuntime — imported markup is untrusted input, not a feature). */
function htmlToPlain(html: string): string {
  return html
    .replace(/<br\s*\/?>/gi, ' ')
    .replace(/<\/p>/gi, ' ')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/\s+/g, ' ')
    .trim();
}

// ── 6 · plain text (best effort) ─────────────────────────────────────────────

/**
 * Freeform notes: a question line, some option lines, and a marked answer.
 *
 * Explicitly BEST EFFORT, and labelled that way in the UI. It exists because the
 * alternative for someone with a Word document is retyping, and a parser that
 * gets 80% of it right and reports the rest beats that every time.
 *
 * Recognised answer markers: a trailing `*`, a leading `*`, `(correct)`, or an
 * `Answer: B` line.
 */
export function parsePlain(text: string): ImportResult {
  const out = emptyResult();
  const quiz = emptyQuiz('');
  const chunks = text.split(/\r?\n\s*\r?\n/);

  chunks.forEach((chunk, ci) => {
    const lines = chunk.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    if (lines.length < 2) return;

    let prompt = lines[0].replace(/^(?:Q\s*\d*[.):]?|\d+[.)])\s*/i, '').trim();
    const options: string[] = [];
    let correct = -1;
    let answerLetter = '';

    for (const line of lines.slice(1)) {
      const ansLine = /^(?:ANSWER|Answer|Correct)\s*[:=]\s*([A-Fa-f])\b/.exec(line);
      if (ansLine) {
        answerLetter = ansLine[1].toUpperCase();
        continue;
      }
      const m = /^(?:[A-Fa-f][.)]|[-•*])\s*(.*)$/.exec(line);
      const body = (m ? m[1] : line).trim();
      if (!body) continue;
      const starred = /\*\s*$/.test(body) || /^\*/.test(body) || /\((?:correct|right)\)\s*$/i.test(body);
      const clean = body
        .replace(/^\*+\s*/, '')
        .replace(/\s*\*+$/, '')
        .replace(/\s*\((?:correct|right)\)\s*$/i, '')
        .trim();
      if (starred && correct < 0) correct = options.length;
      options.push(clean);
    }

    if (answerLetter) {
      const byLetter = OPTION_LETTERS.indexOf(answerLetter as (typeof OPTION_LETTERS)[number]);
      if (byLetter >= 0 && byLetter < options.length) correct = byLetter;
    }

    if (!prompt || options.length < MIN_OPTIONS) return;
    if (correct < 0) {
      out.problems.push({
        code: 'plain-no-answer',
        severity: 'repaired',
        questionIndex: ci + 1,
        message: `"${clip(prompt)}" had no marked answer — imported with A selected. Check it.`,
      });
      correct = 0;
    }
    if (options.length > MAX_OPTIONS) {
      out.problems.push({ code: 'plain-too-many-options', severity: 'skipped', questionIndex: ci + 1, message: `"${clip(prompt)}" has more than ${MAX_OPTIONS} options.` });
      return;
    }
    quiz.questions.push({ id: newId('q'), kind: 'single', prompt, options, correct });
  });

  if (quiz.questions.length) out.quizzes.push(quiz);
  else out.problems.push({ code: 'plain-empty', severity: 'skipped', message: 'No questions recognised. Try the Quiz bank JSON or CSV format.' });
  return finish(out);
}

// ── mapping imported quizzes onto units ──────────────────────────────────────

export interface QuizUnitMapping {
  /** Index into the imported quizzes, or null for "leave this unit alone". */
  quizIndex: number | null;
  unitId: string;
  unitTitle: string;
  quizTopic: string;
  questionCount: number;
}

/**
 * Propose which imported quiz goes with which unit.
 *
 * WHY THIS IS SHOWN TO THE USER AND NOT JUST DONE: an off-by-one here is
 * invisible and catastrophic — section 3's video with section 4's questions looks
 * completely normal and is completely wrong. So the studio renders this as a
 * mapping table the author confirms.
 *
 * The proposal itself is: match on topic/title text when it is unambiguous, then
 * fall back to position for the rest. Text first because a bank exported in a
 * different order than the videos were uploaded is common; position second
 * because it is what an author means when the names do not match.
 */
export function proposeMapping(
  units: Array<{ id: string; title: string }>,
  quizzes: Array<{ topic: string; questions: unknown[] }>,
): QuizUnitMapping[] {
  const used = new Set<number>();
  const norm = (s: string) => s.trim().toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

  const byText = units.map((u) => {
    const target = norm(u.title);
    if (!target) return -1;
    const exact = quizzes.findIndex((q, i) => !used.has(i) && norm(q.topic) === target);
    if (exact >= 0) {
      used.add(exact);
      return exact;
    }
    const partial = quizzes.findIndex(
      (q, i) => !used.has(i) && norm(q.topic).length > 3 && (norm(q.topic).includes(target) || target.includes(norm(q.topic))),
    );
    if (partial >= 0) {
      used.add(partial);
      return partial;
    }
    return -1;
  });

  return units.map((u, i) => {
    let idx = byText[i];
    if (idx < 0) {
      // Positional fallback: the first still-unused quiz at or after this
      // position, so a partially text-matched import does not shuffle the rest.
      idx = quizzes.findIndex((_, qi) => !used.has(qi) && qi >= i);
      if (idx < 0) idx = quizzes.findIndex((_, qi) => !used.has(qi));
      if (idx >= 0) used.add(idx);
    }
    const quiz = idx >= 0 ? quizzes[idx] : undefined;
    return {
      quizIndex: idx >= 0 ? idx : null,
      unitId: u.id,
      unitTitle: u.title,
      quizTopic: quiz?.topic ?? '',
      questionCount: quiz?.questions.length ?? 0,
    };
  });
}

/** Quizzes the proposed mapping leaves with nowhere to go. Surfaced so the author
 *  can add units for them rather than losing them. */
export function unmappedQuizzes(mapping: QuizUnitMapping[], quizCount: number): number[] {
  const taken = new Set(mapping.map((m) => m.quizIndex).filter((i): i is number => i != null));
  return Array.from({ length: quizCount }, (_, i) => i).filter((i) => !taken.has(i));
}

// ── JSON round-trip of ONE quiz (the editor's JSON view) ─────────────────────

/**
 * The per-quiz JSON the studio's "Edit as JSON" tab shows.
 *
 * Deliberately the FULL model shape (`Quiz`), not the bank format: this view is
 * for power-editing what the UI can already do — cues, layouts, option styles,
 * explanations — so it must be able to express all of it. The bank format is for
 * exchange with people; this is for the author who would rather type.
 */
export function quizToJson(quiz: Quiz): string {
  return JSON.stringify(quiz, null, 2);
}

export interface QuizJsonParse {
  quiz: Quiz | null;
  error: string | null;
}

/**
 * Parse an edited quiz back.
 *
 * Ids are PRESERVED when present and minted when absent, which is what makes this
 * non-destructive: a learner's in-progress attempt and every recorded answer key
 * off question ids, so silently reminting them on every JSON save would orphan the
 * records. Reordering, editing text and adding questions all keep their ids.
 */
export function quizFromJson(text: string, fallbackTopic = ''): QuizJsonParse {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch (e) {
    return { quiz: null, error: e instanceof Error ? e.message : String(e) };
  }
  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    return { quiz: null, error: 'Expected an object with a "questions" array.' };
  }
  const raw = data as Partial<Quiz>;
  if (!Array.isArray(raw.questions)) return { quiz: null, error: 'Missing the "questions" array.' };

  const questions: Question[] = [];
  for (const [i, q] of raw.questions.entries()) {
    if (!q || typeof q !== 'object') return { quiz: null, error: `Question ${i + 1} is not an object.` };
    const kind = (q as Question).kind ?? 'single';
    const prompt = typeof (q as Question).prompt === 'string' ? (q as Question).prompt : '';
    if (kind === 'true-false') {
      questions.push({ ...(q as object), id: (q as Question).id || newId('q'), kind: 'true-false', prompt, correct: Boolean((q as { correct?: unknown }).correct) } as Question);
      continue;
    }
    const options = (q as { options?: unknown }).options;
    if (!Array.isArray(options) || options.some((o) => typeof o !== 'string')) {
      return { quiz: null, error: `Question ${i + 1} needs an "options" array of strings.` };
    }
    if (kind === 'multi') {
      const correct = (q as { correct?: unknown }).correct;
      if (!Array.isArray(correct) || correct.some((n) => !Number.isInteger(n))) {
        return { quiz: null, error: `Question ${i + 1} needs "correct" as an array of option indices.` };
      }
      questions.push({ ...(q as object), id: (q as Question).id || newId('q'), kind: 'multi', prompt, options, correct } as Question);
      continue;
    }
    const correct = (q as { correct?: unknown }).correct;
    if (!Number.isInteger(correct)) return { quiz: null, error: `Question ${i + 1} needs "correct" as an option index (0-based).` };
    questions.push({ ...(q as object), id: (q as Question).id || newId('q'), kind: 'single', prompt, options, correct: correct as number } as Question);
  }

  return {
    quiz: {
      id: raw.id || newId('qz'),
      topic: typeof raw.topic === 'string' ? raw.topic : fallbackTopic,
      questions,
      ...(raw.sourceId !== undefined ? { sourceId: raw.sourceId } : {}),
      ...(raw.gating ? { gating: raw.gating } : {}),
      ...(raw.intro ? { intro: raw.intro } : {}),
    },
    error: null,
  };
}

function clip(s: string, n = 42): string {
  const t = s.trim();
  return t.length > n ? `${t.slice(0, n - 1)}…` : t;
}

/** A fresh question with the default option count — re-exported so the editor
 *  does not need two imports to add a row. */
export { DEFAULT_OPTION_COUNT };
