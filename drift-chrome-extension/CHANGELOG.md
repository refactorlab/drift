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

## [0.2.1] - 2026-08-12
### A results report you can check, and 25 course themes
- The results screen now reports what a learner actually got right. The "Correct" tile was counting questions they had finished rather than questions they had answered correctly, so a run that ended by revealing the answers could still read 100%.
- Every percentage now shows the count behind it — "3 of 5" under "60%" — so the tiles, the question list and the review all say the same thing.
- Editing a question while somebody is part-way through the preview no longer wipes their answers. If the wording, the options and the right answer are unchanged, their answer stands; if you changed any of those, the report says the quiz was edited instead of quietly scoring a zero.
- Coming back to a half-finished section keeps the answers you already gave. They used to be discarded, and the section was then scored as though you had only answered the last question.
- Questions are chipped by what happened to them — answered first time, took a couple of goes, answer shown, not answered correctly, not attempted — with a line explaining each. An unanswered question used to get the same green chip as a correct one.
- "Questions you found tricky" now includes the ones you never got right, not only the ones you retried.
- The "Next question" button can no longer be used to skip a question you haven't answered.
- The record you download carries your correctness score and per-question detail, so your copy and the screen you were looking at agree.

### 25 complete themes for a course
- A new Theme tab, opened first: pick a whole look — colours, type, corner shape, answer style and how the course moves — instead of assembling one from six colour pickers. 25 of them, grouped from bright to deep to editorial.
- Two colour-blind-safe themes that don't rely on red/green to tell right from wrong, checked against the two most common kinds of colour vision.
- Your logo, background picture, text size and reduced-motion setting are never changed by a theme, so you can try them all and switch back.
- The contrast check now measures the colours the screen actually renders — a card is see-through over the backdrop, so the old check was reading a colour nobody could see — and names what's short of the mark, on every piece of text rather than two of them.
- Every theme is measured against that standard before it ships, and dark themes are properly dark: buttons keep readable labels, the panel casts a shadow rather than a white halo, and the "2 tries" chip is visible.

## [0.2.0] - 2026-08-03
### Build a training course: videos your team can't skip past
- A new "Training Course" tool alongside Text-to-speech and Presentation. Drop in your video sections, give each one its questions, and the course plays them in order — the next section stays locked until every question in the current one is answered correctly.
- Questions are yours: single-answer, multiple-answer, true/false and image questions, typed in or imported. Nothing is generated, so no model downloads, no waiting, and no invented questions to fact-check.
- Import a whole question bank in one go from the shapes questions actually arrive in, and get a fix-list for anything that didn't parse instead of a rejected file — a typo on question 61 no longer costs you the other 77.
- Sections can be an uploaded video, a YouTube or Vimeo link, or a presentation you already made in the Presentation tool. Files Chrome can't play are converted in one click rather than refused.
- Drop in captions or chapters (.vtt / .srt) — captions ride along with the course, and chapter marks split one long recording into separate sections.
- Restyle the whole thing: colours with a live contrast check, answer-option styles, question layouts, transitions and motion — previewed as the real runtime, so what you watch is what your learners get.
- Press "Start quiz with the videos" to open the finished course as a real page in a browser tab, and save it as one shareable .quiz file — videos, questions, design and any presentation section included — that someone else can open straight back into their own studio.
- Courses are kept in a library the same way decks are, and edits stage into a draft until you save, so opening one to look at it never changes it.

### Size sliders that do what they say
- Turning the bullet size down now makes bullets smaller on every layout. On dense slides it could previously make them bigger, because shrinking the text shrank the spacing and handed the slide back the room it had just saved.
- The bullet slider now moves the text on the spotlight and big-number layouts too, where it used to sit there doing nothing.
- When a size is being held down by the tier above it, the panel says so — "held at the subhead" — instead of looking like a broken slider.
- A slide's logo now keeps its distance in proportion to its own size, so a small mark no longer floats in a hole and a large one no longer crowds the title.

### Rebuild only applies what you changed
- Editing the script and pressing Rebuild no longer throws the deck away. Slides that still match the document keep everything: the layout, the points, the icons you picked, the colours you pinned, the pictures you placed.
- Only the narration you actually edited is re-recorded. A one-line change costs one line of synthesis instead of re-voicing the whole deck.
- Brand-new sections are the only ones written from scratch, and moving a section around costs nothing but a re-time.
- The panel tells you what a rebuild will do before you press it — "11 slides kept · 1 re-voiced" — and repeats what it did afterwards.
- Three scopes: keep everything (the default), let the writer redo the slides whose text changed, or rebuild the whole deck from scratch. Slides you edited by hand are never overwritten except by the last one.
- Changing the voice, speed or pacing re-records the deck, so it is never half in one voice and half in another.

### Build your own slide layout
- A new "Custom" template in the Layout tab lets you assemble an arrangement from the parts the fourteen templates are made of, instead of picking the closest one and living with the rest.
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
