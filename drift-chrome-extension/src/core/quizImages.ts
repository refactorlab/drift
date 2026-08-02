// Images in a course: the logo, the page background, and a picture in a question.
//
// WHY THIS IS NOT `slideBackground` REUSED. The deck's validator measures an upload
// against a FIXED 1280×720 stage, and its headline judgement is "will this be
// cropped?" — a 4:3 photo on a 16:9 slide loses its edges, so aspect is the first
// thing it reports. A quiz page has no fixed aspect: it is 380px wide in a side
// panel, 16:9 on a laptop and 3:4 on a phone held upright, and the background is a
// cover-fit wash behind text either way. Asking "does this match 16:9?" would be
// answering a question nobody has, and answering it wrongly.
//
// So the questions THIS module answers are the ones that matter for a quiz:
//   • is it sharp enough for the biggest plausible viewport?
//   • how much does it weigh — because every image here is a data URI inside the
//     course payload, and a 6 MB logo is 6 MB in every export, forever.
//
// One funnel (`readImageFile`) for all three ways an image arrives — drop, paste,
// browse — so they cannot drift apart. Pure except for that one DOM-dependent read,
// which is injected for tests.

/** What an image is for. Each role has its own idea of "big enough" and "too heavy",
 *  because a 40px logo and a full-page backdrop are not the same problem. */
export type ImageRole = 'logo' | 'background' | 'question';

export interface ImageVerdict {
  /** Usable at all? False only for something we could not read as an image. */
  ok: boolean;
  level: 'good' | 'warn' | 'bad';
  /** One line, shown verbatim: "1920×1080 · 240 KB". */
  message: string;
  width: number;
  height: number;
  bytes: number;
}

/**
 * The edge we measure, and how big it has to be.
 *
 * WHICH EDGE depends on how the image is FITTED, and getting this wrong rejects good
 * assets:
 *
 *  • A cover-fit BACKGROUND is scaled until it covers the viewport, so the binding
 *    constraint is its LONGER edge. Measuring the short edge flags a bog-standard
 *    1920×1080 photograph as soft — which it is not; it is the most common background
 *    asset there is.
 *  • A contained LOGO or question PICTURE is scaled to fit inside a box, so the SHORT
 *    edge is the one that gets stretched.
 *
 * The background's threshold is also deliberately modest: it sits behind a scrim at low
 * contrast, which is the one place softness is nearly invisible. Demanding 4K would
 * reject perfectly good stock photography for a gain no learner can see.
 */
const MIN_EDGE: Record<ImageRole, { edge: 'long' | 'short'; px: number }> = {
  logo: { edge: 'short', px: 96 },
  background: { edge: 'long', px: 1280 },
  question: { edge: 'short', px: 480 },
};

/**
 * Weight past which we warn, in bytes.
 *
 * These are deliberately strict for the logo. A logo is drawn at ~40px and appears on
 * every screen of every unit; if somebody drops a 4 MB PNG of it, that 4 MB is copied
 * into the payload, the draft, every export and every backup of all three. The
 * background gets more room because it is one image doing a lot of work.
 */
const WARN_BYTES: Record<ImageRole, number> = { logo: 400 * 1024, background: 2 * 1024 * 1024, question: 1024 * 1024 };

/** Hard ceiling. Past this the payload stops being something you can hold in
 *  chrome.storage-adjacent structures comfortably, and the honest answer is no. */
export const MAX_IMAGE_BYTES = 8 * 1024 * 1024;

export function formatBytes(bytes: number): string {
  if (bytes >= 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
  return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

/**
 * Judge an image for a role.
 *
 * Reports a RATIO of facts rather than a pass/fail, in the same spirit as the contrast
 * report: the author is told what they have and what it costs, and then decides. The
 * only outright rejection is "we could not read this" and "this is enormous".
 */
export function validateImage(role: ImageRole, width: number, height: number, bytes: number): ImageVerdict {
  const base = { width, height, bytes };
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
    return { ...base, ok: false, level: 'bad', message: 'That file could not be read as an image.' };
  }
  if (bytes > MAX_IMAGE_BYTES) {
    return { ...base, ok: false, level: 'bad', message: `${formatBytes(bytes)} is too large — keep images under ${formatBytes(MAX_IMAGE_BYTES)}.` };
  }

  const size = `${width}×${height} · ${formatBytes(bytes)}`;
  const rule = MIN_EDGE[role];
  const measured = rule.edge === 'long' ? Math.max(width, height) : Math.min(width, height);
  const tooSmall = measured < rule.px;
  const heavy = bytes > WARN_BYTES[role];

  if (tooSmall && heavy) return { ...base, ok: true, level: 'warn', message: `${size} — small for this use, and heavy for its size.` };
  if (tooSmall) {
    return { ...base, ok: true, level: 'warn', message: `${size} — it will look soft; ${rule.px}px on the ${rule.edge} edge or more is better.` };
  }
  if (heavy) {
    const why = role === 'logo' ? ' It appears on every screen, so its weight is paid repeatedly.' : '';
    return { ...base, ok: true, level: 'warn', message: `${size} — heavier than needed.${why}` };
  }
  return { ...base, ok: true, level: 'good', message: size };
}

// ── reading a file ───────────────────────────────────────────────────────────

export interface LoadedImage {
  dataUri: string;
  width: number;
  height: number;
  bytes: number;
  verdict: ImageVerdict;
}

export interface ImageReadDeps {
  readAsDataUrl?: (file: Blob) => Promise<string>;
  measure?: (dataUri: string) => Promise<{ width: number; height: number }>;
}

/**
 * File → data URI + measured size + verdict.
 *
 * MEASURED, not assumed: the verdict needs real pixel dimensions, and the only way to
 * get them is to decode. Doing it here means every entry point (drop, paste, browse)
 * gets the same answer, and the caller never has to remember to validate.
 *
 * Returns `{ error }` instead of throwing — an unreadable drop is a thing the UI says,
 * not an exception the UI has to catch.
 */
export async function readImageFile(
  file: Blob,
  role: ImageRole,
  deps: ImageReadDeps = {},
): Promise<LoadedImage | { error: string }> {
  if (file.type && !file.type.startsWith('image/')) {
    return { error: `That is a ${file.type || 'non-image'} file. Use a PNG, JPEG, SVG or WebP.` };
  }
  if (file.size > MAX_IMAGE_BYTES) {
    return { error: `${formatBytes(file.size)} is too large — keep images under ${formatBytes(MAX_IMAGE_BYTES)}.` };
  }

  const read = deps.readAsDataUrl ?? defaultReadAsDataUrl;
  const measure = deps.measure ?? defaultMeasure;

  let dataUri: string;
  try {
    dataUri = await read(file);
  } catch {
    return { error: 'That file could not be read.' };
  }

  let size: { width: number; height: number };
  try {
    size = await measure(dataUri);
  } catch {
    return { error: 'That file could not be read as an image.' };
  }

  const verdict = validateImage(role, size.width, size.height, file.size);
  if (!verdict.ok) return { error: verdict.message };
  return { dataUri, width: size.width, height: size.height, bytes: file.size, verdict };
}

function defaultReadAsDataUrl(file: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => (typeof reader.result === 'string' ? resolve(reader.result) : reject(new Error('not a string')));
    reader.onerror = () => reject(reader.error ?? new Error('read failed'));
    reader.readAsDataURL(file);
  });
}

/** A decode that never settles must not leave the control saying "Reading…" forever.
 *  Some engines (and jsdom) never fire `onerror` for an undecodable source. */
const MEASURE_TIMEOUT_MS = 6000;

function defaultMeasure(dataUri: string): Promise<{ width: number; height: number }> {
  return new Promise((resolve, reject) => {
    const probe = new Image();
    let settled = false;
    const finish = (fn: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      fn();
    };
    const timer = setTimeout(() => finish(() => reject(new Error('decode timed out'))), MEASURE_TIMEOUT_MS);
    probe.onload = () => finish(() => resolve({ width: probe.naturalWidth, height: probe.naturalHeight }));
    probe.onerror = () => finish(() => reject(new Error('decode failed')));
    probe.src = dataUri;
  });
}

/**
 * The first image on a clipboard, if there is one.
 *
 * Paste matters more than it looks for a logo: the shortest path from "our brand mark
 * is in this Figma frame" to "it is in the course" is ⌘C ⌘V, and making the author
 * export a file first is a step that exists only because we did not handle a paste.
 */
export function imageFromClipboard(data: DataTransfer | null): File | null {
  if (!data) return null;
  for (const item of Array.from(data.items ?? [])) {
    if (item.kind === 'file' && item.type.startsWith('image/')) {
      const file = item.getAsFile();
      if (file) return file;
    }
  }
  for (const file of Array.from(data.files ?? [])) {
    if (file.type.startsWith('image/')) return file;
  }
  return null;
}

/** Rough byte weight of a data URI, for the export-size estimate. base64 carries 3
 *  bytes in every 4 characters, so the payload is ~¾ of the string's length. */
export function dataUriBytes(dataUri: string | null | undefined): number {
  if (!dataUri) return 0;
  const comma = dataUri.indexOf(',');
  if (comma < 0) return 0;
  const body = dataUri.length - comma - 1;
  return Math.round(body * 0.75);
}
