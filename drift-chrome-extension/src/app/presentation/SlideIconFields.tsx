// The icons on THIS slide, one row per place an icon actually appears.
//
// The old control was a single text input holding "shield, database, clock". It
// hid three things that mattered: which icon went where (position 0 is the
// slide's lead, position n+1 belongs to bullet n), that a slide with five points
// and three keywords silently repeats the lead on the last two, and whether any
// of it resolved to artwork at all. You typed words into a box and rebuilt the
// deck to find out.
//
// So: show the slots. Each row is the icon as it will be drawn, next to the text
// it labels, and clicking it opens the picker inline underneath. Nothing is
// implied, nothing needs a rebuild, and the mapping is legible at a glance.
//
// Shared by the studio inspector and the Edit-slide modal so the two can't drift
// apart — the same component, driven by the same array.

import { useState } from 'react';
import {
  clearIconAt,
  effectiveIconAt,
  inheritsLead,
  iconSlotCount,
  setIconAt,
} from '../../core/slideIconSlots';
import { IconSlotIcon } from '../../ui/icons';
import { IconGlyph, IconPicker } from './IconPicker';
import { useIconArtwork } from './useIconArtwork';
import type { IconLibrary } from '../../core/slideIcons';

export interface SlideIconFieldsProps {
  /** The slide's positional icon array (see core/slideIconSlots). */
  iconKeywords: readonly string[];
  /** The slide's points, so each row can show what its icon labels. */
  bullets: readonly string[];
  /** Slide title + headline — the words suggestions are drawn from. */
  suggestFrom?: string;
  /** A new array for the slide. `learned` carries the artwork the picker already
   *  has, so the caller can show it without waiting for a fetch. */
  onChange: (iconKeywords: string[], learned?: { name: string; svg: string }) => void;
  /** Injected in tests so no network is touched. */
  library?: IconLibrary;
}

export function SlideIconFields({
  iconKeywords,
  bullets,
  suggestFrom,
  onChange,
  library,
}: SlideIconFieldsProps) {
  /** Which slot's picker is open, or null. One at a time: two open pickers in a
   *  360px column is a scroll hunt, not a choice. */
  const [openSlot, setOpenSlot] = useState<number | null>(null);

  const slots = iconSlotCount(bullets.length);
  const current = Array.from({ length: slots }, (_, slot) => effectiveIconAt(iconKeywords, slot));
  const art = useIconArtwork(current.filter(Boolean), library);

  const pick = (slot: number, name: string, svg: string | null) => {
    onChange(setIconAt(iconKeywords, slot, name), svg ? { name, svg } : undefined);
    setOpenSlot(null);
  };

  /** `hint` is what the row SAYS; `content` is the slide's own words for that
   *  slot, and only those reach the suggestion engine. Keeping them apart is not
   *  cosmetic: the lead row's hint mentions "section layouts", and feeding UI
   *  boilerplate to suggestIcons put lucide's `section` icon — which has nothing
   *  to do with the slide — at the top of the lead icon's suggestions. */
  const row = (slot: number, label: string, hint: string, content = '') => {
    const name = current[slot];
    const open = openSlot === slot;
    const inherited = inheritsLead(iconKeywords, slot);
    return (
      <div className={`pv-icon-slot${open ? ' open' : ''}`} key={slot}>
        <div className="pv-icon-slot-row">
          <button
            type="button"
            className={`pv-icon-swatch${name ? '' : ' empty'}${open ? ' active' : ''}`}
            aria-expanded={open}
            aria-label={name ? `${label}: ${name} — change icon` : `${label}: choose an icon`}
            title={name ? `${name} — click to change` : 'Choose an icon'}
            onClick={() => setOpenSlot(open ? null : slot)}
          >
            {name ? <IconGlyph svg={art.get(name)} size={20} /> : <IconSlotIcon size={18} />}
          </button>
          <div className="pv-icon-slot-text">
            <span className="pv-icon-slot-label">{label}</span>
            <span className="pv-icon-slot-hint" title={hint}>
              {inherited ? 'Same as lead icon' : hint}
            </span>
          </div>
          {name && (
            <button
              type="button"
              className="btn ghost pv-reset pv-icon-slot-clear"
              title="Draw no icon here"
              aria-label={`Remove icon from ${label}`}
              onClick={() => onChange(clearIconAt(iconKeywords, slot))}
            >
              Remove
            </button>
          )}
        </div>
        {open && (
          <IconPicker
            value={name || undefined}
            suggestFrom={[content, suggestFrom].filter(Boolean).join(' ')}
            library={library}
            onPick={(picked, svg) => pick(slot, picked, svg)}
            onClear={name ? () => pick(slot, '', null) : undefined}
            onClose={() => setOpenSlot(null)}
          />
        )}
      </div>
    );
  };

  return (
    <div className="pv-field wide pv-icon-fields">
      <span>Icons</span>
      {row(0, 'Lead icon', 'Shown on hero, statement and section layouts')}
      {bullets.length > 0 && <h5 className="pv-icon-section-title">One per point</h5>}
      {/* A point's own words are BOTH its hint and what its suggestions read —
          that is why this one passes `content`, and the lead row above doesn't. */}
      {bullets.map((text, i) => row(i + 1, `Point ${i + 1}`, text || `Point ${i + 1}`, text))}
      <p className="pv-note">
        Pick from the whole icon set — it appears on the slide straight away, no rebuild.
      </p>
    </div>
  );
}
