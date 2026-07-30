// Convert between the studio's in-memory deck (a `PresentationBuild` + the edited
// `slides`/`theme`/settings) and the flat, serialisable `DeckPayload` the library
// persists — and back. Kept PURE (no chrome, no IndexedDB, no renderer) so the
// round trip is unit-testable and the store stays free of build-shape knowledge.

import type { PresentationBuild } from '../core/buildPresentation';
import type { TimedSlide } from '../core/slideRender';
import type { DeckTheme } from '../core/slideTheme';
import type { AlignmentReport } from '../core/slideTiming';
import type { SectionAudio } from '../core/ttsBatch';
import {
  DECK_PAYLOAD_VERSION,
  type DeckPayload,
  type DeckSettings,
  type DeckSource,
  type DeckSynthParams,
  type OpenedDeck,
} from './presentationStore';

/** A deck restored to everything the studio needs to run: the reconstructed
 *  `build`, the working slides/theme, and the builder inputs. */
export interface HydratedDeck {
  build: PresentationBuild;
  slides: TimedSlide[];
  theme: DeckTheme;
  source: DeckSource;
  settings: DeckSettings;
  synthParams: DeckSynthParams;
}

/** A benign alignment report for decks saved before one existed (or when the
 *  build genuinely had none). `exact: true` means "nothing to warn about". */
function defaultAlignment(): AlignmentReport {
  return { exact: true, driftChars: 0, divergesAt: -1, silentSections: [], issues: [] };
}

/**
 * Flatten a finished build + the current edit state into the persisted record.
 *
 * `builtSlides` keeps the pristine as-built deck (`build.slides`) so a restored
 * deck can still "reset timings" to the original; `slides` is the working copy.
 * The audio Blob and PCM are stored SEPARATELY (their own IndexedDB stores), so
 * they are intentionally absent here.
 */
export function buildToPayload(input: {
  id: string;
  build: PresentationBuild;
  slides: TimedSlide[];
  theme: DeckTheme;
  source: DeckSource;
  settings: DeckSettings;
  synthParams: DeckSynthParams;
}): DeckPayload {
  const { id, build, slides, theme, source, settings, synthParams } = input;
  return {
    id,
    version: DECK_PAYLOAD_VERSION,
    source,
    settings,
    theme,
    slides,
    builtSlides: build.slides,
    durationSeconds: build.durationSeconds,
    audioBytes: build.audioBytes,
    voice: build.voice,
    speechSource: build.speechSource,
    transcript: build.transcript,
    sections: build.sections,
    alignment: build.alignment ?? null,
    // Map → array of pairs; the ResolvedIcon (name + SVG) is stored verbatim so a
    // restore rasterises offline without re-hitting the icon API.
    icons: [...build.icons.entries()],
    synthParams,
  };
}

/**
 * Rebuild the runtime `PresentationBuild` from a payload plus its binary parts.
 * The icons array becomes a Map again; a missing PCM (evicted for an older deck)
 * becomes an empty `perSection`, which the narration editor reads as "re-voice
 * unavailable" — exactly the intended graceful degrade.
 */
export function payloadToBuild(
  payload: DeckPayload,
  audio: Blob,
  pcm: SectionAudio[] | null,
): PresentationBuild {
  return {
    // The studio treats `build.slides` as the as-built baseline; the edited deck
    // rides in the component's own `slides` state (see hydrateDeck).
    slides: payload.builtSlides,
    sections: payload.sections,
    audio,
    audioBytes: payload.audioBytes,
    durationSeconds: payload.durationSeconds,
    transcript: payload.transcript,
    voice: payload.voice,
    icons: new Map(payload.icons),
    speechSource: payload.speechSource,
    alignment: payload.alignment ?? defaultAlignment(),
    perSection: pcm ?? [],
  };
}

/** Full hydration for the studio: the reconstructed build, the working slides
 *  (the edited copy, NOT the as-built one), the theme, and the builder inputs.
 *  Takes only the SAVED parts of an OpenedDeck — applying an unsaved draft on top
 *  is the studio's call, not this decoder's. */
export function hydrateDeck(opened: Pick<OpenedDeck, 'payload' | 'audio' | 'pcm'>): HydratedDeck {
  const { payload, audio, pcm } = opened;
  return {
    build: payloadToBuild(payload, audio, pcm),
    slides: payload.slides,
    theme: payload.theme,
    source: payload.source,
    settings: payload.settings,
    synthParams: payload.synthParams,
  };
}
