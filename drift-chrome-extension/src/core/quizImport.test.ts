import { describe, expect, it } from 'vitest';
import {
  parseAiken,
  parseCsv,
  parseGift,
  parseQuestions,
  parseQuizBank,
  proposeMapping,
  quizFromJson,
  quizToJson,
  sniffFormat,
  splitCsvRows,
  toQuizBank,
  unmappedQuizzes,
  type QuizBankFile,
} from './quizImport';
import { OPTION_LETTERS, type SingleChoice } from './quizCourse';

/** A faithful slice of the supplied Onboarding Quizzes file, including the things
 *  that break naive parsers: an option containing commas, an option 178 characters
 *  long, and an ampersand in a topic. */
const BANK: QuizBankFile = {
  title: 'Onboarding Quizzes',
  quizzes: [
    {
      id: 1,
      topic: 'Brand Foundation & Mission',
      questions: [
        {
          number: 1,
          question: 'Where is Flamingo Plus Cannabis based?',
          options: { A: 'Regina, Saskatchewan', B: 'Calgary, Alberta', C: 'Winnipeg, Manitoba', D: 'Toronto, Ontario' },
          answer: 'C',
        },
        {
          number: 2,
          question: 'According to the onboarding script, how does Flamingo Plus measure success?',
          options: {
            A: 'By the total number of transactions processed per hour',
            B: 'By sales volume alone',
            C: 'By customer satisfaction, repeat business, customer confidence, and long term relationships',
            D: 'By pushing the highest priced premium inventory',
          },
          answer: 'C',
        },
      ],
    },
    {
      id: 2,
      topic: 'Core Values',
      questions: [
        {
          number: 1,
          question: 'Which core value emphasizes recommending products based on customer needs?',
          options: { A: 'Knowledge First', B: 'Prioritize Customers', C: 'Elevate the Standard', D: 'Team Over Self' },
          answer: 'B',
        },
      ],
    },
  ],
};

describe('the quiz-bank round trip — the contract', () => {
  it('parses the supplied shape into units of questions', () => {
    const result = parseQuizBank(BANK);
    expect(result.problems).toEqual([]);
    expect(result.title).toBe('Onboarding Quizzes');
    expect(result.counts).toEqual({ quizzes: 2, questions: 3, skipped: 0 });
    expect(result.quizzes[0].topic).toBe('Brand Foundation & Mission');
  });

  it('converts the answer LETTER to an option INDEX', () => {
    const q = parseQuizBank(BANK).quizzes[0].questions[0] as SingleChoice;
    // "C" is a position, and positions are what shuffling invalidates — so the model
    // stores 2, not 'C'.
    expect(q.correct).toBe(2);
    expect(q.options[q.correct]).toBe('Winnipeg, Manitoba');
  });

  it('round-trips deep-equal', () => {
    const parsed = parseQuizBank(BANK);
    expect(toQuizBank(parsed.quizzes, parsed.title)).toEqual(BANK);
  });

  it('sorts letter keys, so option order does not depend on JSON key order', () => {
    const scrambled: QuizBankFile = {
      quizzes: [{ topic: 't', questions: [{ question: 'q', options: { C: 'third', A: 'first', B: 'second' }, answer: 'A' }] }],
    };
    const q = parseQuizBank(scrambled).quizzes[0].questions[0] as SingleChoice;
    expect(q.options).toEqual(['first', 'second', 'third']);
    expect(q.correct).toBe(0);
  });

  it('preserves non-canonical option keys so somebody else’s file comes back unchanged', () => {
    const numbered: QuizBankFile = {
      quizzes: [{ topic: 't', questions: [{ number: 1, question: 'q', options: { '1': 'one', '2': 'two' }, answer: '2' }] }],
    };
    const parsed = parseQuizBank(numbered);
    expect(parsed.quizzes[0].questions[0].sourceLetters).toEqual(['1', '2']);
    expect(toQuizBank(parsed.quizzes)).toEqual(numbered);
  });

  it('does not record sourceLetters for a canonical A–D bank', () => {
    expect(parseQuizBank(BANK).quizzes[0].questions[0].sourceLetters).toBeUndefined();
  });
});

describe('problems are reported, never thrown', () => {
  it('keeps the good questions when one is broken', () => {
    const broken: QuizBankFile = {
      quizzes: [
        {
          topic: 't',
          questions: [
            { question: 'fine', options: { A: 'a', B: 'b' }, answer: 'A' },
            { question: 'no answer', options: { A: 'a', B: 'b' }, answer: '' },
            { question: 'answer points nowhere', options: { A: 'a', B: 'b' }, answer: 'D' },
            { question: 'also fine', options: { A: 'a', B: 'b' }, answer: 'B' },
          ],
        },
      ],
    };
    const result = parseQuizBank(broken);
    // 77 of 78 imported is the behaviour that matters: the alternative sends the
    // author back to a text editor to hunt one typo at a time.
    expect(result.quizzes[0].questions).toHaveLength(2);
    expect(result.counts.skipped).toBe(2);
    expect(result.problems.map((p) => p.code)).toEqual(['q-no-answer', 'q-answer-unknown']);
  });

  it('reports a message naming the offending question', () => {
    const result = parseQuizBank({ quizzes: [{ topic: 't', questions: [{ question: 'Where is it?', options: { A: 'a' }, answer: 'A' }] }] });
    expect(result.problems[0].message).toContain('Where is it?');
  });

  it('returns a problem rather than throwing on malformed JSON', () => {
    const result = parseQuestions('{ not json', 'bank-json');
    expect(result.quizzes).toEqual([]);
    expect(result.problems[0].code).toBe('json-parse');
  });

  it('accepts a bare question array and a single quiz object', () => {
    expect(parseQuizBank([{ question: 'q', options: { A: 'a', B: 'b' }, answer: 'B' }]).quizzes[0].questions).toHaveLength(1);
    expect(parseQuizBank({ topic: 'solo', questions: [{ question: 'q', options: { A: 'a', B: 'b' }, answer: 'A' }] }).quizzes[0].topic).toBe('solo');
  });
});

describe('CSV', () => {
  it('handles a quoted comma inside an option — the case this content is full of', () => {
    const csv = [
      'question,a,b,c,answer,topic',
      '"How is success measured?","By volume","By customer satisfaction, repeat business, and confidence","By transactions",B,Mission',
    ].join('\n');
    const result = parseCsv(csv);
    expect(result.problems).toEqual([]);
    const q = result.quizzes[0].questions[0] as SingleChoice;
    expect(q.options[1]).toBe('By customer satisfaction, repeat business, and confidence');
    expect(q.correct).toBe(1);
    expect(result.quizzes[0].topic).toBe('Mission');
  });

  it('accepts an answer as a letter, a 1-based number, or the option text', () => {
    const rows = (answer: string) => parseCsv(`question,a,b,answer\nq,alpha,beta,${answer}`).quizzes[0].questions[0] as SingleChoice;
    expect(rows('B').correct).toBe(1);
    expect(rows('2').correct).toBe(1);
    expect(rows('beta').correct).toBe(1);
  });

  it('groups rows into one quiz per topic', () => {
    const csv = 'question,a,b,answer,topic\nq1,x,y,A,One\nq2,x,y,B,Two\nq3,x,y,A,One';
    const result = parseCsv(csv);
    expect(result.quizzes.map((q) => [q.topic, q.questions.length])).toEqual([
      ['One', 2],
      ['Two', 1],
    ]);
  });

  it('reports a bad header instead of guessing', () => {
    expect(parseCsv('a,b,c\n1,2,3').problems[0].code).toBe('csv-header');
  });

  it('splits rows with escaped quotes and CRLF', () => {
    expect(splitCsvRows('a,"b ""quoted"" c"\r\nd,e')).toEqual([['a', 'b "quoted" c'], ['d', 'e']]);
  });

  it('sniffs a tab-delimited file', () => {
    const q = parseCsv('question\ta\tb\tanswer\nq\tx\ty\tB').quizzes[0].questions[0] as SingleChoice;
    expect(q.correct).toBe(1);
  });
});

describe('GIFT', () => {
  it('parses multiple choice with feedback', () => {
    const gift = '::Capital::What is the capital of Manitoba? {\n =Winnipeg #Correct.\n ~Regina\n ~Calgary\n}';
    const q = parseGift(gift).quizzes[0].questions[0] as SingleChoice;
    expect(q.prompt).toBe('What is the capital of Manitoba?');
    expect(q.options).toEqual(['Winnipeg', 'Regina', 'Calgary']);
    expect(q.correct).toBe(0);
    expect(q.explanation).toBe('Correct.');
  });

  it('parses the true/false shorthand', () => {
    const parsed = parseGift('Manitoba is a province. {T}');
    expect(parsed.quizzes[0].questions[0]).toMatchObject({ kind: 'true-false', correct: true });
  });

  it('uses $CATEGORY as a quiz boundary', () => {
    const gift = ['$CATEGORY: bank/Mission', '', 'q1 {=a ~b}', '', '$CATEGORY: bank/Values', '', 'q2 {=a ~b}'].join('\n');
    expect(parseGift(gift).quizzes.map((q) => q.topic)).toEqual(['Mission', 'Values']);
  });

  it('skips a GIFT type it cannot score, and says so', () => {
    const parsed = parseGift('What year? {#1985}');
    expect(parsed.problems[0].code).toBe('gift-unsupported');
  });
});

describe('Aiken', () => {
  it('parses the plainest format there is', () => {
    const aiken = ['What is the capital of Manitoba?', 'A. Regina', 'B. Winnipeg', 'ANSWER: B'].join('\n');
    const q = parseAiken(aiken).quizzes[0].questions[0] as SingleChoice;
    expect(q.prompt).toBe('What is the capital of Manitoba?');
    expect(q.correct).toBe(1);
  });

  it('parses several questions in one file', () => {
    const aiken = ['Q one?', 'A. a', 'B. b', 'ANSWER: A', 'Q two?', 'A. c', 'B. d', 'ANSWER: B'].join('\n');
    expect(parseAiken(aiken).quizzes[0].questions).toHaveLength(2);
  });

  it('reports an ANSWER letter that matches no option', () => {
    expect(parseAiken(['q?', 'A. a', 'B. b', 'ANSWER: D'].join('\n')).problems[0].code).toBe('aiken-answer-unknown');
  });
});

describe('format sniffing', () => {
  it('recognises each format from its bytes, not its extension', () => {
    expect(sniffFormat('{"quizzes":[]}')).toBe('bank-json');
    expect(sniffFormat('<?xml version="1.0"?><quiz></quiz>')).toBe('moodle-xml');
    expect(sniffFormat('q {=a ~b}')).toBe('gift');
    expect(sniffFormat('q?\nA. a\nB. b\nANSWER: A')).toBe('aiken');
    expect(sniffFormat('question,a,b,answer\nq,x,y,A')).toBe('csv');
    expect(sniffFormat('just some notes')).toBe('plain');
  });

  it('checks GIFT before Aiken, since a GIFT file can contain "A." lines', () => {
    expect(sniffFormat('A. something\n\nq {=a ~b}')).toBe('gift');
  });
});

describe('mapping quizzes onto units', () => {
  const units = [
    { id: 'u1', title: 'Brand Foundation & Mission' },
    { id: 'u2', title: 'Core Values' },
    { id: 'u3', title: 'Role & Standards' },
  ];

  it('matches on title first, so a bank in a different order still lands right', () => {
    const quizzes = [
      { topic: 'Core Values', questions: [1] },
      { topic: 'Role & Standards', questions: [1, 2] },
      { topic: 'Brand Foundation & Mission', questions: [1, 2, 3] },
    ];
    const mapping = proposeMapping(units, quizzes);
    expect(mapping.map((m) => m.quizIndex)).toEqual([2, 0, 1]);
    expect(mapping[0].questionCount).toBe(3);
  });

  it('falls back to position when titles do not match', () => {
    const quizzes = [{ topic: '', questions: [1] }, { topic: '', questions: [1] }, { topic: '', questions: [1] }];
    expect(proposeMapping(units, quizzes).map((m) => m.quizIndex)).toEqual([0, 1, 2]);
  });

  it('never assigns one quiz to two units', () => {
    const quizzes = [{ topic: 'Core Values', questions: [1] }];
    const mapping = proposeMapping(units, quizzes);
    const assigned = mapping.map((m) => m.quizIndex).filter((i) => i != null);
    expect(new Set(assigned).size).toBe(assigned.length);
  });

  it('reports quizzes with nowhere to go rather than dropping them silently', () => {
    const quizzes = [{ topic: 'a', questions: [1] }, { topic: 'b', questions: [1] }, { topic: 'c', questions: [1] }, { topic: 'd', questions: [1] }];
    const mapping = proposeMapping(units, quizzes);
    expect(unmappedQuizzes(mapping, quizzes.length)).toHaveLength(1);
  });
});

describe('the JSON editing view', () => {
  it('round-trips a quiz through text', () => {
    const quiz = parseQuizBank(BANK).quizzes[0];
    const back = quizFromJson(quizToJson(quiz));
    expect(back.error).toBeNull();
    expect(back.quiz).toEqual(quiz);
  });

  it('PRESERVES question ids, so recorded answers stay attached', () => {
    const quiz = parseQuizBank(BANK).quizzes[0];
    const ids = quiz.questions.map((q) => q.id);
    const edited = quizToJson(quiz).replace('Where is Flamingo Plus Cannabis based?', 'Where is it based?');
    const back = quizFromJson(edited);
    expect(back.quiz?.questions.map((q) => q.id)).toEqual(ids);
  });

  it('mints an id for a question typed without one', () => {
    const back = quizFromJson('{"topic":"t","questions":[{"kind":"single","prompt":"q","options":["a","b"],"correct":0}]}');
    expect(back.quiz?.questions[0].id).toMatch(/^q_/);
  });

  it('returns a readable error rather than throwing', () => {
    expect(quizFromJson('{ nope').error).toBeTruthy();
    expect(quizFromJson('{"questions":[{"prompt":"q","options":["a"]}]}').error).toContain('correct');
    expect(quizFromJson('{"questions":[{"prompt":"q","correct":0}]}').error).toContain('options');
  });

  it('carries layout and cue through the JSON view, so the file can express everything the UI can', () => {
    const json = JSON.stringify({
      topic: 't',
      questions: [{ id: 'q1', kind: 'single', prompt: 'q', options: ['a', 'b'], correct: 1, layout: 'grid', optionStyle: 'pill', cue: { start: 12, end: 18 } }],
    });
    const q = quizFromJson(json).quiz?.questions[0] as SingleChoice;
    expect(q.layout).toBe('grid');
    expect(q.optionStyle).toBe('pill');
    expect(q.cue).toEqual({ start: 12, end: 18 });
  });
});

describe('OPTION_LETTERS', () => {
  it('covers the maximum option count', () => {
    expect(OPTION_LETTERS).toEqual(['A', 'B', 'C', 'D', 'E', 'F']);
  });
});
