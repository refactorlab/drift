import { describe, it, expect, vi } from 'vitest';
import { IconLibrary, normalizeKeyword, svgToDataUri, tint, type FetchLike } from './slideIcons';

const SVG = '<svg xmlns="http://www.w3.org/2000/svg" stroke="currentColor"><path d="M0 0"/></svg>';

/** A fake Iconify: `names` exist as literal icons, `search` maps query→name. */
function fakeApi(names: string[], search: Record<string, string> = {}) {
  const calls: string[] = [];
  const fetchImpl: FetchLike = async (url) => {
    calls.push(url);
    const iconMatch = url.match(/lucide:([^.]+)\.svg/);
    if (iconMatch) {
      const name = decodeURIComponent(iconMatch[1]);
      return names.includes(name)
        ? { ok: true, status: 200, text: async () => SVG, json: async () => ({}) }
        : { ok: false, status: 404, text: async () => 'not found', json: async () => ({}) };
    }
    const q = new URL(url).searchParams.get('query') ?? '';
    const hit = search[q];
    return {
      ok: true,
      status: 200,
      text: async () => '',
      json: async () => ({ icons: hit ? [`lucide:${hit}`] : [] }),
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

  it('falls back to search when the keyword is not an icon name', async () => {
    const { fetchImpl } = fakeApi(['lock'], { encryption: 'lock' });
    const lib = new IconLibrary({ fetchImpl });
    expect((await lib.resolve('encryption'))?.name).toBe('lock');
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
    const { fetchImpl, calls } = fakeApi(['lock'], { encryption: 'lock', password: 'lock' });
    const lib = new IconLibrary({ fetchImpl });
    await lib.resolve('encryption');
    await lib.resolve('password');
    // lock.svg fetched once; each keyword still costs its own search.
    expect(calls.filter((c) => c.includes('lucide:lock.svg'))).toHaveLength(1);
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
