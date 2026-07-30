// Scene → PDF page. The half of the exporter that knows about PDF and nothing
// about canvas.
//
// Coordinates: a scene is y-DOWN from its top-left (canvas convention); PDF is
// y-UP from the bottom-left. Every placement here flips through `page.height`.
// The one exception is `drawSvgPath`, which pdf-lib already emits with a y-flip —
// giving it the page height as its origin makes SVG/stage coordinates line up
// exactly, so path data goes across untouched. (Verified against the emitted
// operator stream, not assumed.)
//
// Layers: PDF Optional Content Groups are the closest thing to an Illustrator
// layer, and marked-content sequences are how page content is assigned to one.
// pdf-lib has no OCG API, so the object graph is assembled by hand — and because
// it is hand-assembled against a spec rather than a typed API, the whole thing is
// guarded: if anything about it fails, the export continues WITHOUT layers rather
// than failing. Losing the layer panel is a nuisance; losing the export is a bug.

import {
  LineCapStyle,
  PDFDict,
  PDFHexString,
  PDFName,
  PDFOperator,
  PDFOperatorNames,
  rgb,
  type PDFDocument,
  type PDFPage,
  type PDFRef,
} from 'pdf-lib';
import type { Rgba } from './color';
import type { PdfFontBank } from './pdfFonts';
import { sanitizeForPdf } from './pdfFonts';
import type { SceneImage, SceneNode, VectorScene } from './vectorScene';

/**
 * Turns a live bitmap into PNG bytes.
 *
 * Injected rather than imported because encoding needs a canvas, which exists in
 * the side panel and not in a unit test. A null return means "skip this image",
 * which keeps the rest of the page intact.
 */
export interface ImageEncoder {
  toPng(source: CanvasImageSource, width: number, height: number): Promise<Uint8Array | null>;
}

export interface WriteScenesOptions {
  doc: PDFDocument;
  fonts: PdfFontBank;
  scenes: VectorScene[];
  images: ImageEncoder;
  /** Called after each page, for the progress bar. */
  onPage?: (completed: number, total: number) => void;
  signal?: AbortSignal;
}

export interface WriteScenesResult {
  pages: number;
  /** Layer names that made it into the document's optional-content config. */
  layerNames: string[];
  /** Of those, the ones that start switched off. */
  hiddenLayerNames: string[];
  /** True when the OCG graph was written; false means a flat, layerless document. */
  layered: boolean;
  imagesEmbedded: number;
  imagesSkipped: number;
}

const toRgb = (c: Rgba) => rgb(c.r, c.g, c.b);

/** Canvas cap → PDF cap. Same three shapes in both models, so this is a rename
 *  rather than an approximation; `butt` is the default on both sides. */
function pdfLineCap(cap: CanvasLineCap | undefined): LineCapStyle {
  if (cap === 'round') return LineCapStyle.Round;
  if (cap === 'square') return LineCapStyle.Projecting;
  return LineCapStyle.Butt;
}

export async function writeScenes(options: WriteScenesOptions): Promise<WriteScenesResult> {
  const { doc, fonts, scenes, images, onPage, signal } = options;

  const layerNames = distinctLayerNames(scenes);
  const hiddenNames = hiddenLayerNames(scenes);
  const layers = tryCreateLayers(doc, layerNames, hiddenNames);

  // One embedded image per distinct source, however many times it is placed —
  // an icon repeated across twelve slides should be one object, not twelve.
  const embedded = new Map<CanvasImageSource, Awaited<ReturnType<PDFDocument['embedPng']>> | null>();
  let imagesEmbedded = 0;
  let imagesSkipped = 0;

  for (const [index, scene] of scenes.entries()) {
    signal?.throwIfAborted();
    const page = doc.addPage([scene.width, scene.height]);

    for (const layer of scene.layers) {
      const membership = layers?.begin(page, layer.name);
      for (const node of layer.nodes) {
        if (node.kind === 'image') {
          const drawn = await drawImage(node);
          if (drawn) imagesEmbedded += 1;
          else imagesSkipped += 1;
        } else {
          drawNode(page, node);
        }
      }
      membership?.end();
    }

    onPage?.(index + 1, scenes.length);
  }

  return {
    pages: scenes.length,
    layerNames: layers ? layerNames : [],
    hiddenLayerNames: layers ? hiddenNames : [],
    layered: !!layers,
    imagesEmbedded,
    imagesSkipped,
  };

  function drawNode(page: PDFPage, node: Exclude<SceneNode, SceneImage>): void {
    const height = page.getHeight();
    if (node.kind === 'text') {
      const clean = sanitizeForPdf(node.text);
      if (!clean.text.trim()) return;
      page.drawText(clean.text, {
        x: node.x,
        y: height - node.y,
        size: node.size,
        font: fonts.faceFor(node.fontStack, node.weight),
        color: toRgb(node.color),
        opacity: node.color.a,
      });
      return;
    }
    if (node.kind === 'rect') {
      page.drawRectangle({
        x: node.x,
        // PDF rectangles grow upward from their origin, so the origin is the
        // scene rect's BOTTOM edge.
        y: height - node.y - node.height,
        width: node.width,
        height: node.height,
        color: toRgb(node.color),
        opacity: node.color.a,
      });
      return;
    }
    // Path data is already in scene space; anchoring the SVG origin at the page
    // top-left lets pdf-lib's own y-flip do the conversion.
    page.drawSvgPath(node.d, {
      x: 0,
      y: height,
      color: node.fill ? toRgb(node.fill) : undefined,
      opacity: node.fill?.a,
      borderColor: node.stroke ? toRgb(node.stroke) : undefined,
      borderOpacity: node.stroke?.a,
      borderWidth: node.stroke ? (node.lineWidth ?? 1) : undefined,
      borderLineCap: node.stroke ? pdfLineCap(node.lineCap) : undefined,
    });
  }

  async function drawImage(node: SceneImage): Promise<boolean> {
    const page = doc.getPage(doc.getPageCount() - 1);
    let image = embedded.get(node.source);
    if (image === undefined) {
      const png = await images.toPng(node.source, node.width, node.height);
      image = png ? await doc.embedPng(png) : null;
      embedded.set(node.source, image);
    }
    if (!image) return false;
    page.drawImage(image, {
      x: node.x,
      y: page.getHeight() - node.y - node.height,
      width: node.width,
      height: node.height,
      opacity: node.opacity,
    });
    return true;
  }
}

/** Layers every scene agrees should start hidden. */
function hiddenLayerNames(scenes: VectorScene[]): string[] {
  const hidden: string[] = [];
  for (const scene of scenes) {
    for (const layer of scene.layers) {
      if (layer.hiddenByDefault && !hidden.includes(layer.name)) hidden.push(layer.name);
    }
  }
  return hidden;
}

function distinctLayerNames(scenes: VectorScene[]): string[] {
  const names: string[] = [];
  for (const scene of scenes) {
    for (const layer of scene.layers) {
      if (!names.includes(layer.name)) names.push(layer.name);
    }
  }
  return names;
}

interface LayerWriter {
  /** Open a marked-content sequence for `name` on `page`; null when unknown. */
  begin(page: PDFPage, name: string): { end(): void } | null;
}

/**
 * Build the optional-content graph: one OCG per layer name, registered in the
 * catalog, plus the per-page resource entries that let content reference them.
 *
 * Returns null on any failure, which the caller treats as "write a flat document".
 */
function tryCreateLayers(doc: PDFDocument, names: string[], hidden: string[]): LayerWriter | null {
  if (!names.length) return null;
  try {
    const context = doc.context;
    const refs = new Map<string, PDFRef>();
    const order: PDFRef[] = [];

    for (const name of names) {
      // `/Name` must be a TEXT STRING, not a name object. Handing `context.obj` a
      // bare JS string would produce `/Narration#20&#20Timing` — a mangled label
      // for anything containing a space, which is most of them.
      const ref = context.register(
        context.obj({ Type: 'OCG', Name: PDFHexString.fromText(name) }),
      );
      refs.set(name, ref);
      order.push(ref);
    }

    // The artboard must LOOK like the slide when it opens. Annotation layers — the
    // narration script and its timings — are reference material printed over the
    // top, so they ship switched off and are one click away in the Layers panel.
    // Shipping them visible buries the design under its own production notes.
    const off = order.filter((_, index) => hidden.includes(names[index]));
    const on = order.filter((ref) => !off.includes(ref));

    doc.catalog.set(
      PDFName.of('OCProperties'),
      context.obj({
        OCGs: order,
        D: { Order: order, ON: on, OFF: off },
      }),
    );

    // A stable, legal resource key per layer — PDF names cannot contain spaces.
    const resourceKeys = new Map<string, string>();
    names.forEach((name, index) => resourceKeys.set(name, `oc${index}`));

    return {
      begin(page, name) {
        const ref = refs.get(name);
        const key = resourceKeys.get(name);
        if (!ref || !key) return null;
        try {
          registerPageProperty(page, key, ref);
          page.pushOperators(
            PDFOperator.of(PDFOperatorNames.BeginMarkedContentSequence, [PDFName.of('OC'), PDFName.of(key)]),
          );
          return {
            end: () => page.pushOperators(PDFOperator.of(PDFOperatorNames.EndMarkedContent)),
          };
        } catch {
          return null;
        }
      },
    };
  } catch {
    return null;
  }
}

/** Point the page's `/Resources /Properties` at an OCG so content can name it. */
function registerPageProperty(page: PDFPage, key: string, ref: PDFRef): void {
  page.node.normalize();
  const resources = page.node.Resources();
  if (!resources) throw new Error('page has no resource dictionary');
  const propertiesKey = PDFName.of('Properties');
  let properties = resources.lookupMaybe(propertiesKey, PDFDict);
  if (!properties) {
    properties = page.doc.context.obj({}) as PDFDict;
    resources.set(propertiesKey, properties);
  }
  properties.set(PDFName.of(key), ref);
}
