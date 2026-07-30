// CSS colour strings → the numeric RGBA the PDF writer needs.
//
// The renderer only ever produces three shapes: a `#rrggbb` (or `#rgb`) hex from
// the theme, an `rgba(r, g, b, a)` from `withAlpha`, and the literal
// `'transparent'` that `StyleKit.panel` uses to clear a shadow. Anything else is
// a colour we did not write, so it parses to null and the caller skips the paint
// rather than guessing — an invisible element beats a wrong-coloured one.

export interface Rgba {
  /** 0..1, as PDF wants it. */
  r: number;
  g: number;
  b: number;
  /** 0..1. */
  a: number;
}

export const TRANSPARENT: Rgba = { r: 0, g: 0, b: 0, a: 0 };

const HEX_SHORT = /^#([\da-f])([\da-f])([\da-f])$/i;
const HEX_LONG = /^#([\da-f]{2})([\da-f]{2})([\da-f]{2})([\da-f]{2})?$/i;
const RGB_FUNCTIONAL = /^rgba?\(([^)]+)\)$/i;

/** A handful of CSS keywords the renderer or a user theme can realistically hold. */
const KEYWORDS: Record<string, string> = {
  transparent: '#00000000',
  black: '#000000',
  white: '#ffffff',
  red: '#ff0000',
  green: '#008000',
  blue: '#0000ff',
  gray: '#808080',
  grey: '#808080',
};

const clamp01 = (n: number): number => (n < 0 ? 0 : n > 1 ? 1 : n);

/** Parse a CSS colour, or null when it is not one of the forms we emit. */
export function parseColor(input: string | null | undefined): Rgba | null {
  if (!input) return null;
  const raw = input.trim().toLowerCase();
  const text = KEYWORDS[raw] ?? raw;

  const short = HEX_SHORT.exec(text);
  if (short) {
    const [, r, g, b] = short;
    return {
      r: parseInt(r + r, 16) / 255,
      g: parseInt(g + g, 16) / 255,
      b: parseInt(b + b, 16) / 255,
      a: 1,
    };
  }

  const long = HEX_LONG.exec(text);
  if (long) {
    const [, r, g, b, a] = long;
    return {
      r: parseInt(r, 16) / 255,
      g: parseInt(g, 16) / 255,
      b: parseInt(b, 16) / 255,
      a: a === undefined ? 1 : parseInt(a, 16) / 255,
    };
  }

  const functional = RGB_FUNCTIONAL.exec(text);
  if (functional) {
    // Both the legacy comma form and the modern space/slash form, because a user
    // pasting a colour from a design tool gets either.
    const parts = functional[1]
      .replace(/\//g, ' ')
      .split(/[\s,]+/)
      .filter(Boolean);
    if (parts.length < 3) return null;
    const channel = (token: string): number =>
      token.endsWith('%') ? clamp01(parseFloat(token) / 100) : clamp01(parseFloat(token) / 255);
    const r = channel(parts[0]);
    const g = channel(parts[1]);
    const b = channel(parts[2]);
    if (!Number.isFinite(r) || !Number.isFinite(g) || !Number.isFinite(b)) return null;
    const alphaToken = parts[3];
    const a =
      alphaToken === undefined
        ? 1
        : clamp01(alphaToken.endsWith('%') ? parseFloat(alphaToken) / 100 : parseFloat(alphaToken));
    return { r, g, b, a: Number.isFinite(a) ? a : 1 };
  }

  return null;
}

/** Stable `#rrggbb` key for swatch de-duplication. Alpha is deliberately dropped:
 *  Illustrator swatches are opaque colours, opacity is a separate object property. */
export function toHexKey({ r, g, b }: Rgba): string {
  const byte = (n: number): string =>
    Math.round(clamp01(n) * 255)
      .toString(16)
      .padStart(2, '0');
  return `#${byte(r)}${byte(g)}${byte(b)}`;
}

/** Multiply in an inherited `globalAlpha`. */
export function withOpacity(color: Rgba, opacity: number): Rgba {
  return { ...color, a: clamp01(color.a * opacity) };
}

export function isInvisible(color: Rgba): boolean {
  return color.a <= 0.001;
}
