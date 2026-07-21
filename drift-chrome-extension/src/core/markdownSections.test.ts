import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import {
  MarkdownSectioner,
  splitMarkdownSections,
  stripEmbeddedAssets,
  parseUnits,
  DEFAULT_SECTION_TOKENS,
} from './markdownSections';
import { countTokens } from './chatContext';

// Word tokens (alphanumeric runs), lower-cased.
const words = (s: string) => s.toLowerCase().match(/[a-z0-9]+/g) ?? [];

// The reference: the source with its reference-definition (asset) lines removed —
// exactly what the splitter drops. `join(sections.text)` must equal this byte for
// byte. Mirrors the splitter's own line handling (a dropped line includes its \n).
const stripAssetLines = (md: string): string => {
  let out = '';
  let i = 0;
  while (i < md.length) {
    const nl = md.indexOf('\n', i);
    const end = nl === -1 ? md.length : nl + 1;
    const contentEnd = nl === -1 ? md.length : nl;
    if (!/^[ \t]*\[[^\]]+\]:\s*\S/.test(md.slice(i, contentEnd))) out += md.slice(i, end);
    i = end;
  }
  return out;
};

describe('stripEmbeddedAssets', () => {
  it('drops a base64 image reference-definition line (the 16k-token blob)', () => {
    const md = 'Hello world.\n\n[image1]: <data:image/png;base64,iVBORw0KGgoAAAANSUhEUg>\n';
    const out = stripEmbeddedAssets(md);
    expect(out).toContain('Hello world.');
    expect(out).not.toContain('base64');
    expect(out).not.toContain('iVBORw0');
  });

  it('drops inline image syntax but keeps surrounding prose', () => {
    expect(stripEmbeddedAssets('![][image1]\nPolicy Handbook')).not.toContain('image1');
    expect(stripEmbeddedAssets('see ![alt text](http://x/y.png) here')).toBe('see  here');
    expect(stripEmbeddedAssets('![][image1]\nPolicy Handbook')).toContain('Policy Handbook');
  });

  it('leaves ordinary links and text untouched', () => {
    const md = 'A [link](http://example.com) and **bold** text.';
    expect(stripEmbeddedAssets(md)).toBe(md);
  });
});

describe('parseUnits — heading detection & levels', () => {
  const byHeading = (md: string) => parseUnits(md).map((u) => ({ level: u.level, heading: u.heading }));

  it('detects a bold SECTION banner as level 1', () => {
    const [u] = parseUnits('**SECTION 1 – EMPLOYMENT STANDARDS**\n\nSome body.');
    expect(u.level).toBe(1);
    expect(u.heading).toBe('SECTION 1 – EMPLOYMENT STANDARDS');
    expect(u.body).toContain('Some body.');
  });

  it('detects a numbered bold subsection as level 2 (with or without an ATX prefix)', () => {
    expect(byHeading('**1.1 Personnel Records:**\n\nBody.')).toEqual([{ level: 2, heading: '1.1 Personnel Records:' }]);
    // `#### **1.3 …**` — the NUMBER wins over the hash depth: still a subsection.
    expect(byHeading('#### **1.3 Hours of Work:**\n\nBody.')).toEqual([{ level: 2, heading: '1.3 Hours of Work:' }]);
  });

  it('treats a deep dotted number as a deeper level (10.2.1 → 3)', () => {
    expect(parseUnits('**10.2.1 Cannabis Samples:**\n\nBody.')[0].level).toBe(3);
  });

  it('treats an UNNUMBERED whole-line bold as a WEAK heading (level 3), not a subsection', () => {
    // The 552-slide bug: `**Craft Cannabis**`, `**Response**`, `**Never**` are
    // inline LABELS, not numbered subsections. As level-2 headings they each
    // forced a section break at the default hardBreakLevel:2. They must be weak
    // (level 3) so they pack into their numbered parent instead.
    expect(parseUnits('**Craft Cannabis**\n\nSome body.')[0].level).toBe(3);
    expect(parseUnits('**Response**\n\nDo the thing.')[0].level).toBe(3);
    // A NUMBER still wins — real subsections stay level 2.
    expect(parseUnits('**1.3 Craft Cannabis**\n\nBody.')[0].level).toBe(2);
  });

  it('does not explode a numbered subsection full of bold labels into many sections', () => {
    // One numbered subsection with three bold labels under it, all small: it must
    // stay ONE section (the labels pack in), not four.
    const md =
      '**4.3 Flower Fundamentals**\n\nIntro line.\n\n' +
      '**Craft Cannabis**\n\nSmaller batches.\n\n' +
      '**Value Cannabis**\n\nLarger runs.\n\n' +
      '**The Right Choice**\n\nDepends on the customer.\n';
    const secs = splitMarkdownSections(md, { maxTokens: 250, hardBreakLevel: 2 });
    expect(secs).toHaveLength(1);
    expect(secs[0].text).toContain('Craft Cannabis');
    expect(secs[0].text).toContain('The Right Choice');
  });

  it('does NOT treat a long `#### paragraph` as a heading (length guard)', () => {
    // Regression: a `####` line that is actually a 30-word paragraph (fixture L37).
    const md =
      '**1.4 Employee Parking:**\n\n' +
      '#### Employees are not permitted to park in customer parking areas at any time designated employee parking areas must be used to keep customer spaces available violations may result in warnings.';
    const units = parseUnits(md);
    expect(units).toHaveLength(1); // the long #### line is body, not its own heading
    expect(units[0].heading).toBe('1.4 Employee Parking:');
    expect(units[0].body.toLowerCase()).toContain('not permitted to park');
  });

  it('splits a numbered bold-LEAD heading from its trailing prose (fixture L39)', () => {
    // `**1.5  …resign,** they shall provide…` — bold is only a prefix.
    const md = '**1.5 In the event that the Employee wishes to resign,** they shall provide written notice.';
    const [u] = parseUnits(md);
    expect(u.level).toBe(2);
    expect(u.heading).toContain('1.5');
    expect(u.body).toContain('they shall provide written notice.');
  });

  it('does NOT treat a non-numbered bold-lead label as a heading (form fields stay body)', () => {
    // `**Employee Name:** ____` (fixture L827) must not become a section heading.
    const md = '**SECTION 19 – POLICY ACKNOWLEDGEMENT**\n\n**Employee Name:** ____\n\n**Date:** ____';
    const units = parseUnits(md);
    expect(units).toHaveLength(1); // just the SECTION; the labels are body
    expect(units[0].heading).toContain('SECTION 19');
    expect(units[0].body).toContain('Employee Name:');
  });

  it('keeps content before the first heading as a level-0 preamble unit', () => {
    const units = parseUnits('Policy Handbook\nLast edited today\n\n**SECTION 1 – X**\n\nBody.');
    expect(units[0].level).toBe(0);
    expect(units[0].heading).toBe('');
    expect(units[0].body).toContain('Policy Handbook');
  });
});

describe('MarkdownSectioner.split — packing & budget', () => {
  it('keeps a short document as a single section, with real token + title metadata', () => {
    const secs = splitMarkdownSections('**SECTION 1 – X**\n\nA short body sentence.');
    expect(secs).toHaveLength(1);
    expect(secs[0].index).toBe(0);
    expect(secs[0].title).toBe('SECTION 1 – X');
    expect(secs[0].level).toBe(1);
    expect(secs[0].tokens).toBe(countTokens(secs[0].text));
    expect(secs[0].tokens).toBeGreaterThan(0);
  });

  it('greedily merges several tiny subsections into ONE section under the budget', () => {
    const md =
      '**SECTION 4 – BREAKS**\n\n' +
      '**4.1 Meal Breaks:**\n\nEmployees get a paid break.\n\n' +
      '**4.2 Restroom Breaks:**\n\nEmployees may take restroom breaks as needed.';
    const secs = splitMarkdownSections(md, { maxTokens: 500 });
    expect(secs).toHaveLength(1); // all three units fit one 500-token chunk
    expect(secs[0].text).toContain('4.1');
    expect(secs[0].text).toContain('4.2');
  });

  it('never merges across a top-level SECTION boundary (hard break at level 1)', () => {
    const md = '**SECTION 1 – A**\n\nShort.\n\n**SECTION 2 – B**\n\nShort.';
    const secs = splitMarkdownSections(md, { maxTokens: 500 });
    expect(secs.length).toBeGreaterThanOrEqual(2);
    // No single section contains both SECTION banners.
    for (const s of secs) {
      const hasA = s.text.includes('SECTION 1');
      const hasB = s.text.includes('SECTION 2');
      expect(hasA && hasB).toBe(false);
    }
  });

  it('splits an oversize subsection body into multiple sections, each within budget', () => {
    const sentence = 'Employees are expected to behave professionally and courteously toward every customer and coworker. ';
    const bigBody = sentence.repeat(60); // ~ well over 500 tokens
    const md = `**7.4 Social Media Conduct:**\n\n${bigBody}`;
    const maxTokens = 200;
    const secs = splitMarkdownSections(md, { maxTokens });
    expect(secs.length).toBeGreaterThan(1);
    for (const s of secs) expect(s.tokens).toBeLessThanOrEqual(maxTokens);
    // Every section still traces back to the 7.4 heading.
    for (const s of secs) expect(s.headingPath.join(' ')).toContain('7.4');
  });

  it('does not break a word across a section boundary when splitting a long body', () => {
    const md = '**1.1 X:**\n\n' + Array.from({ length: 400 }, (_, i) => `word${i}`).join(' ');
    const secs = splitMarkdownSections(md, { maxTokens: 120 });
    const cleanedWords = new Set(words(md));
    for (const s of secs) for (const w of words(s.text)) expect(cleanedWords.has(w)).toBe(true);
  });

  it('builds a heading breadcrumb via a stack (SECTION → subsection), titles cleaned', () => {
    // Force 2.3 into its OWN chunk (banner-led chunks are labelled by the banner;
    // a subsection-led chunk carries the full SECTION → N.M trail). Trailing `:` is
    // stripped from titles/breadcrumbs.
    const md = '**SECTION 2 – WORKPLACE CONDUCT**\n\n**2.3 Harassment:**\n\n' + 'Body about harassment here. '.repeat(60);
    const secs = splitMarkdownSections(md, { maxTokens: 200 });
    const s23 = secs.find((s) => s.title.startsWith('2.3'));
    expect(s23?.headingPath).toEqual(['SECTION 2 – WORKPLACE CONDUCT', '2.3 Harassment']);
    // A banner-led chunk is labelled by its SECTION.
    expect(secs[0].title).toBe('SECTION 2 – WORKPLACE CONDUCT');
  });

  it('returns [] only for truly empty input; otherwise round-trips (minus asset lines)', () => {
    expect(splitMarkdownSections('')).toEqual([]);
    // Non-empty inputs are never dropped to [] — they round-trip exactly (the base64
    // reference-definition line is the only thing removed).
    for (const md of ['   \n\n', '![][image1]\n\n[image1]: <data:image/png;base64,AAAA>']) {
      const secs = splitMarkdownSections(md);
      expect(secs.map((s) => s.text).join('')).toBe(stripAssetLines(md));
    }
  });

  it('toJSON round-trips to the same sections array', () => {
    const s = new MarkdownSectioner({ maxTokens: 500 });
    const md = '**SECTION 1 – X**\n\nBody.';
    const parsed = JSON.parse(s.toJSON(md));
    expect(parsed).toEqual(s.split(md));
  });
});

describe('v2 quality — transparency, hierarchy, positions', () => {
  it('lists EVERY contained heading in `headings`, not just the lead (transparency)', () => {
    const md =
      '**SECTION 7 – PRIVACY**\n\n' +
      '**7.4 Social Media:**\n\nShort body a.\n\n' +
      '**7.5 Solicitation:**\n\nShort body b.\n\n' +
      '**7.6 Smoking:**\n\nShort body c.';
    const [sec] = splitMarkdownSections(md, { maxTokens: 500 });
    // One big chunk (all fit), but nothing is hidden — every heading is enumerated.
    expect(sec.headings).toEqual(['SECTION 7 – PRIVACY', '7.4 Social Media', '7.5 Solicitation', '7.6 Smoking']);
    expect(sec.title).toBe('SECTION 7 – PRIVACY');
  });

  // Mirrors the fixture's 10.2 → #### Cannabis/Nicotine shape. 10.1 is padded so
  // 10.2 (an empty-body container) spills; it must carry FORWARD to lead its
  // children, not dangle at the tail of chunk 1 (the observed fixture bug).
  const containerDoc =
    '**SECTION 10 – COMPLIANCE**\n\n' +
    '**10.1 First Policy:**\n\n' +
    'First policy detail sentence that adds some length here. '.repeat(14) +
    '\n\n**10.2 Product Samples:**\n\n' +
    '#### **Cannabis Samples**\n\nShort cannabis handling body.\n\n' +
    '#### **Nicotine Samples**\n\nShort nicotine handling body.';

  it('keeps an empty-body container with its children (carry-forward, no orphan)', () => {
    const secs = splitMarkdownSections(containerDoc, { maxTokens: 160 });
    const withCannabis = secs.find((s) => s.headings.includes('Cannabis Samples'))!;
    expect(withCannabis).toBeDefined();
    // The container 10.2 LEADS that chunk — NOT the deeper "Cannabis Samples".
    expect(withCannabis.title).toBe('10.2 Product Samples');
    expect(withCannabis.headings[0]).toBe('10.2 Product Samples');
    expect(withCannabis.headings).toContain('Nicotine Samples');
    // 10.2 is never left dangling as a trailing heading with its children elsewhere.
    const orphaned = secs.find((s) => s.headings.at(-1) === '10.2 Product Samples' && !s.headings.includes('Cannabis Samples'));
    expect(orphaned).toBeUndefined();
  });

  it('never inverts the hierarchy — the lead is the shallowest heading in the chunk', () => {
    const secs = splitMarkdownSections(containerDoc, { maxTokens: 160 });
    const withCannabis = secs.find((s) => s.headings.includes('Cannabis Samples'))!;
    // A `####` child never becomes a chunk lead while its N.M parent exists.
    expect(secs.some((s) => s.title === 'Cannabis Samples')).toBe(false);
    // level is DEPTH-based (10.2 → 2), never the raw `#### ` count of 4.
    expect(withCannabis.level).toBe(2);
    for (const s of secs) {
      expect(s.level).toBe(s.headingPath.length); // invariant: level === breadcrumb depth
      expect(s.level).toBeLessThan(4);
    }
  });

  it('cleans titles — collapses whitespace and strips trailing punctuation', () => {
    const md = '**1.5  In the event that the Employee wishes to resign,** they shall provide notice.';
    const [sec] = splitMarkdownSections(md);
    expect(sec.title).toBe('1.5 In the event that the Employee wishes to resign');
    expect(sec.title).not.toMatch(/[,:]$/);
    expect(sec.title).not.toContain('  ');
  });

  it('records source line positions (startLine ≤ endLine, within the document)', () => {
    const md = 'Preamble line.\n\n**SECTION 1 – X**\n\nBody line here.\n\n**1.1 Y:**\n\nMore body.';
    const secs = splitMarkdownSections(md, { maxTokens: 500 });
    const lineCount = md.split('\n').length;
    for (const s of secs) {
      expect(s.startLine).toBeGreaterThanOrEqual(1);
      expect(s.endLine).toBeGreaterThanOrEqual(s.startLine);
      expect(s.endLine).toBeLessThanOrEqual(lineCount);
    }
    // Positions advance through the document.
    for (let i = 1; i < secs.length; i++) expect(secs[i].startLine).toBeGreaterThanOrEqual(secs[i - 1].startLine);
  });

  it('preserves body markup VERBATIM (a stray `#### ` on a paragraph is kept, not stripped)', () => {
    // `#### <a long paragraph>` (fixture L37/L804) is content, not a heading. In the
    // lossless model the section text is a byte-exact slice — nothing is rewritten.
    const md = '**1.4 Parking:**\n\n#### Employees are not permitted to park in the customer lot at any time under the posted rules.';
    const [sec] = splitMarkdownSections(md);
    expect(sec.text).toBe(md); // exact slice
  });
});

describe('Policy Handbook fixture — end-to-end contract', () => {
  const raw = readFileSync('src/core/__fixtures__/Policy Hand Book Draft .md', 'utf8');
  const maxTokens = DEFAULT_SECTION_TOKENS; // 500
  const secs = splitMarkdownSections(raw, { maxTokens });

  it('LOSSLESS: merging every section reproduces the source EXACTLY (minus the base64 asset line)', () => {
    const merged = secs.map((s) => s.text).join('');
    expect(merged).toBe(stripAssetLines(raw));
    // The only thing removed is the base64 image; all real content is byte-identical.
    expect(merged.length).toBeGreaterThan(raw.length - 22000); // the ~21.7k-char blob is gone
    expect(merged).not.toContain('base64');
  });

  it('produces a sensible number of sections (not one giant blob, not 85 slivers)', () => {
    expect(secs.length).toBeGreaterThan(15);
    expect(secs.length).toBeLessThan(70);
  });

  it('NO section exceeds the 500-token budget (the core guarantee)', () => {
    for (const s of secs) expect(s.tokens).toBeLessThanOrEqual(maxTokens);
  });

  it('never leaks the embedded base64 image into any section', () => {
    for (const s of secs) {
      expect(s.text).not.toContain('base64');
      expect(s.text).not.toContain('iVBORw0');
      // A real prose section is never tens of thousands of chars.
      expect(s.text.length).toBeLessThan(4000);
    }
  });

  it('loses no words — every word of the asset-stripped source survives into some section', () => {
    const source = new Set(words(stripEmbeddedAssets(raw)));
    const kept = new Set(words(secs.map((s) => s.text).join(' ')));
    const missing = [...source].filter((w) => !kept.has(w));
    expect(missing).toEqual([]);
  });

  it('every section has a token count matching its text and a breadcrumb', () => {
    for (const s of secs) {
      expect(s.tokens).toBe(countTokens(s.text));
      expect(s.text.trim().length).toBeGreaterThan(0);
    }
    // Body sections are anchored under a SECTION banner.
    const anchored = secs.filter((s) => s.headingPath.some((h) => /^SECTION\s+\d+/.test(h)));
    expect(anchored.length).toBeGreaterThan(secs.length / 2);
  });

  it('packs efficiently — the average section uses a healthy fraction of the budget', () => {
    const avg = secs.reduce((n, s) => n + s.tokens, 0) / secs.length;
    expect(avg).toBeGreaterThan(150); // not a pile of tiny slivers
  });

  it('hides no heading — every source heading appears in some section`s `headings`', () => {
    const sourceHeadings = parseUnits(raw)
      .filter((u) => u.heading)
      .map((u) => u.heading.replace(/\s+/g, ' ').replace(/[\s:;,.–—-]+$/, '').trim());
    const listed = new Set(secs.flatMap((s) => s.headings));
    const missing = sourceHeadings.filter((h) => !listed.has(h));
    expect(missing).toEqual([]);
  });

  it('fixes the inversion — "Cannabis Samples" sits under its 10.2 parent, never leads', () => {
    const cannabis = secs.find((s) => s.headings.includes('Cannabis Samples'))!;
    // The container 10.2 leads (carry-forward), not the deep #### child.
    expect(cannabis.headingPath).toEqual([
      'SECTION 10 – CANNABIS/NICOTINE COMPLIANCE',
      '10.2 Product Sample Acceptance and Handling',
    ]);
    expect(cannabis.level).toBe(2);
    // No section is titled by a deep #### heading.
    expect(secs.some((s) => ['Cannabis Samples', 'Nicotine Samples'].includes(s.title))).toBe(false);
    // `level` is depth-based everywhere — the old raw `#### `→4 bug is gone.
    for (const s of secs) {
      expect(s.level).toBe(s.headingPath.length);
      expect(s.level).toBeLessThan(4);
    }
  });

  it('every section carries source line positions in document order', () => {
    for (const s of secs) {
      expect(s.startLine).toBeGreaterThanOrEqual(1);
      expect(s.endLine).toBeGreaterThanOrEqual(s.startLine);
    }
    for (let i = 1; i < secs.length; i++) expect(secs[i].startLine).toBeGreaterThanOrEqual(secs[i - 1].startLine);
  });
});

// The two round-trips, on the two LARGEST documents we ship (~90k and ~109k chars).
// `text` is the asset-free spoken/prompt view; `raw` is the byte-exact original,
// asset lines and all. The distinction is invisible on a document with no assets —
// so it is pinned on the handbook, which carries a ~21.7k-char base64 blob, AND on
// the booklet, which carries none (there `raw`, `text` and the file are identical).
describe.each([
  { name: 'Policy Handbook', file: 'src/core/__fixtures__/Policy Hand Book Draft .md', hasAssets: true },
  { name: 'Flamingo booklet', file: 'src/core/__fixtures__/WELCOME TO FLAMINGO PLUS booklet.md', hasAssets: false },
])('$name — raw is the byte-exact round-trip', ({ file, hasAssets }) => {
  const md = readFileSync(file, 'utf8');
  const secs = splitMarkdownSections(md, { maxTokens: DEFAULT_SECTION_TOKENS });

  it('LOSSLESS: sections.map(s => s.raw).join("") reproduces the file EXACTLY', () => {
    expect(secs.map((s) => s.raw).join('')).toBe(md);
  });

  it("text stays the asset-free view: join('') === the source minus its asset lines", () => {
    expect(secs.map((s) => s.text).join('')).toBe(stripAssetLines(md));
  });

  it('raw tiles the document with no gaps or overlaps', () => {
    // Each raw picks up exactly where the previous ended, first covers the head,
    // last covers the tail — the definition of a gapless partition.
    let cursor = 0;
    for (const s of secs) {
      expect(md.startsWith(s.raw, cursor)).toBe(true);
      cursor += s.raw.length;
    }
    expect(cursor).toBe(md.length);
  });

  it("every section's text is contained verbatim in its own raw", () => {
    for (const s of secs) expect(s.raw).toContain(s.text);
  });

  it(`raw ${hasAssets ? 'CARRIES' : 'has no'} embedded asset the text dropped`, () => {
    const rawAll = secs.map((s) => s.raw).join('');
    const textAll = secs.map((s) => s.text).join('');
    if (hasAssets) {
      // The base64 blob lives in raw and only raw — proving the two views diverge
      // exactly on the asset, and that text is the safe one to narrate.
      expect(rawAll).toContain('base64');
      expect(textAll).not.toContain('base64');
      expect(rawAll.length).toBeGreaterThan(textAll.length + 20000);
    } else {
      // No assets → raw, text and the file are one and the same.
      expect(rawAll).toBe(textAll);
      expect(rawAll).toBe(md);
    }
  });
});

// Regression for the 552-slide report: the Flamingo booklet is written with
// bold used for BOTH numbered subsections AND hundreds of inline labels. Before
// the WEAK_HEADING_LEVEL fix, every label was a level-2 heading and forced its
// own section at the default hardBreakLevel:2 — 552 sections, most of them a few
// words long. The doc genuinely has ~191 numbered subsections, so a real deck is
// large — but it must reflect the SUBSECTIONS, not the labels.
describe('Flamingo booklet — bold labels do not each become a section', () => {
  const md = readFileSync('src/core/__fixtures__/WELCOME TO FLAMINGO PLUS booklet.md', 'utf8');
  const balanced = splitMarkdownSections(md, { maxTokens: 250, hardBreakLevel: 2 });

  it('produces a section count that tracks the ~191 numbered subsections, not the 700+ bold lines', () => {
    // Comfortably under the old 552, and above the subsection count (long
    // subsections still split by the token budget). The band is wide on purpose
    // — this pins "no label explosion", not an exact number.
    expect(balanced.length).toBeGreaterThan(150);
    expect(balanced.length).toBeLessThan(320);
  });

  it('is not dominated by tiny few-word sections (the label-explosion signature)', () => {
    const tiny = balanced.filter((s) => s.tokens < 40).length;
    // Was 356/552 ≈ 65% before the fix; a healthy deck is a small minority.
    expect(tiny / balanced.length).toBeLessThan(0.25);
  });

  it('coarse collapses it toward one slide per section group', () => {
    const coarse = splitMarkdownSections(md, { maxTokens: 500, hardBreakLevel: 1 });
    expect(coarse.length).toBeLessThan(balanced.length);
    expect(coarse.length).toBeLessThan(120);
  });
});
