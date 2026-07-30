import { describe, it, expect, vi } from 'vitest';
import {
  IconLibrary,
  iconBodyToSvg,
  normalizeKeyword,
  sanitizeIconSvg,
  svgToDataUri,
  tint,
  type FetchLike,
} from './slideIcons';

const SVG = '<svg xmlns="http://www.w3.org/2000/svg" stroke="currentColor"><path d="M0 0"/></svg>';
const BODY = '<path stroke="currentColor" d="M0 0"/>';

/** A fake Iconify serving the two endpoints we use: the single-icon `.svg` and
 *  the bulk `lucide.json?icons=…`. Only `names` exist; `aliases` map an old name
 *  onto one of them, exactly as the real API's bulk response does. */
function fakeApi(names: string[], aliases: Record<string, string> = {}) {
  const calls: string[] = [];
  const fetchImpl: FetchLike = async (url) => {
    calls.push(url);
    const iconMatch = url.match(/lucide:([^.]+)\.svg/);
    if (iconMatch) {
      const name = decodeURIComponent(iconMatch[1]);
      const target = names.includes(name) ? name : aliases[name];
      return target && names.includes(target)
        ? { ok: true, status: 200, text: async () => SVG, json: async () => ({}) }
        : { ok: false, status: 404, text: async () => 'not found', json: async () => ({}) };
    }
    const asked = (new URL(url).searchParams.get('icons') ?? '').split(',').filter(Boolean);
    const icons: Record<string, { body: string }> = {};
    const back: Record<string, { parent: string }> = {};
    for (const name of asked) {
      if (names.includes(name)) icons[name] = { body: BODY };
      else if (aliases[name] && names.includes(aliases[name])) {
        icons[aliases[name]] = { body: BODY };
        back[name] = { parent: aliases[name] };
      }
    }
    return {
      ok: true,
      status: 200,
      text: async () => '',
      json: async () => ({ prefix: 'lucide', width: 24, height: 24, icons, aliases: back }),
    };
  };
  return { fetchImpl, calls };
}

describe('normalizeKeyword', () => {
  it('lowercases and takes the leading word', () => {
    expect(normalizeKeyword('  Data Encryption ')).toBe('data');
  });
  it('strips punctuation', () => {
    expect(normalizeKeyword('shield!')).toBe('shield');
  });
  it('keeps hyphenated icon names intact', () => {
    expect(normalizeKeyword('check-circle')).toBe('check-circle');
  });
  it('returns empty for junk', () => {
    expect(normalizeKeyword('***')).toBe('');
  });
});

describe('tint / svgToDataUri', () => {
  it('replaces currentColor and sets a root color', () => {
    const out = tint(SVG, '#ff0000');
    expect(out).toContain('stroke="#ff0000"');
    expect(out).toContain('color="#ff0000"');
    expect(out).not.toContain('currentColor');
  });

  it('produces a data URI, which can never taint a canvas', () => {
    const uri = svgToDataUri(SVG);
    // What matters is the SCHEME: a `data:` URI is same-origin, so drawing it
    // never taints the canvas. (The payload may still mention http — the SVG
    // xmlns is a namespace identifier, not something the browser fetches.)
    expect(uri.startsWith('data:image/svg+xml;charset=utf-8,')).toBe(true);
    expect(uri.slice(0, uri.indexOf(','))).not.toMatch(/https?:/);
  });

  it('survives non-ASCII markup (where base64/btoa would throw)', () => {
    expect(() => svgToDataUri('<svg><title>café ☕</title></svg>')).not.toThrow();
  });
});

describe('IconLibrary.resolve', () => {
  it('uses the keyword directly when it is a real icon name', async () => {
    const { fetchImpl, calls } = fakeApi(['shield']);
    const lib = new IconLibrary({ fetchImpl });
    const icon = await lib.resolve('shield');
    expect(icon?.name).toBe('shield');
    // Cheapest path: a direct hit must not trigger a search request.
    expect(calls.some((c) => c.includes('/search'))).toBe(false);
  });

  it('resolves a CONCEPT through the bundled index, with no search request', async () => {
    // The whole point of the rewrite: /search?query=encryption&prefix=lucide
    // really does answer `{ icons: [], total: 0 }`, so this used to land on a
    // generic circle. The index knows encryption is drawn as a lock.
    const { fetchImpl, calls } = fakeApi(['lock']);
    const lib = new IconLibrary({ fetchImpl });
    expect((await lib.resolve('encryption'))?.name).toBe('lock');
    expect(calls.some((c) => c.includes('/search'))).toBe(false);
  });

  it('resolves the concepts the old keyword flow silently dropped', async () => {
    const { fetchImpl } = fakeApi(['shield', 'gauge', 'users', 'heart-handshake']);
    const lib = new IconLibrary({ fetchImpl });
    expect((await lib.resolve('security'))?.name).toBe('shield');
    expect((await lib.resolve('performance'))?.name).toBe('gauge');
    expect((await lib.resolve('team'))?.name).toBe('users');
    expect((await lib.resolve('loyalty'))?.name).toBe('heart-handshake');
  });

  it('follows a retired name to the icon that replaced it', async () => {
    const { fetchImpl } = fakeApi(['triangle-alert']);
    const lib = new IconLibrary({ fetchImpl });
    // A deck saved before lucide's rename must keep drawing.
    expect((await lib.resolve('alert-triangle'))?.name).toBe('triangle-alert');
  });

  it('walks caller fallbacks before the generics', async () => {
    const { fetchImpl } = fakeApi(['database']);
    const lib = new IconLibrary({ fetchImpl });
    expect((await lib.resolve('zzzznothing', ['database']))?.name).toBe('database');
  });

  it('lands on a generic when nothing matches', async () => {
    const { fetchImpl } = fakeApi(['circle']);
    const lib = new IconLibrary({ fetchImpl });
    expect((await lib.resolve('zzzznothing'))?.name).toBe('circle');
  });

  it('returns null (never throws) when the network is dead', async () => {
    const lib = new IconLibrary({
      fetchImpl: async () => {
        throw new TypeError('Failed to fetch');
      },
    });
    await expect(lib.resolve('shield')).resolves.toBeNull();
  });

  it('returns null (never throws) on a 500', async () => {
    const lib = new IconLibrary({
      fetchImpl: async () => ({ ok: false, status: 500, text: async () => '', json: async () => ({}) }),
    });
    await expect(lib.resolve('shield')).resolves.toBeNull();
  });

  it('rejects an HTML error page masquerading as artwork', async () => {
    const lib = new IconLibrary({
      fetchImpl: async () => ({ ok: true, status: 200, text: async () => '<html>oops</html>', json: async () => ({ icons: [] }) }),
    });
    await expect(lib.resolve('shield')).resolves.toBeNull();
  });

  it('memoises by keyword — a repeated keyword makes no extra request', async () => {
    const { fetchImpl, calls } = fakeApi(['shield']);
    const lib = new IconLibrary({ fetchImpl });
    await Promise.all([lib.resolve('shield'), lib.resolve('shield'), lib.resolve('Shield ')]);
    expect(calls).toHaveLength(1);
  });

  it('memoises by resolved NAME so two keywords share one fetch', async () => {
    const { fetchImpl, calls } = fakeApi(['lock']);
    const lib = new IconLibrary({ fetchImpl });
    await lib.resolve('encryption');
    await lib.resolve('password');
    // Both concepts draw a lock, and the artwork is fetched exactly once.
    expect(calls.filter((c) => c.includes('lucide:lock.svg'))).toHaveLength(1);
  });
});

describe('sanitizeIconSvg', () => {
  // The picker inlines this markup into the DOM (so `currentColor` follows the
  // panel's theme), which means fetched artwork is markup we execute-adjacent.
  // MV3's CSP already blocks inline script; this is the lock that doesn't depend
  // on a manifest line staying strict.
  it('keeps ordinary artwork byte-for-byte', () => {
    const clean = '<svg viewBox="0 0 24 24"><path stroke="currentColor" d="M0 0"/></svg>';
    expect(sanitizeIconSvg(clean)).toBe(clean);
  });

  it('strips script, style and foreignObject — with or without a closing tag', () => {
    const dirty =
      '<svg><script>alert(1)</script><style>*{}</style><foreignObject><b>x</b></foreignObject><path d="M0 0"/></svg>';
    const out = sanitizeIconSvg(dirty);
    expect(out).not.toMatch(/script|style|foreignObject/i);
    expect(out).toContain('<path d="M0 0"/>');
    expect(sanitizeIconSvg('<svg><script src="x.js"/></svg>')).not.toContain('script');
  });

  it('strips inline event handlers, quoted or bare', () => {
    const out = sanitizeIconSvg(`<svg onload="alert(1)"><path onclick='x()' onmouseover=y() d="M0 0"/></svg>`);
    expect(out).not.toMatch(/onload|onclick|onmouseover/i);
    expect(out).toContain('d="M0 0"');
  });

  it('defuses javascript: URLs without dropping the attribute', () => {
    const out = sanitizeIconSvg('<svg><a href="javascript:alert(1)"><use xlink:href="javascript:x"/></a></svg>');
    expect(out).not.toContain('javascript:');
    expect(out).toContain('href="#"');
  });
});

describe('iconBodyToSvg', () => {
  it('wraps a bulk body into a document with intrinsic dimensions', () => {
    // Without width/height an <img> decodes the SVG at 0×0 and the icon draws as
    // nothing — the failure looks like "the icon didn't load", not like a bug.
    const svg = iconBodyToSvg(BODY);
    expect(svg).toContain('width="24"');
    expect(svg).toContain('height="24"');
    expect(svg).toContain('viewBox="0 0 24 24"');
    expect(svg).toContain(BODY);
  });

  it('honours a non-default viewBox from the set', () => {
    expect(iconBodyToSvg(BODY, { left: 2, top: 1, width: 32, height: 16 })).toContain('viewBox="2 1 32 16"');
  });
});

describe('IconLibrary.loadMany', () => {
  it('fetches a whole grid in ONE request', async () => {
    const names = ['shield', 'lock', 'database', 'clock', 'users'];
    const { fetchImpl, calls } = fakeApi(names);
    const lib = new IconLibrary({ fetchImpl });
    const got = await lib.loadMany(names);

    expect(calls).toHaveLength(1);
    expect(calls[0]).toContain('lucide.json?icons=');
    for (const name of names) expect(got.get(name)).toContain('<svg');
  });

  it('splits a big set into chunks rather than one enormous URL', async () => {
    const many = Array.from({ length: 250 }, (_, i) => `icon-${i}`);
    const { fetchImpl, calls } = fakeApi([]);
    await new IconLibrary({ fetchImpl }).loadMany(many);
    expect(calls).toHaveLength(3); // 100 + 100 + 50
  });

  it('serves an already-loaded icon from cache instead of re-requesting', async () => {
    const { fetchImpl, calls } = fakeApi(['shield', 'lock']);
    const lib = new IconLibrary({ fetchImpl });
    await lib.loadMany(['shield']);
    await lib.loadMany(['shield', 'lock']);
    expect(calls).toHaveLength(2);
    expect(new URL(calls[1]).searchParams.get('icons')).toBe('lock');
  });

  it('feeds resolve(), so a preloaded deck costs one round-trip', async () => {
    const { fetchImpl, calls } = fakeApi(['shield', 'database', 'gauge']);
    const lib = new IconLibrary({ fetchImpl });
    const map = await lib.preload(['security', 'database', 'performance']);

    expect(map.get('security')?.name).toBe('shield');
    expect(map.get('performance')?.name).toBe('gauge');
    expect(calls).toHaveLength(1);
    expect(calls[0]).toContain('lucide.json?icons=');
  });

  it('does NOT cache a bulk miss — resolve can still find the icon singly', async () => {
    // A chunk can come back empty for reasons unrelated to the icon (a proxy, a
    // truncated response). Pinning it to "doesn't exist" for the session would
    // be a silent, unfixable blank on the slide.
    const calls: string[] = [];
    const fetchImpl: FetchLike = async (url) => {
      calls.push(url);
      if (url.includes('.json?icons=')) return { ok: false, status: 502, text: async () => '', json: async () => ({}) };
      return { ok: true, status: 200, text: async () => SVG, json: async () => ({}) };
    };
    const lib = new IconLibrary({ fetchImpl });
    expect(await lib.loadMany(['shield'])).toEqual(new Map([['shield', null]]));
    expect((await lib.resolve('shield'))?.name).toBe('shield');
  });

  it('returns nulls (never throws) when the bulk endpoint dies', async () => {
    const lib = new IconLibrary({
      fetchImpl: async () => {
        throw new TypeError('Failed to fetch');
      },
    });
    await expect(lib.loadMany(['shield', 'lock'])).resolves.toEqual(
      new Map([
        ['shield', null],
        ['lock', null],
      ]),
    );
  });

  it('resolves a requested alias from the parent artwork the API sends back', async () => {
    const { fetchImpl } = fakeApi(['house'], { home: 'house' });
    const lib = new IconLibrary({ fetchImpl });
    // Canonicalised locally, so the map is keyed by the name that has artwork.
    expect((await lib.loadMany(['home'])).get('house')).toContain('<svg');
  });
});

describe('IconLibrary.preload', () => {
  it('resolves a unique set and reports progress', async () => {
    const { fetchImpl } = fakeApi(['shield', 'database', 'circle']);
    const lib = new IconLibrary({ fetchImpl });
    const onProgress = vi.fn();
    const map = await lib.preload(['shield', 'database', 'shield', 'Shield'], onProgress);

    expect([...map.keys()].sort()).toEqual(['database', 'shield']);
    expect(map.get('shield')?.name).toBe('shield');
    expect(onProgress).toHaveBeenCalledTimes(2);
  });

  it('drops empty keywords', async () => {
    const { fetchImpl } = fakeApi(['circle']);
    const lib = new IconLibrary({ fetchImpl });
    expect((await lib.preload(['', '***'])).size).toBe(0);
  });

  it('records a null for an unresolvable keyword rather than failing the batch', async () => {
    const lib = new IconLibrary({
      fetchImpl: async () => ({ ok: false, status: 404, text: async () => '', json: async () => ({ icons: [] }) }),
    });
    const map = await lib.preload(['shield', 'database']);
    expect(map.size).toBe(2);
    expect(map.get('shield')).toBeNull();
  });
});
