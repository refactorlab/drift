// The Design Studio — one modal for every visual decision in the deck.
//
// THE CENTRAL UX IDEA: SCOPE, NOT DUPLICATION.
// "Change the deck's template" and "change just this slide's template" are the
// same controls pointed at different targets, so this modal has ONE set of
// controls and a scope switch at the top ("Whole deck" / "This slide"). The
// alternative — two panels with near-identical widgets — is what the inline
// editors were drifting toward, and it makes users hunt for which copy of the
// colour picker is the one that will do what they want.
//
// Scope maps directly onto the data model that already existed: deck scope
// writes DeckTheme, slide scope writes Slide.overrides. Setting a slide value
// PINS it; the "Follow deck" affordance clears it back to inheriting.
//
// EVERY CHOICE IS SHOWN, NOT DESCRIBED. Templates and colour themes render as
// real thumbnails of the user's own current slide via the shared renderer, so
// "Feature grid" is a picture of their content in a grid, not the words
// "Feature grid". Same for themes.
//
// EDITS ARE A DRAFT. The modal previews live but does not touch the deck until
// Apply; Cancel discards. That is what makes it safe to explore — you can try
// all six templates on the real slide and back out.

import { useEffect, useMemo, useRef, useState, type ReactNode, type PointerEvent as ReactPointerEvent } from 'react';
import {
  SLIDE_LAYOUTS,
  CUSTOM_LAYOUT,
  TRANSITIONS,
  LAYOUT_LABELS,
  TRANSITION_LABELS,
  type SlideLayout,
  type SlideOverrides,
  type SlideImage,
} from '../../core/presentation';
import { LayoutBuilder } from './LayoutBuilder';
import { normalizeCustomSpec, specFromPreset, type CustomLayoutSpec } from '../../core/slideCustomLayout';
import {
  defaultImagePlacement,
  clampImageRect,
  resizeFromCorner,
  newSlideImageId,
  MAX_SLIDE_IMAGES,
} from '../../core/slideImages';
import {
  FONT_CHOICES,
  THEME_PRESETS,
  applyPreset,
  applyVisualStyle,
  resolveSlideStyle,
  resolveSlideLogo,
  hasLogoOverride,
  DEFAULT_SPRING,
  REVEAL_MODES,
  REVEAL_LABELS,
  LOGO_ANCHOR_GRID,
  type DeckTheme,
  type LogoPosition,
  type RevealMode,
  type SpringConfig,
} from '../../core/slideTheme';
import { AUTO_TRANSITION, type TransitionSetting } from '../../core/slideTransitions';
import {
  logoBox,
  LOGO_BASE_IMAGE_H,
  LOGO_BASE_TEXT_PX,
  STAGE_WIDTH,
  STAGE_HEIGHT,
  type TimedSlide,
} from '../../core/slideRender';
import type { VectorIcon } from '../../core/iconVector';
import { validateBackgroundImage, type BackgroundVerdict } from '../../core/slideBackground';
import { COLOR_EFFECTS } from '../../core/slideColorFx';
import {
  AUTO_STYLE_ID,
  autoSelectStyle,
  pickStyleForContent,
} from '../../core/slideStyles';
import { AutoTextarea } from './AutoTextarea';
import { SlideThumb } from './SlideThumb';
import { SlideGifOverlay } from './SlideGifOverlay';
import { StylePicker } from './StylePicker';
import { RawTextSplitter } from './RawTextSplitter';
import { SlideIconFields } from './SlideIconFields';
import type { HighlightSpan } from '../../core/slideSplit';
import { useDecodedImage, useDecodedSlideImages } from './useRenderAssets';
import { Tabs, useSlidingPill } from '../../ui/controls';
// The ruleset, live beside the fields it critiques — plus the 8% frame it talks
// about, drawn over the preview.
import { DesignCheckPanel, SafeMarginGuides } from './DesignCheckPanel';
import {
  SparkleIcon,
  LayoutIcon,
  ContrastIcon,
  MotionIcon,
  ImageIcon,
  CloseIcon,
  CheckIcon,
  WarningIcon,
  XCircleIcon,
  PencilIcon,
  PlusIcon,
  VolumeIcon,
  MaximizeIcon,
  MinimizeIcon,
  ResetIcon,
  TypeIcon,
} from '../../ui/icons';
import { MAX_BULLETS } from '../../core/presentation';
import {
  TIER_ALIGNS,
  TIER_ALIGN_LABEL,
  POINT_GAP_MULT_MAX,
  POINT_GAP_MULT_MIN,
  POINT_GAP_MULT_STEP,
  SIZE_PRESETS,
  clampPointGap,
  type TierAlign,
  type TierAlignment,
  SIZING_MAX,
  SIZING_MIN,
  SIZING_STEP,
  TIER_LABEL,
  clampSizing,
  isLockedSizing,
  tierScale,
  type Tier,
  type TypeSizing,
} from '../../core/slideDesignSystem';

type Scope = 'deck' | 'slide';
type Tab = 'content' | 'audio' | 'style' | 'templates' | 'type' | 'colors' | 'motion' | 'brand';

// ── Logo placement helpers ────────────────────────────────────────────────────
// The preview canvas is a 280px-wide render of the 1280×720 stage. The drag
// overlay lives on top of it, so it works in the same normalised stage space
// and only scales to CSS pixels via percentages — see .pv-logo-overlay.
const LOGO_PREVIEW_W = 280;
const LOGO_PREVIEW_H = Math.round((LOGO_PREVIEW_W * STAGE_HEIGHT) / STAGE_WIDTH);
const LOGO_SCALE_MIN = 0.5;
const LOGO_SCALE_MAX = 3;

/** The enlarged preview width for arranging images — the modal is 560px wide
 *  with 14px gutters, so 480 fills the space with room to breathe while keeping
 *  the whole preview (and its handles) on screen. Height follows 16:9. */
const PREVIEW_W_LARGE = 480;
const PREVIEW_H_LARGE = Math.round((PREVIEW_W_LARGE * STAGE_HEIGHT) / STAGE_WIDTH);

/** Human labels for the eight named anchors (the `null` centre cell is Custom,
 *  handled inline). */
const LOGO_ANCHOR_LABELS: Record<Exclude<LogoPosition, 'custom'>, string> = {
  'top-left': 'Top left',
  'top-center': 'Top centre',
  'top-right': 'Top right',
  'center-left': 'Centre left',
  'center-right': 'Centre right',
  'bottom-left': 'Bottom left',
  'bottom-center': 'Bottom centre',
  'bottom-right': 'Bottom right',
};

/** One shared 2-D context for measuring text-logo width, so the grab box lines
 *  up with what the renderer will paint. Lazily created; null in a DOM-less
 *  test environment, in which case the overlay simply doesn't draw. */
let _logoMeasureCtx: CanvasRenderingContext2D | null | undefined;
function logoMeasureCtx(): CanvasRenderingContext2D | null {
  if (_logoMeasureCtx === undefined) {
    _logoMeasureCtx = document.createElement('canvas').getContext('2d');
  }
  return _logoMeasureCtx;
}

/**
 * The logo settings being EDITED, whichever scope owns them.
 *
 * Deliberately not a `DeckTheme`: the same controls now edit a per-slide mark,
 * whose values come off `slide.overrides`. Both scopes resolve into this shape and
 * write back through one `patch`, so the panel below is written once and cannot
 * drift between "whole deck" and "this slide" — the same scope-agnostic split the
 * Colours and Motion tabs already use.
 */
interface LogoSpec {
  logoText: string;
  logoImage: string | null;
  logoPosition: LogoPosition;
  logoScale: number;
  logoCustom?: { x: number; y: number };
  /** Slide scope only: draw no logo here at all. */
  hidden: boolean;
}

/** Natural (already scaled) width/height of the logo on the 1280×720 stage, or
 *  null when there is nothing to place. Mirrors drawLogo's sizing so the overlay
 *  and the export agree. */
function measureLogoNatural(
  spec: LogoSpec,
  fontStack: string,
  logo: HTMLImageElement | null,
): { w: number; h: number } | null {
  if (spec.hidden) return null;
  const scale = spec.logoScale;
  if (logo && logo.width && logo.height) {
    const h = LOGO_BASE_IMAGE_H * scale;
    return { w: (logo.width / logo.height) * h, h };
  }
  if (spec.logoText) {
    const fontPx = LOGO_BASE_TEXT_PX * scale;
    const ctx = logoMeasureCtx();
    if (!ctx) return null;
    ctx.font = `${fontPx}px ${fontStack}`;
    return { w: ctx.measureText(spec.logoText).width, h: fontPx };
  }
  return null;
}

/**
 * A draggable + resizable square over the preview showing where the logo lands.
 * Dragging the box switches to `'custom'` placement and writes a normalised
 * centre; dragging the corner handle changes the scale (independent of position).
 * Pointer maths run through the overlay's own bounding rect, so it stays correct
 * at any modal width — and it writes through `patch`, so dragging edits the deck
 * or the one slide depending on which scope is active.
 */
function LogoDragOverlay({
  spec,
  fontStack,
  patch,
  logo,
}: {
  spec: LogoSpec;
  fontStack: string;
  patch: (p: Partial<LogoSpec>) => void;
  logo: HTMLImageElement | null;
}) {
  const ref = useRef<HTMLDivElement>(null);
  // Captured at pointer-down so a move/resize gesture is self-referential.
  const gesture = useRef<
    | { mode: 'move'; offX: number; offY: number }
    | { mode: 'resize'; cx: number; cy: number; widthAt1: number }
    | null
  >(null);

  const natural = measureLogoNatural(spec, fontStack, logo);
  const box = natural ? logoBox(spec, natural.w, natural.h) : null;

  // Pointer position in stage (1280×720) coordinates.
  const toStage = (e: { clientX: number; clientY: number }) => {
    const rect = ref.current!.getBoundingClientRect();
    return {
      x: ((e.clientX - rect.left) / rect.width) * STAGE_WIDTH,
      y: ((e.clientY - rect.top) / rect.height) * STAGE_HEIGHT,
    };
  };

  const onMove = (e: ReactPointerEvent) => {
    const g = gesture.current;
    if (!g || !natural) return;
    const p = toStage(e);
    if (g.mode === 'move') {
      patch({
        logoPosition: 'custom',
        logoCustom: {
          x: Math.min(1, Math.max(0, (p.x - g.offX) / STAGE_WIDTH)),
          y: Math.min(1, Math.max(0, (p.y - g.offY) / STAGE_HEIGHT)),
        },
      });
    } else {
      // Resize symmetrically from the box centre captured at down.
      const halfW = Math.abs(p.x - g.cx);
      const scale = Math.min(
        LOGO_SCALE_MAX,
        Math.max(LOGO_SCALE_MIN, (halfW * 2) / g.widthAt1),
      );
      patch({ logoScale: Math.round(scale * 100) / 100 });
    }
  };

  const end = (e: ReactPointerEvent) => {
    gesture.current = null;
    ref.current?.releasePointerCapture(e.pointerId);
  };

  if (!box || !natural) return null;
  const scale = spec.logoScale;
  const pct = (v: number, span: number) => `${(v / span) * 100}%`;

  return (
    <div
      ref={ref}
      className="pv-logo-overlay"
      style={{ width: LOGO_PREVIEW_W, height: LOGO_PREVIEW_H }}
      onPointerMove={onMove}
      onPointerUp={end}
      onPointerCancel={end}
    >
      <div
        className="pv-logo-grab"
        style={{
          left: pct(box.x, STAGE_WIDTH),
          top: pct(box.y, STAGE_HEIGHT),
          width: pct(box.w, STAGE_WIDTH),
          height: pct(box.h, STAGE_HEIGHT),
        }}
        onPointerDown={(e) => {
          e.preventDefault();
          ref.current?.setPointerCapture(e.pointerId);
          const p = toStage(e);
          gesture.current = { mode: 'move', offX: p.x - (box.x + box.w / 2), offY: p.y - (box.y + box.h / 2) };
        }}
      >
        <span
          className="pv-logo-handle"
          role="slider"
          aria-label="Resize logo"
          aria-valuenow={Math.round(scale * 100)}
          onPointerDown={(e) => {
            e.preventDefault();
            e.stopPropagation();
            ref.current?.setPointerCapture(e.pointerId);
            gesture.current = {
              mode: 'resize',
              cx: box.x + box.w / 2,
              cy: box.y + box.h / 2,
              widthAt1: natural.w / scale,
            };
          }}
        />
      </div>
    </div>
  );
}

/**
 * Direct manipulation of the slide's placed images, layered over the same
 * preview the logo overlay uses. Each image is a draggable box; the selected one
 * grows a corner handle (aspect-locked resize) and a delete affordance. All the
 * geometry is done in stage pixels through pure helpers in core/slideImages, so
 * this component stays a thin pointer-to-data adapter — exactly the split the
 * LogoDragOverlay above uses, and the reason preview and export never diverge.
 *
 * Selection lives in the parent (the Content tab needs it too, for the list and
 * the empty-state hint), so this component only reads `selectedId` and reports
 * gestures back through `onChange`/`onSelect`.
 */
function SlideImageOverlay({
  images,
  selectedId,
  onSelect,
  onChange,
  onRemove,
  stageW,
  stageH,
}: {
  images: SlideImage[];
  selectedId: string | null;
  onSelect: (id: string | null) => void;
  onChange: (images: SlideImage[]) => void;
  onRemove: (id: string) => void;
  /** CSS size of the drawn stage the overlay sits on — so it tracks the preview
   *  whether it's compact (280) or expanded. Pointer maths still run through the
   *  overlay's own bounding rect, so this only needs to size the box. */
  stageW: number;
  stageH: number;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const gesture = useRef<{ mode: 'move' | 'resize'; id: string; offX: number; offY: number } | null>(null);

  const toStage = (e: { clientX: number; clientY: number }) => {
    const rect = ref.current!.getBoundingClientRect();
    return {
      x: ((e.clientX - rect.left) / rect.width) * STAGE_WIDTH,
      y: ((e.clientY - rect.top) / rect.height) * STAGE_HEIGHT,
    };
  };

  const onMove = (e: ReactPointerEvent) => {
    const g = gesture.current;
    if (!g) return;
    const p = toStage(e);
    onChange(
      images.map((im) => {
        if (im.id !== g.id) return im;
        if (g.mode === 'move') {
          // offX/offY is the grab point's offset from the box's top-left, so the
          // image doesn't jump under the cursor when the drag starts.
          return clampImageRect({
            ...im,
            x: (p.x - g.offX) / STAGE_WIDTH,
            y: (p.y - g.offY) / STAGE_HEIGHT,
          });
        }
        // Resize drags the bottom-right corner; the pure helper keeps the aspect
        // locked and the box on stage.
        return resizeFromCorner(im, p.x, p.y);
      }),
    );
  };

  const end = (e: ReactPointerEvent) => {
    gesture.current = null;
    ref.current?.releasePointerCapture(e.pointerId);
  };

  return (
    <div
      ref={ref}
      className="pv-image-overlay"
      style={{ width: stageW, height: stageH }}
      onPointerMove={onMove}
      onPointerUp={end}
      onPointerCancel={end}
      // A pointer-down on the empty stage (not on a box) clears the selection, so
      // the handles get out of the way when you want to just look at the slide.
      onPointerDown={(e) => {
        if (e.target === e.currentTarget) onSelect(null);
      }}
    >
      {images.map((im) => {
        const sel = im.id === selectedId;
        return (
          <div
            key={im.id}
            className={`pv-image-grab ${sel ? 'sel' : ''}`}
            style={{
              left: `${im.x * 100}%`,
              top: `${im.y * 100}%`,
              width: `${im.w * 100}%`,
              height: `${im.h * 100}%`,
            }}
            onPointerDown={(e) => {
              e.preventDefault();
              onSelect(im.id);
              ref.current?.setPointerCapture(e.pointerId);
              const p = toStage(e);
              gesture.current = { mode: 'move', id: im.id, offX: p.x - im.x * STAGE_WIDTH, offY: p.y - im.y * STAGE_HEIGHT };
            }}
          >
            {sel && (
              <>
                <button
                  className="pv-image-del"
                  aria-label="Remove image"
                  title="Remove image"
                  // Down, not click: the box's own pointer-down would otherwise
                  // start a move gesture the instant you press the button.
                  onPointerDown={(e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    onRemove(im.id);
                  }}
                >
                  <CloseIcon size={11} />
                </button>
                <span
                  className="pv-image-handle"
                  role="slider"
                  aria-label="Resize image"
                  aria-valuenow={Math.round(im.w * 100)}
                  onPointerDown={(e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    ref.current?.setPointerCapture(e.pointerId);
                    gesture.current = { mode: 'resize', id: im.id, offX: 0, offY: 0 };
                  }}
                />
              </>
            )}
          </div>
        );
      })}
    </div>
  );
}

/** The on-screen text a Content edit can change (title/headline/bullets/images/
 *  icons). Passed back through onApply so the parent patches the slide alongside
 *  the theme. Images and icons are per-slide CONTENT (like the bullets), never
 *  deck Media, so they ride this channel rather than the theme/overrides ones. */
export type SlideContentPatch = Pick<TimedSlide, 'title' | 'headline' | 'subhead' | 'bullets' | 'images' | 'iconKeywords'>;

// Content first — the words are what the slide IS; the rest is how they look.
// After that, widest-decision-first: art direction, then arrangement, then the
// fine-tuning that only makes sense once those two are settled.
const TABS: { id: Tab; label: string; icon: ReactNode }[] = [
  { id: 'content', label: 'Content', icon: <PencilIcon size={14} /> },
  { id: 'audio', label: 'Audio', icon: <VolumeIcon size={14} /> },
  { id: 'style', label: 'Style', icon: <SparkleIcon size={14} /> },
  { id: 'templates', label: 'Layout', icon: <LayoutIcon size={14} /> },
  // Between Layout and Colours on purpose: type sizing is the last STRUCTURAL
  // decision (it changes how much fits), colour is the first cosmetic one.
  { id: 'type', label: 'Type', icon: <TypeIcon size={14} /> },
  { id: 'colors', label: 'Colours', icon: <ContrastIcon size={14} /> },
  { id: 'motion', label: 'Motion', icon: <MotionIcon size={14} /> },
  // "Media" not "Branding": this tab is where the logo AND the background image
  // live, so it reads as what you edit here, not as a marketing concept.
  { id: 'brand', label: 'Media', icon: <ImageIcon size={14} /> },
];

export interface DesignStudioProps {
  slide: TimedSlide;
  theme: DeckTheme;
  icons: Map<string, HTMLImageElement>;
  /** Vector icon artwork, preferred over `icons` by the renderer — passed
   *  straight through to every swatch so the modal's thumbnails and the stage
   *  behind it draw icons the same way. */
  iconVectors?: Map<string, VectorIcon>;
  logo: HTMLImageElement | null;
  onApply: (theme: DeckTheme, overrides: SlideOverrides, content?: SlideContentPatch) => void;
  onClose: () => void;
  /** Artwork the icon picker already fetched, handed straight up so the deck can
   *  draw it now — this modal's own preview included. See PresentationTool. */
  onLearnIcon?: (name: string, svg: string) => void;
  /** Jump to the Narration tab (spoken script + TTS re-voice + realign). The
   *  bridge from editing on-screen text to editing what's SPOKEN. Used only as a
   *  fallback when {@link narrationPanel} isn't supplied. */
  onEditNarration?: () => void;
  /** The spoken-narration (audio) editor, rendered INSIDE this modal as the Audio
   *  tab — so one editor covers content + audio + design. Passed as a node (not
   *  wired here) so this modal stays decoupled from the narration pipeline: the
   *  parent owns the TTS re-voice + realign. Omit to hide the Audio tab. */
  narrationPanel?: ReactNode;
  /** Split this slide into itself + one child per highlighted span of its raw
   *  source text (a structural change — the parent applies it and closes the
   *  editor). Omit to hide the splitter. */
  onSplit?: (spans: HighlightSpan[]) => void;
}

export function DesignStudio({
  slide,
  theme,
  icons,
  iconVectors,
  logo,
  onApply,
  onClose,
  onLearnIcon,
  onEditNarration,
  narrationPanel,
  onSplit,
}: DesignStudioProps) {
  // Default to THIS slide's scope: the editor is opened from "Edit slide" on a
  // specific slide, so the expected first move is to change that slide, not the
  // whole deck. Whole-deck edits (Style, palette, Motion, Media) are one toggle
  // away — and those tabs say so when you land on them at slide scope.
  const [scope, setScope] = useState<Scope>('slide');
  const [tab, setTab] = useState<Tab>('content');
  const [draftTheme, setDraftTheme] = useState<DeckTheme>(theme);
  // Decode the DRAFT logo locally: the whole modal previews the draft, so the
  // decoded bitmap must follow the draft's data URI, not the committed one the
  // parent decoded. Until the (async) decode of an unchanged logo lands, fall
  // back to the parent's already-decoded bitmap so the logo never flashes out
  // when the modal opens.
  const decodedDraftLogo = useDecodedImage(draftTheme.logoImage);
  const deckDraftLogo = decodedDraftLogo ?? (draftTheme.logoImage === theme.logoImage ? logo : null);
  const [draftOverrides, setDraftOverrides] = useState<SlideOverrides>(slide.overrides ?? {});
  // The SLIDE's own mark, decoded the same way. A slide that has not pinned an
  // image falls back to the deck's already-decoded bitmap, so switching scope never
  // flashes the logo out of the preview.
  const decodedSlideLogo = useDecodedImage(draftOverrides.logoImage ?? null);
  const slideDraftLogo = draftOverrides.logoImage === undefined ? deckDraftLogo : decodedSlideLogo;
  // The preview renders through renderFrame, which looks a PINNED mark up by its
  // data URI — so the draft bitmap has to reach it as a keyed map, not just as the
  // `logo` prop (that one is the deck's).
  const draftSlideLogos = useMemo(() => {
    const m = new Map<string, HTMLImageElement>();
    if (draftOverrides.logoImage && decodedSlideLogo) m.set(draftOverrides.logoImage, decodedSlideLogo);
    return m;
  }, [draftOverrides.logoImage, decodedSlideLogo]);
  // The slide's ON-SCREEN text, editable right here so you change the words while
  // watching them re-render in the live preview. Spoken narration is a separate
  // string (re-voiced via TTS in the Narration tab) — the Content panel links to it.
  const [draftContent, setDraftContent] = useState<SlideContentPatch>({
    title: slide.title,
    headline: slide.headline,
    // Seeded to '' rather than left undefined so the textarea is controlled from
    // the first keystroke; the DIRTY baseline below matches this exactly, so a deck
    // authored before the third tier existed does not read as edited on open.
    subhead: slide.subhead ?? '',
    bullets: slide.bullets,
    images: slide.images ?? [],
    iconKeywords: slide.iconKeywords,
  });
  // Decode the DRAFT images (by id) so the preview shows what's placed as it is
  // placed — the same off-render decode the parent runs for the committed deck,
  // scoped here to the pending edit. Fed to the main SlideThumb below.
  const draftImages = draftContent.images ?? [];
  const draftSlideImages = useDecodedSlideImages(draftImages);
  // Which placed image the overlay + list have selected. Reset when the modal is
  // pointed at a different slide, so a stale id can't select nothing.
  const [selectedImageId, setSelectedImageId] = useState<string | null>(null);
  useEffect(() => setSelectedImageId(null), [slide.index]);
  const logoFileRef = useRef<HTMLInputElement>(null);
  const bgFileRef = useRef<HTMLInputElement>(null);
  const imageFileRef = useRef<HTMLInputElement>(null);
  const previewStageRef = useRef<HTMLDivElement>(null);
  // Highlight the panel drop zone / the preview only while a file is actually
  // being dragged over them.
  const [imageDragOver, setImageDragOver] = useState(false);
  const [previewDragOver, setPreviewDragOver] = useState(false);
  // Bigger-preview mode: a roomier canvas for arranging images by hand. Scoped to
  // the Content tab (it's an image tool), and reset on leaving so the logo/media
  // overlays always see the compact 280px stage they're measured against.
  const [previewExpanded, setPreviewExpanded] = useState(false);
  // The safe-frame overlay. Off by default (it is a working aid, not decoration)
  // and owned here because it is drawn over the PREVIEW while it is toggled from
  // the Design check panel below.
  const [showGuides, setShowGuides] = useState(false);
  const imageEditing = tab === 'content';
  const stageW = imageEditing && previewExpanded ? PREVIEW_W_LARGE : LOGO_PREVIEW_W;
  const stageH = imageEditing && previewExpanded ? PREVIEW_H_LARGE : LOGO_PREVIEW_H;
  const dialogRef = useRef<HTMLDivElement>(null);
  const scopeRef = useRef<HTMLDivElement>(null);
  // Slide the scope pill (Whole deck / This slide) — same treatment as every
  // other segmented control, via the shared hook.
  useSlidingPill(scopeRef, scope);
  // The upload verdict for the background image — the "pixel × pixel" feedback.
  // Seeded so a previously-set image still shows a status when the modal reopens
  // (we don't re-decode it, but we can say it's in place).
  const [bgVerdict, setBgVerdict] = useState<BackgroundVerdict | null>(
    theme.backgroundImage ? { ok: true, level: 'good', message: 'Background image in place', aspectMatches: true, highEnoughRes: true } : null,
  );

  /** File → data URL on the draft. Shared by all three ways a logo arrives
   *  (drop, paste, browse) so they can't drift apart. */
  /** Read an image logo in at the ACTIVE scope — the deck's mark, or this slide's. */
  const readLogo = (file: File) => {
    if (!file.type.startsWith('image/')) return;
    const reader = new FileReader();
    reader.onload = () => patchLogo({ logoImage: typeof reader.result === 'string' ? reader.result : null });
    reader.readAsDataURL(file);
  };

  /** Read a background image AND measure it against the slide. Unlike the logo,
   *  this one decodes the file to get its natural pixel size, so the validator
   *  can tell the user whether it fits the 1280×720 stage before they commit. */
  const readBackground = (file: File) => {
    if (!file.type.startsWith('image/')) {
      setBgVerdict(validateBackgroundImage(0, 0));
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      const dataUri = typeof reader.result === 'string' ? reader.result : null;
      if (!dataUri) return;
      const probe = new Image();
      probe.onload = () => {
        const verdict = validateBackgroundImage(probe.naturalWidth, probe.naturalHeight);
        setBgVerdict(verdict);
        // Store even a warn — cover-fit copes; the user has been told the trade.
        if (verdict.ok) setDraftTheme((t) => ({ ...t, backgroundImage: dataUri }));
      };
      probe.onerror = () => setBgVerdict(validateBackgroundImage(0, 0));
      probe.src = dataUri;
    };
    reader.readAsDataURL(file);
  };

  const clearBackground = () => {
    setBgVerdict(null);
    setDraftTheme((t) => ({ ...t, backgroundImage: null }));
  };

  // ── Per-slide images (paste / drop / browse) ─────────────────────────────
  /** Rewrite the draft's image list. The one funnel every image edit — add,
   *  move, resize, remove — goes through, so the dirty check and preview can't
   *  drift from what's stored. */
  const setImages = (next: SlideImage[]) => setDraftContent((c) => ({ ...c, images: next }));

  /** File → data URL → placed image on THIS slide. Shared by all the ways an
   *  image arrives (drop, paste, browse), mirroring readLogo. A hidden probe
   *  decodes the natural pixel size so the first placement preserves the image's
   *  own aspect; the new image is selected so its handles are ready immediately.
   *  A GIF is just an image/* here — it stores and animates like any other.
   *
   *  `at` (normalised 0..1) is the drop point when the image was dropped ONTO the
   *  preview — the image is then centred there instead of on the stage, so it
   *  lands where the cursor let go. */
  const addImageFile = (file: File, at?: { x: number; y: number }) => {
    if (!file.type.startsWith('image/')) return;
    const reader = new FileReader();
    reader.onload = () => {
      const src = typeof reader.result === 'string' ? reader.result : null;
      if (!src) return;
      const probe = new Image();
      const place = (naturalW: number, naturalH: number) => {
        const id = newSlideImageId();
        setDraftContent((c) => {
          const current = c.images ?? [];
          if (current.length >= MAX_SLIDE_IMAGES) return c;
          const base = defaultImagePlacement(naturalW, naturalH);
          // Centre on the drop point when one was given, then clamp on stage.
          const placed = at
            ? clampImageRect({ id, src, ...base, x: at.x - base.w / 2, y: at.y - base.h / 2 })
            : { id, src, ...base };
          return { ...c, images: [...current, placed] };
        });
        setSelectedImageId(id);
      };
      probe.onload = () => place(probe.naturalWidth, probe.naturalHeight);
      // A probe that won't decode (a corrupt file) still places at a square
      // default rather than silently dropping the user's paste.
      probe.onerror = () => place(0, 0);
      probe.src = src;
    };
    reader.readAsDataURL(file);
  };

  /** Take every image off a paste/drop/browse payload. Tolerant of several files
   *  at once (browse + drop allow multi); a shared drop point nudges each so they
   *  don't stack pixel-perfect on top of one another. */
  const addImageFiles = (files: FileList | File[] | null | undefined, at?: { x: number; y: number }) => {
    const list = [...(files ?? [])].filter((f) => f.type.startsWith('image/'));
    list.forEach((f, i) => addImageFile(f, at ? { x: at.x + i * 0.03, y: at.y + i * 0.03 } : undefined));
  };

  const removeImage = (id: string) => {
    setDraftContent((c) => ({ ...c, images: (c.images ?? []).filter((im) => im.id !== id) }));
    setSelectedImageId((s) => (s === id ? null : s));
  };

  // Paste-anywhere: while the Content tab is open, Cmd/Ctrl+V drops a clipboard
  // image onto the slide from ANYWHERE in the modal — you don't have to find and
  // focus a drop zone first. Pastes INTO a text field (title/bullets) are left
  // alone so typing still works; only a clipboard that actually holds an image is
  // intercepted. One listener on the dialog is why the panel drop zone no longer
  // needs its own onPaste (which would double-add).
  useEffect(() => {
    if (tab !== 'content') return;
    const el = dialogRef.current;
    if (!el) return;
    const onPaste = (e: ClipboardEvent) => {
      const t = e.target as HTMLElement | null;
      if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable)) return;
      const item = [...(e.clipboardData?.items ?? [])].find((it) => it.type.startsWith('image/'));
      const file = item?.getAsFile();
      if (!file) return;
      e.preventDefault();
      addImageFile(file);
    };
    el.addEventListener('paste', onPaste);
    return () => el.removeEventListener('paste', onPaste);
    // addImageFile only closes over stable setState + pure helpers, so keying the
    // listener on the tab alone is safe — no need to rebind it on every keystroke.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tab]);

  // Escape closes — a modal that traps you is worse than no modal.
  //
  // Tab is the other half of that promise, and it was missing. `aria-modal`
  // tells assistive tech the rest of the page is inert, but it does NOT move
  // focus or contain it: tabbing off the last control landed on the studio
  // behind the backdrop, still visibly dimmed and unreachable by mouse. So we
  // move focus in on open, cycle it at the ends, and give it back to whatever
  // opened the modal on close — otherwise focus resets to <body> and the next
  // Tab starts from the top of the panel.
  useEffect(() => {
    const opener = document.activeElement as HTMLElement | null;
    const root = dialogRef.current;

    // Focus the dialog itself rather than its first control: the first control
    // is a preset tile, and auto-selecting one would read as though the user
    // had already picked it.
    root?.focus();

    // `:not([hidden])` rather than an offsetParent/visibility test: the only
    // non-rendered control in here is the logo file input, which is `hidden`,
    // and attribute matching behaves the same everywhere. (offsetParent is a
    // layout question — it answers null for EVERY element under jsdom, and null
    // for fixed-position elements in a real browser, so filtering on it silently
    // collapsed the trap to a single element.)
    const FOCUSABLE = [
      'button:not([disabled])',
      '[href]',
      'input:not([disabled])',
      'select:not([disabled])',
      'textarea:not([disabled])',
      '[tabindex]:not([tabindex="-1"])',
    ]
      .map((s) => `${s}:not([hidden])`)
      .join(', ');

    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onClose();
        return;
      }
      if (e.key !== 'Tab' || !root) return;
      // Re-query every time: the tab panels swap their contents, so a list
      // captured on mount would be stale the moment the user changes tab.
      const items = [...root.querySelectorAll<HTMLElement>(FOCUSABLE)];
      if (items.length === 0) return;
      const first = items[0];
      const last = items[items.length - 1];
      const active = document.activeElement;
      if (e.shiftKey && (active === first || active === root)) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && active === last) {
        e.preventDefault();
        first.focus();
      }
    };

    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('keydown', onKey);
      // Restore only if focus is still ours to give. By the time this runs React
      // may already have detached the dialog, in which case focus has fallen
      // back to <body> — so accept that as "still ours" alongside the
      // not-yet-detached case. If something ELSE has deliberately taken focus,
      // leave it alone; stealing it back would be the ruder option.
      const active = document.activeElement;
      const ours = !active || active === document.body || (!!root && root.contains(active));
      if (ours && opener?.isConnected) opener.focus();
    };
  }, [onClose]);

  /** The slide as it currently looks with the pending draft applied. */
  const previewSlide = useMemo<TimedSlide>(
    () => ({ ...slide, ...draftContent, overrides: draftOverrides }),
    [slide, draftContent, draftOverrides],
  );

  // What auto-select hashes on. The slide's own words stand in for the document
  // here — the modal never sees the source markdown, and using the CONTENT means
  // the same deck keeps the same auto style rather than re-rolling on every open.
  const autoSeed = useMemo(
    () => `${slide.title}\n${slide.headline}\n${slide.sourceText ?? ''}`,
    [slide.title, slide.headline, slide.sourceText],
  );
  const autoPicked = useMemo(() => autoSelectStyle(autoSeed, pickStyleForContent(autoSeed)), [autoSeed]);

  /** What the preview actually resolves to right now (deck + slide merged). */
  const resolved = resolveSlideStyle(previewSlide, draftTheme);

  // Effective effect + motion at the ACTIVE scope: the override when the slide has
  // pinned one, else the deck value. These drive the chips and sliders so slide
  // scope shows what the slide is doing NOW — moving a control then pins it.
  const effEffect = scope === 'deck' ? (draftTheme.colorEffectId ?? 'none') : draftOverrides.colorEffectId;
  const effReveal = scope === 'deck' ? draftTheme.revealMode : (draftOverrides.revealMode ?? draftTheme.revealMode);
  const effStagger = scope === 'deck' ? draftTheme.staggerFrames : (draftOverrides.staggerFrames ?? draftTheme.staggerFrames);
  const effSpring = scope === 'deck' ? draftTheme.spring : (draftOverrides.spring ?? draftTheme.spring);
  const slideColourPinned =
    draftOverrides.background !== undefined ||
    draftOverrides.accent !== undefined ||
    draftOverrides.accent2 !== undefined ||
    draftOverrides.accent3 !== undefined ||
    draftOverrides.foreground !== undefined;
  const slideMotionPinned =
    draftOverrides.revealMode !== undefined ||
    draftOverrides.staggerFrames !== undefined ||
    draftOverrides.spring !== undefined;

  // ── Type sizing, at whichever scope is active ─────────────────────────────
  //
  // Shows the EFFECTIVE value (override, else deck) so a slide that is following
  // the deck still reads the real sizes rather than a row of 1.00× placeholders —
  // the same rule the motion sliders follow.
  const effSizing: TypeSizing = (scope === 'deck' ? draftTheme.typeSizing : (draftOverrides.typeSizing ?? draftTheme.typeSizing)) ?? {};
  const effTitleInk = (scope === 'deck' ? draftTheme.titleInk : (draftOverrides.titleInk ?? draftTheme.titleInk)) ?? 'foreground';
  // The sizes the deck will actually render at — computed through the same
  // function the renderer uses, so the readout cannot disagree with the canvas.
  const effTiers = tierScale(effSizing);
  // Alignment resolves like the sizing above: at slide scope you see what THIS slide
  // is doing (its pin, else the deck's); touching a control pins it.
  const effAlign: TierAlignment =
    (scope === 'deck' ? draftTheme.tierAlign : (draftOverrides.tierAlign ?? draftTheme.tierAlign)) ?? {};
  const slideTypePinned =
    draftOverrides.typeSizing !== undefined ||
    draftOverrides.titleInk !== undefined ||
    draftOverrides.tierAlign !== undefined;

  // ── The logo, at whichever scope is active ────────────────────────────────
  //
  // The brand mark used to be deck-only and the panel said so. It resolves like the
  // colours now: at slide scope you see what THIS slide is doing (its pin, else the
  // deck's), and touching a control pins it. `hidden` is the extra state a
  // fall-back-when-unset override cannot express — "no logo on this one".
  const effLogo: LogoSpec =
    scope === 'deck'
      ? {
          logoText: draftTheme.logoText,
          logoImage: draftTheme.logoImage,
          logoPosition: draftTheme.logoPosition,
          logoScale: draftTheme.logoScale ?? 1,
          logoCustom: draftTheme.logoCustom,
          hidden: false,
        }
      : (() => {
          const r = resolveSlideLogo({ overrides: draftOverrides }, draftTheme);
          return {
            logoText: r.text,
            logoImage: r.image,
            logoPosition: r.position,
            logoScale: r.scale,
            logoCustom: r.custom,
            hidden: r.hidden,
          };
        })();
  const draftLogo = scope === 'deck' ? deckDraftLogo : slideDraftLogo;
  const slideLogoPinned = hasLogoOverride({ overrides: draftOverrides });

  /** Write logo settings at the ACTIVE scope. */
  const patchLogo = (p: Partial<LogoSpec>) => {
    if (scope === 'deck') {
      setDraftTheme((t) => ({
        ...t,
        ...(p.logoText !== undefined ? { logoText: p.logoText } : {}),
        ...('logoImage' in p ? { logoImage: p.logoImage ?? null } : {}),
        ...(p.logoPosition !== undefined ? { logoPosition: p.logoPosition } : {}),
        ...(p.logoScale !== undefined ? { logoScale: p.logoScale } : {}),
        ...(p.logoCustom !== undefined ? { logoCustom: p.logoCustom } : {}),
      }));
      return;
    }
    setDraftOverrides((o) => ({
      ...o,
      ...(p.logoText !== undefined ? { logoText: p.logoText } : {}),
      // `'logoImage' in p` rather than a null check: pinning the slide's image to
      // NULL is a real edit ("drop the deck's picture mark here"), and `??` would
      // read it as "no change".
      ...('logoImage' in p ? { logoImage: p.logoImage ?? null } : {}),
      ...(p.logoPosition !== undefined ? { logoPosition: p.logoPosition } : {}),
      ...(p.logoScale !== undefined ? { logoScale: p.logoScale } : {}),
      ...(p.logoCustom !== undefined ? { logoCustom: p.logoCustom } : {}),
      ...(p.hidden !== undefined ? { logoHidden: p.hidden || undefined } : {}),
    }));
  };

  /** Clear the per-slide LOGO pins so the slide shows the deck's mark again. */
  const clearSlideLogo = () =>
    setDraftOverrides((o) => ({
      ...o,
      logoText: undefined,
      logoImage: undefined,
      logoPosition: undefined,
      logoScale: undefined,
      logoCustom: undefined,
      logoHidden: undefined,
    }));

  /** Write a value at the ACTIVE scope. At slide scope, `undefined` clears the
   *  pin so the slide follows the deck again. */
  const setLayout = (layout: SlideLayout | typeof CUSTOM_LAYOUT | 'auto' | undefined) => {
    if (scope === 'deck') setDraftTheme((t) => ({ ...t, layoutMode: layout === undefined ? 'auto' : layout }));
    else setDraftOverrides((o) => ({ ...o, layout: layout === 'auto' ? undefined : layout }));
  };

  // ── The custom arrangement ────────────────────────────────────────────────
  //
  // Resolved the same way every other per-slide value is (override → deck →
  // default) so that pinning a slide to Custom without composing anything shows
  // the deck's arrangement rather than a surprise, and SEEDED from the layout the
  // slide is currently showing: switching to Custom is a starting point, not a
  // reset. Writing goes to the active scope, and at slide scope it pins BOTH the
  // layout and the spec — a slide set to Custom with no spec of its own would
  // otherwise silently follow the deck's, which is not what dragging a slider means.
  const isCustom = scope === 'deck' ? draftTheme.layoutMode === CUSTOM_LAYOUT : draftOverrides.layout === CUSTOM_LAYOUT;
  const effectiveCustom = normalizeCustomSpec(
    (scope === 'slide' ? draftOverrides.customLayout : undefined) ??
      draftTheme.customLayout ??
      // Seed from whatever this slide is drawn with today, so Custom opens as a
      // copy of the arrangement on screen.
      (resolved.layout === CUSTOM_LAYOUT ? undefined : specFromPreset(resolved.layout as SlideLayout)),
  );
  const setCustomLayout = (spec: CustomLayoutSpec) => {
    if (scope === 'deck') setDraftTheme((t) => ({ ...t, layoutMode: CUSTOM_LAYOUT, customLayout: spec }));
    else setDraftOverrides((o) => ({ ...o, layout: CUSTOM_LAYOUT, customLayout: spec }));
  };
  const setTransition = (transition: TransitionSetting | undefined) => {
    // 'auto' is a DECK-level concept only: a per-slide override exists to pin one
    // slide, and "pin this slide to whatever the algorithm would have picked" is
    // just not pinning it — which is what clearing the override already means.
    if (scope === 'deck') setDraftTheme((t) => ({ ...t, transition: transition ?? t.transition }));
    else setDraftOverrides((o) => ({ ...o, transition: transition === AUTO_TRANSITION ? undefined : transition }));
  };
  const setColor = (
    key: 'background' | 'accent' | 'accent2' | 'accent3' | 'foreground',
    value: string | undefined,
  ) => {
    if (scope === 'deck') setDraftTheme((t) => ({ ...t, [key]: value ?? t[key] }));
    else setDraftOverrides((o) => ({ ...o, [key]: value }));
  };
  // Add or remove an EXTRA accent on the deck palette (structural — how many
  // colours the wash blends). Deck scope only: per-slide you recolour the
  // accents the deck defined, you don't change their count. Removing accent 2
  // takes accent 3 with it so the palette never has a gap.
  const setDeckExtra = (slot: 2 | 3, value: string | undefined) =>
    setDraftTheme((t) => {
      const next: DeckTheme = { ...t, [slot === 2 ? 'accent2' : 'accent3']: value };
      if (slot === 2 && value === undefined) next.accent3 = undefined;
      return next;
    });
  // The colour effect and the motion "feel" are deck values a slide can pin,
  // with the SAME precedence as colours: an override wins, else the deck. At
  // slide scope `undefined` clears the pin (follow the deck again); at deck scope
  // a clear is a no-op, so these keep the current deck value.
  const setEffect = (id: string | undefined) => {
    if (scope === 'deck') setDraftTheme((t) => ({ ...t, colorEffectId: id ?? t.colorEffectId }));
    else setDraftOverrides((o) => ({ ...o, colorEffectId: id }));
  };
  /** Write one multiplier at the active scope. A slide's sizing is SEEDED from the
   *  deck's when first pinned, so nudging the title alone does not silently reset
   *  the other tiers to the locked scale. */
  const setSizing = (patch: Partial<TypeSizing>) => {
    if (scope === 'deck') setDraftTheme((t) => ({ ...t, typeSizing: { ...t.typeSizing, ...patch } }));
    else setDraftOverrides((o) => ({ ...o, typeSizing: { ...(o.typeSizing ?? draftTheme.typeSizing), ...patch } }));
  };
  /** Pin (or clear) one tier's alignment. `undefined` is "follow the layout", which is
   *  a real state and not a missing value — hence the explicit delete rather than a
   *  merge that would leave the key behind. */
  const setTierAlign = (tier: 'title' | 'headline' | 'subhead' | 'body', align: TierAlign | undefined) => {
    const next = (base: TierAlignment | undefined): TierAlignment | undefined => {
      const merged: TierAlignment = { ...base };
      if (align === undefined) delete merged[tier];
      else merged[tier] = align;
      return Object.keys(merged).length ? merged : undefined;
    };
    if (scope === 'deck') setDraftTheme((t) => ({ ...t, tierAlign: next(t.tierAlign) }));
    else setDraftOverrides((o) => ({ ...o, tierAlign: next(o.tierAlign ?? draftTheme.tierAlign) }));
  };
  const setTitleInk = (ink: 'foreground' | 'accent' | undefined) => {
    if (scope === 'deck') setDraftTheme((t) => ({ ...t, titleInk: ink ?? t.titleInk }));
    else setDraftOverrides((o) => ({ ...o, titleInk: ink }));
  };
  /** Back to the canonical locked scale. At deck scope that means clearing the
   *  departure entirely (`undefined`, not a set of 1s — "the locked scale" is the
   *  ABSENCE of a departure, and storing 1s would light the customised badge). */
  const resetSizing = () => {
    if (scope === 'deck') setDraftTheme((t) => ({ ...t, typeSizing: undefined, titleInk: 'foreground', tierAlign: undefined }));
    else setDraftOverrides((o) => ({ ...o, typeSizing: undefined, titleInk: undefined, tierAlign: undefined }));
  };

  const setReveal = (m: RevealMode | undefined) => {
    if (scope === 'deck') setDraftTheme((t) => ({ ...t, revealMode: m ?? t.revealMode }));
    else setDraftOverrides((o) => ({ ...o, revealMode: m }));
  };
  const setStagger = (n: number) => {
    if (scope === 'deck') setDraftTheme((t) => ({ ...t, staggerFrames: n }));
    else setDraftOverrides((o) => ({ ...o, staggerFrames: n }));
  };
  // A slide spring is seeded from the deck's when first pinned, so nudging Bounce
  // alone doesn't reset Speed to a default.
  const setSpring = (patch: Partial<SpringConfig>) => {
    if (scope === 'deck') setDraftTheme((t) => ({ ...t, spring: { ...t.spring, ...patch } }));
    else setDraftOverrides((o) => ({ ...o, spring: { ...(o.spring ?? draftTheme.spring), ...patch } }));
  };
  /** Clear the per-slide COLOUR pins so the slide follows the deck palette. */
  const clearSlideColours = () =>
    setDraftOverrides((o) => ({
      ...o,
      background: undefined,
      accent: undefined,
      accent2: undefined,
      accent3: undefined,
      foreground: undefined,
    }));
  /** Clear the per-slide MOTION pins so the slide follows the deck feel. */
  const clearSlideMotion = () =>
    setDraftOverrides((o) => ({ ...o, revealMode: undefined, staggerFrames: undefined, spring: undefined }));

  const slidePinned = Object.values(draftOverrides).some((v) => v !== undefined);

  // Compare by VALUE, not identity. Two bugs hid in the identity version:
  // `slide.overrides ?? {}` allocated a fresh object on every render, so an
  // undefined-overrides slide read as permanently dirty; and setting a value
  // back to what it already was still counted as a change. Both of these make
  // the Apply button lie about whether anything is actually pending.
  const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
  // The images baseline must be the slide's own list (defaulted to []), or a
  // slide that never had images would read as dirty the moment the modal opens —
  // draftContent seeds `images: slide.images ?? []`, so the baseline matches it.
  const contentDirty = !same(draftContent, {
    title: slide.title,
    headline: slide.headline,
    subhead: slide.subhead ?? '',
    bullets: slide.bullets,
    images: slide.images ?? [],
    iconKeywords: slide.iconKeywords,
  });
  const dirty = !same(draftTheme, theme) || !same(draftOverrides, slide.overrides ?? {}) || contentDirty;

  /** A theme with one field swapped, for rendering a "what would this look like" swatch. */
  const previewWith = (patch: Partial<DeckTheme>): DeckTheme => ({ ...draftTheme, ...patch });

  return (
    <div className="pv-modal-backdrop" role="presentation" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      {/* tabIndex -1 so the dialog can take focus on open without becoming a
          tab stop of its own once the user starts moving through the controls. */}
      <div
        ref={dialogRef}
        className="pv-modal"
        role="dialog"
        aria-modal="true"
        aria-label="Design studio"
        tabIndex={-1}
      >
        <header className="pv-modal-head">
          <h3>Design</h3>
          <button className="iconbtn" onClick={onClose} title="Close (Esc)" aria-label="Close design studio">
            <CloseIcon size={15} />
          </button>
        </header>

        {/* ── Scope: the one control that changes what everything else means ── */}
        <div className="pv-scope">
          <div className="pg-seg" role="tablist" aria-label="What these changes apply to" ref={scopeRef}>
            <button
              className={`pg-seg-btn ${scope === 'deck' ? 'active' : ''}`}
              role="tab"
              aria-selected={scope === 'deck'}
              onClick={() => {
                setScope('deck');
                // Content and Audio are slide-only tabs (see the Tabs filter
                // below); if we're on one, move to Style so the body isn't blank.
                if (tab === 'content' || tab === 'audio') setTab('style');
              }}
            >
              Whole deck
            </button>
            <button
              className={`pg-seg-btn ${scope === 'slide' ? 'active' : ''}`}
              role="tab"
              aria-selected={scope === 'slide'}
              onClick={() => setScope('slide')}
            >
              Slide {slide.index + 1} only
            </button>
          </div>
          <p className="pv-note">
            {scope === 'deck'
              ? 'Applies everywhere, except slides you have pinned individually.'
              : slidePinned
                ? 'This slide is pinned — it ignores deck changes for the values set here.'
                : 'This slide currently follows the deck. Changing anything here pins it.'}
          </p>
        </div>

        {/* ── Live preview of the pending draft ───────────────────────────── */}
        <div className="pv-modal-preview">
          <div
            ref={previewStageRef}
            className={`pv-preview-stage ${imageEditing && previewDragOver ? 'drop-active' : ''}`}
            style={{ width: stageW }}
            // Drop an image ONTO the preview (Content tab): it lands where you let
            // go, not in a panel below. Drag events are separate from the pointer
            // events the overlay uses, so both coexist on the same element.
            onDragOver={
              imageEditing
                ? (e) => {
                    e.preventDefault();
                    setPreviewDragOver(true);
                  }
                : undefined
            }
            onDragLeave={imageEditing ? () => setPreviewDragOver(false) : undefined}
            onDrop={
              imageEditing
                ? (e) => {
                    e.preventDefault();
                    setPreviewDragOver(false);
                    const rect = previewStageRef.current?.getBoundingClientRect();
                    const at = rect
                      ? {
                          x: Math.min(1, Math.max(0, (e.clientX - rect.left) / rect.width)),
                          y: Math.min(1, Math.max(0, (e.clientY - rect.top) / rect.height)),
                        }
                      : undefined;
                    addImageFiles(e.dataTransfer.files, at);
                  }
                : undefined
            }
          >
            <SlideThumb
              slide={previewSlide}
              theme={draftTheme}
              icons={icons}
                    iconVectors={iconVectors}
              logo={deckDraftLogo}
              slideLogos={draftSlideLogos}
              slideImages={draftSlideImages}
              width={stageW}
            />
            {/* GIFs loop natively as DOM <img> over the thumb canvas (which can't
                loop one). Under the drag overlay so its handles stay clickable. */}
            <SlideGifOverlay images={draftImages} style={{ top: 2, left: 2, width: stageW, height: stageH }} />
            {/* Drag-to-place works at BOTH scopes now — the overlay writes through
                patchLogo, so dragging at slide scope pins that slide's placement
                and dragging at deck scope moves the deck's mark, with no second
                copy of the gesture code. */}
            {tab === 'brand' && !effLogo.hidden && (effLogo.logoImage || effLogo.logoText) && (
              <LogoDragOverlay
                spec={effLogo}
                fontStack={draftTheme.fontStack}
                patch={patchLogo}
                logo={draftLogo}
              />
            )}
            {/* Place images right on the preview whenever the Content tab is open
                and there are any — drag to move, corner to resize, × to remove.
                The stage itself stays CLEAN (no hint painted over the slide); the
                add affordance lives in the toolbar beneath. */}
            {imageEditing && draftImages.length > 0 && (
              <SlideImageOverlay
                images={draftImages}
                selectedId={selectedImageId}
                onSelect={setSelectedImageId}
                onChange={setImages}
                onRemove={removeImage}
                stageW={stageW}
                stageH={stageH}
              />
            )}
            {/* The 8% frame every layout composes inside, drawn over the preview
                on request. Percentage-based, so it is correct at the compact
                stage AND the expanded one; inert, so it never intercepts a drag. */}
            {showGuides && <SafeMarginGuides />}
          </div>

          {/* ── Image toolbar, DIRECTLY under the preview ──────────────────
              The add affordance sits below the canvas (not over it), with the
              expand toggle as a compact icon button at the end of the row — a
              media toolbar, the conventional home for "act on the thing above". */}
          {imageEditing && (
            <div className="pv-image-tools" style={{ width: stageW }}>
              {draftImages.length < MAX_SLIDE_IMAGES ? (
                <div
                  className={`pv-image-drop ${imageDragOver ? 'over' : ''}`}
                  role="button"
                  tabIndex={0}
                  aria-label="Add an image: drop a file, paste, or click to browse"
                  onClick={() => imageFileRef.current?.click()}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      imageFileRef.current?.click();
                    }
                  }}
                  onDragOver={(e) => {
                    e.preventDefault();
                    setImageDragOver(true);
                  }}
                  onDragLeave={() => setImageDragOver(false)}
                  onDrop={(e) => {
                    e.preventDefault();
                    setImageDragOver(false);
                    addImageFiles(e.dataTransfer.files);
                  }}
                >
                  <input
                    ref={imageFileRef}
                    type="file"
                    accept="image/*"
                    multiple
                    hidden
                    onChange={(e) => {
                      addImageFiles(e.target.files);
                      e.target.value = ''; // allow re-picking the same file
                    }}
                  />
                  <ImageIcon size={16} />
                  <span>
                    Drop, paste, or <b>click</b> to add an image or GIF
                  </span>
                </div>
              ) : (
                <p className="pv-note pv-image-max">Most images reached ({MAX_SLIDE_IMAGES}) — remove one to add another.</p>
              )}
              <button
                type="button"
                className="iconbtn pv-image-expand"
                onClick={() => setPreviewExpanded((v) => !v)}
                aria-pressed={previewExpanded}
                aria-label={previewExpanded ? 'Collapse preview' : 'Expand preview'}
                title={previewExpanded ? 'Shrink the preview' : 'Enlarge the preview to arrange images'}
              >
                {previewExpanded ? <MinimizeIcon size={16} /> : <MaximizeIcon size={16} />}
              </button>
            </div>
          )}

          {/* Thumbnail strip: select an image (arms its on-preview handles) or
              remove it. Horizontal so it hugs the preview without growing tall. */}
          {imageEditing && draftImages.length > 0 && (
            <div className="pv-image-strip" style={{ width: stageW }}>
              {draftImages.map((im, i) => (
                <div key={im.id} className={`pv-image-chip ${im.id === selectedImageId ? 'sel' : ''}`}>
                  <button
                    type="button"
                    className="pv-image-chip-pick"
                    aria-label={`Select image ${i + 1}`}
                    aria-pressed={im.id === selectedImageId}
                    onClick={() => setSelectedImageId(im.id)}
                  >
                    <img src={im.src} alt="" />
                    {/* Honest per-image status: "▶ N" once the frame decoder
                        finds N animation frames, else "still" (one frame — a
                        plain photo, or a web/Google-Images thumbnail that only
                        animates on hover, never as a file). A "still" image can't
                        move in the preview or the export — there's nothing to
                        play. Add the actual .gif file to get "▶ N". */}
                    {(() => {
                      const d = draftSlideImages.get(im.id);
                      const label = !d ? '…' : d.animated ? `▶ ${d.frames.length}` : 'still';
                      const title = !d
                        ? 'Reading image…'
                        : d.animated
                          ? `Animated GIF — ${d.frames.length} frames`
                          : 'Single frame — this image is static and will not animate. Web/Google-Images thumbnails are stills; add the actual .gif file instead.';
                      return (
                        <span className={`pv-image-badge ${d?.animated ? 'anim' : ''}`} title={title}>
                          {label}
                        </span>
                      );
                    })()}
                  </button>
                  <button
                    type="button"
                    className="pv-image-chip-del"
                    aria-label={`Remove image ${i + 1}`}
                    title="Remove image"
                    onClick={() => removeImage(im.id)}
                  >
                    <CloseIcon size={11} />
                  </button>
                </div>
              ))}
            </div>
          )}
          {imageEditing && draftImages.length > 0 && (
            <p className="pv-note pv-image-caption" style={{ width: stageW }}>
              Drag on the preview to move · drag a corner to resize. A <b>▶ N</b> badge means an animated GIF;{' '}
              <b>still</b> means a single frame (web thumbnails are stills — add the actual .gif file to animate).
            </p>
          )}

          {scope === 'slide' && slidePinned && (
            <button
              className="btn ghost pv-reset pv-follow-deck"
              onClick={() => setDraftOverrides({})}
              title="Clear this slide's pins so it follows the deck theme again"
            >
              <ResetIcon size={14} /> Follow deck again
            </button>
          )}
        </div>

        {/* Shared Tabs, not a hand-rolled strip: this one had the same gaps the
            others did — every tab its own stop, no arrow keys, aria-controls
            pointing nowhere. One implementation means fixing that once. */}
        <Tabs
          scrollable
          className="pg-tabs pv-modal-tabs"
          itemClassName="pg-tab"
          idPrefix="pv-design"
          label="Design section"
          options={TABS
            // Content (the slide's words) and Audio (its narration) are properties
            // of THIS slide, not the deck — so they only make sense, and only
            // appear, at slide scope. At deck scope the menu is the deck-wide set:
            // Style, Layout, Colours, Motion, Media.
            .filter((t) => scope === 'slide' || (t.id !== 'content' && t.id !== 'audio'))
            // Audio also needs the parent to supply the narration panel.
            .filter((t) => t.id !== 'audio' || !!narrationPanel)
            .map((t) => ({
              id: t.id,
              label: (
                <>
                  {t.icon} {t.label}
                </>
              ),
            }))}
          value={tab}
          onChange={setTab}
        />

        <div className="pv-modal-body">
          {/* ── Content: the on-screen text ─────────────────────────────────
              Editable right beside the design so the words change while you watch
              them re-render in the live preview. This is DISPLAY text; the SPOKEN
              narration is a separate script (re-voiced via TTS), reached through
              the bridge below. Deck/slide scope doesn't apply — text is the
              slide's own, always. */}
          {tab === 'content' && (
            <>
              <p className="pv-note">The words on the slide — the preview updates as you type.</p>
              <label className="pv-field wide">
                <span>Title</span>
                <input
                  className="pv-input"
                  type="text"
                  value={draftContent.title}
                  onChange={(e) => setDraftContent((c) => ({ ...c, title: e.target.value }))}
                />
              </label>
              <label className="pv-field wide">
                <span>Headline</span>
                <AutoTextarea
                  value={draftContent.headline}
                  onChange={(e) => setDraftContent((c) => ({ ...c, headline: e.target.value }))}
                />
                <span className="pv-hint">
                  Bold, with the accent rule under it. Write as much as the point needs — the slide reflows around it.
                </span>
              </label>
              {/* THE THIRD TIER. Two fields could not express three levels, so the
                  deck used to render the SAME headline as a bold underlined
                  statement on one layout and a small grey line on another — the
                  treatment belonged to the layout instead of to the writing. Now
                  each tier has one fixed look on all fourteen, and this is the
                  quiet one. Optional: an empty subhead simply closes the header up. */}
              <label className="pv-field wide">
                <span>Subhead</span>
                <AutoTextarea
                  value={draftContent.subhead ?? ''}
                  onChange={(e) => setDraftContent((c) => ({ ...c, subhead: e.target.value }))}
                />
                <span className="pv-hint">
                  The quiet third line — smaller and muted. Leave it empty if the headline says it all.
                </span>
              </label>
              <div className="pv-field wide">
                <span>Bullets</span>
                {draftContent.bullets.map((b, i) => (
                  <div className="pv-bullet-row" key={i}>
                    <input
                      className="pv-input"
                      type="text"
                      value={b}
                      onChange={(e) =>
                        setDraftContent((c) => ({
                          ...c,
                          bullets: c.bullets.map((x, k) => (k === i ? e.target.value : x)),
                        }))
                      }
                    />
                    <button
                      className="iconbtn"
                      title="Remove bullet"
                      aria-label="Remove bullet"
                      onClick={() => setDraftContent((c) => ({ ...c, bullets: c.bullets.filter((_, k) => k !== i) }))}
                    >
                      <CloseIcon size={14} />
                    </button>
                  </div>
                ))}
                {draftContent.bullets.length < MAX_BULLETS && (
                  <button
                    className="btn ghost pv-reset"
                    onClick={() => setDraftContent((c) => ({ ...c, bullets: [...c.bullets, 'New point'] }))}
                  >
                    <PlusIcon size={14} /> Add bullet
                  </button>
                )}
              </div>

              {/* Icons, one slot per place the slide draws one. Right below the
                  bullets because each row labels a bullet — and picking one
                  updates the preview above on the next frame, which is the whole
                  reason this is a picker and not a keyword box. */}
              <SlideIconFields
                iconKeywords={draftContent.iconKeywords}
                bullets={draftContent.bullets}
                suggestFrom={`${draftContent.title} ${draftContent.headline} ${draftContent.subhead ?? ''}`}
                onChange={(iconKeywords, learned) => {
                  setDraftContent((c) => ({ ...c, iconKeywords }));
                  // Straight to the parent, NOT held until Apply: the preview in
                  // this modal draws from the parent's rasterised icon map, so
                  // the artwork has to be there before the next frame.
                  if (learned) onLearnIcon?.(learned.name, learned.svg);
                }}
              />

              {/* THE DESIGN CHECK, beside the words it is about.
                  The layout half of the ruleset is derived and cannot be broken
                  from here; what CAN be broken is the writing — a title too long
                  to hold in two lines, a point that is really a paragraph — and
                  the only useful moment to say so is while it is being typed. It
                  reads the DRAFT, so the verdict follows the caret. */}
              <div className="pv-narration-bridge">
                <DesignCheckPanel
                  slide={draftContent}
                  slideIndex={slide.index}
                  guides={showGuides}
                  onGuidesChange={setShowGuides}
                  onApplyFix={(patch) => setDraftContent((c) => ({ ...c, ...patch }))}
                />
              </div>

              {/* Images are added + arranged in the toolbar directly under the
                  preview (see .pv-image-tools) — kept there so the drop target
                  sits right beneath where the image lands, not buried in this
                  form beneath the text fields. */}

              {/* Split into more slides from the raw source — highlight spans,
                  generate a child slide per highlight. The audio is untouched;
                  children subdivide this slide's window (see core/slideSplit). */}
              {onSplit && slide.sourceText?.trim() && (
                <div className="pv-narration-bridge">
                  <h4 className="pv-group-title">Split into more slides</h4>
                  <RawTextSplitter sourceText={slide.sourceText} onSplit={onSplit} />
                </div>
              )}

              {/* Bridge to the SPOKEN script. On-screen text and narration are
                  different strings, so editing text here never silently changes
                  the voice; re-voicing (TTS) + deck realign live under Audio (in
                  this same editor), or the studio's Narration tab as a fallback. */}
              {(narrationPanel || onEditNarration) && (
                <div className="pv-narration-bridge">
                  <p className="pv-note">
                    Changing what's <strong>spoken</strong> — and re-voicing it — happens under <strong>Audio</strong>. It
                    re-synthesises this slide and realigns the whole deck.
                  </p>
                  <button className="btn ghost" onClick={() => (narrationPanel ? setTab('audio') : onEditNarration?.())}>
                    <VolumeIcon size={14} /> Edit narration &amp; voice
                  </button>
                </div>
              )}
            </>
          )}

          {/* ── Audio: the spoken narration (TTS) ───────────────────────────
              The narration editor lives right here, so ONE editor covers content,
              audio and design. It is the parent's NarrationEditor node — editing
              the script and Apply re-voices this slide (TTS) and realigns the
              whole deck. Rendered only when the parent supplies the panel. */}
          {tab === 'audio' && narrationPanel && <div className="pv-modal-audio">{narrationPanel}</div>}

          {/* ── Visual style ──────────────────────────────────────────────────
              The art direction: texture, shape language, type and grain. Every
              card is a REAL render of this slide in that style — the whole point
              of having one renderer is that a thumbnail can't lie about the
              export. Deck-scoped only: a style is a property of the deck, and a
              single slide in a different art direction reads as a mistake rather
              than as emphasis (that is what per-slide colour overrides are for). */}
          {tab === 'style' && (
            <>
              {scope === 'slide' ? (
                <p className="pv-note">
                  Visual style is deck-wide — switch to <strong>Whole deck</strong> to change it.
                </p>
              ) : (
                <>
                  <p className="pv-note">Sets the texture, shapes and type for every slide.</p>
                  <StylePicker
                    theme={draftTheme}
                    onChange={setDraftTheme}
                    slide={previewSlide}
                    icons={icons}
                    iconVectors={iconVectors}
                    logo={draftLogo}
                    autoPick={autoPicked}
                    onChooseCustom={() => setTab('colors')}
                    onChooseAuto={() =>
                      // Adopt the picked style's LOOK but remember it was auto, so
                      // a rebuild re-picks rather than freezing today's choice.
                      setDraftTheme((t) => ({ ...applyVisualStyle(t, autoPicked), styleId: AUTO_STYLE_ID }))
                    }
                  />
                  {draftTheme.styleId === AUTO_STYLE_ID && (
                    <p className="pv-note">
                      Auto picked <strong>{autoPicked.name}</strong> for this document. Rebuilding the same text picks
                      the same style; different text may pick another.
                    </p>
                  )}
                </>
              )}
            </>
          )}

          {/* ── Templates ─────────────────────────────────────────────────── */}
          {tab === 'templates' && (
            <>
              <p className="pv-note">Each swatch renders this slide's real content in that template.</p>
              <div className="pv-thumb-grid">
                {scope === 'deck' && (
                  <SlideThumb
                    slide={previewSlide}
                    theme={previewWith({ layoutMode: 'auto' })}
                    icons={icons}
                    iconVectors={iconVectors}
                    logo={draftLogo}
                    width={132}
                    label="Auto · per section"
                    selected={draftTheme.layoutMode === 'auto'}
                    onClick={() => setLayout('auto')}
                    title="Keep the layout chosen for each section individually"
                  />
                )}
                {scope === 'slide' && (
                  <SlideThumb
                    slide={{ ...previewSlide, overrides: { ...draftOverrides, layout: undefined } }}
                    theme={draftTheme}
                    icons={icons}
                    iconVectors={iconVectors}
                    logo={draftLogo}
                    width={132}
                    label="Follow deck"
                    selected={draftOverrides.layout === undefined}
                    onClick={() => setLayout('auto')}
                  />
                )}
                {SLIDE_LAYOUTS.map((layout) => (
                  <SlideThumb
                    key={layout}
                    slide={{ ...previewSlide, overrides: { ...draftOverrides, layout } }}
                    theme={draftTheme}
                    icons={icons}
                    iconVectors={iconVectors}
                    logo={draftLogo}
                    width={132}
                    label={LAYOUT_LABELS[layout]}
                    selected={resolved.layout === layout && (scope === 'deck' ? draftTheme.layoutMode === layout : draftOverrides.layout === layout)}
                    onClick={() => setLayout(layout)}
                  />
                ))}
                {/* ── Custom ──────────────────────────────────────────────────
                    A fifteenth card, at the END of the templates rather than in a
                    tab of its own: the decision it belongs to is "which
                    arrangement", and putting it anywhere else would hide it from
                    the moment the user is actually making that choice. Selecting
                    it opens the builder below, seeded from whatever arrangement
                    the slide is showing now — so Custom starts as a copy of
                    something that already works, never as a blank slide. */}
                <SlideThumb
                  slide={{ ...previewSlide, overrides: { ...draftOverrides, layout: CUSTOM_LAYOUT, customLayout: effectiveCustom } }}
                  theme={draftTheme}
                  icons={icons}
                  iconVectors={iconVectors}
                  logo={draftLogo}
                  width={132}
                  label="Custom…"
                  selected={isCustom}
                  onClick={() => setCustomLayout(effectiveCustom)}
                  title="Build an arrangement from the parts of the templates"
                />
              </div>
              {isCustom && (
                <LayoutBuilder
                  spec={effectiveCustom}
                  onChange={setCustomLayout}
                  slide={previewSlide}
                  theme={draftTheme}
                  icons={icons}
                  logo={draftLogo}
                  scope={scope}
                  following={scope === 'slide' && draftOverrides.customLayout === undefined}
                  onFollowDeck={
                    scope === 'slide' ? () => setDraftOverrides((o) => ({ ...o, customLayout: undefined })) : undefined
                  }
                />
              )}
            </>
          )}

          {/* ── Colours ───────────────────────────────────────────────────── */}
          {tab === 'colors' && (
            <>
              {scope === 'deck' && (
                <>
                  <h4 className="pv-group-title">Themes</h4>
                  <div className="pv-thumb-grid">
                    {THEME_PRESETS.map((p) => (
                      <SlideThumb
                        key={p.id}
                        slide={previewSlide}
                        theme={applyPreset(draftTheme, p.id)}
                        icons={icons}
                    iconVectors={iconVectors}
                        logo={draftLogo}
                        width={132}
                        label={p.name}
                        selected={draftTheme.presetId === p.id}
                        onClick={() => setDraftTheme((t) => applyPreset(t, p.id))}
                      />
                    ))}
                  </div>
                </>
              )}

              <h4 className="pv-group-title">{scope === 'deck' ? 'Fine tune' : 'This slide'}</h4>
              <div className="pv-row">
                <label className="pv-field">
                  <span>Background</span>
                  <input
                    type="color"
                    value={scope === 'deck' ? draftTheme.background : (draftOverrides.background ?? draftTheme.background)}
                    onChange={(e) => setColor('background', e.target.value)}
                  />
                </label>
                <label className="pv-field">
                  <span>Accent</span>
                  <input
                    type="color"
                    value={scope === 'deck' ? draftTheme.accent : (draftOverrides.accent ?? draftTheme.accent)}
                    onChange={(e) => setColor('accent', e.target.value)}
                  />
                </label>
                <label className="pv-field">
                  <span>Text</span>
                  <input
                    type="color"
                    value={scope === 'deck' ? draftTheme.foreground : (draftOverrides.foreground ?? draftTheme.foreground)}
                    onChange={(e) => setColor('foreground', e.target.value)}
                  />
                </label>
              </div>

              {/* ── Extra accents ─────────────────────────────────────────────
                  Optional 2nd/3rd accents that BLEND INTO THE COLOUR WASH (the
                  Effect below) — they don't recolour any one element, they add
                  colours to the background gradient. HOW MANY the palette has is
                  a deck decision (add/remove lives here at deck scope, in order);
                  a slide can only RECOLOUR the accents the deck defined, matching
                  how the primary colours already behave. */}
              <h4 className="pv-group-title" style={{ marginTop: 8 }}>
                Wash accents
                <span className="pv-note-inline"> — extra colours blended into the Effect below</span>
              </h4>
              {scope === 'deck' ? (
                <>
                  <div className="pv-row">
                    {draftTheme.accent2 !== undefined && (
                      <div className="pv-field pv-field-removable">
                        <span>Accent 2</span>
                        <div className="pv-swatch-wrap">
                          <input
                            type="color"
                            value={draftTheme.accent2}
                            onChange={(e) => setColor('accent2', e.target.value)}
                          />
                          <button
                            type="button"
                            className="pv-swatch-remove"
                            title="Remove accent 2"
                            aria-label="Remove accent 2"
                            onClick={() => setDeckExtra(2, undefined)}
                          >
                            <CloseIcon size={11} />
                          </button>
                        </div>
                      </div>
                    )}
                    {draftTheme.accent2 !== undefined && draftTheme.accent3 !== undefined && (
                      <div className="pv-field pv-field-removable">
                        <span>Accent 3</span>
                        <div className="pv-swatch-wrap">
                          <input
                            type="color"
                            value={draftTheme.accent3}
                            onChange={(e) => setColor('accent3', e.target.value)}
                          />
                          <button
                            type="button"
                            className="pv-swatch-remove"
                            title="Remove accent 3"
                            aria-label="Remove accent 3"
                            onClick={() => setDeckExtra(3, undefined)}
                          >
                            <CloseIcon size={11} />
                          </button>
                        </div>
                      </div>
                    )}
                    {/* Add in order — no Accent 3 without Accent 2. Seed each new
                        one from the colour before it so it starts visible, then
                        the user nudges it. Hidden once the palette is full. */}
                    {draftTheme.accent2 === undefined ? (
                      <button type="button" className="pv-swatch-add" onClick={() => setDeckExtra(2, draftTheme.accent)}>
                        <PlusIcon size={14} />
                        <span>Add accent</span>
                      </button>
                    ) : draftTheme.accent3 === undefined ? (
                      <button
                        type="button"
                        className="pv-swatch-add"
                        onClick={() => setDeckExtra(3, draftTheme.accent2!)}
                      >
                        <PlusIcon size={14} />
                        <span>Add accent</span>
                      </button>
                    ) : null}
                  </div>
                  {draftTheme.accent2 === undefined && (
                    <p className="pv-note">Add a colour to blend a two- or three-tone gradient into the wash.</p>
                  )}
                </>
              ) : draftTheme.accent2 !== undefined ? (
                <>
                  <div className="pv-row">
                    <label className="pv-field">
                      <span>Accent 2</span>
                      <input
                        type="color"
                        value={draftOverrides.accent2 ?? draftTheme.accent2}
                        onChange={(e) => setColor('accent2', e.target.value)}
                      />
                    </label>
                    {draftTheme.accent3 !== undefined && (
                      <label className="pv-field">
                        <span>Accent 3</span>
                        <input
                          type="color"
                          value={draftOverrides.accent3 ?? draftTheme.accent3}
                          onChange={(e) => setColor('accent3', e.target.value)}
                        />
                      </label>
                    )}
                  </div>
                  <p className="pv-note">
                    Recolour this slide's wash accents. Add or remove accents for the whole deck under{' '}
                    <strong>Whole deck</strong>.
                  </p>
                </>
              ) : (
                <p className="pv-note">
                  No extra wash accents yet — add them for the whole deck under <strong>Whole deck</strong>.
                </p>
              )}

              {scope === 'slide' && slideColourPinned && (
                <button className="btn ghost pv-reset" onClick={clearSlideColours}>
                  Use deck colours
                </button>
              )}

              {/* Font is typography — a deck-wide decision, not a per-slide one. */}
              {scope === 'deck' && (
                <label className="pv-field wide">
                  <span>Font</span>
                  <select
                    className="model-select"
                    value={draftTheme.fontStack}
                    onChange={(e) => setDraftTheme((t) => ({ ...t, fontStack: e.target.value }))}
                  >
                    {FONT_CHOICES.map((f) => (
                      <option key={f.id} value={f.stack}>
                        {f.name}
                      </option>
                    ))}
                  </select>
                </label>
              )}

              {/* ── Colour effect ─────────────────────────────────────────────
                  A directional accent gradient over the backdrop, some animated.
                  Available per-slide too now: pin a wash on one slide for emphasis,
                  or set it on the deck and let slides follow. In slide scope
                  "Follow deck" clears the pin. */}
              <h4 className="pv-group-title" style={{ marginTop: 8 }}>
                Effect
                <span className="pv-note-inline"> — direction &amp; motion of the colour wash</span>
              </h4>
              <div className="pv-chip-grid">
                {scope === 'slide' && (
                  <button
                    type="button"
                    className={`pv-optchip ${draftOverrides.colorEffectId === undefined ? 'selected' : ''}`}
                    onClick={() => setEffect(undefined)}
                  >
                    Follow deck
                  </button>
                )}
                {COLOR_EFFECTS.map((fx) => (
                  <button
                    key={fx.id}
                    type="button"
                    className={`pv-optchip ${effEffect === fx.id ? 'selected' : ''}`}
                    title={fx.animate ? `${fx.name} · animated` : fx.name}
                    onClick={() => setEffect(fx.id)}
                  >
                    {fx.name}
                    {fx.animate && (
                      <span className="pv-fx-motion" aria-label="animated">
                        <MotionIcon size={11} />
                      </span>
                    )}
                  </button>
                ))}
              </div>
            </>
          )}

          {/* ── Motion ────────────────────────────────────────────────────── */}
          {/* ── Type: the locked scale, and the control over it ───────────────
              WHY THIS TAB EXISTS. Every layout used to declare its own title size
              (34, 36, 38, 40, 46, 50, 54, 58), so a title changed size whenever the
              slide's arrangement changed and a deck had no scale for the eye to
              learn. There is now ONE scale for all fourteen — and because it is one
              scale, it is finally something a user can be given a dial for. The
              dials cannot break it: the global size moves all four tiers together,
              and each per-tier trim is clamped against the tier above it, so no
              setting can make a bullet larger than its title. */}
          {tab === 'type' && (
            <>
              <p className="pv-note">
                One type scale for every layout, so switching a slide's arrangement rearranges it without re-typesetting
                it. {scope === 'slide' ? 'Changing anything here pins this slide.' : 'Applies to the whole deck.'}
              </p>

              <h4 className="pv-group-title">Overall size</h4>
              <div className="pv-optgrid">
                {scope === 'slide' && (
                  <button
                    className={`pv-optchip ${draftOverrides.typeSizing === undefined ? 'selected' : ''}`}
                    onClick={() => setDraftOverrides((o) => ({ ...o, typeSizing: undefined }))}
                  >
                    Follow deck
                  </button>
                )}
                {SIZE_PRESETS.map((preset) => (
                  <button
                    key={preset.id}
                    className={`pv-optchip ${clampSizing(effSizing.scale) === preset.scale ? 'selected' : ''}`}
                    onClick={() => setSizing({ scale: preset.scale })}
                    title={`${Math.round(preset.scale * 100)}% of the locked scale`}
                  >
                    {preset.label}
                  </button>
                ))}
              </div>
              <p className="pv-note">
                Moves all four tiers together, so the hierarchy is preserved by construction. Bigger type means less
                room — dense slides shrink their points to fit rather than dropping any.
              </p>

              {/* Per-tier trim. One row per tier, each showing the size the canvas
                  will actually use — read through the same tierScale() the renderer
                  calls, so the number here cannot drift from the pixels there. */}
              <h4 className="pv-group-title">Fine-tune each tier</h4>
              {(['title', 'headline', 'subhead', 'body'] as Tier[]).map((tier) => (
                <label className="pv-field wide" key={tier}>
                  <span>
                    {TIER_LABEL[tier]} · {effTiers[tier].px}px
                    {clampSizing(effSizing[tier]) !== 1 && ` · ${Math.round(clampSizing(effSizing[tier]) * 100)}%`}
                    {/* THE CLAMP, SAID OUT LOUD. A tier pushed past the one above it stops
                        changing — correct (a bullet may never outgrow its subhead) and
                        indistinguishable from a broken slider, because the only thing that
                        moves it then is the OTHER tier's dial. "Why is the bullet points
                        increasing in size when I slide their size down" is what that looks
                        like from the outside. The hierarchy stays; the panel now admits
                        which control is actually in charge. */}
                    {effTiers[tier].clampedBy && (
                      <em className="pv-held"> · held at the {TIER_LABEL[effTiers[tier].clampedBy!].toLowerCase()}</em>
                    )}
                  </span>
                  <input
                    type="range"
                    aria-label={`${TIER_LABEL[tier]} size`}
                    min={SIZING_MIN}
                    max={SIZING_MAX}
                    step={SIZING_STEP}
                    value={clampSizing(effSizing[tier])}
                    onChange={(e) => setSizing({ [tier]: Number(e.target.value) })}
                  />
                </label>
              ))}
              <p className="pv-note">
                Each tier is held below the one above it, so the sizes can be tuned freely without the hierarchy ever
                inverting — a tier that has hit that ceiling says so, and moves again once you raise the one above it.
                Bullets shrink further on their own when a slide carries a lot of them.
              </p>

              {/* TEXT ALIGNMENT, per tier. Alignment used to belong to the layout —
                  one value for the whole header, applied to all three tiers together.
                  That is the right DEFAULT and was the wrong ceiling: a centred title
                  over a left-aligned headline is a standard editorial composition and
                  there was no way to ask for it. "Follow layout" is the absence of a
                  setting, which is why an untouched deck renders exactly as before. */}
              <h4 className="pv-group-title">Text alignment</h4>
              {(['title', 'headline', 'subhead', 'body'] as const).map((tier) => (
                <div className="pv-field wide" key={`align-${tier}`}>
                  <span>{TIER_LABEL[tier]}</span>
                  <div className="pv-optgrid">
                    <button
                      className={`pv-optchip ${effAlign[tier] === undefined ? 'selected' : ''}`}
                      onClick={() => setTierAlign(tier, undefined)}
                      title="Let the layout decide, as it always has"
                    >
                      Follow layout
                    </button>
                    {TIER_ALIGNS.map((option) => (
                      <button
                        key={option}
                        className={`pv-optchip ${effAlign[tier] === option ? 'selected' : ''}`}
                        onClick={() => setTierAlign(tier, option)}
                        aria-label={`${TIER_LABEL[tier]} aligned ${TIER_ALIGN_LABEL[option]}`}
                      >
                        {TIER_ALIGN_LABEL[option]}
                      </button>
                    ))}
                  </div>
                </div>
              ))}
              <p className="pv-note">
                Each tier keeps its own axis, and the accent rule follows the headline it underlines. Left unset, a tier
                aligns the way its layout composes — centred on a hero or a quote, left on a list. Centring the bullets
                drops their markers: a dot is a hanging indent, and centred text gives it nothing to hang from.
              </p>

              {/* AIR BETWEEN POINTS. A spacing dial rather than a size one, and it
                  earns a control because the right amount is a judgement about the
                  writing: three long points want the air, twelve short ones want the
                  density. Safe to expose freely — unlike a font size it cannot invert
                  the hierarchy, and the fit still shrinks the type before it drops a
                  point, so a generous setting costs size and never content. */}
              <h4 className="pv-group-title">Space between points</h4>
              <label className="pv-field wide">
                <span>
                  Gap · {Math.round(clampPointGap(effSizing.pointGap) * 100)}%
                  {clampPointGap(effSizing.pointGap) === 1 && ' · default'}
                </span>
                <input
                  type="range"
                  aria-label="Space between points"
                  min={POINT_GAP_MULT_MIN}
                  max={POINT_GAP_MULT_MAX}
                  step={POINT_GAP_MULT_STEP}
                  value={clampPointGap(effSizing.pointGap)}
                  onChange={(e) => setSizing({ pointGap: Number(e.target.value) })}
                />
              </label>
              <p className="pv-note">
                The gap between one point and the next, as a share of the line height — so it stays in proportion when a
                dense slide shrinks its type. Points used to sit barely further apart than their own wrapped lines, which
                read as one paragraph broken in odd places.
              </p>

              <h4 className="pv-group-title">Title colour</h4>
              <div className="pv-optgrid">
                {scope === 'slide' && (
                  <button
                    className={`pv-optchip ${draftOverrides.titleInk === undefined ? 'selected' : ''}`}
                    onClick={() => setTitleInk(undefined)}
                  >
                    Follow deck
                  </button>
                )}
                <button
                  className={`pv-optchip ${effTitleInk === 'foreground' ? 'selected' : ''}`}
                  onClick={() => setTitleInk('foreground')}
                >
                  Text colour
                </button>
                <button
                  className={`pv-optchip ${effTitleInk === 'accent' ? 'selected' : ''}`}
                  onClick={() => setTitleInk('accent')}
                >
                  Accent
                </button>
              </div>
              <p className="pv-note">
                Thirteen layouts set the title in the text colour and one set it in the accent — which nobody chose. Now
                it is one decision that holds across all of them.
              </p>

              {(scope === 'deck'
                ? !isLockedSizing(draftTheme.typeSizing) ||
                  draftTheme.titleInk !== 'foreground' ||
                  draftTheme.tierAlign !== undefined
                : slideTypePinned) && (
                <button className="btn ghost pv-reset" onClick={resetSizing}>
                  <ResetIcon size={14} /> {scope === 'deck' ? 'Back to the locked scale' : 'Follow the deck'}
                </button>
              )}
            </>
          )}

          {tab === 'motion' && (
            <>
              <h4 className="pv-group-title">Transition</h4>
              <div className="pv-chip-grid">
                {scope === 'slide' && (
                  <button
                    className={`pv-optchip ${draftOverrides.transition === undefined ? 'selected' : ''}`}
                    onClick={() => setTransition(undefined)}
                  >
                    Follow deck
                  </button>
                )}
                {scope === 'deck' && (
                  <button
                    className={`pv-optchip ${draftTheme.transition === AUTO_TRANSITION ? 'selected' : ''}`}
                    onClick={() => setTransition(AUTO_TRANSITION)}
                  >
                    Auto · fits each slide
                  </button>
                )}
                {TRANSITIONS.map((t) => (
                  <button
                    key={t}
                    // Deck scope compares against the STORED setting, not the
                    // resolved one: under 'auto' the resolved value is whatever
                    // this particular slide got, and highlighting that chip would
                    // claim the whole deck was pinned to it.
                    className={`pv-optchip ${(scope === 'deck' ? draftTheme.transition === t : draftOverrides.transition === t) ? 'selected' : ''}`}
                    onClick={() => setTransition(t)}
                  >
                    {TRANSITION_LABELS[t]}
                  </button>
                ))}
              </div>
              <p className="pv-note">
                {draftTheme.transition === AUTO_TRANSITION && scope === 'deck'
                  ? `Each slide gets the richest entrance its length can carry — this one is “${TRANSITION_LABELS[resolved.transition]}”. Short heading cards stay subtle so the motion never outlives the slide.`
                  : 'Play the deck to see transitions in motion — thumbnails show the settled frame.'}
              </p>

              {/* Feel — now available per-slide too. Each control writes at the
                  active scope; in slide scope moving anything pins it and
                  "Follow deck" clears it back. The sliders show the EFFECTIVE
                  value (override, else deck) so a following slide still reads. */}
              <h4 className="pv-group-title">Feel</h4>
              <div className="pv-field wide">
                <span>Reveal</span>
                <div className="pv-optgrid">
                  {scope === 'slide' && (
                    <button
                      className={`pv-optchip ${draftOverrides.revealMode === undefined ? 'selected' : ''}`}
                      onClick={() => setReveal(undefined)}
                    >
                      Follow deck
                    </button>
                  )}
                  {REVEAL_MODES.map((m) => (
                    <button
                      key={m}
                      className={`pv-optchip ${(scope === 'deck' ? draftTheme.revealMode === m : draftOverrides.revealMode === m) ? 'selected' : ''}`}
                      onClick={() => setReveal(m)}
                    >
                      {REVEAL_LABELS[m]}
                    </button>
                  ))}
                </div>
              </div>
              <p className="pv-note">
                On cue: each bullet, icon and arrow appears as the narrator reaches it. Slides with no narration fall
                back to the stagger below.
              </p>
              <label className="pv-field wide">
                <span>Element stagger · {effStagger} frames</span>
                <input
                  type="range"
                  min={0}
                  max={20}
                  step={1}
                  value={effStagger}
                  onChange={(e) => setStagger(Number(e.target.value))}
                  disabled={effReveal === 'instant'}
                />
              </label>
              <div className="pv-row">
                <label className="pv-field">
                  <span>Bounce</span>
                  <input
                    type="range"
                    min={4}
                    max={30}
                    step={1}
                    value={34 - effSpring.damping}
                    onChange={(e) => setSpring({ damping: 34 - Number(e.target.value) })}
                  />
                </label>
                <label className="pv-field">
                  <span>Speed</span>
                  <input
                    type="range"
                    min={40}
                    max={260}
                    step={5}
                    value={effSpring.stiffness}
                    onChange={(e) => setSpring({ stiffness: Number(e.target.value) })}
                  />
                </label>
                {scope === 'deck' ? (
                  <button
                    className="btn ghost pv-reset"
                    onClick={() =>
                      setDraftTheme((t) => ({ ...t, spring: DEFAULT_SPRING, staggerFrames: 8, revealMode: 'narration' }))
                    }
                  >
                    Reset
                  </button>
                ) : (
                  <button className="btn ghost pv-reset" disabled={!slideMotionPinned} onClick={clearSlideMotion}>
                    Follow deck
                  </button>
                )}
              </div>
              <p className="pv-note">
                {scope === 'slide'
                  ? 'Motion set here applies to this slide only; “Follow deck” returns it to the deck’s feel.'
                  : 'A longer stagger means more animated frames per slide, which makes video export a little slower.'}
              </p>
            </>
          )}

          {/* ── Branding ──────────────────────────────────────────────────── */}
          {/* THE LOGO IS PER-SLIDE NOW, so these controls are scope-agnostic: they
              read `effLogo` (the slide's pin, else the deck's) and write through
              `patchLogo`, exactly like Colours and Motion. This panel used to say
              "Logo & background are deck-wide — switch to Whole deck", which was a
              real limitation, not a UI choice: a title slide wants the lockup big
              and centred, a partner slide wants the partner's mark, and a
              full-bleed photo slide wants none. The BACKGROUND image and the
              timecode ribbon genuinely are deck-wide and stay gated below. */}
          {tab === 'brand' && (
            <>
                  {scope === 'slide' && (
                    <div className="pv-row" style={{ justifyContent: 'space-between', alignItems: 'center' }}>
                      <p className="pv-note" style={{ margin: 0 }}>
                        {slideLogoPinned
                          ? 'This slide has its own logo.'
                          : 'This slide follows the deck’s logo — change anything here to pin it.'}
                      </p>
                      {/* Labelled, unlike the other tabs' identical button: this
                          panel also holds the deck-wide background, and the modal
                          header carries its own "Follow deck again", so a bare
                          "Follow deck" here is ambiguous by ear. */}
                      <button
                        className="btn ghost pv-reset"
                        aria-label="Follow the deck’s logo"
                        disabled={!slideLogoPinned}
                        onClick={clearSlideLogo}
                      >
                        Follow deck
                      </button>
                    </div>
                  )}

                  {scope === 'slide' && (
                    <label className="pv-check">
                      <input
                        type="checkbox"
                        checked={effLogo.hidden}
                        onChange={(e) => patchLogo({ hidden: e.target.checked })}
                      />
                      <span>No logo on this slide</span>
                    </label>
                  )}

                  <label className="pv-field wide">
                    <span>Text logo</span>
                    <input
                      className="pv-input"
                      type="text"
                      placeholder="ACME INC"
                      value={effLogo.logoText}
                      disabled={!!effLogo.logoImage || effLogo.hidden}
                      onChange={(e) => patchLogo({ logoText: e.target.value })}
                    />
                  </label>

                  {/* Three ways in, because a drop target that ONLY accepts a
                      drop is a dead end for anyone driving from the keyboard —
                      or on a laptop where the file is already in a Finder
                      window behind the browser. Click opens the picker, Enter
                      and Space do the same from the keyboard. */}
                  <div
                    className="pv-logo-drop"
                    role="button"
                    tabIndex={0}
                    aria-label="Add an image logo — drop, paste, or click to browse"
                    onClick={() => logoFileRef.current?.click()}
                    onKeyDown={(e) => {
                      if (e.key !== 'Enter' && e.key !== ' ') return;
                      e.preventDefault();
                      logoFileRef.current?.click();
                    }}
                    onPaste={(e) => {
                      const item = [...(e.clipboardData?.items ?? [])].find((it) => it.type.startsWith('image/'));
                      const file = item?.getAsFile();
                      if (!file) return;
                      e.preventDefault();
                      readLogo(file);
                    }}
                    onDragOver={(e) => e.preventDefault()}
                    onDrop={(e) => {
                      e.preventDefault();
                      const file = e.dataTransfer.files?.[0];
                      if (file) readLogo(file);
                    }}
                  >
                    <input
                      ref={logoFileRef}
                      type="file"
                      accept="image/*"
                      hidden
                      onChange={(e) => {
                        const file = e.target.files?.[0];
                        if (file) readLogo(file);
                        e.target.value = ''; // allow re-picking the same file
                      }}
                    />
                    {effLogo.logoImage ? (
                      <img className="pv-logo-preview" src={effLogo.logoImage} alt="Logo preview" />
                    ) : (
                      <span className="pv-logo-hint">Drop, paste, or click to browse</span>
                    )}
                  </div>
                  {effLogo.logoImage && (
                    <button className="btn ghost pv-reset" onClick={() => patchLogo({ logoImage: null })}>
                      Remove image logo
                    </button>
                  )}

                  {/* Position: eight named anchors laid out as they sit on the
                      slide (3×3, the reserved centre cell toggles free placement),
                      plus dragging the box on the preview above — both write the
                      same `logoPosition`/`logoCustom`. */}
                  <div className="pv-field wide">
                    <span>Position</span>
                    <div className="pv-logo-anchors" role="group" aria-label="Logo position">
                      {LOGO_ANCHOR_GRID.map((anchor) =>
                        anchor ? (
                          <button
                            key={anchor}
                            type="button"
                            className={`pv-anchor ${effLogo.logoPosition === anchor ? 'active' : ''}`}
                            title={LOGO_ANCHOR_LABELS[anchor]}
                            aria-label={LOGO_ANCHOR_LABELS[anchor]}
                            aria-pressed={effLogo.logoPosition === anchor}
                            disabled={effLogo.hidden}
                            onClick={() => patchLogo({ logoPosition: anchor })}
                          >
                            <span className="pv-anchor-dot" />
                          </button>
                        ) : (
                          <button
                            key="custom"
                            type="button"
                            className={`pv-anchor pv-anchor-custom ${effLogo.logoPosition === 'custom' ? 'active' : ''}`}
                            title="Custom — drag the logo on the preview"
                            aria-label="Custom placement"
                            aria-pressed={effLogo.logoPosition === 'custom'}
                            disabled={effLogo.hidden}
                            onClick={() =>
                              patchLogo({
                                logoPosition: 'custom',
                                logoCustom: effLogo.logoCustom ?? { x: 0.5, y: 0.5 },
                              })
                            }
                          >
                            <PlusIcon size={12} />
                          </button>
                        ),
                      )}
                    </div>
                    <span className="pv-logo-hint" style={{ marginTop: 4 }}>
                      Or drag the logo on the preview to place it freely.
                    </span>
                  </div>

                  {/* Size: a multiple of the base logo, independent of position.
                      Mirrors the corner resize handle on the preview. */}
                  <label className="pv-field wide">
                    <span>Logo size · {Math.round(effLogo.logoScale * 100)}%</span>
                    <input
                      type="range"
                      min={LOGO_SCALE_MIN}
                      max={LOGO_SCALE_MAX}
                      step={0.05}
                      disabled={effLogo.hidden}
                      value={effLogo.logoScale}
                      onChange={(e) => patchLogo({ logoScale: Number(e.target.value) })}
                    />
                  </label>

                  {/* The readout and the background image are genuinely deck-wide —
                      one is a review aid for the whole timeline, the other is the
                      deck's backdrop — so unlike the logo they stay gated. */}
                  {scope === 'slide' ? (
                    <p className="pv-note">
                      The slide-number readout and the background image are deck-wide — switch to{' '}
                      <strong>Whole deck</strong> to change them.
                    </p>
                  ) : (
                  <label className="pv-check">
                    <input
                      type="checkbox"
                      checked={draftTheme.showTimecode}
                      onChange={(e) => setDraftTheme((t) => ({ ...t, showTimecode: e.target.checked }))}
                    />
                    <span>Show slide number &amp; timecode</span>
                  </label>
                  )}

                  {/* ── Background image ──────────────────────────────────────
                      Deck-wide, drawn behind every slide under a scrim. The drop
                      zone reports the uploaded image's pixel size measured
                      against the 1280×720 stage, so "will it fit?" is answered
                      before Apply rather than discovered in the export.
                      (Per-slide pictures are a different feature — the Content
                      tab's placed images — so this one stays deck-only.) */}
                  {scope === 'deck' && (<>
                  <h4 className="pv-group-title" style={{ marginTop: 8 }}>
                    Background image
                  </h4>
                  <div
                    className="pv-logo-drop pv-bg-drop"
                    role="button"
                    tabIndex={0}
                    aria-label="Add a background image — drop, paste, or click to browse"
                    onClick={() => bgFileRef.current?.click()}
                    onKeyDown={(e) => {
                      if (e.key !== 'Enter' && e.key !== ' ') return;
                      e.preventDefault();
                      bgFileRef.current?.click();
                    }}
                    onPaste={(e) => {
                      const item = [...(e.clipboardData?.items ?? [])].find((it) => it.type.startsWith('image/'));
                      const file = item?.getAsFile();
                      if (!file) return;
                      e.preventDefault();
                      readBackground(file);
                    }}
                    onDragOver={(e) => e.preventDefault()}
                    onDrop={(e) => {
                      e.preventDefault();
                      const file = e.dataTransfer.files?.[0];
                      if (file) readBackground(file);
                    }}
                  >
                    <input
                      ref={bgFileRef}
                      type="file"
                      accept="image/*"
                      hidden
                      onChange={(e) => {
                        const file = e.target.files?.[0];
                        if (file) readBackground(file);
                        e.target.value = '';
                      }}
                    />
                    {draftTheme.backgroundImage ? (
                      <img className="pv-bg-preview" src={draftTheme.backgroundImage} alt="Background preview" />
                    ) : (
                      <span className="pv-logo-hint">Drop, paste, or click — best at 1280×720 or 16:9</span>
                    )}
                  </div>

                  {bgVerdict && (
                    <p className={`pv-bg-verdict lvl-${bgVerdict.level}`} role="status">
                      {bgVerdict.level === 'good' ? (
                        <CheckIcon size={13} />
                      ) : bgVerdict.level === 'warn' ? (
                        <WarningIcon size={13} />
                      ) : (
                        <XCircleIcon size={13} />
                      )}{' '}
                      {bgVerdict.message}
                    </p>
                  )}

                  {draftTheme.backgroundImage && (
                    <>
                      <label className="pv-field wide">
                        <span>Image dimming · {Math.round(draftTheme.backgroundImageScrim * 100)}%</span>
                        <input
                          type="range"
                          min={0}
                          max={0.9}
                          step={0.05}
                          value={draftTheme.backgroundImageScrim}
                          onChange={(e) =>
                            setDraftTheme((t) => ({ ...t, backgroundImageScrim: Number(e.target.value) }))
                          }
                        />
                      </label>
                      <button className="btn ghost pv-reset" onClick={clearBackground}>
                        Remove background image
                      </button>
                    </>
                  )}
                  </>)}
            </>
          )}
        </div>

        {/* The preview above updates live, but nothing reaches the deck until
            Apply — so the footer has to say so, or a live-updating preview reads
            as "already saved" and the user closes and loses the change. */}
        <footer className="pv-modal-foot">
          <span className={`pv-dirty ${dirty ? 'on' : ''}`} aria-live="polite">
            {dirty ? '● Unsaved changes' : 'No changes yet'}
          </span>
          <button className="btn ghost" onClick={onClose}>
            {dirty ? 'Discard' : 'Close'}
          </button>
          <button
            className="btn"
            onClick={() => onApply(draftTheme, draftOverrides, contentDirty ? draftContent : undefined)}
            disabled={!dirty}
          >
            {dirty ? 'Apply changes' : 'Apply'}
          </button>
        </footer>
      </div>
    </div>
  );
}
