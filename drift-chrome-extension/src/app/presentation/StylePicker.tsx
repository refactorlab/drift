// The visual-style carousel — "Choose visual style".
//
// ONE picker, used in two places that look like they'd want different ones:
//   • the build form, BEFORE a deck exists, previewing a sample slide;
//   • the Design Studio, AFTER, previewing the user's actual slide.
// Same component either way, because the choice being made is identical and two
// implementations of it would drift the moment a style is added.
//
// Every card is a REAL render through the shared renderer (SlideThumb), not a
// stock image. That is the payoff of having a single renderer: a thumbnail
// cannot misrepresent the export, because it IS the export, at 148px.
//
// The sample slide exists so the pre-build picker has something to draw. It is
// deliberately the SAME subject on every card — you are comparing art direction,
// and varying the content at the same time would make that impossible.

import { VISUAL_STYLES, AUTO_STYLE_ID, getVisualStyle, type VisualStyle } from '../../core/slideStyles';
import { applyVisualStyle, matchesVisualStyle, type DeckTheme } from '../../core/slideTheme';
import type { TimedSlide } from '../../core/slideRender';
import { SlideThumb } from './SlideThumb';
import { SparkleIcon, PencilIcon } from '../../ui/icons';
import type { VectorIcon } from '../../core/iconVector';

/** A stand-in slide for the pre-build picker: enough content that every layout
 *  and every backdrop has something to show, short enough to read at 148px. */
export const SAMPLE_SLIDE: TimedSlide = {
  index: 0,
  sectionIndex: 0,
  title: 'Your headline here',
  headline: 'A one-line framing of the section.',
  // The swatch carries a subhead because every style now renders three tiers, and a
  // sample with two cannot show what picking a style does to the third.
  subhead: 'And the quieter line beneath it.',
  bullets: ['First supporting point.', 'Second supporting point.'],
  iconKeywords: ['shield', 'database'],
  layout: 'feature-grid',
  headingPath: [],
  sourceText: '',
  fromBrain: false,
  overrides: {},
  start: 0,
  end: 6,
  duration: 6,
  segmentIndices: [0],
  narrated: true,
};

export interface StylePickerProps {
  theme: DeckTheme;
  onChange: (theme: DeckTheme) => void;
  /** What each card draws. Defaults to {@link SAMPLE_SLIDE}. */
  slide?: TimedSlide;
  icons?: Map<string, HTMLImageElement>;
  /** Vector icon artwork, preferred over `icons` by the renderer. Optional for
   *  the same reason `icons` is: a style card is legible without any icon. */
  iconVectors?: Map<string, VectorIcon>;
  logo?: HTMLImageElement | null;
  /** The style auto-select would land on, so the Auto card can name it. */
  autoPick?: VisualStyle;
  /** True when an on-device brain is installed, so auto-select will ASK THE AI
   *  at build time. Changes the Auto card from promising a specific style (the
   *  deterministic preview) to being honest that the model decides — because
   *  with a brain, what it picks may differ from the keyword/hash guess. */
  autoUsesBrain?: boolean;
  /** Called when Auto is chosen, so the caller can seed the palette from its
   *  own pick while keeping the theme marked auto. */
  onChooseAuto?: () => void;
  /** Called when Custom is chosen — the caller decides where that goes (the
   *  Design Studio jumps to its Colours tab). Omit to hide the card, which is
   *  right in the build form, where there is nowhere yet to send them. */
  onChooseCustom?: () => void;
  width?: number;
}

const NO_ICONS = new Map<string, HTMLImageElement>();

export function StylePicker({
  theme,
  onChange,
  slide = SAMPLE_SLIDE,
  icons = NO_ICONS,
  iconVectors,
  logo = null,
  autoPick,
  autoUsesBrain = false,
  onChooseAuto,
  onChooseCustom,
  width = 148,
}: StylePickerProps) {
  const isAuto = theme.styleId === AUTO_STYLE_ID;
  // "Custom" is not a style you pick — it is what the theme BECOMES once you
  // edit a colour away from the style it came from. Deriving it (rather than
  // storing a flag) means it can never disagree with the actual colours.
  const isCustom = !isAuto && !matchesVisualStyle(theme, getVisualStyle(theme.styleId ?? 'classic'));

  return (
    <div className="pv-style-row" role="radiogroup" aria-label="Visual style">
      {/* Auto leads, and is NOT a rendered thumbnail. There is no single frame
          that honestly depicts "whichever one fits"; showing one style's render
          under the word "Auto" would read as a promise about what you'll get. */}
      <button
        type="button"
        role="radio"
        aria-checked={isAuto}
        className={`pv-style-card auto ${isAuto ? 'selected' : ''}`}
        title={
          autoUsesBrain
            ? 'The on-device AI picks a style from your document when you build.'
            : 'Picks a style from the document. Stable for the same text.'
        }
        onClick={onChooseAuto}
      >
        <span className="pv-style-auto-mark" aria-hidden>
          <SparkleIcon size={18} />
        </span>
        <span className="pv-style-name">Auto-select</span>
        <span className="pv-style-blurb">
          {autoUsesBrain
            ? 'AI picks when you build'
            : autoPick
              ? `Suggests ${autoPick.name}`
              : 'Chosen from your document'}
        </span>
      </button>

      {onChooseCustom && (
        <button
          type="button"
          role="radio"
          aria-checked={isCustom}
          className={`pv-style-card custom ${isCustom ? 'selected' : ''}`}
          title="Set the colours, font and motion yourself"
          onClick={onChooseCustom}
        >
          <span className="pv-style-auto-mark" aria-hidden>
            <PencilIcon size={17} />
          </span>
          <span className="pv-style-name">Custom</span>
          <span className="pv-style-blurb">{isCustom ? 'Your own colours' : 'Choose your own'}</span>
        </button>
      )}

      {VISUAL_STYLES.map((s) => (
        <SlideThumb
          key={s.id}
          slide={slide}
          theme={applyVisualStyle(theme, s)}
          icons={icons}
          iconVectors={iconVectors}
          logo={logo}
          width={width}
          label={s.name}
          title={s.blurb}
          selected={!isAuto && !isCustom && theme.styleId === s.id}
          onClick={() => onChange(applyVisualStyle(theme, s))}
        />
      ))}
    </div>
  );
}
