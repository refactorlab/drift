# Quiz Studio — specification & phased implementation plan

**Status:** proposal, for sign-off · **revision 3**
**Scope:** a third Playground tool — *Training Course* — that pairs each uploaded **video
section** with its own **question set** and iterates `video → quiz → video → quiz → …` until
there are no more units, then reports. Authored inside the extension, with the quiz's
**content, theme, effects and transitions all editable**, the way the presentation suite makes
a deck editable.
**Runtime source of truth:** the `flamingo-plus-quiz.html` prototype.
**Content source of truth:** the `Onboarding Quizzes` JSON (11 quizzes, 78 questions, A–D
options, letter answers).

> ### What revision 3 changed
>
> **1. The spine is a repeating unit, and pairing is 1:1.** One video ⇄ one question set. The
> course is that pair, iterated until the units run out. This is now enforced by the type
> (`CourseUnit.video` and `.quiz` are both non-optional) and by publish-time validation —
> revision 2 allowed `quiz: null` "watch-only" sections, which contradicted the brief. §2, §5.
>
> **2. No AI and no speech synthesis. Anywhere.** The LLM question writer, the ASR transcript
> path, WebGPU gating, the brain runtime, the generation governor and every TTS touch-point are
> **deleted from the plan**, not deferred. This is a fully deterministic tool: no model
> download, no GPU requirement, no network, no confabulated questions, and nothing to review
> for hallucinations. It also removes ~3.5 days and a whole class of risk. §11.
>
> **3. Display is specified as a first-class concern.** How the iteration is shown — to the
> learner and to the author — now has its own section with wireframes, the two-level progress
> model, focus/announcement behaviour at every step, and three responsive widths. §7.
>
> Carried over from revision 2 and still load-bearing: captions (`.vtt`/`.srt`) are a
> first-class **input** (WCAG requires them anyway, and they give us the transcript with no
> model); single-file HTML inlines media only under **8 MB** because Chromium caps `data:` URLs
> at 512 MB and degrades far earlier; MOV/MKV are **not playable** by Chrome so unsupported
> containers get a one-click remux rather than a rejection; `contentVersion` is hashed into
> every record because compliance auditors ask *which version* was completed.

---

## 0 · One paragraph

A learner watches section 1's video, the video ends, section 1's quiz takes the screen, and
section 2 is unreachable until every question is answered correctly. Then section 2's video,
then section 2's quiz — and so on until the units are exhausted, at which point the results
screen reports the run. The author builds that in the extension: drop in the video sections,
give each one its questions, restyle with brand colours and motion, preview, export. The
extension opens the finished course as a real HTML page in a browser tab — running the same
runtime bytes it previewed — and exports it as a self-contained HTML file, a ZIP, or a
SCORM/cmi5 package. No model downloads, no network, no AI.

| Surface | Where | What it is |
| --- | --- | --- |
| **Studio** | side panel, `Playground → Training Course` | unit list + quiz editor + design studio + preview |
| **Player** | `chrome-extension://…/src/course/index.html` in a tab | the real course, opened from the studio |
| **Delivery** | download | single-file HTML · ZIP · SCORM 1.2/2004 · cmi5/xAPI · records |

---

## 1 · Research digest

Sourced in §18. This section exists so later decisions can point at evidence instead of taste.

### 1.1 The field

| Tool | Idea adopted | Why we don't copy it |
| --- | --- | --- |
| **H5P Interactive Video** — the de-facto open data model | Interactions are timeline objects with an **adaptivity** block: on wrong, `seekTo` a timecode + a "rewatch" button; `requireCompletion` blocks progress. Field vocabulary adopted wholesale (§5.7). | Needs a host (Moodle/WordPress/H5P.com). We need a file you can email. |
| **H5P's own accessibility log** | Documented, still-open defects: **captions hidden behind interaction overlays**; submitted answers **not announced**; **focus not trapped** in the popup. Their guidance: pause the video for every interaction, start each with an `h2`. | These are the failure modes of overlay-style in-video quizzing — the reason our quiz is a **screen**, not an overlay (§2.3). |
| **PlayPosit 3.0** | Nine interaction types, explicitly split into auto-graded vs manually graded. | A gated course cannot wait for a human grader, so only auto-gradable types ship. |
| **Vimeo interactive** | Quizzes from overlays and hotspots; MCQ / true-false / this-or-that; results at video end. | Confirms the overlay model is mainstream — and its docs are silent on gating, which is the part we need. |
| **Mindstamp** | Deepest conditional/branching logic. | Branching is out of scope; our graph is a linear chain of gated units, which is what the brief describes. |
| **Storyline 360 / Rise** | *Layers* as the model for "feedback state on top of the question"; **Test Mode**. | Desktop + licence. Our edge: authoring where the video already is, and one HTML file out. |
| **Camtasia 2026 · Descript** | Chapter markers, section title screens, reusable templates; transcript as an editing surface. | Confirms chapters ≡ our unit boundaries (§3.1 #3). |
| **iSpring · ActivePresenter 10** | One tool: record → edit → quiz → publish SCORM. | The shape we're aiming at, minus the desktop install. |
| **Blackboard Ultra progress tracking** | Per-module bar showing completed / started / unopened, with a per-item state underneath. | The two-level progress model we adopt in §7.3. |

### 1.2 Interchange standards — what to speak, and what to refuse

| Standard | What it is | Our stance |
| --- | --- | --- |
| **SCORM 1.2** | Universal, minimal: completion + score. | **Ship.** It is what the customer's LMS probably runs. |
| **SCORM 2004 4th ed.** | Adds `cmi.interactions` and time-on-task. | **Ship.** Same package, richer manifest. |
| **xAPI** | Statement stream; nuance beyond pass/fail. | **Ship**, with the **Video Profile** (§4.4) — verbs and extension IRIs pinned. |
| **cmi5** | The xAPI profile adding SCORM's launch/completion handshake. **Recommended for new content in 2026.** | **Ship first.** |
| **QTI 3.0** | 1EdTech's assessment interchange standard, with conformance validators. | **Last phase, questions only**, with the honest caveat that "many systems claim QTI and implement a subset". Our video/gating layer has no QTI representation, so it exports a *question bank*, not a course. |
| **LTI 1.3 / Deep Linking** | The LMS launches a **live tool you host**. | **Out of scope.** We produce files; we do not run a service. |
| **GIFT · Aiken · Moodle XML · CSV** | Plain-text bulk question formats. GIFT covers most types; Aiken is MCQ/true-false only; Moodle XML alone carries images. | **Import all four** (§3.4) — trivial parsers, and how question banks actually arrive. |

### 1.3 Media reality (the constraint that shapes the input contract)

- **Codecs.** H.264 plays everywhere, no exceptions. AV1 + HEVC together cover ~99.7% of
  decode; VP9 is effectively universal; HEVC now plays in Chrome without flags.
- **Containers.** `video/quicktime` (**MOV**) and **MKV** are **not playable** by Chrome's
  `<video>`. The single most likely input failure, because MOV is what a Mac screen-recording
  produces.
- **Remux is cheap and is not AI.** `mediabunny` — pure TypeScript, zero dependencies,
  tree-shakes to ~5 kB, reads MP4/MOV/WebM/MKV/HLS — remuxes to a playable container.
  Dynamically imported, so it costs nothing until someone drops a MOV.
- **`data:` URLs.** Chromium hard-caps at 512 MB and is only pleasant under a couple of MB;
  base64 adds 33% and defeats caching. Video-in-data-URI is a demo trick, not a format.
- **LMS packaging.** Best practice is to **host video outside the package**; some platforms cap
  a single bundled video at 100 MB; 720p H.264/AAC is plenty for training video.
- **Writing big files is already solved here.** `core/saveFile.ts` uses `showSaveFilePicker()`
  + `createWritable()` (streams to disk, flat memory) with a `chrome.downloads` fallback, and
  `fflate@0.8.3` ships streaming `Zip`/`ZipPassThrough` — so a multi-GB package never has to
  fit in RAM (§4.6).

### 1.4 Assessment quality

- **Mastery quizzing** (keep going, with feedback, until perfect) is evidence-backed — which is
  lucky, because it is what the brief asks for. Consequence: *everyone finishes at 100%*, so
  the meaningful number is **first-attempt accuracy** (§8.6).
- **Immediate corrective feedback** beats delayed when you cannot guarantee the learner will
  read a later report — true of a video course.
- **Three options ≈ four.** Most 4-option MCQs have only two functioning distractors; the
  three-option format performs comparably while being faster to answer and to write. A
  distractor chosen by **<5%** of learners is non-functional. → the editor allows **2–6 options
  and never pads to four**.
- **Item analysis** is the standard quality lens: difficulty index *p*, discrimination index
  *D*, point-biserial, distractor efficiency, KR-20 — read together, not individually (§12.3).
  This is arithmetic over recorded answers, not inference; it stays.

### 1.5 Accessibility (WCAG 2.2 AA) — requirements, not preferences

**Quiz:** options are a `fieldset`+`legend` radiogroup; Tab between questions, arrows within
options; **never auto-advance on selection**; focus ring meets 2.2 size/contrast; feedback via
`aria-live`; prefer MCQ over drag/matrix. **Video:** synchronised captions are required for
prerecorded audio (1.2.2); audio description or a full text alternative for time-based media
(1.2.3/1.2.5); a keyboard-operable player with labelled controls; no autoplay with sound;
nothing flashing >3×/second — **which constrains our own feedback flash** (§6.3).
Auto-generated captions do not meet the accuracy bar, which is a second reason this tool
imports captions rather than generating them.

### 1.6 Progress display (grounding for §7)

- A **stepper/rail** with a "you are here" marker and checkmarks on completed steps is the
  standard way to communicate *scope* plus *position* in a linear multi-step process.
  Horizontal reads best on wide screens; vertical suits long lists and narrow ones — so the
  rail's orientation is a breakpoint decision, not a style one.
- **Determinate** indicators (a known total) measurably reduce anxiety and abandonment; people
  wait ~3× longer with a moving bar than without. A quiz where the learner cannot see how many
  questions remain is a quiz people quit.
- Two-level progress (module-level plus item-level within it) is the established LMS pattern
  and maps exactly onto unit ⇄ question.

### 1.7 Compliance records (the customer is a regulated retailer)

Regulators expect complete, exportable records with timestamps and **version history** — proof
of *which content version* each person completed. Expected fields: learner identity, course
title, completion date/time, score, content version, attestation. Retention runs 3–6 years.
→ §12 makes records an export target; §5.1 puts a `contentVersion` hash in the model.

---

## 2 · Product definition

### 2.1 The spine: a repeating video-quiz unit

The course is **one repeating pair**, iterated:

```
        ┌──────────────── repeat until no units remain ────────────────┐
        │                                                              │
Cover ──┼─▶ Unit i · VIDEO  ──ends──▶  Unit i · QUIZ  ──all correct──▶─┼──▶ Results
        │        ▲                          │                          │
        │        └──── "Rewatch 04:12" ─────┘  (on a wrong answer)     │
        └──────────────────────────────────────────────────────────────┘
```

**The pairing rule, stated once and enforced everywhere:** *one video has one question set.*

- A unit is `{ video, quiz }`. Both are required — the type has no `null` for either.
- Units are ordered; the order is the course.
- The loop's exit condition is "no unit at index i+1". There is no other way out.
- Question sets are **not** shared between units, and a unit never has two quizzes. If the same
  question belongs in two units, it is duplicated deliberately by the author (with a warning),
  because a shared reference would make "which unit was this answered in?" unanswerable in the
  record — the exact thing a compliance auditor asks.

A unit's video may be its **own file** or a **clip of a longer file** (§5.2) — both produce the
same model, so "upload 5 section files" and "upload one 40-minute recording and mark 5
chapters" converge on the same structure.

### 2.2 Validation of the pairing

Because the pairing is the product, its violations are first-class errors, surfaced in the
studio and blocking **export only** (never blocking authoring — you must be allowed to be
half-finished):

| Condition | Studio | Export |
| --- | --- | --- |
| unit has a video, no questions | `! 0Q` chip on the row, listed in the readiness panel | **blocked**, with the unit named |
| unit has questions, no video | `! no video` chip | **blocked** |
| video present but unplayable | `! unplayable` + Convert action | **blocked** |
| unit has a question with no correct answer | inline row error | **blocked** |
| unit has no captions | `CC` chip absent + a WCAG note | **warned**, not blocked (the author may own that risk) |
| zero units | empty state | **blocked** |

### 2.3 Why the quiz is a screen, not an overlay

An in-video overlay (question panel drawn over the paused frame) is the mainstream pattern —
and H5P's own accessibility log shows what it costs: interaction overlays **cover the caption
band**, and focus is **not trapped** inside the popup. Since captions are a WCAG requirement
for this content, an overlay that hides them trades one compliance obligation for another.

So: the video ends, and a **full screen replaces the player**. Nothing overlaps captions,
focus moves cleanly to the quiz's heading, and the "pause the video for every interaction"
guidance is satisfied by construction. This is also what the prototype already does, and what
the brief describes.

`Question.cue` still exists and is still worth authoring: it is where the answer is spoken, and
it powers **"Rewatch 04:12 →"** after a wrong answer (H5P's `adaptivity.wrong.seekTo`) — the
highest-value idea the field has that the prototype lacks.

### 2.4 Non-goals — with the no-AI rule as the headline

**No AI, no LLM, no speech synthesis, no speech recognition, no model downloads, no GPU
requirement.** Not deferred — excluded. What that buys, and why it is a feature rather than a
compromise:

- **Instant.** No 90 MB model fetch before the first useful click.
- **Deterministic.** The same course always produces the same output; nothing to re-review
  because a model changed.
- **Trustworthy.** A generated distractor that is subtly wrong in a *compliance* quiz is a
  liability. Every question here was written or approved by a person by construction.
- **Offline and private by default.** Nothing to send anywhere; no key, no quota, no endpoint.
- **Cheap to test.** No fake brain, no WebGPU harness — the whole pipeline is pure functions.

Also out of scope: video trimming beyond in/out marks; branching; live multiplayer quizzing;
server-side grading; hosting anything; LTI; YouTube/Vimeo-gated playback (adapter stub only);
randomised draws from a bank; audio narration of questions (the video carries its own audio —
there is no TTS anywhere in this tool).

---

## 3 · INPUTS — the complete contract

### 3.1 Input matrix

| # | Input | Accepted | Required? | Where it lands | On failure |
| --- | --- | --- | --- | --- | --- |
| 1 | **Video** (one per unit) | `.mp4` (H.264/AAC — the default), `.webm` (VP9/VP8/AV1/Opus), `.m4v`; **`.mov`/`.mkv` accepted then remuxed** | **yes** — a unit without one cannot export | `media` store (IndexedDB Blob) + `VideoRef` | probe fails → offer **Convert** → still fails → keep the unit, mark `unplayable`, never lose its questions |
| 2 | **Questions** (one set per unit) | **`quiz-bank.json`** (the supplied shape), `course.json`, **CSV**, **GIFT**, **Aiken**, **Moodle XML**, plain text (`Q:`/`A)` heuristic), or typed in | **yes** — ≥1 question per unit | `CourseUnit.quiz.questions` | per-item problems land in a fix-list; a 78-question paste never fails wholesale |
| 3 | **Captions / transcript** | `.vtt` (**preferred**), `.srt`, `.txt`, `.json` (our transcript shape) | strongly recommended — **WCAG requires captions** | `unit.captions` + derived `transcript` | malformed cue → skipped and reported; the rest imports |
| 4 | **Chapters** (split one video into units) | `.vtt` with `kind=chapters`, a pasted timestamp list (`04:12 Title`), or manual marks | optional | creates units with `clip` ranges | unparseable line reported, not fatal |
| 5 | **Branding** | logo `.svg`/`.png`/`.jpg` (or clipboard paste), background image, 3–7 hex colours, a font choice, optional `.woff2` to embed | optional | `CourseTheme` | contrast under 4.5:1 → warned with the measured ratio |
| 6 | **Course package** | a previously exported `.zip` or `course.json` | optional | full round-trip re-open | a newer payload version → refuse, naming both versions; never partially load |
| 7 | **Poster** | grabbed from the video, or uploaded | optional | `poster` data URI | falls back to a frame at `clip.start + 1s` |

Mapping inputs to units is explicit, never guessed:

- **Multi-file drop** → files sorted by name, one unit each, in that order; the author can
  reorder. A numeric prefix (`01-…`, `02-…`) is respected as the intended order.
- **One file + chapters** → one unit per chapter, `clip` from chapter *n* to *n+1*.
- **Question import into N units** → a `quiz-bank.json` with 11 quizzes offers to map quiz *k*
  → unit *k* (shown as a side-by-side mapping table before it commits, because a silent
  off-by-one here would be invisible and disastrous).

### 3.2 Video validation — probe, don't guess

A MIME allowlist is wrong twice: `video/quicktime` is *sometimes* really H.264/MP4, and a
`.mp4` extension guarantees nothing. So the pipeline is empirical:

```
file
 └─ 1. cheap gate:  size, extension, non-zero
 └─ 2. metadata probe: attach to a detached <video>, await `loadedmetadata`
        ├─ ok  → duration, width, height, audio-track presence, poster frame
        └─ no  → 3. decode probe: seek to 1 s, require a paintable frame
                    ├─ ok  → accept
                    └─ no  → 4. offer Convert (mediabunny remux → MP4/H.264 or WebM)
                                ├─ ok  → replace the Blob, re-probe, accept
                                └─ no  → reject, naming the container/codec actually found
```

Warnings (never blocks): >100 MB (LMS bundling limit) · >1080p (needless here) · no audio track
· >30 min (a unit that long should probably be split).

### 3.3 Caption/transcript parsing

`core/captions.ts` (pure): `parseVtt`, `parseSrt`, `toTranscript`, `serialiseVtt`.

- VTT and SRT both → `TranscriptSegment[]` (`{ index, start, end, text, raw }`) — the **same
  type `core/ttsBatch` already exports**, so the existing tooling consumes it unchanged. (The
  type is reused; no TTS code is.)
- Cue settings, positioning, voice spans and `X-TIMESTAMP-MAP` are preserved on `raw` so a
  re-serialise round-trips — the byte-exact-`raw` discipline the markdown sections already use.
- A plain `.txt` becomes one untimed segment, and anything needing timings then degrades
  explicitly rather than inventing them.
- Captions export as `media/unit-01.vtt` wired with `<track kind="captions" default>`,
  satisfying WCAG 1.2.2 by construction, and they are the surface the author clicks to set a
  question's `cue`.

### 3.4 Question import — six formats, one target

`core/quizImport.ts` (pure). Every parser returns `{ quizzes, problems }`; nothing throws.

| Format | Notes |
| --- | --- |
| **`quiz-bank.json`** (the supplied shape) | Letter-keyed options + letter answer. **Must round-trip deep-equal** — the contract test. |
| **`course.json`** | Our full model: units, video refs, theme, gating. |
| **CSV** | Header-detected `question, a, b, c, d, answer, explanation?, cue?`; delimiter and quoting sniffed. |
| **GIFT** | Moodle's text format: `{=correct ~wrong}`, `#feedback`, MCQ / true-false / short answer. |
| **Aiken** | `A. option` lines + `ANSWER: C`. MCQ and true-false only; trivial and very common. |
| **Moodle XML** | The only plain format carrying images; text + `<img>` refs imported. |

Problems reported (never fatal): no correct answer · answer letter with no matching option ·
<2 or >6 options · duplicate option text · empty prompt · prompt >240 chars · option >180 chars
(measured against the prototype's card, which breaks past ~4 lines) · duplicate question
(normalised prompt) · `cue` outside the unit's clip · **a quiz mapped to no unit**.

### 3.5 Not accepted in v1

`.h5p` archives (a whole runtime, not a data file); PowerPoint/PDF as a video source (that is
the presentation tool's job, and a deck already exports to video); SCORM packages as input;
YouTube/Vimeo URLs for **gated** units (§8.4).

---

## 4 · OUTPUTS — the complete contract

### 4.1 Output matrix

| # | Output | Contents | Use it when | Constraint |
| --- | --- | --- | --- | --- |
| 1 | **ZIP package** (default) | `index.html` · `assets/runtime.js` · `assets/course.css` · `course.json` · `media/unit-NN.mp4` + `.vtt` · `poster/…` · `README.txt` | the normal answer; runs from `file://`, any static host, a shared drive | media **stored, not deflated** (already compressed); written as a **stream** to disk, so size is bounded by disk, not RAM |
| 2 | **Single-file HTML** | one `.html`: inlined CSS + runtime + `course.json`; media inlined **only under 8 MB total**, else left as `url` refs | email; a course whose video lives on a CDN | Chromium caps `data:` at 512 MB and degrades early — above 8 MB the option is **disabled with the measured size shown** |
| 3 | **SCORM 1.2** | ZIP + `imsmanifest.xml` + API wrapper | the LMS you actually have | `cmi.core.lesson_status` + `score.raw` |
| 4 | **SCORM 2004 4th ed.** | as above + `cmi.interactions.n.*` | a modern LMS wanting per-question detail | `completion_status`, `success_status`, `completionThreshold` |
| 5 | **cmi5 package** | ZIP + `cmi5.xml` AU + xAPI forwarder | **new builds — the 2026 recommendation** | `moveOn = CompletedAndPassed` |
| 6 | **xAPI statement log** | `statements.json` (+ live POST if an LRS is configured) | analytics beyond pass/fail | includes the **Video Profile** (§4.4) |
| 7 | **Records CSV/JSON** | one row per learner-attempt: identity, course, **contentVersion**, started/finished, firstTryScore, completionScore, per-unit and per-question detail, attestation | compliance audit | fields per §1.7 |
| 8 | **`course.json`** | the model alone | version control, hand-editing, re-import | round-trips |
| 9 | **`quiz-bank.json`** | the supplied author format | hand-off to whoever writes the questions | round-trips deep-equal |
| 10 | **QTI 3.0** (last phase) | `assessmentItem` XML per question + manifest | an LMS that really reads QTI | **questions only** — gating/video have no QTI representation; said in the UI, not just here |
| 11 | **Captions** | `media/unit-NN.vtt` | whenever captions exist | WCAG 1.2.2 |

### 4.2 What the export always guarantees

1. **Byte-identical runtime.** The `runtime.js` in the package is the artefact the preview ran;
   a test hashes both and compares (§6.1).
2. **Zero network at play time.** Asserted by loading the package's `index.html` with the
   network blocked. No CDN, no font fetch, no beacon unless an LRS was configured.
3. **Re-importable.** `import(export(course))` deep-equals `course`.
4. **No `eval`, no inline handlers.** The emitted page would pass a strict CSP review even
   though it does not have to.
5. **Deterministic.** Same course + options → same bytes (stable key order; the build stamp
   lives only in `course.json`).
6. **Complete.** Export is refused unless every unit satisfies §2.2 — a package that stops
   working at unit 4 is worse than a failed export.

### 4.3 SCORM / cmi5 mapping

| Ours | SCORM 1.2 | SCORM 2004 | cmi5 / xAPI |
| --- | --- | --- | --- |
| every unit finished | `lesson_status=completed` | `completion_status=completed` | `completed` statement |
| `firstTryScore ≥ passMark` | `lesson_status=passed` | `success_status=passed` | `passed` + `result.score.scaled` |
| `firstTryScore` | `score.raw` (0–100) | `score.scaled` (0–1) | `result.score.scaled` |
| per question | — | `cmi.interactions.n` (`type=choice`, `student_response`, `result`, `latency`) | `answered` per attempt |
| per unit | — | one `cmi.objectives.n` per unit | `completed` per unit activity |
| `contentVersion` | `cmi.launch_data` | `cmi.launch_data` | `context.extensions[…/contentVersion]` |
| time on task | `session_time` | `cmi.session_time` | `result.duration` (ISO 8601) |

### 4.4 xAPI — pinned verbs and extensions

Quiz statements use `answered` / `passed` / `completed`. Video statements follow the **ADL xAPI
Video Profile**, pinned here so the implementation cannot drift:

- **Verbs** — `initialized` (`http://adlnet.gov/expapi/verbs/initialized`), `played`
  (`https://w3id.org/xapi/video/verbs/played`), `paused` (`…/video/verbs/paused`), `seeked`
  (`…/video/verbs/seeked`), `interacted` (`http://adlnet.gov/expapi/verbs/interacted`),
  `completed`, `terminated`.
- **Result** extensions — `…/video/extensions/time` (played, paused, terminated, interacted,
  completed); `time-from` + `time-to` (**required** on seeked); `progress` and
  `played-segments` (**required** on paused, terminated, completed).
- **Context** extensions — `length` (initialized, paused, terminated, completed);
  `completion-threshold` (required whenever < 1); `session-id` (recommended); optional
  `cc-subtitle-enabled`, `cc-subtitle-lang`, `speed`, `volume`, `full-screen`, `frame-rate`,
  `quality`, `screen-size`, `video-playback-size`, `track`, `user-agent`.
- `completed` additionally requires `result.completion = true` and an ISO-8601
  `result.duration`.

`played-segments` is what makes "did they watch it, or scrub past it?" answerable — the question
a compliance auditor asks.

### 4.5 Video delivery: three strategies, chosen at export

| Strategy | Emits | When |
| --- | --- | --- |
| **Bundled** (default) | `media/*.mp4` in the package | ≤ ~100 MB/file, ≤ ~500 MB total |
| **External URL** | `course.json` keeps `{kind:'url'}`; no media in the package | the video already lives on a CDN/LMS — the LMS best practice |
| **Inlined** | `data:` URI in a single HTML | total < 8 MB |

The panel shows the live computed size for each and disables what does not apply, **with the
number that disqualified it**. No silent truncation.

### 4.6 Writing large packages

`showSaveFilePicker()` → `createWritable()` gives a disk-backed sink; `fflate`'s streaming `Zip`
+ `ZipPassThrough` feeds it entry by entry, so memory stays flat at any package size. Two
consequences:

- **User activation.** The picker must be called with no prior `await` — the rule
  `core/saveFile.ts` documents in capitals. So the sequence is *pick the file first, then
  compute*, not the reverse.
- **A new sibling helper.** `saveFile.ts` writes one payload; streaming needs
  `saveStreamedFile({ suggestedName, mime, produce(sink) })` with the same `chrome.downloads`
  fallback — and when only the fallback exists, a hard size ceiling applies and is stated.

---

## 5 · Data model

New pure module **`src/core/quizCourse.ts`** — types, defaults, validation. No React, no DOM,
no `chrome.*`. Mirrors how `presentation.ts` owns the deck model.

### 5.1 Course

```ts
export interface QuizCourse {
  id: string;
  version: number;                 // COURSE_PAYLOAD_VERSION
  /** Content hash over the authored substance (units, questions, gating, theme). Stamped
   *  into every record so an auditor can prove WHICH version was taken. Recomputed on save;
   *  a cosmetic-only edit that moves it is a bug with a test against it. */
  contentVersion: string;
  title: string;
  subtitle?: string;
  /** THE SPINE. Ordered; each entry is one video paired with one question set. */
  units: CourseUnit[];
  theme: CourseTheme;              // §6
  gating: GatingPolicy;            // course default; a unit may override
  cover: CoverSpec;
  results: ResultsSpec;
  display: DisplaySpec;            // §7 — how the iteration is shown
  attestation?: { required: boolean; text: string };
  l10n: Record<string, string>;    // every runtime string
  locale: string;
}
```

### 5.2 Unit — the pair

```ts
export interface CourseUnit {
  id: string;
  /** Display index is positional; this is the stable identity for records. */
  title: string;                    // "Brand Foundation & Mission"
  eyebrow?: string;                 // "Section 2" — defaults to the position
  /** REQUIRED. A unit is a video plus its questions; neither half is optional. */
  video: VideoRef;
  /** Where this unit sits inside the video. Absent = the whole file. */
  clip?: { start: number; end: number };
  /** REQUIRED, and must hold ≥1 question to export. */
  quiz: Quiz;
  captions?: CaptionTrack;
  transcript?: TranscriptSegment[];
  poster?: string;
  /** Fraction of the clip counting as watched. Feeds xAPI completion-threshold. */
  completionThreshold?: number;     // default 0.95
}
```

**Why `clip` survives the 1:1 rule.** The rule is one video *per unit*, not one *file* per unit.
A 40-minute recording marked into five chapters yields five units, each with its own question
set, each pointing at the same `mediaId` with a different `clip`. The learner cannot tell the
difference, the record cannot tell the difference, and the author gets to work the way their
source material actually arrived. (Same discipline as `slideTimeline.ts`: one partition,
several ways to edit it.)

### 5.3 Quiz and Question

```ts
export interface Quiz {
  id: string;
  topic: string;                    // usually mirrors the unit title
  questions: Question[];            // ≥1 to export
  gating?: Partial<GatingPolicy>;
  intro?: { eyebrow?: string; body?: string };   // the prototype's "Before you continue…"
}

export type Question = SingleChoice | TrueFalse | MultiSelect;   // auto-gradable only

interface QuestionBase {
  id: string;
  prompt: string;
  /** Where in this unit's video the answer is given. Powers "Rewatch 04:12". */
  cue?: { start: number; end: number };
  explanation?: string;             // the teaching moment, shown once closed
  points?: number;                  // default 1
  overrides?: QuestionOverrides;    // §6.4
}

export interface SingleChoice extends QuestionBase {
  kind: 'single';
  options: string[];                // 2–6. NEVER padded to four (§1.4).
  correct: number;                  // index — see below
  shuffle?: boolean;
}
```

**Index, not letter.** The supplied JSON keys options by letter (`"answer": "C"`). A letter is a
*position*, and the moment options shuffle the letter is a lie. The model stores an index (as
the prototype does); letter↔index conversion happens **once, at the import boundary**. The
exporter writes letters back for the human-readable format.

### 5.4 Gating

```ts
export interface GatingPolicy {
  requireCorrect: boolean;        // default true — the brief
  lockWrongOptions: boolean;      // default true — the prototype disables a wrong pick
  revealAfterAttempts: number;    // 0 = never; else show the answer and let them pass
  rewatchOnWrong: boolean;        // default true — H5P's adaptivity.wrong.seekTo
  shuffleOptions: boolean;        // default false
  shuffleQuestions: boolean;      // default false
  videoSeek: 'free' | 'watched-only' | 'locked';   // default 'watched-only'
  passMark: number;               // on firstTryScore, 0–100, default 80
  maxAttemptsPerQuestion: number; // 0 = unlimited
  /** May a learner revisit a completed unit? Read-only replay, never re-scored. */
  allowReplay: boolean;           // default true
}
```

`'watched-only'` — rewind freely, never fast-forward past your high-water mark — is the honest
middle: `locked` provokes rage-quitting, `free` makes the gate theatre.

### 5.5 Media reference

```ts
export type VideoRef =
  | { kind: 'stored'; mediaId: string; name: string; mime: string; bytes: number;
      duration: number; width: number; height: number; codec?: string; hasAudio: boolean }
  | { kind: 'url'; src: string; duration?: number }
  | { kind: 'embed'; provider: 'youtube' | 'vimeo'; id: string };   // declared, not v1
```

Never bytes: the Blob lives in IndexedDB, so the model stays a few KB and draft-autosave stays
cheap. Several units may share one `mediaId` (the chaptered case), so media is **ref-counted**.
`embed` is declared but unimplemented — gating a YouTube iframe cannot guarantee "finished", and
a skippable gate is worse than none. The `PlaybackAdapter` interface (§8.4) exists from day one
so adding it later is an addition, not surgery.

### 5.6 Results

```ts
export interface UnitResult {
  unitId: string;
  watched: { progress: number; playedSegments: string; rewatches: number };
  quiz: {
    firstTryScore: number;      // % right first attempt — the real signal, drives passMark
    completionScore: number;    // % completed (≈100 under requireCorrect) — LMS completion
    attempts: number[];         // clicks-to-correct per question (the prototype's array)
    durationMs: number;
    perQuestion: Array<{ id: string; attempts: number; firstTry: boolean; msToAnswer: number;
                         chosen: number[]; rewatched: boolean }>;
  };
}
export interface CourseRecord {
  courseId: string; contentVersion: string; title: string;
  learner?: { id?: string; name?: string; email?: string };  // from cmi5/SCORM launch, else anonymous
  startedAt: number; finishedAt: number;
  firstTryScore: number; completionScore: number; passed: boolean;
  units: UnitResult[];        // one entry per unit, in course order
  attestedAt?: number;
}
```

One `UnitResult` per unit, in order — so the record mirrors the spine, and "how did they do on
section 6?" is a lookup rather than a join.

### 5.7 H5P field alignment

| H5P Interactive Video | Ours |
| --- | --- |
| `interactions[].duration.{from,to}` | `Question.cue` |
| `interactions[].pause` | implicit `true` (the quiz takes the screen) |
| `interactions[].action` (library) | `Question.kind` (`H5P.MultiChoice` → `single`) |
| `adaptivity.wrong.seekTo` | `cue.start` + `gating.rewatchOnWrong` |
| `adaptivity.wrong.message` / `seekLabel` | `l10n.rewatch*` |
| `adaptivity.requireCompletion` | `gating.requireCorrect` |
| `assets.bookmarks[].{time,label}` | `CourseUnit.{clip.start,title}` — chapters ≡ units |
| `assets.endscreens[]` | `ResultsSpec` |
| `override.*` | `GatingPolicy` |

---

## 6 · Theme, effects and transitions

The brief: *"effects and transitions must be editable also (like the idea of the
presentation)."* We reuse the deck's **vocabulary and authoring model**, not its renderer.

### 6.1 One runtime, two hosts — and it is DOM

`slideRender` draws to a canvas because it must emit video frames. A quiz is interactive: real
focus, real radio semantics, real screen-reader output. Canvas cannot do those accessibly. **So
the quiz runtime is DOM + CSS.**

That raises the risk this codebase fights hardest — *the preview lying about the export*. Same
answer as the deck: **exactly one runtime.**

```
core/quizRuntime.ts   framework-free, mounts into an HTMLElement. No React, no chrome.*.
core/quizStyles.ts    theme → CSS custom properties + one stylesheet string.
      ├─ studio preview : mounted directly into a <div> in the side panel
      ├─ course player  : mounted by src/course/main.ts in a full tab
      └─ export         : the SAME compiled file, inlined
```

The exporter fetches **its own extension asset**
(`chrome.runtime.getURL('course/quiz-runtime.js')`) and inlines the text — MV3-legal (a local
asset, not remote code), and the exported page provably runs what was previewed.
`verify:assets` (the script exists) asserts the artefact ships.

**Corollary:** the in-extension preview may **not** be an `srcdoc` iframe with inline
`<script>` — extension CSP (`script-src 'self'`) blocks it. Direct mount.

### 6.2 Theme = the prototype's `:root`, promoted to data

```ts
export interface CourseTheme {
  presetId: string;                 // reuse THEME_PRESETS ids where the palette fits
  brand: string;                    // --brand        #D6006E
  brandStrong: string;              // --brand-strong (derived; overridable)
  ink: string; inkSoft: string;
  surface: string;                  // --card / --panel
  success: string; danger: string;
  backdrop: BackdropSpec;           // gradient stops + optional radial highlight
  fontStack: string;                // system-safe stacks only (§6.6)
  radius: number; radiusSm: number;
  logo: { image: string | null; text: string; scale: number };
  motion: CourseMotion;
}
```

Colour derivation and contrast use `core/export/color.ts`, already in the tree. **Contrast is
validated, not trusted:** a `DesignCheckPanel`-style report flags any pair under 4.5:1 with the
measured ratio.

### 6.3 Motion — the deck's vocabulary in CSS

```ts
export interface CourseMotion {
  screenTransition: TransitionSetting;  // reuse slideTransitions' union incl. 'auto'
  reveal: RevealMode;                   // reuse slideTheme's; 'narration' collapses to 'stagger'
  staggerMs: number;                    // prototype: 160 + i*90
  spring: SpringConfig;                 // reuse slideTheme's
  feedback: FeedbackFx;                 // 'flash' | 'ring' | 'flash+ring' | 'shake' | 'none'
  celebration: 'trophy-pop' | 'confetti' | 'none';
  reduceMotion: boolean;                // author-side; the media query always wins
}
```

New pure module **`core/quizMotion.ts`**: `TransitionType → keyframes + duration`,
`SpringConfig → cubic-bezier` (WAAPI spring where available), `RevealMode + staggerMs →
per-element delay`. Unit-tested by asserting the emitted CSS text, so motion is testable without
a browser — the trick `slideTransitions.ts` already uses.

`RevealMode: 'narration'` exists in the deck because bullets land on spoken cues. **There is no
narration here** (no TTS), so it collapses to `'stagger'` at resolve time rather than being
offered and silently doing nothing.

**What does not transfer.** `slideTransitions` prices a transition against the slide's
on-screen time (`MAX_TRANSITION_SHARE`) because a slide has a known lifespan. A quiz screen
lives until the learner acts, so the budget rule is replaced by three hard rules:

1. **Ceilings.** Screen transition ≤ **450 ms**; the whole option stagger ≤ **700 ms**.
2. **Never block input.** Options are focusable and answerable from frame 1. Entrance animation
   is `opacity`/`transform` only — never `pointer-events: none`.
3. **Flash rate.** WCAG forbids >3 flashes/second. The prototype's pulse is a single ~0.72 s
   event, which is compliant; the studio therefore **cannot** expose a repeat count, and
   `feedback` is one-shot by construction.

`'auto'` picks by screen kind — cover → `fade-zoom`, **video → `none`** (motion over the first
video frame reads as a dropped frame), quiz → `slide-up`, results → `zoom-in` — plus rotation by
unit index. Deterministic, seeded by index, so preview == export.

### 6.4 Per-question overrides

Mirrors `Slide.overrides`, including the "Follow course" clearing affordance:

```ts
export interface QuestionOverrides {
  brand?: string; ink?: string; surface?: string;
  screenTransition?: TransitionSetting;
  reveal?: RevealMode; staggerMs?: number; spring?: SpringConfig;
  feedback?: FeedbackFx;
}
```

One resolution point — `resolveQuestionStyle(question, unit, theme)` — the same single-merge
discipline as `resolveSlideStyle`, so a per-question value cannot diverge between preview and
export. A **unit-level** override tier sits between question and course, so "section 4 is the
compliance section and looks different" is one edit rather than eight.

### 6.5 Reduced motion is a floor

`@media (prefers-reduced-motion: reduce)` collapses every animation and kills the flash overlay
(the prototype already does this — keep it verbatim). `reduceMotion: true` does the same
unconditionally. **No author setting can re-enable motion for a user who asked for less**, and
the toggle says so once.

### 6.6 Fonts: system stacks by default

Exports frequently run from `file://` or an offline LMS, where a remote font fails or hangs.
`FONT_CHOICES` is filtered to system-safe stacks — the prototype's
`"Helvetica Neue", Helvetica, Arial, "Segoe UI", Roboto, sans-serif` is exactly right.
Embedding a `.woff2` is an explicit opt-in with the byte cost shown.

---

## 7 · DISPLAY — how the iteration is shown

The brief asks this explicitly, so it gets its own section. Two audiences (learner, author) and
one rule: **the learner must always know which unit they are in, how many remain, and that the
quiz belongs to the video they just watched.**

### 7.1 The five screen kinds

```
COVER ─────────────────────────────────────────────────────────────────────────
┌──────────────────────────────────────────────────────────────────────────────┐
│  ●logo                                                                       │
│  Onboarding                              ┌────────────────────────────────┐  │
│  Training                                │ ● 6 sections · video + quiz    │  │
│  ━━━━                                    │ ● One correct answer to advance│  │
│  BEFORE YOU START — each section's quiz  │ ● ~34 min total                │  │
│  must be passed before the next video.   └────────────────────────────────┘  │
│  [ Start training → ]   6 sections · 47 questions · ~34 min                  │
└──────────────────────────────────────────────────────────────────────────────┘

VIDEO (unit i) ────────────────────────────────────────────────────────────────
┌──────────────────────────────────────────────────────────────────────────────┐
│ ●logo  Flamingo+          SECTION 3 OF 6 · Role & Standards        ⌄ Contents│
│ ●━━━━━━●━━━━━━◉━━━━━━○━━━━━━○━━━━━━○      ← the UNIT RAIL (§7.2)             │
│ ┌──────────────────────────────────────────────────────────────────────────┐ │
│ │                                                                          │ │
│ │                        [ video, 16:9, captions on ]                      │ │
│ │                                                                          │ │
│ │  ▶ ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━╋┈┈┈┈┈┈┈┈  04:12 / 06:30  CC │ │
│ └──────────────────────────────────────────────────────────────────────────┘ │
│  Watch to the end — 8 questions follow.                    [ Skip to quiz ]* │
└──────────────────────────────────────────────────────────────────────────────┘
      * present only when gating.videoSeek === 'free'

QUIZ (unit i) ─────────────────────────────────────────────────────────────────
┌──────────────────────────────────────────────────────────────────────────────┐
│ ●logo  Flamingo+          SECTION 3 OF 6 · Role & Standards        ⌄ Contents│
│ ●━━━━━━●━━━━━━◉━━━━━━○━━━━━━○━━━━━━○                                        │
│ ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━┈┈┈┈┈┈┈┈┈┈┈┈┈┈  ← QUESTION bar (this quiz)    │
│ ┌──────────────────────────────────────────────────────────────────────────┐ │
│ │ QUESTION 3 OF 8                                                          │ │
│ │ What official job title is given to team members?                        │ │
│ │  ┌────────────────────────────────────────────────────────────────────┐  │ │
│ │  │ (A) Product Consultant                                             │  │ │
│ │  │ (B) Experience Specialist                                          │  │ │
│ │  │ (C) Sales Ambassador                                               │  │ │
│ │  └────────────────────────────────────────────────────────────────────┘  │ │
│ │  Not quite — try another answer.     [ ↻ Rewatch 04:12 ] [ Check answer ]│ │
│ └──────────────────────────────────────────────────────────────────────────┘ │
└──────────────────────────────────────────────────────────────────────────────┘

UNIT COMPLETE (the beat between units) ────────────────────────────────────────
┌──────────────────────────────────────────────────────────────────────────────┐
│                                ✓                                             │
│                     Section 3 complete — 7 of 8 first try                    │
│                     Up next · Section 4: Onboarding & Policy                 │
│                            [ Next video → ]                                  │
│  ●━━━━━━●━━━━━━●━━━━━━◉━━━━━━○━━━━━━○                                        │
└──────────────────────────────────────────────────────────────────────────────┘

RESULTS ───────────────────────────────────────────────────────────────────────
  the prototype's screen, per-unit: stats · attempts-per-question chips ·
  review of the tricky ones · attestation · [ Download my record ] · handoff
```

### 7.2 The unit rail — the one element that makes the loop legible

A stepper is the standard way to convey scope + position in a linear process, and a
"you-are-here" marker plus checkmarks on completed steps is what makes it readable at a glance.

- **States:** `●` done · `◉` current · `○` locked. Locked steps are **not** links; a done step
  is a link when `allowReplay` (replay is read-only and never re-scored).
- **One dot per unit** — never per question. The rail answers "where am I in the course"; the
  bar below answers "where am I in this quiz". Conflating them is how learners lose the plot.
- **Orientation is a breakpoint decision**, per §1.6: horizontal above 768 px, and below that it
  collapses to `Section 3 of 6` plus a thin determinate bar, with the full rail behind the
  `⌄ Contents` disclosure. Never a horizontally-scrolling rail — beyond ~8 units even the wide
  layout switches to `3 / 12` + bar.
- **Semantics:** `<ol>` with `aria-label="Course sections"`, `aria-current="step"` on the
  current unit, and each item's accessible name carrying its state
  (`"Section 3 of 6, Role and Standards, current"`).
- The rail **persists across the video and quiz screens of a unit** — that continuity is what
  communicates "this quiz belongs to that video".

### 7.3 Two-level progress, and what each level means

| Level | Element | Denominator | Advances when |
| --- | --- | --- | --- |
| Course | the unit rail (+ `Section i of N`) | units | a unit's quiz is passed |
| Quiz | the thin bar under the header | questions in **this** quiz | a question is answered correctly |
| Video | the player's own scrubber | this unit's clip | playback (with the `videoSeek` clamp) |

The quiz bar resets at each unit — and the rail is what stops that reading as "back to the
start". Determinate throughout: every denominator is known, and §1.6 is blunt that a hidden
denominator costs completions.

### 7.4 Continuity rules (the small things that make it feel like one flow)

1. **The unit header never changes between a unit's video and its quiz** — same eyebrow, same
   title, same rail position. Only the body swaps.
2. **The video screen states what is coming**: "8 questions follow." No ambush.
3. **The quiz screen names its source**: `SECTION 3 · Role & Standards`, and the rewatch button
   quotes a real timestamp from *this* unit's video.
4. **Rewatch returns, not restarts.** It re-enters the video screen seeked to `cue.start`, with
   a persistent `Back to question 3 →` affordance and the quiz's state untouched.
5. **The unit-complete beat is short and skippable** (auto-advance is *not* used — WCAG's
   no-auto-advance principle plus it steals agency; the learner presses Next).
6. **One transition vocabulary.** Video→quiz uses the theme's `screenTransition`; the rail
   animates its dot, not the whole strip.

### 7.5 `DisplaySpec` — the authorable part

```ts
export interface DisplaySpec {
  rail: 'dots' | 'numbers' | 'titles' | 'none';   // default 'dots'
  showUnitCounter: boolean;      // "Section 3 of 6"      default true
  showQuestionCounter: boolean;  // "Question 3 of 8"     default true
  showQuizProgressBar: boolean;  // default true
  unitCompleteBeat: boolean;     // the between-units screen; default true
  contentsMenu: boolean;         // the ⌄ Contents disclosure; default true
  videoLabel: 'section' | 'chapter' | 'module' | 'lesson';  // wording only; default 'section'
  showTimeRemaining: boolean;    // default false — honest but sometimes discouraging
}
```

Everything here is display-only: nothing in it can change gating, scoring or the record. That
separation is deliberate — an author reaching for "hide the counter" must not be able to
accidentally turn the gate off.

### 7.6 The author's display of the same structure

```
② Sections                                            4 of 6 ready
┌──────────────────────────────────────────────────────────────────┐
│ ⠿ 1  Brand Foundation & Mission   ▶ 04:12  CC   ✓ 8 Q      ⋯    │
│ ⠿ 2  Core Values                  ▶ 03:48  CC   ✓ 5 Q      ⋯    │
│ ⠿ 3  Role & Standards             ▶ 06:30  CC   ✓ 7 Q      ⋯    │
│ ⠿ 4  Onboarding & Policy          ▶ 02:55  —    ! 0 Q      ⋯    │  ← blocks export
│ ⠿ 5  Product Knowledge            ! no video   ✓ 8 Q       ⋯    │  ← blocks export
│ ⠿ 6  Vape & Nicotine              ▶ 05:02  CC   ✓ 8 Q      ⋯    │
└──────────────────────────────────────────────────────────────────┘
[+ Add section]  [Import chapters]  [Import questions ▾]
```

One row per unit, and **both halves of the pair are visible on that row** — video duration on
the left, question count on the right. That is the whole reason for this layout: the pairing is
the product, so a missing half must be visible without opening anything. `CC` shows captions
present. `⠿` drags to reorder, which moves the pair together — there is no way to reorder videos
independently of their questions, because there is no such operation in the model.

---

## 8 · Runtime specification

### 8.1 Mount contract

```ts
export interface QuizRuntimeOptions {
  course: QuizCourse;
  /** VideoRef → playable src. Blob URL in-extension; relative path in the export. */
  resolveMedia: (ref: VideoRef) => Promise<string>;
  onEvent?: (e: CourseEvent) => void;
  startAt?: ScreenRef;              // preview only
  mode?: 'learner' | 'preview';
  progress?: ProgressStore;         // absent = in-memory (preview)
  reporter?: Reporter;              // SCORM | cmi5 | xAPI | none
}
export function mountCourse(root: HTMLElement, opts: QuizRuntimeOptions): CourseHandle;
```

### 8.2 The iteration, as a state machine

```
                       ┌──────────────── i := i + 1 ──────────────┐
                       │                                          │
cover ──start──▶ unit(i):video ──ended──▶ unit(i):quiz(q) ──pass──▶ unit(i):done
                       ▲                       │                        │
                       │  rewatch(cue)         └─ q := q + 1            │
                       └───────────────────────┘                        │
                                                          i+1 exists? ──┤── no ──▶ results ──▶ [attest] ──▶ complete
```

Invariants, each an assertion in tests:

- **the loop is the only control flow.** `unit(i+1)` is entered only from `unit(i):done`, and
  `unit(i):done` only when every question in `quiz(i)` is closed. The gate lives in the machine,
  not the CSS — a `display:none` gate is not a gate.
- a question closes **only** on a correct answer, unless `revealAfterAttempts` or
  `maxAttemptsPerQuestion` fires, or `requireCorrect` is false.
- `rewatch` re-enters `unit(i):video` seeked to `cue.start` and returns to the *same* question
  with attempts preserved.
- **termination:** the machine reaches `results` after exactly `units.length` iterations. A unit
  cannot be visited twice in one attempt (replay is a separate read-only mode that emits no
  scoring events).
- every transition emits exactly one `CourseEvent`.
- a reload resumes at the furthest unit/question reached (`quiz-progress:<courseId>`:
  `localStorage` in the export, `chrome.storage.session` in-extension) — **except** in preview
  (§9.2).
- the quiz screen **replaces** the video screen and moves focus to its `h2`; nothing overlays
  the caption band; focus is trapped within the active screen.

### 8.3 Markup contract

```html
<section class="screen" role="group" aria-labelledby="q-3-prompt">
  <p class="eyebrow">Question 3 of 8</p>
  <h2 class="q-text" id="q-3-prompt">…</h2>      <!-- h2 per interaction: H5P's own advice -->
  <fieldset class="options">
    <legend class="sr-only">Choose one answer</legend>
    <label class="option"><input type="radio" name="q-3" …><span class="badge">A</span>…</label>
  </fieldset>
  <div class="q-foot">
    <p class="hint" role="status" aria-live="polite">…</p>
    <button class="btn ghost" data-action="rewatch" hidden>↻ Rewatch 04:12</button>
    <button class="btn" data-action="submit">Check answer</button>
    <button class="btn" data-action="next" hidden>Next question →</button>
  </div>
</section>
```

**One deliberate departure from the prototype:** options become real radios with an explicit
*Check answer* step, because click-to-answer cannot satisfy "do not auto-advance on change" for
keyboard users. Mouse users lose nothing (click, then Check — or double-click an option to
submit). The look is untouched: `appearance: none` on the input, the badge stays the visual.

### 8.4 Playback adapter

```ts
export interface PlaybackAdapter {
  attach(container: HTMLElement, src: string, clip?: { start: number; end: number },
         captions?: CaptionTrack): void;
  play(): Promise<void>; pause(): void; seek(t: number): void;
  currentTime(): number; duration(): number;
  on(ev: 'ended' | 'timeupdate' | 'seeking' | 'error', fn: () => void): () => void;
  destroy(): void;
}
```

v1 ships `Html5VideoAdapter`: honours `clip` (seek to `start`, synthetic `ended` at `end` — the
mechanism that makes the chaptered case work), enforces `videoSeek` against a high-water mark,
wires the `<track>`, and maintains the **played-segments** list the xAPI Video Profile requires.

### 8.5 Event stream

```ts
export type CourseEvent =
  | { t: 'course.start' | 'course.complete'; courseId: string; at: number }
  | { t: 'unit.start' | 'unit.complete'; unitId: string; index: number; at: number }
  | { t: 'video.played' | 'video.paused' | 'video.seeked'; unitId: string;
      time: number; from?: number; to?: number; playedSegments: string; at: number }
  | { t: 'video.ended'; unitId: string; progress: number; at: number }
  | { t: 'question.answered'; unitId: string; questionId: string; correct: boolean;
      chosen: number[]; attempt: number; msToAnswer: number; at: number }
  | { t: 'question.rewatch'; unitId: string; questionId: string; seekTo: number; at: number }
  | { t: 'quiz.complete'; unitId: string; result: UnitResult['quiz']; at: number }
  | { t: 'attested'; at: number };
```

Every event carries its `unitId`, so the record can be assembled per unit without inference.
Neutral by design: the SCORM / cmi5 / xAPI adapters are pure functions over this stream, so a
standard can never leak into the player's core.

### 8.6 Scoring

Two numbers, because mastery gating makes one meaningless: under `requireCorrect` everybody ends
at 100%, so `firstTryScore` is the signal and drives `passMark`, while `completionScore` feeds
LMS completion semantics. Both are reported **per unit and for the course**, because "which
section did they struggle with" is the question a trainer actually has. The results screen keeps
the prototype's three stats, the per-question attempt chips and the review cards — that
information architecture was already right; it just gains a per-unit grouping.

### 8.7 Localisation

Every rendered string comes from `course.l10n` (H5P's approach), which also makes the copy
editable in the studio's Copy tab. Defaults reproduce the prototype's wording verbatim.

---

## 9 · Preview

Three modes, because they answer three different questions.

| Mode | Where | Answers | Fidelity |
| --- | --- | --- | --- |
| **Inline** | in the studio, ~360 px tall, one screen | "does my styling look right?" | real runtime, real CSS, scaled; the video shows its poster |
| **Learner run** | full tab (`src/course/index.html#draft=<id>`) | "does my course work?" | **total** — real video, real gating, real keyboard, real screen reader, real captions, the real loop |
| **Exported artefact** | the downloaded file, opened from disk | "does it work where it will live?" | ground truth; the only one that also proves zero-network |

1. **Preview is the runtime.** Never a mock, never a second React rendering of the same design.
   If they diverge the studio is lying.
2. **Fresh state by default.** *Learner run* starts a **clean attempt** — no retained progress,
   attempts zeroed, shuffles re-seeded. Resume is a deliberate second action, because the bug
   you need to see is the first-run bug.
3. **Preview writes nothing.** No records, no xAPI POST, no completion. A `PREVIEW` chip states
   this and lives *in the runtime*, so its absence is what makes an exported page real.
4. **Start anywhere.** `startAt` jumps to any unit's video, any question, or the results — an
   author checking unit 6 does not sit through five videos. Preview-only.
5. **Widths, not devices.** 380 / 768 / 1280 — our own breakpoints, which is all we can honestly
   claim; the panel and the export README both say real-device testing is the only real testing.
6. **What preview cannot prove**, stated in the UI: real-device performance, LMS behaviour, LRS
   connectivity. Each has a matching acceptance step in §15.

---

## 10 · Studio UX

### 10.1 Phase-0 deliverable: the new Playground button

```diff
-type Tool = 'tts' | 'presentation';
+type Tool = 'tts' | 'presentation' | 'course';

 const TOOL_TABS = [
   { id: 'tts',          label: <><VolumeIcon size={15} /> Text to Speech</> },
   { id: 'presentation', label: <><PresentationIcon size={15} /> Generate Presentation</> },
+  { id: 'course',       label: <><QuizIcon size={15} /> Training Course</> },
 ] as const;
```

Plus the matching `role="tabpanel"` block rendering `<CourseTool />`, and a new `QuizIcon` in
`src/ui/icons.tsx` (checklist-in-a-play-button; the set is SVG, no emoji, per the studio design
system).

**The one non-obvious part.** Three labelled tabs do not fit the side panel. `Tabs` already
solves this — it takes a **`scrollable`** prop adding edge chevrons and the fade, currently off
because two tabs never needed it. Phase 0 passes `scrollable`. Do not fix it by shortening
labels; that defers the problem to the fourth tool.

**Label:** "Training Course", not "Quiz Generator" — the artefact is a course (videos + quizzes
+ gating + records), the tool generates nothing, and the name should match what the user gets.

### 10.2 The studio at side-panel width

```
┌ Training Course ──────────────────────────────┐
│ ▸ Library (3 courses)                         │
│ ① Sections                       4 of 6 ready │   ← the unit list, §7.6
│   ○ Separate files  ○ One video + chapters    │
│ ② Design                      Flamingo · Pink │
│   [Colours] [Motion] [Display] [Branding] [Copy]│
│ ③ Readiness                       2 blockers  │   ← §2.2, click to jump
│ ④ Publish                                     │
│   [▶ Learner run]  [Export ▾]  ⌘S             │
└───────────────────────────────────────────────┘
```

Note there is no separate "Quizzes" step: questions belong to a unit, so they are edited inside
the unit. A top-level quiz list would imply quizzes exist independently of videos, which is
exactly the misconception the 1:1 rule exists to prevent.

**Open in tab.** Timeline work at 400 px is a compromise, so every studio header carries *Open
in tab*, mounting the **same** `<CourseTool />` in a full-tab extension page reading the same
draft. Not a second editor — the same component at a width where the two-pane media query
engages. (Two-pane via `@media (min-width:…)`, **not** a container query — the fixed-modal
trap.)

### 10.3 Unit editor — one modal, tabbed

| Tab | Contents |
| --- | --- |
| **Video** | file / URL, probe report (duration, resolution, codec, audio), Convert, poster picker, `clip` in/out scrubber, `videoSeek`, completion threshold |
| **Captions** | import `.vtt`/`.srt`, cue list, the surface you click to set a question's `cue` |
| **Questions** | this unit's set (§10.4) |
| **Gating** | per-unit overrides with "Follow course" clears |
| **Copy** | title, eyebrow, intro, the "Up next" wording |

### 10.4 Question editor — inline, transcript-anchored

The narration editor established the pattern that works: **the list is the editor.**

- Row: `Q3 · prompt… · ✓B · 4 opts · 02:14 · ⋯`. Double-click / `F2` / pencil → inline edit.
  No modal for a typo.
- The correct answer is a radio in the row's own option list — you set it by *selecting it*, the
  same gesture the learner makes. No separate `answer: [C ▾]` field to drift out of sync.
- **Options: 2–6, default 3, never padded** (§1.4).
- **`cue` is set by clicking the caption line or the scrub bar** — "this is where it's
  answered". A timestamp field would stay empty; this field powers rewatch.
- Bulk: import (§3.4), duplicate, drag reorder, multi-select delete; virtualised past 60 rows.
- Continuous inline validation (§3.4's problem list) — the `DesignCheckPanel` idiom.

### 10.5 Import mapping and fix-list

Importing a multi-quiz bank shows a **mapping table** (quiz *k* → unit *k*, editable) before it
commits, then a summary strip (`11 quizzes · 78 questions · 2 problems`) and a fix-list whose
rows focus the offending question. Nothing silently dropped, nothing blocked.

### 10.6 Keyboard map

| Where | Key | Action |
| --- | --- | --- |
| Studio | `⌘S` / `⌘⏎` | Save (commit draft) / Learner run |
| Unit list | `↑↓` select · `⏎` open · `⌥↑ ⌥↓` reorder · `⌘D` duplicate · `⌫` delete |
| Question list | `↑↓` select · `⏎`/`F2` edit · `⌘D` duplicate · `⌫` delete |
| Question edit | `⌥↑ ⌥↓` reorder options · `⌘⏎` commit |
| Player | `Tab` between controls · `↑↓` within options · `Space`/`⏎` submit |
| Player | `→` next (once unlocked) · `K` play/pause · `J`/`L` ∓10 s · `C` captions |

### 10.7 States that must be designed

Empty (no course / no units / a unit with no questions / a unit with no video); video probing;
**unplayable → Convert**; converting; captions missing (with the WCAG reason); import mapping;
import with problems; storage near quota; export blocked by readiness (naming the units);
export too large for the chosen format; saved vs draft-dirty; **media Blob missing → relink**.

---

## 11 · What this tool deliberately does not contain

Revision 2 specified an AI assist phase (LLM question generation from an ASR transcript). **It
is removed.** So is every TTS touch-point. Concretely, none of the following appear anywhere in
the implementation: `brainRuntime` / `brainWorker`, `geminiBrain`, `GenerationGovernor`,
`asrEngine` / `asrRuntime`, `ttsEngine` / `ttsBatch`'s synthesis path, WebGPU detection, model
download UI, a `proposed` question state, or a `sourceQuote` provenance field.

What replaces them, and why it is enough:

| Job the AI would have done | Deterministic replacement |
| --- | --- |
| produce a transcript | **import `.vtt`/`.srt`** — required for WCAG anyway (§3.3) |
| split a long video into sections | **chapters** (VTT `kind=chapters`, a pasted timestamp list, or manual marks) (§3.1 #4) |
| write questions | **import** from six formats, or type them (§3.4, §10.4) |
| suggest which moment answers a question | **click the caption line** (§10.4) |
| judge question quality | **item analysis** over real answers — arithmetic, not inference (§12.3) |

The `TranscriptSegment` *type* is still reused from `core/ttsBatch` because it is the right
shape and already tested; no synthesis code is imported with it. That is the only remaining
thread to the speech stack, and it is compile-time only.

---

## 12 · Compliance, records and analytics

### 12.1 Records

Every completed attempt writes a `CourseRecord` (§5.6) carrying **`contentVersion`**, so "which
version of the training did this person complete?" is answerable — the question regulators
actually ask. One `UnitResult` per unit. Export as CSV (one row per attempt, plus an optional
long-form one row per question) or JSON, from the studio or the player.

### 12.2 Attestation

Optional final step: a checkbox with author-supplied wording ("I have watched the training and
answered the assessment myself"), stamped `attestedAt`. Off by default; on for compliance use.
It is the difference between "training was offered" and "this person completed it".

### 12.3 Item analysis

Given a set of records, compute per question: **difficulty index** *p* (proportion correct
first-attempt), **discrimination index** *D* (top vs bottom third), **point-biserial**, and
**distractor efficiency** (any option chosen by **<5%** is flagged non-functional and offered
for removal — which is also how a padded 4-option question honestly becomes a 3-option one).
Plus **KR-20** per quiz. Read together, never individually.

Paired with video retention this is the report that matters: *a question everyone fails first
time, on a segment everyone rewatches, means the **video** is unclear* — not the learner. Because
the pairing is 1:1, that join needs no inference: the question and the segment are in the same
unit.

### 12.4 Video analytics

From `played-segments`, per unit: completion, rewatch heat (which seconds were replayed), and
drop-off. Interactive elements are reported to lift completion 15–25 points over passive video,
so measuring it is how that claim gets checked rather than repeated.

---

## 13 · Non-functional requirements

- **Performance.** Studio interaction < 16 ms/frame with 200 questions loaded (virtualise past
  60 rows). Video attach → first frame < 300 ms from a stored Blob. Probing must not block the
  UI thread.
- **Memory.** Never two decoded videos at once; revoke Blob URLs on unit change (the leak the
  Playground's `blobUrlRef` pattern already guards). Export streams (§4.6).
- **Bundle.** The runtime must stay inlinable: **≤ 25 KB gzipped**, asserted in CI. No framework
  in it — that is why it is framework-free. `mediabunny` is **dynamically imported** and only on
  the convert path, so it never costs first paint. **No ML runtime is linked at all**, which is
  the largest single size win in this plan.
- **Privacy.** Nothing leaves the machine on any path. An LRS endpoint is the only network
  egress and is opt-in, configured at export, and stated at the point of use.
- **Security/CSP.** Extension pages keep `script-src 'self'` — nothing inline, nothing remote.
  The export's inline script is out-of-extension and unavoidable (it is the point), contains no
  `eval`, and fetches nothing.
- **Back-compat.** `COURSE_PAYLOAD_VERSION` + additive-only optional fields: an old record must
  load and render identically, per the deck payload's rule.

---

## 14 · Test strategy

Decisions live in pure modules and are unit-tested; React stays thin. Budget: the suite stays on
the default pool and adds < 2 s. (Cheaper than revision 2 — with no brain and no ASR there is
no fake-model harness.)

| File | Covers |
| --- | --- |
| `core/quizCourse.test.ts` | defaults, **unit pairing validation** (both halves required, ≥1 question, export readiness), gating resolution, `resolveQuestionStyle` (question → unit → course), **`contentVersion` stability** |
| `core/quizImport.test.ts` | **round-trip of the supplied 11-quiz fixture**, letter↔index, CSV/GIFT/Aiken/Moodle XML, **quiz→unit mapping incl. count mismatch**, every problem case |
| `core/captions.test.ts` | VTT + SRT parse, cue settings preserved on `raw`, re-serialise round-trip, malformed-cue recovery, chapters → units |
| `core/mediaProbe.test.ts` | the probe ladder's decisions with a stubbed video element; MOV/MKV → convert path |
| `core/quizMotion.test.ts` | CSS emission, the 450/700 ms ceilings, single-shot flash, `'auto'` determinism, `'narration'` → `'stagger'` collapse, reduced-motion |
| `core/quizRuntime.test.ts` | **the iteration**: exactly `units.length` cycles, no unit twice, `unit(i+1)` unreachable until `quiz(i)` closes, rewatch returns to the same question, `videoSeek` clamping, played-segments, resume |
| `core/quizRuntime.display.test.ts` | rail states (done/current/locked), `aria-current`, counters, quiz bar resets per unit, unit header identical across a unit's two screens, rail collapse under 768 px |
| `core/quizRuntime.a11y.test.ts` | radiogroup semantics, arrow keys, no auto-advance, live-region announcement, focus to `h2`, focus trapped, captions never covered |
| `core/quizScoring.test.ts` | firstTry vs completion per unit and per course, passMark verdict, shuffle-invariance |
| `core/quizStandards.test.ts` | SCORM 1.2/2004 manifests, per-unit objectives, cmi5 AU, **xAPI Video Profile required extensions per verb** |
| `core/quizExport.test.ts` | ZIP/HTML structure, runtime-hash equality with the preview, re-import equality, **no-network assertion**, determinism, the 8 MB inline rule, **refusal when a unit is incomplete** |
| `core/itemAnalysis.test.ts` | *p*, *D*, point-biserial, <5% distractor flagging, KR-20 against a hand-computed fixture |
| `state/courseStore.test.ts` | index cap, media ref-counting + GC (**incl. several units sharing one file**), draft staging, save/discard, records |
| `app/CourseTool.test.tsx` | the tab renders and switches; empty states; readiness panel; import mapping table |
| `app/CourseTool.e2e.test.tsx` | 2-unit fixture → learner run → wrong answer → rewatch → pass → **second unit** → results → attest → export (fast by default, full battery opt-in, per the presentation e2e convention) |

Fixtures: `__fixtures__/quizBank.flamingo.json` (the supplied JSON verbatim), `sample.webm`
(3 s), `sample.vtt`, `sample.srt`, `chapters.vtt`, `questions.{csv,gift,aiken,xml}`.

---

## 15 · Phased delivery

### Phase 0 — Navigation & scaffold · ~0.5 d
`Playground.tsx` (+`'course'`, **+`scrollable`**), `icons.tsx` (+`QuizIcon`),
`app/course/CourseTool.tsx` (empty state), `CourseTool.test.tsx`.
**Accept:** the third tab appears, is keyboard-reachable with correct `role`/`aria-controls`,
shows a purposeful empty state, and the strip scrolls rather than wrapping.

### Phase 1 — Unit model + all six importers · ~2 d
`core/quizCourse.ts` (units, pairing validation, readiness), `core/quizImport.ts` (+ the
quiz→unit mapping), tests, fixtures; import UI with the mapping table, summary strip and
fix-list; units listed read-only.
**Accept:** the supplied 78-question JSON maps to 11 units with 0 problems, and
`quiz-bank.json` export `diff`s clean against the input; CSV/GIFT/Aiken/Moodle XML fixtures each
import; a bank with more quizzes than units surfaces as a mapping decision, never a silent drop;
readiness lists every incomplete unit.

### Phase 2 — The runtime and the loop · ~3 d
`core/quizRuntime.ts`, `core/quizStyles.ts`, cover / video / quiz / unit-complete / results
screens ported from the prototype with the §8.3 corrections, the iteration machine, inline
preview.
**Accept:** a 3-unit fixture (posters instead of playback) runs the full loop; the machine
performs exactly 3 cycles and refuses to enter unit 2 while quiz 1 is open; VoiceOver announces
prompt, options, position and feedback; keyboard-only start to results; the `PREVIEW` chip is
present in preview and absent otherwise.

### Phase 3 — Video, captions and chapters · ~3.5 d
`core/mediaProbe.ts`, `core/captions.ts`, dynamic `mediabunny` convert path,
`state/courseStore.ts` media store (ref-counted), `Html5VideoAdapter`, multi-file drop, one-video
+ chapters → units, poster grabs, `clip` scrubber, drag reorder.
**Accept:** drop 3 MP4s → 3 ordered units with durations and posters; drop a `.mov` → Convert →
plays; a 40-min video + `chapters.vtt` → units matching the chapters, each playing only its
clip and firing `ended` at the clip's end; a `.srt` imports and exports as a wired `<track>`;
`watched-only` blocks fast-forward but allows rewind; media survives a panel close; deleting one
of two units sharing a file keeps the bytes.

### Phase 4 — Question editor · ~2.5 d
Inline rows, answer-by-radio, 2–6 options with no padding, `cue` by caption/scrub click,
duplicate/reorder/multi-delete, continuous validation, virtualisation.
**Accept:** author an 8-question set with zero modal round-trips; every validation rule fires on
a crafted fixture; 200 questions scroll at 60 fps; a `cue` set by clicking a caption line lands
on the right second and the runtime's Rewatch seeks there.

### Phase 5 — Design & display studio · ~3 d
`core/quizMotion.ts`, Colours / Motion / **Display** / Branding / Copy tabs, unit-level and
question-level overrides with Follow clears, contrast report, reduced motion.
**Accept:** the Flamingo tokens reproduce the prototype **pixel-for-pixel** (screenshot diff vs
the reference HTML); every transition × reveal × feedback renders with no layout shift; the rail
renders in all four `DisplaySpec.rail` modes and collapses correctly under 768 px; `DisplaySpec`
provably cannot alter gating or scoring; OS reduced-motion collapses everything; the flash cannot
be made to repeat; nothing ships under 4.5:1 unacknowledged.

### Phase 6 — Library & save discipline · ~1.5 d
Index, gallery, open/duplicate/delete, draft staging + `⌘S` + Discard, pressure banner, media GC,
`contentVersion` on save.
**Accept:** build, switch tabs, close the panel, reopen → identical; edit without saving → card
and `updatedAt` unchanged; Discard reverts; deleting the last referrer frees the bytes (via
`storage.estimate()`); a cosmetic edit does not move `contentVersion`.

### Phase 7 — Player page, preview modes & export · ~3.5 d
`src/course/index.html` + `main.ts` (new rollup input, following `src/permission/index.html`),
the three preview modes + width switcher, `core/quizExport.ts`, `export/coursePackage.ts`
(streaming ZIP), `saveStreamedFile`, the format picker with live sizes, the 8 MB rule, and the
readiness gate on export.
**Accept:** *Learner run* opens the real course with real video from IndexedDB, no export step,
clean attempt; the ZIP's `index.html` runs the whole loop from `file://` with the network
disabled; the exported runtime hash equals the previewed one; a 1.5 GB package exports without
the tab's memory rising materially; the single-file option is disabled above 8 MB with the
measured size; export refuses an incomplete unit and names it.

### Phase 8 — Standards, records & analytics · ~3 d
cmi5/xAPI (incl. the Video Profile) + queue + offline record download; SCORM 1.2/2004 wrappers
with per-unit objectives; records CSV/JSON; attestation; `core/itemAnalysis.ts` + the author
report; QTI 3.0 question export behind its caveat.
**Accept:** statements validate against the profile fixtures; an unreachable LRS produces a retry
queue **and** a downloadable record, never silent loss; SCORM Cloud shows per-question
interactions, per-unit objectives and a score; item analysis matches a hand-computed fixture; the
records CSV carries every §1.7 field.

**Total ≈ 22–25 engineering days** (down from 25–28: no AI phase). Phases 0–2 are a demoable
vertical slice of the whole loop. **Phases 0–7 are the complete product as briefed** (~19.5
days). Phase 8 is what makes it enterprise-credible.

---

## 16 · Decisions and recommendations

| # | Decision | Recommendation |
| --- | --- | --- |
| 1 | Course structure | **A repeating `{video, quiz}` unit, 1:1, both halves required.** The loop is the only control flow. |
| 2 | Tab label | **"Training Course."** The tool generates nothing; it authors a course. |
| 3 | AI / TTS / ASR | **None.** Deterministic, offline, instant, and no confabulated compliance questions (§2.4, §11). |
| 4 | Transcript source | **Imported `.vtt`/`.srt`** — required for WCAG anyway, and it is the surface you click to set a `cue`. |
| 5 | Quiz as screen vs overlay | **Screen.** An overlay hides the caption band and breaks focus — H5P's own open defects. |
| 6 | Click-to-answer vs Check-answer | **Check-answer.** The one departure from the prototype, and only because WCAG 2.2 requires it; double-click keeps the fast mouse path. |
| 7 | Progress display | **Two levels**: a unit rail (course) plus a question bar (this quiz). Never one bar for both. |
| 8 | Rail beyond ~8 units | **Collapse to `3 / 12` + bar.** Never a scrolling rail. |
| 9 | Unit-complete beat | **Keep it, and require a click.** No auto-advance. |
| 10 | Options per question | **2–6, default 3.** Three ≈ four; never pad. |
| 11 | Single-file HTML with video | **Inline only under 8 MB**, disabled above with the measured size. ZIP is the real answer. |
| 12 | Unsupported container | **Offer Convert** via dynamically-imported `mediabunny` rather than rejecting. |
| 13 | Standards order | **cmi5/xAPI → SCORM 1.2 → SCORM 2004 → QTI 3.0 (questions only)**. **LTI 1.3: no** — it needs a hosted tool. |
| 14 | Preview state | **Clean attempt by default**; resume is a deliberate second action. |
| 15 | Content versioning | **Hash on save, stamped into every record.** Non-optional for compliance use. |
| 16 | Export completeness | **Refuse to export an incomplete unit**, naming it. A course that dies at unit 4 is worse than a failed export. |

## 17 · Risks

| Risk | Mitigation |
| --- | --- |
| Pairing drifts (a video without questions ships) | pairing is in the type, readiness is a studio step, export refuses (§2.2, §4.2) |
| Import silently misaligns quiz *k* with unit *k* | an explicit mapping table before commit; count mismatch is a decision, not a default (§10.5) |
| Preview drifts from export — the classic failure here | one runtime, hash-compared in tests (§6.1, §4.2) |
| An input the browser cannot play (MOV from a Mac recording) | probe ladder + Convert (§3.2) |
| The learner loses the plot across many units | the persistent rail + two-level progress + an unchanging unit header (§7) |
| Package too large for the LMS | three delivery strategies with live sizes + the 100 MB/720p guidance (§4.5) |
| Export OOMs the tab | streamed ZIP straight to disk (§4.6) |
| Gate implemented in the view and bypassable via devtools | the gate is the state machine; a client-side gate is honest-effort by nature, and the LMS record is the real evidence (§8.2, §12) |
| Accessibility retrofitted late | the markup contract lands in **Phase 2** with its own test file |
| Compliance record can't prove which version | `contentVersion` in the model and in every record (§5.1, §12.1) |
| A 78-question paste fails on one typo | problems reported, never thrown (§3.4, §10.5) |
| Scope creep into a video editor, or back into AI | §2.4 non-goals, in writing, with §11 naming the modules that must not appear |

---

## 18 · Sources

**Field & tooling** — [HiHaHo: 35 interactive video platforms compared](https://hihaho.com/blog/interactive-video-software-tools-platforms/) ·
[Mindstamp: interactive video for corporate training](https://mindstamp.com/blog/best-interactive-video-software-for-corporate-training) ·
[FLTMAG: interactive video tools compared (PlayPosit types)](https://fltmag.com/interactive-video-tools-comparison/) ·
[Vimeo: about interactive quizzes](https://help.vimeo.com/hc/en-us/articles/12426932131345-About-interactive-quizzes) ·
[Vimeo: quiz via hotspots](https://help.vimeo.com/hc/en-us/articles/12426923641873-How-to-create-quiz-question-and-answers-using-interactive-hotspots) ·
[Wayground: interactive video question type](https://forbusiness-support.wayground.com/hc/en-us/articles/28205439804569-Question-Type-Interactive-Video) ·
[Storyline: view/try/test mode](https://community.articulate.com/blog/articles/storyline-step-by-step-slides-view-try-and-test-mode/1093767) ·
[Atomi: authoring tools for interactive content 2026](https://atomisystems.com/elearning/best-elearning-authoring-tools-for-interactive-content-2026/) ·
[Synthesia: 13 best authoring tools 2026](https://www.synthesia.io/post/elearning-authoring-tools) ·
[Colossyan: tools compared 2026](https://www.colossyan.com/posts/elearning-authoring-tools-comparison-chart-for-2026-top-10-tools/) ·
[Vidocu: training video software 2026](https://vidocu.ai/blog/10-best-training-video-software-for-teams-2026) ·
[Camtasia review 2026](https://www.learningrevolution.net/camtasia-review/) ·
[Blackboard Ultra: progress tracking](https://help.blackboard.com/Learn/Student/Ultra/Courses/Progress_Tracking)

**Display & progress UX** — [Lollypop: beyond the progress bar — stepper UI design (2026)](https://lollypop.design/blog/2026/february/beyond-the-progress-bar-the-art-of-stepper-ui-design/) ·
[Designmodo: progress step UI patterns](https://designmodo.com/progress-step-ui/) ·
[Setproduct: steps UI for multi-step UX](https://www.setproduct.com/blog/steps-ui-design) ·
[UXPin: progress tracker best practices (2026)](https://www.uxpin.com/studio/blog/design-progress-trackers/) ·
[NN/g: progress indicators make a slow system less insufferable](https://www.nngroup.com/articles/progress-indicators/) ·
[Userpilot: progress bar UI/UX](https://userpilot.com/blog/progress-bar-ui-ux-saas/) ·
[Atomi: responsive design & device preview 2026](https://atomisystems.com/elearning/best-elearning-tools-responsive-design-2026/)

**Data model & standards** — [H5P Interactive Video `semantics.json`](https://github.com/h5p/h5p-interactive-video/blob/master/semantics.json) ·
[H5P Interactive Video](https://h5p.org/interactive-video) ·
[H5P content types](https://h5p.org/content-types-and-applications) ·
[iCAN: xAPI vs SCORM vs cmi5 (2026)](https://icantech.ai/insights/xapi-vs-scorm-vs-cmi5-learning-standards-comparison) ·
[T-Square: SCORM 2004 vs xAPI/cmi5 (2026)](https://tsquare.com.tr/scorm-2004-vs-xapi-cmi5-2026/) ·
[iSpring: cmi5 vs SCORM](https://www.ispringsolutions.com/blog/cmi5-vs-scorm) ·
[xAPI Video Profile statement data model](https://liveaspankaj.gitbooks.io/xapi-video-profile/content/statement_data_model.html) ·
[ADL authored profiles: video v1.0.3](https://github.com/adlnet/xapi-authored-profiles/blob/master/video/v1.0.3/video.jsonld) ·
[Video tracking with xAPI](https://www.nextsoftwaresolutions.com/video-tracking-with-xapi/) ·
[1EdTech QTI 3.0 overview](https://www.imsglobal.org/spec/qti/v3p0/oview) ·
[QTI 3.0 conformance](https://www.imsglobal.org/spec/qti/v3p0/conf) ·
[Rustici: LTI 1.3 vs SCORM](https://rusticisoftware.com/blog/understanding-lti-13-vs-scorm-reeds-ltixcellent-adventure/) ·
[Coursebox: LTI 1.3 deep linking](https://www.coursebox.ai/blog/lti-in-course-authoring) ·
[Moodle: import questions](https://docs.moodle.org/501/en/Import_questions) ·
[Moodle: Aiken format](https://docs.moodle.org/502/en/Aiken_format)

**Media platform** — [MDN: media container formats](https://developer.mozilla.org/en-US/docs/Web/Media/Guides/Formats/Containers) ·
[WebCodecs codec support from 1M+ devices (2026)](https://webcodecsfundamentals.org/datasets/codec-analysis-2026/) ·
[Konvrt: AV1 vs HEVC vs VP9 in the browser (2026)](https://konvrt.dev/blog/av1-vs-hevc-vs-vp9-browser-video-2026) ·
[WebCodecs Fundamentals: muxing & demuxing](https://webcodecsfundamentals.org/basics/muxing/) ·
[Mediabunny](https://mediabunny.dev/) ·
[Mediabunny: introduction](https://mediabunny.dev/guide/introduction) ·
[MDN: `data:` URLs](https://developer.mozilla.org/en-US/docs/Web/URI/Reference/Schemes/data) ·
[DebugBear: avoid large base64 data URLs](https://www.debugbear.com/blog/base64-data-urls-html-css) ·
[MDN: File System API](https://developer.mozilla.org/en-US/docs/Web/API/File_System_API) ·
[Streaming large files without memory issues](https://transloadit.com/devtips/stream-large-files-in-react-without-memory-issues/) ·
[dominKnow: delivering the best video experiences](https://community.dominknow.com/showArticle/Delivering-the-best-video-experiences-f1868fa7) ·
[SCORM file-size limits by LMS](https://slatebuilder.io/scorm-file-size-limits/) ·
[W3C WebVTT 1](https://www.w3.org/TR/webvtt1/) ·
[MDN WebVTT](https://developer.mozilla.org/en-US/docs/Web/API/WebVTT_API/Web_Video_Text_Tracks_Format)

**Pedagogy & measurement** — [Bates et al., *The learning benefits of mastery quizzing* (2025)](https://journals.sagepub.com/doi/10.1177/14757257241301733) ·
[Frontiers: retrieval practice in classrooms](https://www.frontiersin.org/journals/education/articles/10.3389/feduc.2019.00005/full) ·
[SecEd: retrieval practice, feedback & elaboration](https://www.sec-ed.co.uk/content/best-practice/a-teacher-s-guide-to-retrieval-practice-feedback-and-elaboration) ·
[Optimal number of MCQ options / nonfunctional distractors](https://link.springer.com/article/10.1007/s10459-018-9855-9) ·
[3-option vs 4-option MCQ: discrimination, difficulty, response time](https://www.sciencedirect.com/science/article/abs/pii/S0002945925000531) ·
[Reducing distractors: randomised study](https://pmejournal.org/articles/10.5334/pme.2583) ·
[Item analysis: distractor efficiency, difficulty, discrimination](https://pmc.ncbi.nlm.nih.gov/articles/PMC11040895/)

**Accessibility** — [W3C WCAG 2.2](https://www.w3.org/TR/WCAG22/) ·
[TestParty: video captioning requirements (WCAG 2.2)](https://testparty.ai/blog/video-captioning-requirements) ·
[3Play: WCAG-compliant captions & audio description](https://www.3playmedia.com/blog/wcag-2-0-requirements-for-video-captioning-and-audio-description/) ·
[H5P accessibility features](https://h5p.org/node/696229) ·
[H5P: accessibility in Interactive Video](https://h5p.org/node/563241) ·
[H5P: captions hidden by interactive elements](https://h5p.org/node/698370) ·
[LibreStudio: H5P Interactive Video accessibility guide](https://studio.libretexts.org/help/h5p-accessibility/interactive-video) ·
[USWDS: radio button accessibility tests](https://designsystem.digital.gov/components/radio-buttons/accessibility-tests/) ·
[Accessible Web: radio group keyboard navigation](https://accessibleweb.com/question-answer/how-should-keyboard-navigation-work-in-a-group-of-radio-buttons/) ·
[TheWCAG: accessible input fields](https://www.thewcag.com/examples/accessible-input-fields)

**Compliance & analytics** — [Coggno: compliance training audit trail](https://coggno.com/blog/compliance-training-audit-trail-documentation/) ·
[Coggno: what inspectors actually request](https://coggno.com/blog/compliance-lms-audit-trail-inspector-reporting-capabilities/) ·
[LMSPedia: audit-ready models & evidence gaps](https://lmspedia.org/lms-for-compliance-training-audit-evidence/) ·
[Absorb: staying audit-ready](https://www.absorblms.com/resources/articles/compliance-training-data) ·
[Fora Soft: engagement heatmaps & attention analytics](https://www.forasoft.com/learn/elearning-video/articles-elearning/engagement-heatmaps-attention-analytics) ·
[EnterpriseTube: video engagement analytics for training](https://enterprisetube.com/blog/video-engagement-analytics-training-effectiveness)
