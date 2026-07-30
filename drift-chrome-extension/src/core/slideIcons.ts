// Icon names → real vector artwork, via the Iconify public API (lucide set).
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
// RESOLUTION CHAIN, cheapest first — ALL OF IT LOCAL except the artwork fetch:
//   1. the word as a literal lucide name          (`shield`   → lucide:shield)
//   2. the bundled index: concepts, then names    (`security` → shield, lock)
//   3. each caller-supplied fallback, same two steps
//   4. a hardcoded generic                        (`circle`)
//
// WHAT CHANGED AND WHY. Step 2 used to be a call to Iconify's /search. That
// endpoint matches icon NAMES inside a set, not concepts, so scoped to lucide it
// answered nothing for the words people actually write:
//     /search?query=security&prefix=lucide   → { icons: [], total: 0 }
//     /search?query=encryption&prefix=lucide → { icons: [], total: 0 }
// Every one of those fell through to a generic circle — silently, and only
// visible after a full rebuild. That is why choosing icons by keyword felt like a
// coin flip. core/iconSearch.ts answers the same question from a bundled index:
// instantly, identically every time, and correctly offline.
//
// Because candidates are now known-good lucide names, resolution normally costs
// ONE request; `loadMany` collapses a whole deck's worth into a single bulk call.
//
// EVERYTHING FAILS SOFT. No network, offline, blocked host, 500 — you get the
// generic icon (or none), never an exception. A deck must always render.

import { canonicalIconName, isIconName, searchIcons } from './iconSearch';

/** Icons every deck can fall back on, in descending order of usefulness. */
const GENERIC_FALLBACKS = ['circle', 'square', 'box'];

/** The icon drawn when even the generics can't be fetched. */
export const FALLBACK_ICON = 'circle';

const API = 'https://api.iconify.design';
const PREFIX = 'lucide';

/** How many icons to ask for in one bulk request. Iconify allows far more; this
 *  keeps each URL short enough to stay well inside any proxy's limit, and keeps
 *  a single failure from costing the whole deck its artwork. */
const BULK_CHUNK = 100;

/** How many index matches to try per keyword before moving on. The first is
 *  nearly always right; two more cover a concept whose best icon is missing from
 *  a stale bundled catalogue. */
const CANDIDATES_PER_WORD = 3;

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

/** The viewBox an Iconify icon record describes. Every field is optional in the
 *  API response and inherited from the set's defaults. */
export interface IconBox {
  left?: number;
  top?: number;
  width?: number;
  height?: number;
}

/**
 * The bulk endpoint returns each icon's INNER markup (`body`) plus the set's
 * viewBox, not a standalone document — wrap it into one.
 *
 * Explicit width/height matter beyond tidiness: `rasterizeIcons` hands the result
 * to an `Image`, and an SVG without intrinsic dimensions decodes to a 0×0 (or
 * browser-default) bitmap, which draws as nothing on the slide.
 */
export function iconBodyToSvg(body: string, box: IconBox = {}): string {
  const { left = 0, top = 0, width = 24, height = 24 } = box;
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" ` +
    `viewBox="${left} ${top} ${width} ${height}">${body}</svg>`
  );
}

/**
 * Make fetched markup safe to put INTO THE DOM.
 *
 * The renderer never needs this — it draws icons through an `<img>`, which can't
 * run script. The picker does: it inlines the markup so `currentColor` inherits
 * the panel's own text colour (an `<img>` is a separate document and would show
 * every icon in flat black, in both themes). Inlining third-party markup without
 * stripping it first is how an icon library becomes an injection vector.
 *
 * MV3's CSP already blocks inline handlers and remote script, so this is the
 * second lock, not the only one — cheap, and it means the guarantee doesn't
 * depend on a manifest line somebody could relax later.
 */
export function sanitizeIconSvg(svg: string): string {
  return svg
    .replace(/<\s*(script|foreignObject|iframe|object|embed|link|style)\b[\s\S]*?<\s*\/\s*\1\s*>/gi, '')
    .replace(/<\s*(script|foreignObject|iframe|object|embed|link|style)\b[^>]*\/?>/gi, '')
    // Event handlers (onload=, onclick=…), quoted or bare.
    .replace(/\son[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, '')
    // javascript: in any URL-bearing attribute (href, xlink:href, src).
    .replace(/((?:xlink:)?(?:href|src))\s*=\s*(?:"[^"]*javascript:[^"]*"|'[^']*javascript:[^']*'|[^\s>]*javascript:[^\s>]*)/gi, '$1="#"');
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

/** One icon record in a bulk `lucide.json?icons=…` response. */
interface BulkIcon extends IconBox {
  body?: string;
}
interface BulkResponse extends IconBox {
  icons?: Record<string, BulkIcon>;
  aliases?: Record<string, { parent?: string }>;
}

/**
 * A memoised name → artwork resolver. One instance per deck build; hand the same
 * instance to the preview and the exporter so they agree on every icon and the
 * network is hit at most once per distinct name.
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

  /**
   * Fetch MANY icons in one request each 100 — the picker's grid and the build's
   * preload both need dozens at a time, and one request per icon would be a
   * hundred round-trips for a single scroll.
   *
   * Seeds the same per-name cache `resolve` reads, so a picked icon is already
   * in memory by the time it reaches the renderer. Never throws: a failed chunk
   * yields nulls for its names (the caller shows placeholders), except on abort.
   */
  async loadMany(names: string[]): Promise<Map<string, string | null>> {
    const out = new Map<string, string | null>();
    const wanted: string[] = [];
    const cached: string[] = [];
    const seen = new Set<string>();
    for (const raw of names) {
      const name = canonicalIconName(raw);
      if (!name || seen.has(name)) continue;
      seen.add(name);
      // Already fetched (or in flight) — reuse it rather than re-requesting.
      if (this.byName.has(name)) cached.push(name);
      else wanted.push(name);
    }

    for (let i = 0; i < wanted.length; i += BULK_CHUNK) {
      this.throwIfAborted();
      const chunk = wanted.slice(i, i + BULK_CHUNK);
      // Publish one promise per name BEFORE awaiting, so a concurrent resolve()
      // for the same icon joins this request instead of starting its own.
      let settle: (v: Map<string, string | null>) => void = () => {};
      const chunkResult = new Promise<Map<string, string | null>>((r) => (settle = r));
      const seeded = new Map<string, Promise<string | null>>();
      for (const name of chunk) {
        const p = chunkResult.then((m) => m.get(name) ?? null);
        seeded.set(name, p);
        this.byName.set(name, p);
      }

      const parsed = new Map<string, string | null>();
      // Did the SET answer? A served response that omits an icon is proof the
      // icon doesn't exist; a failed request is proof of nothing. The two must
      // not be cached the same way — see below.
      let answered = false;
      try {
        const res = await this.fetchImpl(
          `${API}/${PREFIX}.json?icons=${chunk.map(encodeURIComponent).join(',')}`,
          { signal: this.signal },
        );
        const data = res.ok ? ((await res.json()) as BulkResponse) : null;
        answered = !!data;
        const icons = data?.icons ?? {};
        for (const name of chunk) {
          // The API resolves an alias by returning its PARENT's artwork, so look
          // through the alias table it sends back before giving up on a name.
          const parent = data?.aliases?.[name]?.parent;
          const record = icons[name] ?? (parent ? icons[parent] : undefined);
          parsed.set(
            name,
            record?.body
              ? iconBodyToSvg(record.body, {
                  left: record.left ?? data?.left,
                  top: record.top ?? data?.top,
                  width: record.width ?? data?.width,
                  height: record.height ?? data?.height,
                })
              : null,
          );
        }
      } catch {
        this.throwIfAborted(); // a cancel must not look like "no artwork"
        for (const name of chunk) parsed.set(name, null);
      }
      settle(parsed);
      for (const [name, svg] of parsed) {
        out.set(name, svg);
        // A FAILED CHUNK MUST NOT BE CACHED AS "no such icon". A proxy, a
        // truncated response or a dead network would otherwise pin every name in
        // it to nothing for the whole session — a silent, unfixable blank on the
        // slide. Drop those seeds so `resolve` can retry singly. A chunk the API
        // actually answered is authoritative, so its misses DO cache: that is
        // what lets a keyword skip straight to its next candidate without paying
        // for a 404 of its own.
        if (svg === null && !answered && this.byName.get(name) === seeded.get(name)) this.byName.delete(name);
      }
    }

    // Cached names last, in parallel: they cost nothing and joining them here
    // keeps the fetch loop above from stalling on an unrelated in-flight icon.
    await Promise.all(cached.map(async (name) => out.set(name, (await this.byName.get(name)) ?? null)));
    return out;
  }

  /**
   * The lucide names worth trying for one word, best first — pure and offline.
   * A literal name wins; otherwise the bundled index supplies the concept match
   * (`security` → shield) that the remote search never could.
   */
  private candidatesFor(keyword: string): string[] {
    const kw = normalizeKeyword(keyword);
    if (!kw) return [];
    const out: string[] = [];
    // The raw word first even when the catalogue doesn't know it: our bundled
    // index can be older than the live set, and a literal fetch still works.
    if (isIconName(kw)) out.push(canonicalIconName(kw));
    else out.push(kw);
    for (const name of searchIcons(kw, CANDIDATES_PER_WORD)) if (!out.includes(name)) out.push(name);
    return out;
  }

  /**
   * The names worth PREFETCHING for one keyword — a subset of the candidates.
   *
   * A word that already names an icon needs no hedge: candidate #1 is going to
   * hit, and its index siblings (`shield` → `shield-alert`, `shield-ban`) would
   * be fetched for nothing. Only a word that names NO icon needs its best index
   * match warmed alongside it.
   */
  private warmNamesFor(keyword: string): string[] {
    const kw = normalizeKeyword(keyword);
    if (!kw) return [];
    if (isIconName(kw)) return [canonicalIconName(kw)];
    return this.candidatesFor(kw).slice(0, 2);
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
      const candidates = [
        ...this.candidatesFor(keyword),
        ...fallbacks.flatMap((f) => this.candidatesFor(f)),
        ...GENERIC_FALLBACKS,
      ];
      for (const name of candidates) {
        // Candidates are cheap now, but still check between them: a dead network
        // makes every one of them a timeout, and a cancel must land immediately.
        this.throwIfAborted();
        const svg = await this.fetchByName(name);
        if (svg) return { name, svg };
      }
      return null;
    })();
    this.byKeyword.set(key, p);
    return p;
  }

  /**
   * Resolve many keywords and return a plain keyword → icon map. Used to warm the
   * cache before a render so no frame ever waits on the network (a half-drawn
   * icon in frame 400 of a video is unfixable after the fact).
   *
   * The first candidate for every keyword is bulk-loaded in ONE request before
   * anything is resolved individually, so the common case — a deck of ordinary
   * words — costs a single round-trip instead of one per icon.
   */
  async preload(
    keywords: string[],
    onProgress?: (done: number, total: number) => void,
  ): Promise<Map<string, ResolvedIcon | null>> {
    const unique = [...new Set(keywords.map(normalizeKeyword).filter(Boolean))];
    const out = new Map<string, ResolvedIcon | null>();
    if (!unique.length) return out;

    // Warm the likeliest name(s) per keyword together — see warmNamesFor.
    // `resolve` then reads them from the cache, so an ordinary deck resolves in
    // a single round-trip.
    await this.loadMany(unique.flatMap((kw) => this.warmNamesFor(kw)));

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
 * The browsing cache: ONE library for every icon the user looks at, for as long
 * as the panel is open.
 *
 * Separate from the per-build library on purpose. A build's library carries that
 * build's abort signal, so sharing it would make cancelling a build cancel the
 * picker's artwork too — and the picker outlives any single build. This one
 * never aborts and simply accumulates, which is exactly right for a cache whose
 * entries are a few hundred bytes each.
 */
let browsing: IconLibrary | null = null;
export function sharedIconLibrary(): IconLibrary {
  browsing ??= new IconLibrary();
  return browsing;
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
