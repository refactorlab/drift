// A small, consistent stroke-icon family for the Playground / Presentation
// Studio — the bespoke replacement for the emoji glyphs that used to stand in
// for every action (🎬 ⬇ 🎨 ▶ ⏸ 🌡 …).
//
// WHY SVG, NOT EMOJI. Emoji render as a different picture on every OS (and drift
// in weight beside the UI text); a stroke set drawn once renders identically
// everywhere and inherits the button's own colour, so the same icon reads white
// on an accent button and foreground on a ghost one with no per-use styling.
//
// CONVENTION (matches FileIcon/GoogleIcon): a tiny function component, a `size`
// prop, `aria-hidden` + `focusable="false"` because every icon here is
// DECORATIVE — the accessible name always comes from the adjacent text label, so
// screen readers (and the tests) still see "Play", "MP3", "Pause", never a bare
// glyph. Geometry is authored on a 24×24 grid; `currentColor` + round joins give
// the whole set one voice.

import type { SVGProps } from 'react';

export interface IconProps extends Omit<SVGProps<SVGSVGElement>, 'width' | 'height'> {
  /** Rendered box in CSS pixels (square). */
  size?: number;
}

/** Shared frame: sets the grid, the stroke defaults, and the a11y attributes so
 *  no individual icon has to repeat them. Filled glyphs override `fill`/`stroke`
 *  on their own paths. */
function Icon({ size = 16, strokeWidth = 1.75, children, ...rest }: IconProps & { children: React.ReactNode }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={strokeWidth}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
      {...rest}
    >
      {children}
    </svg>
  );
}

/* ── Transport ─────────────────────────────────────────────────────────────── */

export const PlayIcon = (p: IconProps) => (
  <Icon {...p}>
    <path
      d="M8 5.14v13.72a1 1 0 0 0 1.52.86l11.14-6.86a1 1 0 0 0 0-1.72L9.52 4.28A1 1 0 0 0 8 5.14Z"
      fill="currentColor"
      stroke="none"
    />
  </Icon>
);

export const PauseIcon = (p: IconProps) => (
  <Icon {...p}>
    <rect x="7.5" y="5" width="3.2" height="14" rx="1.1" fill="currentColor" stroke="none" />
    <rect x="13.3" y="5" width="3.2" height="14" rx="1.1" fill="currentColor" stroke="none" />
  </Icon>
);

export const SkipBackIcon = (p: IconProps) => (
  <Icon {...p}>
    <path
      d="M17.5 6.2v11.6a.8.8 0 0 1-1.23.67l-8.2-5.8a.8.8 0 0 1 0-1.34l8.2-5.8a.8.8 0 0 1 1.23.67Z"
      fill="currentColor"
      stroke="none"
    />
    <rect x="6" y="6" width="2" height="12" rx="1" fill="currentColor" stroke="none" />
  </Icon>
);

export const SkipForwardIcon = (p: IconProps) => (
  <Icon {...p}>
    <path
      d="M6.5 6.2v11.6a.8.8 0 0 0 1.23.67l8.2-5.8a.8.8 0 0 0 0-1.34l-8.2-5.8A.8.8 0 0 0 6.5 6.2Z"
      fill="currentColor"
      stroke="none"
    />
    <rect x="16" y="6" width="2" height="12" rx="1" fill="currentColor" stroke="none" />
  </Icon>
);

/* ── Files & transfer ──────────────────────────────────────────────────────── */

export const DownloadIcon = (p: IconProps) => (
  <Icon {...p}>
    <path d="M12 4v10m0 0 4-4m-4 4-4-4" />
    <path d="M5 18h14" />
  </Icon>
);

export const UploadIcon = (p: IconProps) => (
  <Icon {...p}>
    <path d="M4 15v3a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-3" />
    <path d="M12 15V4m0 0 4 4m-4-4-4 4" />
  </Icon>
);

export const FileTextIcon = (p: IconProps) => (
  <Icon {...p}>
    <path d="M6.5 3.5h7L18 8v11.5a1 1 0 0 1-1 1H6.5a1 1 0 0 1-1-1v-15a1 1 0 0 1 1-1Z" />
    <path d="M13 3.5V8h4.5" />
    <path d="M8.5 12.5h7M8.5 15.5h7M8.5 9.5h3" />
  </Icon>
);

/* ── Media kinds ───────────────────────────────────────────────────────────── */

export const FilmIcon = (p: IconProps) => (
  <Icon {...p}>
    <rect x="3" y="5" width="18" height="14" rx="2.5" />
    <path d="M7.5 5v14M16.5 5v14M3 9.5h4.5M3 14.5h4.5M16.5 9.5H21M16.5 14.5H21" />
  </Icon>
);

export const PresentationIcon = (p: IconProps) => (
  <Icon {...p}>
    <rect x="3" y="4.5" width="18" height="12" rx="2" />
    <path d="M12 16.5v3M8.5 19.5h7" />
    <path d="M10.5 8.3v4l3.5-2-3.5-2Z" fill="currentColor" stroke="none" />
  </Icon>
);

export const VolumeIcon = (p: IconProps) => (
  <Icon {...p}>
    <path
      d="M11 4.5 5.5 9H3a1 1 0 0 0-1 1v4a1 1 0 0 0 1 1h2.5L11 19.5a.6.6 0 0 0 1-.45V4.95a.6.6 0 0 0-1-.45Z"
      fill="currentColor"
      stroke="none"
    />
    <path d="M15.5 9a4.5 4.5 0 0 1 0 6M18.2 6.5a8 8 0 0 1 0 11" />
  </Icon>
);

/* ── Status ────────────────────────────────────────────────────────────────── */

export const CheckIcon = (p: IconProps) => (
  <Icon {...p}>
    <path d="M5 12.5 10 17.5 19 6.5" />
  </Icon>
);

export const CheckCircleIcon = (p: IconProps) => (
  <Icon {...p}>
    <circle cx="12" cy="12" r="8.5" />
    <path d="M8.4 12.2 11 14.8l4.6-5.2" />
  </Icon>
);

export const XCircleIcon = (p: IconProps) => (
  <Icon {...p}>
    <circle cx="12" cy="12" r="8.5" />
    <path d="M9 9l6 6M15 9l-6 6" />
  </Icon>
);

export const WarningIcon = (p: IconProps) => (
  <Icon {...p}>
    <path d="M12 4.5 2.8 20a1 1 0 0 0 .87 1.5h16.66a1 1 0 0 0 .87-1.5L12 4.5Z" />
    <path d="M12 10v4.6M12 17.9h.01" />
  </Icon>
);

export const CloseIcon = (p: IconProps) => (
  <Icon {...p}>
    <path d="M6 6l12 12M18 6 6 18" />
  </Icon>
);
export const MaximizeIcon = (p: IconProps) => (
  <Icon {...p}>
    <path d="M15 3h6v6M9 21H3v-6M21 3l-7 7M3 21l7-7" />
  </Icon>
);
export const MinimizeIcon = (p: IconProps) => (
  <Icon {...p}>
    <path d="M4 14h6v6M20 10h-6V4M14 10l7-7M3 21l7-7" />
  </Icon>
);
export const ResetIcon = (p: IconProps) => (
  <Icon {...p}>
    <path d="M3 4v6h6" />
    <path d="M3.5 10a9 9 0 1 1 1.5 6" />
  </Icon>
);

export const PlusIcon = (p: IconProps) => (
  <Icon {...p}>
    <path d="M12 5v14M5 12h14" />
  </Icon>
);

export const TrashIcon = (p: IconProps) => (
  <Icon {...p}>
    <path d="M5 7h14M9.5 7V5.6a1 1 0 0 1 1-1h3a1 1 0 0 1 1 1V7M7 7l.8 12a1 1 0 0 0 1 .95h6.4a1 1 0 0 0 1-.95L18 7" />
  </Icon>
);

/** Two stacked sheets — "duplicate this deck as a new library entry". */
export const CopyIcon = (p: IconProps) => (
  <Icon {...p}>
    <rect x="9" y="9" width="11" height="11" rx="2" />
    <path d="M5 15V6a2 2 0 0 1 2-2h9" />
  </Icon>
);

/* ── Thermal governor ──────────────────────────────────────────────────────── */

export const ThermometerIcon = (p: IconProps) => (
  <Icon {...p}>
    <path d="M14 14.8V6a2.5 2.5 0 0 0-5 0v8.8a4 4 0 1 0 5 0Z" />
    <path d="M11.5 15.4V9.5" />
  </Icon>
);

export const SnowflakeIcon = (p: IconProps) => (
  <Icon {...p}>
    <path d="M12 2.5v19M4.1 7.25 19.9 16.75M19.9 7.25 4.1 16.75" />
  </Icon>
);

/* ── Design tabs / creative ────────────────────────────────────────────────── */

export const PaletteIcon = (p: IconProps) => (
  <Icon {...p}>
    <path d="M12 3.5a8.5 8.5 0 0 0 0 17c1.4 0 2-.9 2-1.8 0-.5-.2-.8-.5-1.2-.3-.4-.5-.7-.5-1.2 0-.8.7-1.4 1.5-1.4H16a4.5 4.5 0 0 0 4.5-4.9C20.2 6.6 16.6 3.5 12 3.5Z" />
    <circle cx="7.6" cy="11.2" r="1.05" fill="currentColor" stroke="none" />
    <circle cx="11" cy="7.9" r="1.05" fill="currentColor" stroke="none" />
    <circle cx="15" cy="8.5" r="1.05" fill="currentColor" stroke="none" />
  </Icon>
);

export const SparkleIcon = (p: IconProps) => (
  <Icon {...p}>
    <path
      d="M12 3.3c.42 3.5 1.7 4.78 5.2 5.2-3.5.42-4.78 1.7-5.2 5.2-.42-3.5-1.7-4.78-5.2-5.2 3.5-.42 4.78-1.7 5.2-5.2Z"
      fill="currentColor"
      stroke="none"
    />
    <path
      d="M18.4 14.2c.17 1.5.73 2.06 2.2 2.23-1.47.17-2.03.73-2.2 2.22-.18-1.49-.74-2.05-2.23-2.22 1.49-.17 2.05-.73 2.23-2.23Z"
      fill="currentColor"
      stroke="none"
    />
  </Icon>
);

export const LayoutIcon = (p: IconProps) => (
  <Icon {...p}>
    <rect x="3.5" y="4.5" width="17" height="15" rx="2" />
    <path d="M3.5 9.5h17M9 9.5v10" />
  </Icon>
);

/** The frame guide: the slide's edge, and the margin the composition keeps
 *  inside it. Dashed inner rect because that is exactly what the overlay draws. */
export const SafeAreaIcon = (p: IconProps) => (
  <Icon {...p}>
    <rect x="3.5" y="5" width="17" height="14" rx="2" />
    <rect x="7" y="8.5" width="10" height="7" rx="1" strokeDasharray="2.4 2" />
  </Icon>
);

export const ContrastIcon = (p: IconProps) => (
  <Icon {...p}>
    <circle cx="12" cy="12" r="8.5" />
    <path d="M12 3.5a8.5 8.5 0 0 1 0 17Z" fill="currentColor" stroke="none" />
  </Icon>
);

export const MotionIcon = (p: IconProps) => (
  <Icon {...p}>
    <path d="M20 12a8 8 0 1 1-2.34-5.66" />
    <path d="M20 4.5V9h-4.5" />
  </Icon>
);

export const ImageIcon = (p: IconProps) => (
  <Icon {...p}>
    <rect x="3.5" y="5" width="17" height="14" rx="2" />
    <circle cx="8.5" cy="10" r="1.6" />
    <path d="m5 17.5 4.5-4.3 3.4 3.3 3-2.9L20 16.5" />
  </Icon>
);

export const PencilIcon = (p: IconProps) => (
  <Icon {...p}>
    <path d="M4 20l1-4L16.4 4.6a2.05 2.05 0 0 1 2.9 2.9L8 19l-4 1Z" />
    <path d="M14.5 6.5l3 3" />
  </Icon>
);

/** A serif "A" with a baseline — the type-sizing tab. Drawn as a letterform
 *  rather than the usual "Aa" pair so it still reads at 14px, where two glyphs
 *  turn to mud. */
export const TypeIcon = (p: IconProps) => (
  <Icon {...p}>
    <path d="M5 17 10.4 5.5h1.2L17 17" />
    <path d="M7.4 12.6h7.2" />
    <path d="M4 20h16" />
  </Icon>
);

export const SearchIcon = (p: IconProps) => (
  <Icon {...p}>
    <circle cx="11" cy="11" r="6.5" />
    <path d="m16 16 4 4" />
  </Icon>
);

/** The empty icon SLOT — a dashed square, deliberately unlike every filled icon
 *  in this family, so "nothing chosen yet" never reads as a chosen glyph. */
export const IconSlotIcon = (p: IconProps) => (
  <Icon {...p}>
    <rect x="4" y="4" width="16" height="16" rx="3" strokeDasharray="3 2.6" />
    <path d="M12 9.5v5M9.5 12h5" />
  </Icon>
);

/**
 * The TRAINING COURSE glyph: a play triangle with a checklist beside it.
 *
 * Deliberately not a bare question mark or a lone tick. The tool's unit is a
 * video PAIRED with its questions, and the icon has to say "both halves" at
 * 15px — a `?` would read as help, a `✓` as a completed task, and either would
 * make the tab look like something it isn't.
 */
export const QuizIcon = (p: IconProps) => (
  <Icon {...p}>
    <path d="M3 6.4v11.2a1 1 0 0 0 1.5.87l9-5.6a1 1 0 0 0 0-1.74l-9-5.6A1 1 0 0 0 3 6.4Z" fill="currentColor" stroke="none" />
    <path d="M16.5 8.5h5M16.5 12h5M16.5 15.5h5" />
  </Icon>
);

/* ── Chevrons ──────────────────────────────────────────────────────────────── */

export const ChevronDownIcon = (p: IconProps) => (
  <Icon {...p}>
    <path d="M6 9.5 12 15.5 18 9.5" />
  </Icon>
);

export const ChevronRightIcon = (p: IconProps) => (
  <Icon {...p}>
    <path d="M9.5 6 15.5 12 9.5 18" />
  </Icon>
);
