// The PDF side of type: which base font stands in for each CSS stack, how wide a
// string is in it, and — the part that stops the export from ever throwing — what
// to do about characters those fonts cannot encode.
//
// The Standard-14 fonts use WinAnsi encoding, which covers Latin-1 plus the usual
// typographic extras. Anything outside it (CJK, emoji, most symbols) makes pdf-lib
// throw from `widthOfTextAtSize` and `drawText` alike. A deck with one emoji in a
// bullet would abort the whole export, so every string is put through
// `sanitizeForPdf` on the way in — measurement and drawing both — and the caller
// gets told how many characters had to be replaced.

import type { PDFDocument, PDFFont } from 'pdf-lib';
import { StandardFonts } from 'pdf-lib';
import { baseFamilyFor, isBold, type BaseFamily } from './fontSpec';
import type { TextMeasurer } from './recordingSurface';

/** Unicode code points WinAnsi encodes in its 0x80–0x9F block. */
const WIN_ANSI_EXTRAS = new Set([
  0x20ac, 0x201a, 0x0192, 0x201e, 0x2026, 0x2020, 0x2021, 0x02c6, 0x2030, 0x0160, 0x2039, 0x0152, 0x017d, 0x2018,
  0x2019, 0x201c, 0x201d, 0x2022, 0x2013, 0x2014, 0x02dc, 0x2122, 0x0161, 0x203a, 0x0153, 0x017e, 0x0178,
]);

/** Best-effort stand-ins for symbols a technical deck plausibly contains. Keeping
 *  the meaning beats dropping the glyph: "A -> B" still reads, "A  B" does not. */
const TRANSLITERATIONS = new Map<number, string>([
  [0x2192, '->'],
  [0x2190, '<-'],
  [0x2194, '<->'],
  [0x21d2, '=>'],
  [0x2260, '!='],
  [0x2264, '<='],
  [0x2265, '>='],
  [0x2248, '~'],
  [0x00d7, 'x'],
  [0x2212, '-'],
  [0x2032, "'"],
  [0x2033, '"'],
  [0x2010, '-'],
  [0x2011, '-'],
  [0x2012, '-'],
  [0x2015, '-'],
  [0x00a0, ' '],
  [0x2009, ' '],
  [0x200a, ' '],
  [0x2007, ' '],
  [0x202f, ' '],
  [0x200b, ''],
  [0xfeff, ''],
]);

function isEncodable(codePoint: number): boolean {
  if (codePoint >= 0x20 && codePoint <= 0x7e) return true;
  if (codePoint >= 0xa1 && codePoint <= 0xff) return true;
  return WIN_ANSI_EXTRAS.has(codePoint);
}

export interface SanitizedText {
  text: string;
  /** How many source characters could not be represented. */
  dropped: number;
}

/**
 * Make `input` safe for a Standard-14 font.
 *
 * Order matters: transliterate first (so an arrow becomes "->" rather than
 * vanishing), then keep what WinAnsi can encode, then drop the rest. Dropping
 * rather than substituting a visible placeholder is deliberate — a page of "?"
 * boxes looks broken, whereas missing decoration reads as a design choice, and the
 * count surfaces in the export result so the user is told either way.
 */
export function sanitizeForPdf(input: string): SanitizedText {
  let out = '';
  let dropped = 0;
  for (const char of input) {
    const codePoint = char.codePointAt(0) ?? 0;
    const swap = TRANSLITERATIONS.get(codePoint);
    if (swap !== undefined) {
      out += swap;
      continue;
    }
    if (isEncodable(codePoint)) {
      out += char;
      continue;
    }
    // Tabs and newlines never reach a single-line `fillText`, but a stray one
    // would break the text object rather than merely look wrong.
    if (char === '\t') {
      out += ' ';
      continue;
    }
    dropped += 1;
  }
  return { text: out, dropped };
}

/** The six embedded faces: three families × regular and bold. */
type FaceKey = `${BaseFamily}-${'regular' | 'bold'}`;

const STANDARD_FACES: Record<FaceKey, StandardFonts> = {
  'helvetica-regular': StandardFonts.Helvetica,
  'helvetica-bold': StandardFonts.HelveticaBold,
  'times-regular': StandardFonts.TimesRoman,
  'times-bold': StandardFonts.TimesRomanBold,
  'courier-regular': StandardFonts.Courier,
  'courier-bold': StandardFonts.CourierBold,
};

export interface PdfFontBank extends TextMeasurer {
  /** The face to set for a given CSS stack and weight. */
  faceFor(stack: string, weight: number): PDFFont;
  /** Total characters dropped across every measurement and draw so far. */
  droppedCharacters(): number;
}

/**
 * Embed the Standard-14 faces once and hand back a bank that both measures and
 * resolves them.
 *
 * The same bank must be used for measuring during recording AND for drawing during
 * writing. That is the invariant that keeps the exported page's line breaks
 * identical to the ones the layouts computed — two banks with two sets of metrics
 * would silently reflow the text.
 */
export async function createFontBank(doc: PDFDocument): Promise<PdfFontBank> {
  const faces = new Map<FaceKey, PDFFont>();
  for (const [key, standard] of Object.entries(STANDARD_FACES) as [FaceKey, StandardFonts][]) {
    faces.set(key, await doc.embedFont(standard));
  }

  let dropped = 0;
  const keyFor = (stack: string, weight: number): FaceKey =>
    `${baseFamilyFor(stack)}-${isBold(weight) ? 'bold' : 'regular'}`;

  const resolve = (stack: string, weight: number): PDFFont => {
    const face = faces.get(keyFor(stack, weight));
    // The map is exhaustive over the key type, so this is unreachable — but a
    // non-null assertion here would be a landmine if the key scheme ever changes.
    if (!face) throw new Error(`No embedded face for ${stack} @ ${weight}`);
    return face;
  };

  return {
    faceFor: resolve,

    widthOf(text, size, weight, stack) {
      if (!text) return 0;
      const clean = sanitizeForPdf(text);
      dropped += clean.dropped;
      if (!clean.text) return 0;
      try {
        return resolve(stack, weight).widthOfTextAtSize(clean.text, size);
      } catch {
        // Belt and braces: a glyph that slips past the encodable check must not be
        // able to abort a layout pass. An approximate width keeps the page sane.
        return clean.text.length * size * 0.5;
      }
    },

    droppedCharacters: () => dropped,
  };
}
