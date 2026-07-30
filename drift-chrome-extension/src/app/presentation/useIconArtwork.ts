// Artwork for icons shown in the UI (not on the slide) — the picker's grid and
// the chosen-icon buttons beside each bullet.
//
// Two things make this its own hook rather than a fetch inside the picker:
//
// 1. IT ACCUMULATES. Scrolling the grid asks for another 120 names; typing a
//    query asks for a different 120. Loaded markup is kept for the life of the
//    panel, so scrolling back, retyping a query, or reopening the picker on
//    another slide costs nothing. The cache underneath (sharedIconLibrary) makes
//    that hold across the whole session.
// 2. IT NEVER BLINKS. The visible set changes on every keystroke; publishing a
//    fresh map per keystroke would clear icons that are already on screen and
//    strobe the grid. New markup is merged into what's already there instead.
//
// Keyed on the NAMES, never on the array identity — a parent that recomputes its
// list each render (every parent here does) must not re-request anything.

import { useEffect, useMemo, useRef, useState } from 'react';
import { sharedIconLibrary, type IconLibrary } from '../../core/slideIcons';

/** name → raw `<svg>` markup for every icon loaded so far. */
export type IconArtwork = ReadonlyMap<string, string>;

export function useIconArtwork(names: readonly string[], library?: IconLibrary): IconArtwork {
  const [art, setArt] = useState<Map<string, string>>(new Map());
  // The live map, readable inside the effect without making it a dependency
  // (depending on `art` would re-run the effect on its own result).
  const artRef = useRef(art);
  artRef.current = art;

  const key = useMemo(() => [...new Set(names)].sort().join(' '), [names]);

  useEffect(() => {
    const wanted = key ? key.split(' ') : [];
    const missing = wanted.filter((n) => !artRef.current.has(n));
    if (!missing.length) return;

    let live = true;
    void (library ?? sharedIconLibrary())
      .loadMany(missing)
      .then((loaded) => {
        if (!live) return;
        setArt((prev) => {
          const next = new Map(prev);
          let added = 0;
          for (const [name, svg] of loaded) {
            if (svg && !next.has(name)) {
              next.set(name, svg);
              added++;
            }
          }
          // Nothing new (offline, or every name was a miss) — keep the previous
          // map's identity so no consumer re-renders for an empty result.
          return added ? next : prev;
        });
      })
      // loadMany already fails soft; this only catches an abort mid-teardown.
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [key, library]);

  return art;
}
