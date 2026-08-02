import { describe, it, expect } from 'vitest';
import {
  ASCENT_EM,
  AVG_CHAR_EM,
  BODY_MAX_LINES,
  CANVAS,
  CARD_PAD,
  CPL,
  GUTTER_RATIO,
  HEADER_BODY_BAND,
  LEADING,
  LEADING_BANDS,
  MARGIN_RATIO,
  SAFE,
  SAFE_RATIO,
  SIZE_PRESETS,
  SIZING_MAX,
  SIZING_MIN,
  TIERS,
  TIER_MIN_PX,
  TIER_ORDER,
  TITLE_MAX_LINES,
  TITLE_MAX_WORDS,
  TYPE_BANDS,
  anchorFor,
  balancedWrap,
  bodyRamp,
  capLineWidth,
  cardContent,
  charsPerLine,
  chromeToCopyGap,
  clampSizing,
  clampToSafe,
  isLockedSizing,
  tierScale,
  columnsOf,
  composeFrame,
  contains,
  contentCaps,
  elementPad,
  gutter,
  hasWidow,
  headerGap,
  headerToBodyGap,
  inset,
  intersects,
  isTitleSlide,
  leftAxis,
  lineWidthFor,
  margin,
  markAir,
  overflow,
  paragraphGap,
  promotedBody,
  ruleAir,
  spacingBody,
  tierGaps,
  pullWordDown,
  rowsOf,
  safeArea,
  toPercent,
  typeScale,
  withinBand,
  wordCount,
  wrap,
  writerRules,
} from './slideDesignSystem';

// This file is written to read as the RULESET, section by section. A rule that
// cannot be stated as an assertion here is a rule the renderer cannot be held to
// either — so if a section below looks thin, that is the signal, not the style.

// A measurer with a fixed advance per character, so widths are countable in
// characters and every expectation below can be checked by hand.
const perChar = (charW: number) => (s: string) => s.length * charW;

describe('§1 canvas & safety margins', () => {
  it('reserves an 8%-of-width margin on all four sides', () => {
    expect(MARGIN_RATIO).toBe(0.08);
    expect(margin()).toBeCloseTo(102.4, 6);
    // THE rule: one measurement, spent equally on four sides. Read as four
    // separate assertions so a regression names the edge that drifted.
    expect(SAFE.x).toBeCloseTo(102.4, 6);
    expect(SAFE.y).toBeCloseTo(102.4, 6);
    expect(CANVAS.width - (SAFE.x + SAFE.w)).toBeCloseTo(102.4, 6);
    expect(CANVAS.height - (SAFE.y + SAFE.h)).toBeCloseTo(102.4, 6);
  });

  it('holds the SAME band of air top, bottom, left and right', () => {
    // The defect this replaces: 102.4 across and 57.6 down — a frame the eye
    // reads as type drifting toward the top edge. All four must be one number.
    const bands = [SAFE.x, CANVAS.width - (SAFE.x + SAFE.w), SAFE.y, CANVAS.height - (SAFE.y + SAFE.h)];
    expect(Math.max(...bands) - Math.min(...bands)).toBeCloseTo(0, 6);
  });

  it('leaves an inner zone 84% wide, and as tall as a uniform margin allows', () => {
    expect(SAFE_RATIO).toBeCloseTo(0.84, 6);
    expect(SAFE.w / CANVAS.width).toBeCloseTo(0.84, 6);
    // 720 − 2×102.4 = 515.2. Smaller than the old 604.8 on purpose: that ~90px
    // was air the composition had borrowed from its own frame.
    expect(SAFE.h).toBeCloseTo(515.2, 6);
  });

  it('scales the safe zone to any canvas, staying uniform on each', () => {
    const hd = safeArea(1920, 1080);
    expect(hd.x).toBeCloseTo(153.6, 6);
    expect(hd.y).toBeCloseTo(153.6, 6);
    expect(hd.w).toBeCloseTo(1612.8, 6);
    expect(hd.h).toBeCloseTo(772.8, 6);
    // Portrait: the same single margin, so the frame still reads as a frame.
    const portrait = safeArea(1080, 1350);
    expect(portrait.x).toBeCloseTo(86.4, 6);
    expect(portrait.y).toBeCloseTo(86.4, 6);
    expect(portrait.w / 1080).toBeCloseTo(0.84, 6);
    expect(portrait.h).toBeCloseTo(1350 - 172.8, 6);
  });

  it('never inverts a box on a canvas narrower than its own margins', () => {
    const tiny = safeArea(10, 10);
    expect(tiny.w).toBeGreaterThanOrEqual(0);
    expect(tiny.h).toBeGreaterThanOrEqual(0);
  });

  it('keeps at least 32px between adjacent non-grouped elements, 4% where wider', () => {
    expect(elementPad(1280)).toBe(51); // 4% of 1280
    expect(elementPad(640)).toBe(32); // the absolute floor wins on a small canvas
    expect(elementPad(800)).toBe(32); // the two readings agree at the reference width
  });
});

describe('§2 typographic hierarchy', () => {
  const s = typeScale(54);

  it('sizes every level inside its band as a fraction of L1', () => {
    expect(s.l2 / s.l1).toBeGreaterThanOrEqual(TYPE_BANDS.l2[0]);
    expect(s.l2 / s.l1).toBeLessThanOrEqual(TYPE_BANDS.l2[1]);
    expect(s.l3 / s.l1).toBeGreaterThanOrEqual(TYPE_BANDS.l3[0]);
    expect(s.l3 / s.l1).toBeLessThanOrEqual(TYPE_BANDS.l3[1]);
    expect(s.l4 / s.l1).toBeGreaterThanOrEqual(TYPE_BANDS.l4[0]);
    expect(s.l4 / s.l1).toBeLessThanOrEqual(TYPE_BANDS.l4[1]);
  });

  it('keeps the hierarchy strictly descending at every title size', () => {
    for (const l1 of [24, 32, 40, 54, 72, 96, 132]) {
      const t = typeScale(l1);
      expect(t.l1, `L1 ${l1}`).toBeGreaterThan(t.l2);
      expect(t.l2, `L1 ${l1}`).toBeGreaterThan(t.l3);
      expect(t.l3, `L1 ${l1}`).toBeGreaterThanOrEqual(t.l4);
    }
  });

  it('gives each level its own leading band — and never sets body tight', () => {
    expect(s.lead1 / s.l1).toBeGreaterThanOrEqual(LEADING_BANDS.l1[0]);
    expect(s.lead1 / s.l1).toBeLessThanOrEqual(LEADING_BANDS.l1[1]);
    expect(s.lead2 / s.l2).toBeCloseTo(1.2, 1);
    expect(s.lead3 / s.l3).toBeGreaterThanOrEqual(LEADING_BANDS.l3[0]);
    expect(s.lead3 / s.l3).toBeLessThanOrEqual(LEADING_BANDS.l3[1]);
  });

  it('weights the levels bold → semibold → regular', () => {
    expect(s.weight1).toBeGreaterThanOrEqual(700);
    expect(s.weight2).toBeGreaterThanOrEqual(500);
    expect(s.weight2).toBeLessThan(s.weight1);
    expect(s.weight3).toBe(400);
  });

  it('holds a legibility floor when L1 is small', () => {
    const tiny = typeScale(24);
    expect(tiny.l3).toBeGreaterThanOrEqual(13);
    expect(tiny.l4).toBeGreaterThanOrEqual(11);
  });

  it('accepts any size inside a level band and rejects one outside it', () => {
    expect(withinBand('l3', 54 * 0.35, 54)).toBe(true);
    expect(withinBand('l3', 54 * 0.45, 54)).toBe(true);
    expect(withinBand('l3', 54 * 0.5, 54)).toBe(false); // body as big as a subtitle
    expect(withinBand('l2', 54 * 0.7, 54)).toBe(false); // subtitle rivalling the title
  });
});

describe('§2a the LOCKED tier scale', () => {
  it('locks five tiers at one canonical set of sizes', () => {
    // The numbers a deck actually renders at, on every layout. Written out rather
    // than derived so a change to them is a visible change to this file.
    expect(TIERS.title.px).toBe(44);
    expect(TIERS.headline.px).toBe(27);
    expect(TIERS.subhead.px).toBe(19);
    expect(TIERS.body.px).toBe(17);
    expect(TIERS.caption.px).toBe(13);
  });

  it('keeps every tier inside the §2 band its level belongs to', () => {
    const l1 = TIERS.title.px;
    expect(withinBand('l2', TIERS.headline.px, l1)).toBe(true);
    expect(withinBand('l3', TIERS.subhead.px, l1)).toBe(true);
    // The body tier is the SECOND point in the L3 band — legal, and the whole
    // reason there are five tiers rather than four.
    expect(withinBand('l3', TIERS.body.px, l1)).toBe(true);
    expect(withinBand('l4', TIERS.caption.px, l1)).toBe(true);
  });

  it('gives the subhead and the points visibly different sizes', () => {
    // 1px apart would be a "nearly" difference — the eye reads it as a mistake.
    expect(TIERS.subhead.px - TIERS.body.px).toBeGreaterThanOrEqual(2);
  });

  it('routes each tier through the style role that owns its weight', () => {
    expect(TIERS.title.role).toBe('title');
    expect(TIERS.headline.role).toBe('headline');
    expect(TIERS.subhead.role).toBe('body');
    expect(TIERS.caption.role).toBe('label');
  });

  it('moves the whole hierarchy together on the global scale', () => {
    const big = tierScale({ scale: 1.2 });
    const small = tierScale({ scale: 0.82 });
    for (const tier of TIER_ORDER) {
      expect(big[tier].px, tier).toBeGreaterThanOrEqual(TIERS[tier].px);
      expect(small[tier].px, tier).toBeLessThanOrEqual(TIERS[tier].px);
    }
    // Ratios survive a global scale — that is what "moves together" means.
    expect(big.headline.px / big.title.px).toBeCloseTo(TIERS.headline.px / TIERS.title.px, 1);
  });

  it('offers the five presets the editor shows, centred on the locked scale', () => {
    expect(SIZE_PRESETS.map((p) => p.label)).toEqual(['XS', 'S', 'M', 'L', 'XL']);
    const m = SIZE_PRESETS.find((p) => p.id === 'm');
    expect(m?.scale).toBe(1);
    expect(tierScale({ scale: m!.scale })).toEqual(TIERS);
  });

  it('nudges ONE tier without touching the others', () => {
    const t = tierScale({ title: 1.15 });
    expect(t.title.px).toBeGreaterThan(TIERS.title.px);
    expect(t.headline.px).toBe(TIERS.headline.px);
    expect(t.body.px).toBe(TIERS.body.px);
  });

  it('CANNOT be made to invert the hierarchy, however the nudges are set', () => {
    // The adversarial case: shrink the title to its floor and blow every tier
    // below it up as far as the control allows.
    const perverse = tierScale({ title: 0.1, headline: 9, subhead: 9, body: 9, caption: 9 });
    const sizes = TIER_ORDER.map((t) => perverse[t].px);
    for (let i = 1; i < sizes.length; i++) {
      expect(sizes[i], `${TIER_ORDER[i]} outgrew ${TIER_ORDER[i - 1]}`).toBeLessThanOrEqual(sizes[i - 1]);
    }
    // …and the same holds for every combination of the exposed extremes.
    for (const a of [SIZING_MIN, 1, SIZING_MAX]) {
      for (const b of [SIZING_MIN, 1, SIZING_MAX]) {
        const t = tierScale({ scale: a, title: b, headline: SIZING_MAX, subhead: SIZING_MAX, body: SIZING_MAX });
        expect(t.headline.px).toBeLessThanOrEqual(t.title.px);
        expect(t.subhead.px).toBeLessThanOrEqual(t.headline.px);
        expect(t.body.px).toBeLessThanOrEqual(t.subhead.px);
      }
    }
  });

  // ── The clamp REPORTS itself ─────────────────────────────────────────────
  //
  // The hierarchy is right and stays. What was missing is that it is invisible: a
  // bullets dial pushed past its subhead stops changing the size, and then moving the
  // SUBHEAD moves the bullets — which from the outside is "why is the bullet points
  // increasing in size when I slide their size down". The editor can now name the
  // control that is actually in charge; the renderer ignores this field entirely.
  it('names the tier that is capping another', () => {
    const pinned = tierScale({ body: SIZING_MAX });
    expect(pinned.body.px).toBe(pinned.subhead.px);
    expect(pinned.body.clampedBy).toBe('subhead');
    // A tier rendering at the size it asked for says nothing.
    expect(pinned.subhead.clampedBy).toBeUndefined();
    expect(tierScale().body.clampedBy).toBeUndefined();
    expect(tierScale({ body: SIZING_MIN }).body.clampedBy).toBeUndefined();
    // The title has nothing above it, so it can never be clamped.
    expect(tierScale({ title: SIZING_MAX }).title.clampedBy).toBeUndefined();
  });

  it('clamps a multiplier to the exposed range and ignores nonsense', () => {
    expect(clampSizing(undefined)).toBe(1);
    expect(clampSizing(Number.NaN)).toBe(1);
    expect(clampSizing(99)).toBe(SIZING_MAX);
    expect(clampSizing(0)).toBe(SIZING_MIN);
  });

  it('holds every legibility floor even at the smallest scale', () => {
    const tiny = tierScale({ scale: SIZING_MIN, title: SIZING_MIN });
    for (const tier of TIER_ORDER) {
      expect(tiny[tier].px, tier).toBeGreaterThanOrEqual(TIER_MIN_PX[tier]);
    }
  });

  it('treats absent sizing as the locked scale', () => {
    expect(tierScale()).toEqual(TIERS);
    expect(tierScale({})).toEqual(TIERS);
    expect(isLockedSizing(undefined)).toBe(true);
    expect(isLockedSizing({})).toBe(true);
    expect(isLockedSizing({ scale: 1, title: 1 })).toBe(true);
    expect(isLockedSizing({ title: 1.1 })).toBe(false);
  });

  it('scales the locked tiers to another canvas', () => {
    const hd = tierScale({}, 1920);
    expect(hd.title.px).toBe(66); // 1.5× the 1280 stage, like every other rule
    expect(hd.body.px / hd.title.px).toBeCloseTo(TIERS.body.px / TIERS.title.px, 1);
  });

  it('ramps body copy down from the locked size, never above it', () => {
    const ramp = bodyRamp();
    expect(ramp[0]).toBe(TIERS.body.px);
    expect(ramp[ramp.length - 1]).toBe(TIER_MIN_PX.body);
    // Strictly descending, so a fit search terminates.
    for (let i = 1; i < ramp.length; i++) expect(ramp[i]).toBeLessThan(ramp[i - 1]);
    // A ramp asked for less than the floor is still a usable one-entry ramp.
    expect(bodyRamp(4)).toEqual([TIER_MIN_PX.body]);
  });

  // ── The dials MOVE the type, and only the type ────────────────────────────
  //
  // Two rules exist because a size dial was doing something other than resizing. Both
  // are identities at the locked scale, which is what let them ship against decks that
  // are already saved — so that is the first thing each one is asked.

  it('promotes the POINTS to another tier s ratio rather than reading its size', () => {
    // spotlight sets its points at display weight and stat-trio one notch above body
    // copy; both used to read the other tier's px, so the Bullets dial moved nothing
    // on either layout. Promoting from the points' own tier is the same number at the
    // locked scale…
    expect(promotedBody('title')).toBe(TIERS.title.px);
    expect(promotedBody('subhead')).toBe(TIERS.subhead.px);
    expect(promotedBody('body')).toBe(TIERS.body.px);
    // …and moves with the dial everywhere else, which is the whole point.
    const down = tierScale({ body: 0.7 });
    const up = tierScale({ body: 1.3, subhead: 1.3 });
    expect(promotedBody('title', down)).toBeLessThan(promotedBody('title'));
    expect(promotedBody('title', up)).toBeGreaterThan(promotedBody('title'));
    // Never below the legibility floor, however far down the dial goes.
    expect(promotedBody('title', tierScale({ scale: 0.7, body: 0.7 }))).toBeGreaterThanOrEqual(TIER_MIN_PX.body);
  });

  it('measures the layout s rhythm in the DECK s scale, not one tier s trim', () => {
    // The content gap is what the points' band starts below, and every layout fits its
    // points to that band — so a gap that read the Bullets trim let the dial resize the
    // box it was being fitted into, and a dense slide got BIGGER points as the dial went
    // down. The rhythm follows the global size and ignores the per-tier trim.
    expect(spacingBody()).toBe(TIERS.body.px);
    expect(spacingBody({ body: 0.7 })).toBe(TIERS.body.px);
    expect(spacingBody({ body: 1.3 })).toBe(TIERS.body.px);
    expect(spacingBody({ scale: 1.2 })).toBeGreaterThan(spacingBody());
    // And the gap it produces is unchanged for a deck that has touched nothing.
    expect(tierGaps(tierScale({ body: 0.7 }), spacingBody({ body: 0.7 })).content).toBe(tierGaps().content);
  });
});

describe('§3 spatial rules & vertical spacing', () => {
  const s = typeScale(54);

  it('sets the title→subtitle gap at half the title line height', () => {
    expect(headerGap(s)).toBe(Math.round(s.lead1 * 0.5));
  });

  it('sets the header→body gap at 1.5–2× the BODY font size', () => {
    const gap = headerToBodyGap(s);
    expect(gap / s.l3).toBeGreaterThanOrEqual(HEADER_BODY_BAND[0]);
    expect(gap / s.l3).toBeLessThanOrEqual(HEADER_BODY_BAND[1]);
  });

  it('spaces body blocks by exactly one body line height — never a blank line', () => {
    expect(paragraphGap(s)).toBe(s.lead3);
    expect(paragraphGap(s)).toBeLessThan(s.lead3 * 2);
  });

  it('centres the accent rule in the gap it divides, without changing that gap', () => {
    const g = tierGaps();
    for (const next of [g.header, g.content]) {
      const air = ruleAir(g, next);
      // A pure redistribution: the band the bar occupies is the same height the two
      // gaps around it always spent, so nothing below the header moves. (Within the
      // 1px an odd total cannot split evenly.)
      expect(Math.abs(air * 2 - (g.rule + next))).toBeLessThanOrEqual(1);
      // …and it is genuinely MORE air above the bar than the old `gaps.rule`, which
      // is the defect: a 4px mark 14px under its headline and 25–30px above the next
      // block reads as glued to the headline.
      expect(air).toBeGreaterThan(g.rule);
    }
  });

  it('clears chrome by half its own size before the copy it labels starts', () => {
    // The gap scales with the PICTOGRAM, not with the caption: the eye reads it
    // relative to the mass it separates, so one absolute cannot serve both a 24px
    // dot and a 72px icon.
    expect(chromeToCopyGap(48, 16)).toBe(24);
    expect(chromeToCopyGap(72, 16)).toBe(36);
    expect(chromeToCopyGap(24, 16)).toBeLessThan(chromeToCopyGap(48, 16));
  });

  it('never lets the gap fall below the copy’s own inter-line gap', () => {
    // Under that, the graphic reads as another line of the paragraph rather than
    // as its label — so a tiny piece of chrome over big copy is floored, not scaled.
    const gap = chromeToCopyGap(4, 30);
    expect(gap).toBeGreaterThanOrEqual(Math.round(30 * (LEADING.l3 - 1)));
  });

  it('accepts a ceiling, so a dense container can still hold the pair as one group', () => {
    // A gap wider than the padding that contains them would split the group it is
    // there to space.
    expect(chromeToCopyGap(72, 16, CARD_PAD)).toBe(CARD_PAD);
    expect(chromeToCopyGap(24, 16, CARD_PAD)).toBe(12);
  });

  // ── The BRAND MARK takes the same rule as any other chrome ────────────────
  //
  // It did not, and it had two rules of its own: §1's element pad on a named anchor
  // and the optical floor on a dragged one — constants, so the same mark was held a
  // hole away in the corner and glued to the title after a nudge, and neither number
  // responded to the mark being scaled to 192%.
  it('holds a default-size mark in the header s own rhythm', () => {
    const g = tierGaps();
    // "The same distance as the space between text": the air under a 48px mark IS the
    // title→headline gap, so the mark reads as the top of one stack.
    expect(markAir(48)).toBe(g.header);
  });

  it('grows the air with the mark and never shrinks it', () => {
    const heights = [16, 24, 48, 72, 96, 144, 200];
    const air = heights.map((h) => markAir(h));
    for (let i = 1; i < air.length; i++) expect(air[i]).toBeGreaterThanOrEqual(air[i - 1]);
    // Past the floor it is genuinely proportional — half the mark, the same share
    // chromeToCopyGap gives a pictogram over its caption.
    expect(markAir(96)).toBe(48);
    expect(markAir(144)).toBe(72);
  });

  it('never lets a small mark sit tighter than the type it leads', () => {
    // The floor is what stops a 16px mark from being read as another line of the block.
    expect(markAir(16)).toBe(tierGaps().header);
  });

  it('measures the gap to the CAP HEIGHT, which is where a baseline is not', () => {
    // The whole bug this rule exists for: text placed one font size under a 48px
    // icon leaves a quarter of that on screen, because ASCENT_EM of the type sits
    // above the baseline `fillText` was handed.
    const font = 16;
    const visible = font - font * ASCENT_EM;
    expect(visible).toBeLessThan(chromeToCopyGap(48, font) / 4);
  });

  it('caps a body container at 75 characters per line', () => {
    const w = capLineWidth(SAFE.w, s.l3);
    expect(w).toBeLessThan(SAFE.w); // the full safe width would run ~94 chars
    expect(charsPerLine(w, s.l3)).toBeLessThanOrEqual(CPL.max);
    expect(charsPerLine(w, s.l3)).toBeGreaterThanOrEqual(CPL.min);
  });

  it('never widens a container that is already inside the band', () => {
    expect(capLineWidth(300, 22)).toBe(300);
  });

  it('uses real metrics when a measurer is supplied', () => {
    const wide = lineWidthFor(20, 75, perChar(14));
    expect(wide).toBeCloseTo(14 * 75, 6);
    expect(lineWidthFor(20, 75)).toBeCloseTo(20 * AVG_CHAR_EM * 75, 6);
  });
});

describe('§4 multi-column & grid alignment', () => {
  it('gutters columns by at least 5% of the canvas width', () => {
    expect(gutter(1280)).toBeGreaterThanOrEqual(1280 * GUTTER_RATIO);
    const [a, b] = columnsOf(SAFE, 2);
    expect(b.x - (a.x + a.w)).toBeGreaterThanOrEqual(1280 * GUTTER_RATIO);
  });

  it('makes every column equal and keeps the set inside its box', () => {
    const cols = columnsOf(SAFE, 3);
    expect(cols).toHaveLength(3);
    for (const c of cols) expect(c.w).toBeCloseTo(cols[0].w, 6);
    expect(cols[0].x).toBe(SAFE.x);
    expect(cols[2].x + cols[2].w).toBeCloseTo(SAFE.x + SAFE.w, 6);
  });

  it('pads every card uniformly by at least 24px', () => {
    const card = { x: 100, y: 100, w: 400, h: 200 };
    const content = cardContent(card);
    expect(content.x - card.x).toBe(CARD_PAD);
    expect(card.x + card.w - (content.x + content.w)).toBe(CARD_PAD);
    expect(content.y - card.y).toBe(CARD_PAD);
    expect(card.y + card.h - (content.y + content.h)).toBe(CARD_PAD);
    // A smaller pad is not honoured — 24 is a floor, not a default.
    expect(cardContent(card, 8).x - card.x).toBe(CARD_PAD);
  });

  it('stacks rows without letting the set escape its box', () => {
    const rows = rowsOf(SAFE, 4, 24);
    expect(rows[0].y).toBe(SAFE.y);
    expect(rows[3].y + rows[3].h).toBeCloseTo(SAFE.y + SAFE.h, 6);
    expect(rows[1].y - (rows[0].y + rows[0].h)).toBe(24);
  });

  it('aligns every left-aligned block to one hard vertical axis', () => {
    const f = composeFrame();
    expect(f.title.x).toBe(leftAxis());
    expect(f.subtitle.x).toBe(leftAxis());
    expect(f.body.x).toBe(leftAxis());
  });

  it('insets by uniform or per-side padding without inverting the box', () => {
    expect(inset({ x: 0, y: 0, w: 100, h: 100 }, 10)).toEqual({ x: 10, y: 10, w: 80, h: 80 });
    expect(inset({ x: 0, y: 0, w: 100, h: 100 }, { left: 20 })).toEqual({ x: 20, y: 0, w: 80, h: 100 });
    expect(inset({ x: 0, y: 0, w: 10, h: 10 }, 50)).toMatchObject({ w: 0, h: 0 });
  });
});

describe('§5 layout execution constraints', () => {
  it('detects overlapping boxes and forgives abutment', () => {
    const a = { x: 0, y: 0, w: 100, h: 100 };
    expect(intersects(a, { x: 50, y: 50, w: 100, h: 100 })).toBe(true);
    expect(intersects(a, { x: 100, y: 0, w: 100, h: 100 })).toBe(false); // edge to edge
    expect(intersects(a, { x: 0, y: 120, w: 100, h: 100 })).toBe(false);
  });

  it('reports which side of the safe zone a block breaches', () => {
    const o = overflow(SAFE, { x: 60, y: 40, w: 1200, h: 700 });
    expect(o.left).toBeCloseTo(SAFE.x - 60, 6);
    expect(o.right).toBeGreaterThan(0);
    expect(o.top).toBeGreaterThan(0);
    expect(o.bottom).toBeGreaterThan(0);
    expect(contains(SAFE, { x: 200, y: 200, w: 300, h: 200 })).toBe(true);
    expect(contains(SAFE, { x: 60, y: 200, w: 300, h: 200 })).toBe(false);
  });

  it('pushes a stray block back inside the frame', () => {
    const fixed = clampToSafe({ x: 0, y: 0, w: 300, h: 200 });
    expect(contains(SAFE, fixed)).toBe(true);
    expect(fixed.w).toBe(300); // moved, not shrunk
    const huge = clampToSafe({ x: 0, y: 0, w: 5000, h: 5000 });
    expect(huge).toEqual({ x: SAFE.x, y: SAFE.y, w: SAFE.w, h: SAFE.h });
  });

  describe('no stragglers or widows', () => {
    const measure = perChar(1); // 1px per character: widths ARE character counts

    it('spots a lone word on the last line', () => {
      expect(hasWidow(['aaa bbb ccc', 'ddd'])).toBe(true);
      expect(hasWidow(['aaa bbb', 'ccc ddd'])).toBe(false);
      expect(hasWidow(['one line only'])).toBe(false);
    });

    it('pulls a word down so the last line keeps two', () => {
      const fixed = pullWordDown(['aaa bbb ccc', 'ddd'], 20, measure);
      expect(fixed).toEqual(['aaa bbb', 'ccc ddd']);
      expect(hasWidow(fixed)).toBe(false);
    });

    it('refuses to strand the line above by taking its only word', () => {
      const lines = ['aaa', 'bbb'];
      expect(pullWordDown(lines, 20, measure)).toEqual(lines);
    });

    it('refuses a pull that would overflow the measure', () => {
      const lines = ['aa bbbbbbbbbbbbbbbb', 'cccccccccccccccccc'];
      expect(pullWordDown(lines, 20, measure)).toEqual(lines);
    });

    it('wraps a real sentence with no straggler', () => {
      const text = 'Rotate encryption keys frequently across environments';
      const plain = wrap(text, 40, measure);
      expect(hasWidow(plain)).toBe(true); // what the renderer used to draw
      const { lines } = balancedWrap(text, 40, measure);
      expect(hasWidow(lines)).toBe(false);
      expect(lines.join(' ')).toBe(text); // no word invented, none lost
    });

    it('never trades a widow for an extra line or an overflowing one', () => {
      const texts = [
        'Segment untrusted traffic aggressively everywhere across every environment',
        'Audit privileged sessions continuously without gaps',
        'One two three four five six seven eight nine ten eleven twelve thirteen',
        'Supercalifragilisticexpialidocious',
        'two words',
      ];
      for (const t of texts) {
        for (const w of [24, 40, 60, 120]) {
          const plain = wrap(t, w, measure);
          const { lines, width } = balancedWrap(t, w, measure);
          expect(lines.length, `${t} @${w}`).toBeLessThanOrEqual(plain.length);
          expect(width).toBeLessThanOrEqual(w);
          expect(lines.join(' '), `${t} @${w}`).toBe(t);
          for (const line of lines) {
            // A single unbreakable word is allowed to overflow — dropping it
            // would be worse — but nothing else may.
            if (line.includes(' ')) expect(measure(line), `${t} @${w}`).toBeLessThanOrEqual(width);
          }
        }
      }
    });

    it('gives up honestly when only rephrasing could fix it', () => {
      // Two words, the second too long to ever share a line with the first.
      const { lines } = balancedWrap('aa bbbbbbbbbbbbbbbbbbbb', 20, measure);
      expect(lines).toEqual(['aa', 'bbbbbbbbbbbbbbbbbbbb']);
    });

    it('leaves an elided block alone — its last line is not a paragraph end', () => {
      const text = 'one two three four five six seven eight nine ten';
      const { lines } = balancedWrap(text, 20, measure, 2);
      expect(lines.length).toBeGreaterThan(2); // the caller elides; we do not reflow
    });
  });

  describe('anchoring', () => {
    it('centres only a dedicated single-phrase title slide', () => {
      expect(anchorFor({ title: 'Shipping The Design System', bullets: [] })).toBe('center');
      expect(isTitleSlide({ title: 'Shipping The Design System' })).toBe(true);
    });

    it('anchors top-left the moment the slide carries body content', () => {
      expect(anchorFor({ title: 'Shipping The Design System', bullets: ['One point'] })).toBe('top-left');
      expect(anchorFor({ title: '', bullets: [] })).toBe('top-left');
    });

    it('anchors top-left when the title is a paragraph rather than a phrase', () => {
      const long = 'A title that keeps going well past the point where anyone would still call it a phrase';
      expect(wordCount(long)).toBeGreaterThan(TITLE_MAX_WORDS);
      expect(anchorFor({ title: long })).toBe('top-left');
    });
  });
});

describe('the composed frame satisfies every rule at once', () => {
  const f = composeFrame({ titleLines: 2, hasSubtitle: true });

  it('keeps all three containers inside the safe zone', () => {
    expect(contains(SAFE, f.title)).toBe(true);
    expect(contains(SAFE, f.subtitle)).toBe(true);
    expect(contains(SAFE, f.body)).toBe(true);
  });

  it('stacks them in order with the ruleset gaps and no collisions', () => {
    expect(f.subtitle.y - (f.title.y + f.title.h)).toBeCloseTo(headerGap(f.scale), 6);
    expect(f.body.y - (f.subtitle.y + f.subtitle.h)).toBeCloseTo(headerToBodyGap(f.scale), 6);
    expect(intersects(f.title, f.subtitle)).toBe(false);
    expect(intersects(f.subtitle, f.body)).toBe(false);
    expect(intersects(f.title, f.body)).toBe(false);
  });

  it('caps the body column at the readability band while the header spans the frame', () => {
    expect(f.title.w).toBe(SAFE.w);
    expect(f.body.w).toBeLessThan(SAFE.w);
    expect(charsPerLine(f.body.w, f.scale.l3)).toBeLessThanOrEqual(CPL.max);
  });

  it('drops the header gap when there is no subtitle', () => {
    const bare = composeFrame({ hasSubtitle: false });
    expect(bare.subtitle.h).toBe(0);
    expect(bare.subtitle.y).toBe(bare.title.y + bare.title.h);
    expect(bare.body.y - (bare.title.y + bare.title.h)).toBeCloseTo(headerToBodyGap(bare.scale), 6);
  });

  it('never lets a two-line title push the body out of the frame', () => {
    const tall = composeFrame({ titleLines: 5, subtitleLines: 5 }); // over-asked on purpose
    expect(tall.title.h / tall.scale.lead1).toBeLessThanOrEqual(TITLE_MAX_LINES);
    expect(contains(SAFE, tall.body)).toBe(true);
    expect(tall.body.h).toBeGreaterThanOrEqual(0);
  });

  it('holds on a 1920×1080 canvas without changing a single ratio', () => {
    const hd = composeFrame({ canvas: { width: 1920, height: 1080 } });
    expect(hd.safe.w / 1920).toBeCloseTo(0.84, 6);
    // Same hierarchy, same proportions, bigger pixels — the export at 1080p is
    // the 720p composition scaled, not a second design. The ratios differ only
    // by the rounding to whole pixels (31/54 vs 47/81), and both stay in band.
    expect(hd.scale.l2 / hd.scale.l1).toBeCloseTo(f.scale.l2 / f.scale.l1, 1);
    expect(hd.scale.l3 / hd.scale.l1).toBeCloseTo(f.scale.l3 / f.scale.l1, 1);
    expect(withinBand('l2', hd.scale.l2, hd.scale.l1)).toBe(true);
    expect(withinBand('l3', hd.scale.l3, hd.scale.l1)).toBe(true);
    expect(hd.body.w / hd.safe.w).toBeCloseTo(f.body.w / f.safe.w, 1);
    expect(contains(hd.safe, hd.body)).toBe(true);
    expect(charsPerLine(hd.body.w, hd.scale.l3)).toBeLessThanOrEqual(CPL.max);
  });

  it('describes itself in the percentage units the rules are written in', () => {
    // 8% of the width all round, which on 16:9 is 14.2% of the height — the same
    // band of air stated in each axis's own units.
    expect(toPercent(SAFE)).toEqual({ left: '8%', top: '14.2%', width: '84%', height: '71.6%' });
    const pct = toPercent(f.body);
    expect(pct.left).toBe('8%');
  });
});

describe('content capacity derives the writing limits from the geometry', () => {
  const caps = contentCaps();

  it('caps a title at ten words and the characters two lines can hold', () => {
    expect(caps.titleWords).toBe(TITLE_MAX_WORDS);
    expect(caps.titleChars).toBe(charsPerLine(SAFE.w, typeScale().l1) * TITLE_MAX_LINES);
    expect(caps.titleChars).toBeGreaterThan(40);
    expect(caps.titleChars).toBeLessThan(120);
  });

  it('caps body copy at the readability band, not at the stage width', () => {
    expect(caps.bodyCharsPerLine).toBeLessThanOrEqual(CPL.max);
    expect(caps.bodyCharsPerLine).toBeGreaterThanOrEqual(CPL.min);
    expect(caps.bodyLines).toBe(BODY_MAX_LINES);
  });

  it('moves the caps when the design moves — they are derived, not typed', () => {
    // A bigger title holds fewer characters in the same frame …
    expect(contentCaps(composeFrame({ l1: 96 })).titleChars).toBeLessThan(caps.titleChars);
    // … and a tighter margin holds fewer still.
    const tight = composeFrame({ safe: inset(SAFE, 120) });
    expect(contentCaps(tight).titleChars).toBeLessThan(caps.titleChars);
  });

  it('reads the same on any canvas — the caps are a property of the design', () => {
    // Because L1 and the safe zone are both fractions of the width, characters
    // per line is resolution-independent. A deck written for 720p is not
    // over-long at 1080p, which is what makes ONE set of writing limits honest.
    const hd = contentCaps(composeFrame({ canvas: { width: 1920, height: 1080 } }));
    expect(hd.titleChars).toBe(caps.titleChars);
    expect(hd.bodyCharsPerLine).toBe(caps.bodyCharsPerLine);
  });

  it('states the writer rules compactly enough to sit in the prompt', () => {
    const rules = writerRules(caps);
    expect(rules).toContain(`<=${TITLE_MAX_WORDS} words`);
    expect(rules).toContain(`${caps.bodyChars} chars`);
    expect(rules.length).toBeLessThan(260); // every character costs the model's window
  });
});
