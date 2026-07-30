import { describe, it, expect } from 'vitest';
import { coerceSlideContent, mergeSlideContents, refineSlide, type Slide, type SlideContent } from './presentation';
import { toDeckJson, type PresentationBuild } from './buildPresentation';
import { buildDeckManifest } from './export/deckManifest';
import { DEFAULT_THEME } from './slideTheme';
import type { TimedSlide } from './slideRender';

// EVERY HOP A SLIDE'S WORDS TAKE MUST CARRY ALL OF THEM.
//
// The renderer was the easy half of adding a third text tier. The hard half is
// that a slide's words are re-projected, field by field, at half a dozen points
// between the writer and the exported file — and every one of those projections is
// a place a new field is silently dropped:
//
//   generateSlides' chunk fallback   refineSlide's no-op fallback
//   mergeSlideContents               the two refine-apply sites in the studio
//   toDeckJson (the deck's JSON)     buildDeckManifest (the Illustrator export)
//
// All six dropped `subhead` when it was added, and NONE of them failed a test:
// they are `{ title, headline, bullets, iconKeywords, layout }` literals, so an
// omitted optional field is valid TypeScript, renders as "no subhead", and is
// indistinguishable from a slide that never had one. The loss only shows up as
// "I typed a subhead, saved, and it's gone".
//
// So this file walks a slide carrying all three tiers through each hop and asserts
// the tiers come out the other side. It is written to be extended: a fourth tier,
// or any new authored field, adds one line to CONTENT_FIELDS and inherits the
// whole sweep.

/** The authored fields a projection must never quietly drop. */
const CONTENT_FIELDS = ['title', 'headline', 'subhead', 'bullets'] as const;

const TIERS = {
  title: 'Serving A Diverse Customer Base',
  headline: 'Every person who walks through our doors receives the same care.',
  subhead: 'Applies on every shift, at every location.',
  bullets: ['First-time consumers', 'Experienced enthusiasts'],
};

function slide(over: Partial<Slide> = {}): Slide {
  return {
    index: 0,
    sectionIndex: 0,
    ...TIERS,
    iconKeywords: ['users', 'user', 'star'],
    layout: 'feature-grid',
    headingPath: ['Section'],
    sourceText: '## Section\nSome narration.\n',
    fromBrain: true,
    overrides: {},
    ...over,
  } as Slide;
}

function timed(over: Partial<TimedSlide> = {}): TimedSlide {
  return { ...slide(), start: 0, end: 10, duration: 10, narrated: true, ...over } as TimedSlide;
}

/** Assert every authored field survived, naming the one that didn't. */
function keepsTiers(hop: string, got: Partial<Record<(typeof CONTENT_FIELDS)[number], unknown>>) {
  for (const field of CONTENT_FIELDS) {
    expect(got[field], `${hop} dropped ${field}`).toEqual(TIERS[field]);
  }
}

describe('the authored tiers survive every projection', () => {
  it('coerceSlideContent reads all three tiers off the model’s JSON', () => {
    const got = coerceSlideContent({ ...TIERS, iconKeywords: ['users'], shape: 'items' }, slide());
    expect(got).not.toBeNull();
    keepsTiers('coerceSlideContent', got as SlideContent);
  });

  it('coerceSlideContent treats an EMPTY subhead as absent, not as an empty line', () => {
    // The prompt asks for `""` when the headline says it all, and the renderer's
    // "no subhead" case has to be one test rather than two.
    const got = coerceSlideContent({ ...TIERS, subhead: '', iconKeywords: ['users'], shape: 'items' }, slide());
    expect(got?.subhead).toBeUndefined();
  });

  it('mergeSlideContents keeps the tiers when one chunk carries them', () => {
    const first: SlideContent = { ...TIERS, iconKeywords: ['users'], layout: 'feature-grid' };
    const second: SlideContent = {
      title: '',
      headline: '',
      bullets: ['Medical-focused consumers'],
      iconKeywords: ['plus'],
      layout: 'feature-grid',
    };
    const merged = mergeSlideContents([first, second], slide());
    expect(merged.subhead).toBe(TIERS.subhead);
    expect(merged.headline).toBe(TIERS.headline);
  });

  it('mergeSlideContents falls back to the slide’s own tiers when no chunk parsed', () => {
    const merged = mergeSlideContents([null, null], slide());
    keepsTiers('mergeSlideContents (no valid chunk)', merged);
  });

  it('refineSlide returns the slide unchanged for an empty instruction', async () => {
    // The no-op path, and the one most likely to lose a field: it hand-rolls the
    // content object rather than spreading the slide.
    const { content } = await refineSlide(slide(), '   ', null as never);
    keepsTiers('refineSlide (no instruction)', content);
  });

  it('toDeckJson writes every tier into the deck’s JSON', () => {
    const build = {
      slides: [timed()],
      transcript: [],
      voice: 'test',
      durationSeconds: 10,
    } as unknown as PresentationBuild;
    const json = toDeckJson(build, '## Section\n') as { slides: Record<string, unknown>[] };
    keepsTiers('toDeckJson', json.slides[0]);
  });

  it('buildDeckManifest writes every tier into the export manifest', () => {
    const manifest = buildDeckManifest({
      slides: [timed()],
      theme: DEFAULT_THEME,
      title: 'Deck',
      durationSeconds: 10,
      stage: { width: 1280, height: 720 },
      attachments: [],
      createdAt: new Date(0),
    });
    keepsTiers('buildDeckManifest', manifest.slides[0]);
  });

  it('buildDeckManifest writes an empty string, not undefined, for a missing subhead', () => {
    // The manifest is read by a downstream tool (the Illustrator script), so its
    // fields are always present — "no subhead" is `''`, never a missing key.
    const manifest = buildDeckManifest({
      slides: [timed({ subhead: undefined })],
      theme: DEFAULT_THEME,
      title: 'Deck',
      durationSeconds: 10,
      stage: { width: 1280, height: 720 },
      attachments: [],
      createdAt: new Date(0),
    });
    expect(manifest.slides[0].subhead).toBe('');
  });

  it('a deck saved before the third tier existed round-trips unchanged', () => {
    // The back-compat case, stated as a test because it is the reason `subhead` is
    // optional: an absent tier must stay absent rather than becoming `''`, which
    // would make every old deck read as edited the moment it was opened.
    const legacy = timed({ subhead: undefined });
    const build = { slides: [legacy], transcript: [], voice: 'test', durationSeconds: 10 } as unknown as PresentationBuild;
    const json = toDeckJson(build, '') as { slides: Record<string, unknown>[] };
    expect(json.slides[0].subhead).toBeUndefined();
    expect(json.slides[0].headline).toBe(TIERS.headline);
  });
});
