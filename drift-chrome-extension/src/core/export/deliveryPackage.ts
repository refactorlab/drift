// How the finished artefacts reach the user: as a folder in a zip, or buried
// inside the PDF.
//
// The first version of this exporter only did the second, on the reasoning that
// one file is tidier than a folder. That was the wrong trade. Getting an MP3 out
// of a PDF attachment means opening Acrobat, finding
// View > Show/Hide > Navigation Panes > Attachments, and saving each file out one
// at a time — and Illustrator cannot extract them at all. A zip is ALSO a single
// download, but the audio is two clicks and a drag from a Premiere timeline.
//
// So the zip is the default and the single PDF is the option, not the reverse.
// The artefacts are identical either way; only the wrapper differs, which is why
// this module knows about packaging and nothing else.

import { zipSync, type Zippable } from 'fflate';

/** One file in the delivery, with the metadata both wrappers need. */
export interface ExportFile {
  /** Path inside the zip; also the attachment name in the PDF. */
  path: string;
  bytes: Uint8Array;
  mimeType: string;
  description: string;
}

export type DeliveryFormat = 'zip' | 'single-pdf';

export const SLIDES_PDF_NAME = 'slides.pdf';

/**
 * Bundle the artwork and its assets into a zip.
 *
 * Stored, not deflated: every payload of any size here — MP4, MP3, PDF — is
 * already compressed, so deflating them again costs seconds of CPU to save
 * fractions of a percent. The text files are small enough that it does not
 * matter either way.
 */
export function packageAsZip(pdf: Uint8Array, files: ExportFile[]): Uint8Array<ArrayBuffer> {
  const entries: Zippable = { [SLIDES_PDF_NAME]: [pdf, { level: 0 }] };
  for (const file of files) {
    entries[file.path] = [file.bytes, { level: 0 }];
  }
  return zipSync(entries) as Uint8Array<ArrayBuffer>;
}

/**
 * Where each asset sits inside the zip.
 *
 * Grouped into folders because a flat listing of twenty MP3s next to the PDF is
 * exactly the "lot of work" the zip is meant to avoid — the point is that someone
 * can open `audio/` and see their stems.
 */
export function zipPathFor(name: string): string {
  if (/\.(mp3|wav|m4a)$/i.test(name)) return `audio/${name}`;
  if (/\.(mp4|webm|mov)$/i.test(name)) return `video/${name}`;
  if (/\.(vtt|srt)$/i.test(name)) return `timings/${name}`;
  return name;
}
