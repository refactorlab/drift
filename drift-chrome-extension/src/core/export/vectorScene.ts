// The intermediate representation between "what the layouts drew" and "what the
// PDF contains".
//
// It exists so the two halves of the exporter can be developed, reasoned about
// and tested independently: the recorder turns canvas calls into a scene without
// knowing anything about PDF, and the PDF writer turns a scene into a page
// without knowing anything about canvas. The scene is also the natural place to
// assemble content the renderer never draws at all — the narration and timing
// annotations — because by the time we are here it is all just nodes.
//
// Layers are first-class rather than a flat node list, because named layers are
// half of what "editable in Illustrator" means in practice. A designer who opens
// the file wants to hide the backdrop, or select every heading, without
// rubber-banding across the artboard.

import type { Rgba } from './color';

/** A run of text placed at a resolved, baseline-left origin. */
export interface SceneText {
  kind: 'text';
  text: string;
  /** Baseline-left, in stage coordinates (y grows downward). Alignment and
   *  baseline have already been resolved away — the PDF writer just places it. */
  x: number;
  y: number;
  size: number;
  weight: number;
  /** The CSS stack as authored, so the writer can pick a matching base font. */
  fontStack: string;
  color: Rgba;
  /** Advance width at `size`, measured with the very font the PDF will embed. */
  width: number;
}

/** An axis-aligned filled rectangle — the single most common node by far. */
export interface SceneRect {
  kind: 'rect';
  x: number;
  y: number;
  width: number;
  height: number;
  color: Rgba;
}

/** Anything with curves: panels, badges, rules, connectors, and icon artwork. */
export interface ScenePath {
  kind: 'path';
  /** SVG path data in stage coordinates. */
  d: string;
  fill?: Rgba;
  stroke?: Rgba;
  lineWidth?: number;
  /** Stroke end shape. Absent means the PDF default, `butt`, which is also the
   *  canvas default — so only artwork that actually asked for round or square
   *  caps carries one. Icons do; nothing else the renderer draws does. */
  lineCap?: CanvasLineCap;
}

/**
 * A placed bitmap.
 *
 * The recorder keeps the live `CanvasImageSource` rather than encoded bytes
 * because `drawImage` is synchronous and encoding is not. Conversion happens
 * once, later, in the writer — which also lets several placements of the same
 * source share one embedded image.
 */
export interface SceneImage {
  kind: 'image';
  source: CanvasImageSource;
  x: number;
  y: number;
  width: number;
  height: number;
  opacity: number;
}

export type SceneNode = SceneText | SceneRect | ScenePath | SceneImage;

/** A named group of nodes. Becomes one Illustrator layer. */
export interface SceneLayer {
  name: string;
  nodes: SceneNode[];
  /** Layers a designer will usually want collapsed or hidden — the flattened
   *  texture, the timing annotations — start switched off in the PDF's default
   *  configuration so the artboard reads as the slide does. */
  hiddenByDefault?: boolean;
}

export interface VectorScene {
  /** Stage size in points. 1280×720 maps 1 canvas px to 1 PDF point. */
  width: number;
  height: number;
  layers: SceneLayer[];
  /** Human label for the artboard. */
  title: string;
}

/** Every distinct colour in a scene, as `#rrggbb` → first-seen colour, for the
 *  document swatch palette. Insertion-ordered so the palette is stable. */
export function collectSwatches(scenes: VectorScene[]): Map<string, Rgba> {
  const swatches = new Map<string, Rgba>();
  const add = (color: Rgba | undefined): void => {
    if (!color || color.a <= 0.001) return;
    const key = hexKey(color);
    if (!swatches.has(key)) swatches.set(key, color);
  };
  for (const scene of scenes) {
    for (const layer of scene.layers) {
      for (const node of layer.nodes) {
        if (node.kind === 'text' || node.kind === 'rect') add(node.color);
        else if (node.kind === 'path') {
          add(node.fill);
          add(node.stroke);
        }
      }
    }
  }
  return swatches;
}

function hexKey({ r, g, b }: Rgba): string {
  const byte = (n: number): string =>
    Math.round(Math.max(0, Math.min(1, n)) * 255)
      .toString(16)
      .padStart(2, '0');
  return `#${byte(r)}${byte(g)}${byte(b)}`;
}
