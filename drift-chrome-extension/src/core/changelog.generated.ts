// AUTO-GENERATED from CHANGELOG.md by scripts/gen-changelog.mjs — DO NOT EDIT.
// Regenerate with `bun run gen:changelog` (runs automatically in `bun run build`).
// Edit CHANGELOG.md instead; it is the single source of truth.
import type { ReleaseNote } from './changelog';

/** Release notes, newest-first, baked in at build time. */
export const GENERATED_CHANGELOG: ReleaseNote[] = [
  {
    version: "0.1.15",
    date: "2026-07-23",
    title: "Save every deck you make, and drop images onto any slide",
    highlights: [
      "Presentations now auto-save to a browsable library — reopen, replay, and re-edit any past deck, even after you close the side panel or switch tabs.",
      "Add images and GIFs to a slide by paste, drag-and-drop, or file browse, then move, resize, and delete them right on the preview.",
      "Placed images render everywhere the slide does — live playback and the exported video.",
    ],
  },
  {
    version: "0.1.14",
    date: "2026-07-22",
    title: "Presentation authoring suite — reshape and re-voice any deck after you generate it",
    highlights: [
      "Edit a generated deck: document outline, manual slide splitting, and gapless slide-transition timing you control.",
      "Rewrite narration inline, then re-voice or re-time a single slide losslessly — no full rebuild.",
      "New slide layouts (logo, split-column) and smarter bullet handling for dense sections.",
      "A \"What's new\" panel and update banner surface each release's highlights right in the side panel.",
    ],
  },
  {
    version: "0.1.0",
    date: "2026-07-22",
    title: "Meet Andy — your AI PR-review assistant",
    highlights: [
      "Chat with Andy in a side panel on any GitHub pull request.",
      "An on-device scan attaches the PR's risk and call-graph context to the chat.",
      "Optional spoken summary and a narrated, slide-by-slide file walkthrough.",
    ],
  },
];
