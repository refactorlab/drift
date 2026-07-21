// Icon keywords → real vector artwork, via the Iconify public API (lucide set).
//
// WHY WE FETCH SVG **TEXT** AND NOT `<img src="https://api.iconify.design/…">`:
// the video exporter draws icons into a canvas and then calls
// `canvas.captureStream()`. Drawing a cross-origin image TAINTS the canvas, and a
// tainted canvas makes captureStream/toBlob throw a SecurityError — the video
// export would break at the very last step, long after the icons "looked fine" in
// the preview. Iconify does send permissive CORS headers, so `crossOrigin` would
// usually work, but "usually" is not a good property for the one code path that
// can only fail at the end of a multi-minute render. Fetching the markup and
// re-serving it as a `data:` URI is same-origin by construction, so the canvas
// can NEVER be tainted. It also lets us recolour reliably (see `tint`) instead of
// depending on the API's `?color=` handling per icon.
//
// RESOLUTION CHAIN, cheapest first:
//   1. the keyword as a literal lucide icon name  (`shield` → lucide:shield)
//   2. Iconify search for the keyword             (`encryption` → lucide:lock)
//   3. each caller-supplied fallback keyword, same two steps
//   4. a hardcoded generic                        (`circle`)
// Every step is memoised — by keyword AND by resolved name — so a deck that uses
// "security" on eight slides makes one network call, and a re-render makes none.
//
// EVERYTHING FAILS SOFT. No network, offline, blocked host, 500 — you get the
// generic icon (or none), never an exception. A deck must always render.

/** Icons every deck can fall back on, in descending order of usefulness. */
const GENERIC_FALLBACKS = ['circle', 'square', 'box'];

/** The icon drawn when even the generics can't be fetched. */
export const FALLBACK_ICON = 'circle';

const API = 'https://api.iconify.design';
const PREFIX = 'lucide';

/** A resolved icon: the lucide name plus its raw SVG markup. */
export interface ResolvedIcon {
  /** The lucide icon name that was matched, e.g. 'shield-check'. */
  name: string;
  /** Raw `<svg>…</svg>` markup, uncoloured. */
  svg: string;
}

/** Normalise a model-written keyword into something searchable. */
export function normalizeKeyword(keyword: string): string {
  return keyword
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9\s-]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .split(' ')[0] ?? '';
}

/**
 * Recolour SVG markup. Lucide icons are STROKE-drawn with `stroke="currentColor"`,
 * so setting the root element's `color` is enough for the common case; we also
 * rewrite explicit currentColor attributes so filled sets behave too.
 */
export function tint(svg: string, color: string): string {
  const recoloured = svg.replace(/currentColor/g, color);
  return recoloured.replace(/<svg\b/, `<svg color="${color}"`);
}

/** SVG markup → a `data:` URI that can never taint a canvas. */
export function svgToDataUri(svg: string): string {
  // encodeURIComponent (not base64) keeps this readable and avoids btoa's
  // Latin-1 limitation on any non-ASCII glyph inside the markup.
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}

/** The subset of `fetch` this module needs — injected so tests need no network.
 *  The second arg mirrors `fetch`'s init so the abort signal reaches the real
 *  request; fakes are free to ignore it. */
export type FetchLike = (
  input: string,
  init?: { signal?: AbortSignal },
) => Promise<{ ok: boolean; status: number; text(): Promise<string>; json(): Promise<unknown> }>;

export interface IconLibraryOptions {
  fetchImpl?: FetchLike;
  /** Abort an in-flight resolve (e.g. the user cancelled the build). */
  signal?: AbortSignal;
}

/**
 * A memoised keyword → artwork resolver. One instance per deck build; hand the
 * same instance to the preview and the exporter so they agree on every icon and
 * the network is hit at most once per distinct keyword.
 */
export class IconLibrary {
  /** keyword → resolved icon (or null when nothing matched). */
  private readonly byKeyword = new Map<string, Promise<ResolvedIcon | null>>();
  /** icon name → markup, so two keywords resolving to `shield` share one fetch. */
  private readonly byName = new Map<string, Promise<string | null>>();
  private readonly fetchImpl: FetchLike;
  private readonly signal?: AbortSignal;

  constructor(opts: IconLibraryOptions = {}) {
    this.fetchImpl =
      opts.fetchImpl ??
      ((input: string, init?: { signal?: AbortSignal }) =>
        fetch(input, init) as unknown as ReturnType<FetchLike>);
    this.signal = opts.signal;
  }

  /** Aborted? Throw the canonical DOMException so the build treats it as cancel. */
  private throwIfAborted(): void {
    if (this.signal?.aborted) throw new DOMException('Aborted', 'AbortError');
  }

  /** Fetch one icon's markup by exact lucide name. null if it doesn't exist. */
  private fetchByName(name: string): Promise<string | null> {
    const hit = this.byName.get(name);
    if (hit) return hit;
    const p = (async () => {
      try {
        const res = await this.fetchImpl(`${API}/${PREFIX}:${encodeURIComponent(name)}.svg`, {
          signal: this.signal,
        });
        if (!res.ok) return null;
        const svg = await res.text();
        // Iconify answers a miss with 404, but also guards against an HTML error
        // page being cached as if it were artwork.
        return svg.includes('<svg') ? svg : null;
      } catch {
        // An abort lands here as a plain rejection. Left alone it would read as
        // "this icon doesn't exist" and the caller would walk on to the next
        // fallback — turning a cancel into MORE requests. Re-throw it instead.
        this.throwIfAborted();
        return null;
      }
    })();
    this.byName.set(name, p);
    return p;
  }

  /** Ask Iconify's search which lucide icon best matches a word. */
  private async searchName(query: string): Promise<string | null> {
    try {
      const res = await this.fetchImpl(
        `${API}/search?query=${encodeURIComponent(query)}&prefix=${PREFIX}&limit=1`,
        { signal: this.signal },
      );
      if (!res.ok) return null;
      const data = (await res.json()) as { icons?: string[] };
      const first = data?.icons?.[0];
      return first ? first.replace(`${PREFIX}:`, '') : null;
    } catch {
      this.throwIfAborted(); // a cancel must not look like "no match" — see fetchByName
      return null;
    }
  }

  /** Try a single keyword: literal name first, then search. */
  private async tryKeyword(keyword: string): Promise<ResolvedIcon | null> {
    const kw = normalizeKeyword(keyword);
    if (!kw) return null;

    const direct = await this.fetchByName(kw);
    if (direct) return { name: kw, svg: direct };

    const found = await this.searchName(kw);
    if (!found) return null;
    const svg = await this.fetchByName(found);
    return svg ? { name: found, svg } : null;
  }

  /**
   * Resolve `keyword` to artwork, walking the fallback chain. Memoised per
   * keyword. Resolves to null only when the keyword AND every fallback AND every
   * generic failed — i.e. effectively offline.
   */
  resolve(keyword: string, fallbacks: string[] = []): Promise<ResolvedIcon | null> {
    const key = normalizeKeyword(keyword) || '∅';
    const hit = this.byKeyword.get(key);
    if (hit) return hit;

    const p = (async () => {
      // The chain is up to ~6 sequential round-trips per keyword, so check
      // between candidates rather than only at the start.
      for (const candidate of [keyword, ...fallbacks, ...GENERIC_FALLBACKS]) {
        this.throwIfAborted();
        const found = await this.tryKeyword(candidate);
        if (found) return found;
      }
      return null;
    })();
    this.byKeyword.set(key, p);
    return p;
  }

  /**
   * Resolve many keywords concurrently and return a plain keyword → icon map.
   * Used to warm the cache before a render so no frame ever waits on the network
   * (a half-drawn icon in frame 400 of a video is unfixable after the fact).
   */
  async preload(
    keywords: string[],
    onProgress?: (done: number, total: number) => void,
  ): Promise<Map<string, ResolvedIcon | null>> {
    const unique = [...new Set(keywords.map(normalizeKeyword).filter(Boolean))];
    const out = new Map<string, ResolvedIcon | null>();
    let done = 0;
    await Promise.all(
      unique.map(async (kw) => {
        out.set(kw, await this.resolve(kw));
        onProgress?.(++done, unique.length);
      }),
    );
    return out;
  }
}

/**
 * Rasterise resolved icons into `HTMLImageElement`s, tinted, ready for
 * `ctx.drawImage`. Browser-only (needs Image), so it lives apart from the pure
 * resolution logic above and is skipped in unit tests.
 *
 * Resolves once EVERY image has settled — a decode failure yields no entry
 * rather than rejecting, so one bad icon can't fail a whole export.
 */
export async function rasterizeIcons(
  icons: Map<string, ResolvedIcon | null>,
  color: string,
): Promise<Map<string, HTMLImageElement>> {
  const out = new Map<string, HTMLImageElement>();
  await Promise.all(
    [...icons.entries()].map(
      ([keyword, icon]) =>
        new Promise<void>((done) => {
          if (!icon) return done();
          const img = new Image();
          img.onload = () => {
            out.set(keyword, img);
            done();
          };
          img.onerror = () => done();
          img.src = svgToDataUri(tint(icon.svg, color));
        }),
    ),
  );
  return out;
}
