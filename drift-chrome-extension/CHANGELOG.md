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

## [0.1.0] - 2026-07-22
### Meet Andy — your AI PR-review assistant
- Chat with Andy in a side panel on any GitHub pull request.
- An on-device scan attaches the PR's risk and call-graph context to the chat.
- Optional spoken summary and a narrated, slide-by-slide file walkthrough.
