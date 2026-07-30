# Changelog

All notable, user-facing changes to **Andy — the Drift Chrome extension** are
recorded here. This file is the single source of truth for the in-app "What's
new" panel: `scripts/gen-changelog.mjs` parses it at build time into
`src/core/changelog.generated.ts`, which ships bundled (no runtime network).

Format (parsed strictly — keep to it):

```
## [<version>] - <YYYY-MM-DD>
### <one-line headline>
- highlight one
- highlight two
```

Rules the build enforces (`bun run gen:changelog`):

- Versions are **newest-first** and strictly decreasing.
- The **top entry's version must equal `package.json`'s `version`** — so a
  release can never ship without matching notes.
- Every entry needs a headline (`###`) and at least one `-` highlight.
- A leading `## [Unreleased]` section is ignored (it has no numeric version).

<!-- Add new releases directly below this line, newest at the top. -->

## [Unreleased]
### Rebuild only applies what you changed
- Editing the script and pressing Rebuild no longer throws the deck away. Slides that still match the document keep everything: the layout, the points, the icons you picked, the colours you pinned, the pictures you placed.
- Only the narration you actually edited is re-recorded. A one-line change costs one line of synthesis instead of re-voicing the whole deck.
- Brand-new sections are the only ones written from scratch, and moving a section around costs nothing but a re-time.
- The panel tells you what a rebuild will do **before** you press it — "11 slides kept · 1 re-voiced" — and repeats what it did afterwards.
- Three scopes: keep everything (the default), let the writer redo the slides whose text changed, or rebuild the whole deck from scratch. Slides you edited by hand are never overwritten except by the last one.
- Changing the voice, speed or pacing re-records the deck, so it is never half in one voice and half in another.

### Build your own slide layout
- A new **Custom** template in the Layout tab lets you assemble an arrangement from the parts the fourteen templates are made of, instead of picking the closest one and living with the rest.
- Header: choose which of the title, headline and subhead show, put the block above the points, down either side, or centred, with or without the accent rule and a lead pictogram.
- Points: stack them, grid them, or run them across; give each one a panel, a card, or nothing; mark them with a dot, a number or an icon, beside the text or above it; set them at body, larger or display size; join them with arrows or a timeline rail; promote each point's number to a big figure.
- Start from any template — you get its shape as a starting point and edit from there, rather than a blank slide.
- Works per slide or deck-wide, with "Follow deck" to hand a slide back, and every preview is a real render, so what you compose is what the video shows.

### Slides fill their margins properly, and each one can carry its own logo
- Every layout now composes from the safe margin itself, so content sits tight to the inside edge of the frame instead of floating 70–280px below it. Titles, cards, timelines and stat panels all use the full frame.
- Centred layouts — dividers, quotes, big numbers, spotlight — are genuinely centred in the frame now, rather than sitting low with dead space above.
- The logo sits inside the safe margin. It used to hang 30px outside it on every left- or right-anchored deck, where a video player's rounded corners could clip it.
- Dragging the logo freely keeps it inside the frame too.
- Any single slide can now have its own logo — a different mark, a different corner, a different size, or no logo at all — with "Follow deck" to hand it back.

### Pick icons from the whole set, and see them on the slide straight away
- Slide icons are now chosen from a searchable browser showing all 1,700+ icons as real artwork — no more typing keywords and hoping.
- Each icon has its own slot: the slide's lead icon, plus one per point, so you can see which icon goes where and change just that one.
- A picked icon appears on the slide immediately — rebuilding the deck is no longer needed to change its iconography.
- Searching now understands concepts, not just icon names: "security" finds shield and lock, "performance" finds gauge. Automatically-chosen icons are far more accurate for the same reason.
- The picker suggests icons based on the slide's own words, and remembers the ones you've used recently.

## [0.1.15] - 2026-07-23
### Save every deck you make, and drop images onto any slide
- Presentations now auto-save to a browsable library — reopen, replay, and re-edit any past deck, even after you close the side panel or switch tabs.
- Add images and GIFs to a slide by paste, drag-and-drop, or file browse, then move, resize, and delete them right on the preview.
- Placed images render everywhere the slide does — live playback and the exported video.

## [0.1.14] - 2026-07-22
### Presentation authoring suite — reshape and re-voice any deck after you generate it
- Edit a generated deck: document outline, manual slide splitting, and gapless slide-transition timing you control.
- Rewrite narration inline, then re-voice or re-time a single slide losslessly — no full rebuild.
- New slide layouts (logo, split-column) and smarter bullet handling for dense sections.
- A "What's new" panel and update banner surface each release's highlights right in the side panel.

## [0.1.0] - 2026-07-22
### Meet Andy — your AI PR-review assistant
- Chat with Andy in a side panel on any GitHub pull request.
- An on-device scan attaches the PR's risk and call-graph context to the chat.
- Optional spoken summary and a narrated, slide-by-slide file walkthrough.
