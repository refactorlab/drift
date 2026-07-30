// Choosing an icon by LOOKING at it.
//
// WHAT THIS REPLACES. Icons used to be a comma-separated text field: you wrote
// words, the build guessed artwork from them, and the only way to see the result
// was to rebuild the whole deck — minutes of TTS — by which point you'd usually
// got a generic circle, because the remote search this depended on returns
// nothing for concept words (see core/iconSearch.ts for the receipts). The
// feedback loop was so long and so unreliable that the honest response was to
// stop using icons.
//
// THE SHAPE OF THE FIX. Show the whole set, let people pick, apply immediately.
// Concretely:
//   · every lucide icon is browsable, from a bundled index — no request to list
//   · search runs locally on each keystroke, over names AND concepts
//   · the slide's own words become SUGGESTIONS, so the machine's guess is now an
//     offer you can see and ignore, not a decision made behind your back
//   · picking hands the caller the ARTWORK as well as the name, so the preview
//     updates on the next frame and nothing has to be rebuilt
//
// WHY AN INLINE PANEL AND NOT A MODAL. It has two homes: the studio's inspector
// column (~360px in the side panel) and the Edit-slide modal. A modal inside a
// modal is a focus-management trap and would cover the very preview you are
// picking an icon for. Expanding in place keeps the slide visible, works at both
// widths, and needs no z-index.

import { useEffect, useMemo, useRef, useState } from 'react';
import { allIcons, commonIcons, searchIcons, suggestIcons } from '../../core/iconSearch';
import { sanitizeIconSvg, type IconLibrary } from '../../core/slideIcons';
import { getSettings, patchSettings } from '../../state/settings';
import { CloseIcon, SearchIcon } from '../../ui/icons';
import { useIconArtwork, type IconArtwork } from './useIconArtwork';

/** Icons revealed per page. Big enough that scrolling is rare after a search,
 *  small enough that one bulk request covers a page (see IconLibrary.loadMany). */
const PAGE = 96;
/** How many recent picks to remember. Two rows at the picker's narrowest. */
const MAX_RECENT = 16;
/** Cap on search results — beyond this the list is noise, not choice. */
const MAX_RESULTS = 300;

export interface IconPickerProps {
  /** The icon this slot currently shows, if any. */
  value?: string;
  /** The slide's words (title, headline, bullets) — the basis for suggestions. */
  suggestFrom?: string;
  /** Chosen. `svg` is the markup when it has already loaded, so the caller can
   *  put it on screen without a fetch; null offline, where the name alone is
   *  still recorded and the artwork is filled in later. */
  onPick: (name: string, svg: string | null) => void;
  /** Clear the slot. Absent = clearing isn't offered (e.g. a required slot). */
  onClear?: () => void;
  onClose: () => void;
  /** Injected in tests so no network is touched. */
  library?: IconLibrary;
}

/** One icon, rendered INLINE so `currentColor` follows the panel's own text
 *  colour in both themes (an `<img>` is a separate document and would paint every
 *  icon flat black). Markup is sanitised — see core/slideIcons.sanitizeIconSvg. */
export function IconGlyph({ svg, size = 20 }: { svg?: string; size?: number }) {
  if (!svg) {
    // A neutral box while the artwork loads, at the icon's exact footprint, so
    // the grid never reflows as pages arrive.
    return <span className="pv-icon-glyph loading" style={{ width: size, height: size }} aria-hidden="true" />;
  }
  return (
    <span
      className="pv-icon-glyph"
      style={{ width: size, height: size }}
      aria-hidden="true"
      dangerouslySetInnerHTML={{ __html: sanitizeIconSvg(svg) }}
    />
  );
}

/** Read the recents list once per mount. Kept out of the component body so the
 *  picker still renders (empty recents) if storage is unavailable. */
function useRecentIcons(): [string[], (name: string) => void] {
  const [recent, setRecent] = useState<string[]>([]);
  useEffect(() => {
    let live = true;
    void getSettings()
      .then((s) => live && setRecent((s.deckRecentIcons ?? []).slice(0, MAX_RECENT)))
      .catch(() => {});
    return () => {
      live = false;
    };
  }, []);

  const remember = (name: string) => {
    setRecent((prev) => {
      const next = [name, ...prev.filter((n) => n !== name)].slice(0, MAX_RECENT);
      void patchSettings({ deckRecentIcons: next }).catch(() => {});
      return next;
    });
  };
  return [recent, remember];
}

export function IconPicker({ value, suggestFrom, onPick, onClear, onClose, library }: IconPickerProps) {
  const [query, setQuery] = useState('');
  const [shown, setShown] = useState(PAGE);
  const [recent, remember] = useRecentIcons();
  const searchRef = useRef<HTMLInputElement>(null);

  // Opening the picker is an act of intent — put the cursor where the work is.
  useEffect(() => searchRef.current?.focus(), []);

  const suggested = useMemo(() => (suggestFrom ? suggestIcons(suggestFrom, 12) : []), [suggestFrom]);
  const common = useMemo(() => commonIcons(), []);
  const results = useMemo(() => (query.trim() ? searchIcons(query, MAX_RESULTS) : allIcons()), [query]);

  // A new query starts at page one; otherwise "show more" then a search would
  // load hundreds of icons nobody asked for.
  useEffect(() => setShown(PAGE), [query]);

  const page = useMemo(() => results.slice(0, shown), [results, shown]);
  // Suggestions and recents are always on screen while the query is empty, so
  // their artwork is loaded with the page rather than after it.
  const visible = useMemo(
    () => (query.trim() ? page : [...suggested, ...recent, ...common, ...page]),
    [query, page, suggested, recent, common],
  );
  const art = useIconArtwork(visible, library);

  const choose = (name: string) => {
    remember(name);
    onPick(name, art.get(name) ?? null);
  };

  return (
    <div
      className="pv-icon-picker"
      // Escape closes from anywhere inside, including the grid — the same key
      // that dismisses every other overlay in the studio.
      onKeyDown={(e) => {
        if (e.key === 'Escape') {
          e.stopPropagation();
          onClose();
        }
      }}
    >
      <div className="pv-icon-search">
        <SearchIcon size={14} />
        <input
          ref={searchRef}
          className="pv-input"
          type="search"
          value={query}
          // Short enough to READ in a 380px panel — the longer version was
          // clipped mid-word, which taught nothing and looked broken.
          placeholder="Search icons — try “security”"
          aria-label="Search icons"
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => {
            // Enter takes the best match. Searching then reaching for the mouse
            // to click the first cell is the commonest interaction in a picker
            // like this, and it should not need the mouse at all.
            if (e.key === 'Enter' && page[0]) {
              e.preventDefault();
              choose(page[0]);
            }
          }}
        />
        <button className="iconbtn" onClick={onClose} title="Close icon picker" aria-label="Close icon picker">
          <CloseIcon size={14} />
        </button>
      </div>

      <div className="pv-icon-scroll">
        {!query.trim() && suggested.length > 0 && (
          <IconGrid
            label="Suggested for this slide"
            names={suggested}
            art={art}
            value={value}
            onPick={choose}
          />
        )}
        {!query.trim() && recent.length > 0 && (
          <IconGrid label="Recently used" names={recent} art={art} value={value} onPick={choose} />
        )}
        {/* The useful first screen. Without it the picker opened on the
            catalogue's alphabetical head — thirty alignment glyphs — which is
            the worst possible answer to "show me the icons". */}
        {!query.trim() && <IconGrid label="Common icons" names={common} art={art} value={value} onPick={choose} />}

        <IconGrid
          label={query.trim() ? `${results.length} result${results.length === 1 ? '' : 's'}` : 'Everything, A–Z'}
          names={page}
          art={art}
          value={value}
          onPick={choose}
        />

        {!page.length && (
          <p className="pv-note">
            No icon matches “{query.trim()}”. Try a plainer word — “lock” rather than “encryption at rest”.
          </p>
        )}
        {page.length < results.length && (
          <button className="btn ghost pv-reset pv-icon-more" onClick={() => setShown((n) => n + PAGE)}>
            Show more ({results.length - page.length} left)
          </button>
        )}
      </div>

      {onClear && (
        <div className="pv-icon-picker-foot">
          <button className="btn ghost pv-reset" onClick={onClear}>
            Use no icon here
          </button>
        </div>
      )}
    </div>
  );
}

/** A labelled block of icon cells. Each cell is a real button carrying the icon's
 *  name as its accessible name — the artwork is decorative, the name is the
 *  content, which is also what makes the grid testable without a canvas. */
function IconGrid({
  label,
  names,
  art,
  value,
  onPick,
}: {
  label: string;
  names: readonly string[];
  art: IconArtwork;
  value?: string;
  onPick: (name: string) => void;
}) {
  if (!names.length) return null;
  return (
    <section className="pv-icon-section">
      <h5 className="pv-icon-section-title">{label}</h5>
      <div className="pv-icon-grid" role="group" aria-label={label}>
        {names.map((name) => (
          <button
            key={name}
            type="button"
            className={`pv-icon-cell${name === value ? ' active' : ''}`}
            title={name}
            aria-label={name}
            aria-pressed={name === value}
            onClick={() => onPick(name)}
          >
            <IconGlyph svg={art.get(name)} />
          </button>
        ))}
      </div>
    </section>
  );
}
