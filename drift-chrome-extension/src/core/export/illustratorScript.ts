// A one-drag Illustrator script that turns the exported PDF into ONE document
// with one artboard per slide.
//
// This exists because of the worst moment in the whole journey. Illustrator opens
// a multi-page PDF one page at a time, so a thirteen-slide deck means thirteen
// separate documents — and the standard advice ("use a multi-page import script")
// pushes the hardest step onto the person we just made a file for.
//
// We are the ones who know the page count, the artboard names and the stage size,
// so the script is GENERATED per export with all of that baked in. That removes
// the fragile part of every script of this kind — working out how many pages the
// PDF has — and lets it name each artboard after its slide.
//
// It is ExtendScript (Illustrator's automation dialect), not modern JavaScript:
// `var` only, no arrow functions, no `let`. Written defensively, because a script
// that half-runs and leaves eight stray documents open is worse than one that
// stops with a message.

const SCRIPT_NAME = 'Open all slides as artboards.jsx';

export interface IllustratorScriptOptions {
  /** Filename of the artwork PDF the script should import. */
  pdfName: string;
  /** One entry per page, in order — used to name the artboards. */
  artboardNames: string[];
  width: number;
  height: number;
}

export function illustratorScriptName(): string {
  return SCRIPT_NAME;
}

/** ExtendScript string literal: escape backslashes and quotes, nothing else. */
function jsString(value: string): string {
  return `"${value.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
}

export function buildIllustratorScript(options: IllustratorScriptOptions): string {
  const { pdfName, artboardNames, width, height } = options;
  const names = artboardNames.map(jsString).join(', ');

  return `// ${SCRIPT_NAME}
//
// Opens ${pdfName} and rebuilds it as ONE Illustrator document with one artboard
// per slide, instead of the page-at-a-time import Illustrator does by default.
//
// HOW TO RUN
//   Easiest: drag this file onto the Illustrator application icon.
//   Or:      File > Scripts > Other Script…  and choose this file.
//
// It looks for ${pdfName} beside itself first, so keep this script in the
// exported folder. If it cannot find it, it will ask.

#target illustrator

(function () {
  var PDF_NAME = ${jsString(pdfName)};
  var PAGES = ${artboardNames.length};
  var W = ${width};
  var H = ${height};
  var GAP = 80; // breathing room between artboards on the canvas
  var NAMES = [${names}];

  function locatePdf() {
    var here = File($.fileName).parent;
    // The script ships in an "illustrator" subfolder, so try the parent too.
    var candidates = [
      new File(here.fsName + "/" + PDF_NAME),
      new File(here.parent.fsName + "/" + PDF_NAME)
    ];
    for (var i = 0; i < candidates.length; i++) {
      if (candidates[i].exists) return candidates[i];
    }
    return File.openDialog("Where is " + PDF_NAME + "?", "*.pdf");
  }

  var pdf = locatePdf();
  if (!pdf || !pdf.exists) return;

  // Illustrator chooses the PDF page through a preference rather than an
  // argument, so it has to be set before each open and restored afterwards.
  var PAGE_PREF = "plugin/PDFImport/PageNumber";
  var previousPage = 1;
  try { previousPage = app.preferences.getIntegerPreference(PAGE_PREF); } catch (e) {}

  var master = app.documents.add(DocumentColorSpace.RGB, W, H);
  // Artboard rects are [left, top, right, bottom] with y increasing upward, so a
  // page that starts at the origin runs DOWN to -H.
  for (var i = 1; i < PAGES; i++) {
    var x = i * (W + GAP);
    master.artboards.add([x, 0, x + W, -H]);
  }
  for (var n = 0; n < PAGES && n < master.artboards.length; n++) {
    master.artboards[n].name = NAMES[n] || ("Slide " + (n + 1));
  }

  var imported = 0;
  var failed = 0;

  for (var p = 0; p < PAGES; p++) {
    var source = null;
    try {
      app.preferences.setIntegerPreference(PAGE_PREF, p + 1);
      source = app.open(pdf);
      source.selectObjectsOnActiveArtboard();
      if (source.selection && source.selection.length > 0) {
        app.copy();
        source.close(SaveOptions.DONOTSAVECHANGES);
        source = null;
        app.activeDocument = master;
        master.artboards.setActiveArtboardIndex(p);
        // Paste in Place keeps each slide's coordinates relative to its artboard;
        // a plain paste would drop everything in the centre of the current view.
        app.executeMenuCommand("pasteInPlace");
        imported++;
      } else {
        failed++;
      }
    } catch (err) {
      failed++;
    }
    // Never leave a half-opened source document behind.
    if (source !== null) {
      try { source.close(SaveOptions.DONOTSAVECHANGES); } catch (e2) {}
    }
  }

  try { app.preferences.setIntegerPreference(PAGE_PREF, previousPage); } catch (e3) {}
  app.activeDocument = master;

  var message = "Imported " + imported + " of " + PAGES + " slides as artboards.";
  if (failed > 0) {
    message += "\\n" + failed + " page(s) could not be placed — open them manually with File > Open.";
  }
  alert(message);
})();
`;
}
