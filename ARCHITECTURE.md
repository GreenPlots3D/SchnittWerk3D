# Architecture

Schnittwerk is a single-page app. `build.mjs` bundles everything into one HTML file; Electron
(`electron/main.js`) only opens that file in a desktop window. The geometry library (manifold-3d, WebAssembly)
is embedded in the page and also loaded by a background worker.

## Two halves: window and worker

```
 window (src/app.js + src/ui/*)                 worker (src/worker.js)
 ───────────────────────────────                ──────────────────────
 three.js view, panels, tools        jobs  ──▶   import and repair, cuts on the
 working mesh per part (≤ 400k tris) ◀── result  full-resolution original, connectors,
 selection, previews, undo                       automatic split, region cuts, booleans
```

- Every part has a **working mesh** (`p.m`, a `MeshPart` with plain `pos`/`tri` arrays) that the window shows
  and selects on, and for large models a **full-resolution original** (`p.hi`) that only the worker cuts.
- Long operations run in the worker through `workerCall({ job, ... })` (`src/ui/workers.js`). Large buffers are
  transferred, not copied (`packForWorker`). The window stays responsive while the worker computes.
- The window keeps its own Manifold instance (`W` in `src/ui/context.js`) for small, fast operations such as
  previews on the working mesh.

## Geometry modules (no DOM, shared by window, worker and tests)

| File | Purpose |
|---|---|
| `src/core.js` | Plane and contour cuts, connectors (dowels, pins, dovetails, magnets, joints), STL export |
| `src/region.js` | Region on the surface → separation line (min cut) → region cut with inserts and caps |
| `src/joints.js` | Connectors after a cut: shared cut faces between two parts and pin placement |
| `src/localjoint.js` | Builds connectors in and takes them out inside small boxes around each group (cut out, boolean, stitched back), with the full-part boolean as fallback |
| `src/chop.js` | Automatic split into build-volume sized parts (beam search over plane cuts) |
| `src/bedpose.js` | Rating of the poses a part can rest in on the print bed |
| `src/repair.js` | Mesh repair on import |
| `src/fittest.js` | Fit-test print for all connector types |
| `src/poly2d.js`, `src/raygrid.js`, `src/normals.js` | 2D polygons, fast ray picking, normals with sharp edges |

`tests/regression.mjs` exercises these modules directly on large models; `tests/ui.mjs` drives the whole app in a
browser.

## User interface (`src/app.js` and `src/ui/`)

`src/app.js` is the entry point. The modules in `src/ui/` only **declare** state and functions when they are
loaded; each exports a `setupX()` function that wires up its event handlers. `app.js` calls these in a fixed
order and then starts the geometry kernel and loads the demo model. Keeping all side effects in `setupX()` makes
the start-up order explicit and independent of the import order.

Rules that keep this working:

- Module-level initialisers must not read values from other UI modules (the bundler turns them into plain
  variables, so reading too early gives `undefined` instead of an error). Put such code into `setupX()`.
- A module-level `let` can only be reassigned in its own module. Other modules use the exported setter
  (`setDownAt`, `setPartNo`, ...).
- `scene.js` is the exception: it has no dependencies besides `context.js` and builds the renderer, camera and
  controls directly when loaded, because every other module uses them.

| Module | Purpose |
|---|---|
| `context.js` | `$`, `fmt`, global `state` (parts, history, mode), Manifold handle `W`, status line, `busy()` |
| `scene.js` | Renderer, camera, orbit controls, lights, grid, `world` group (Z up) |
| `mesh.js` | `MeshPart`, conversions between arrays, Manifold objects and three.js geometry |
| `workers.js` | Background worker and job queue (`workerCall`) |
| `view.js` | Part meshes, exploded view, print-plate layout, camera framing |
| `pointer.js` | Ray picking and the click dispatcher of the 3D view |
| `parts.js` | Part list, naming, build-volume fit check, weight and print time estimate |
| `modes.js` | Switching modes and tools, keyboard shortcuts, theme, `refreshAll()` |
| `layout.js` | Right panel, help popover, first-time hints, remembered sections |
| `history.js` | Undo/redo snapshots and cleanup of unused geometry |
| `cut.js` | `runCut()`: common flow for all cut types (worker job, replace parts, undo entry) |
| `cut-plane.js` | Plane cut and its live preview |
| `contour.js` | Contour cut on the 2D canvas (free view following the 3D camera with lock, zoom, pan, shaded model, raster, depth limit fields) |
| `contour-depth.js` | Handles in the 3D view for the depth limit of a closed contour |
| `suggest.js` | Cut suggestions after a click on the model |
| `region-tool.js` | Magic wand, background part detection, automatic part suggestions, selection operations |
| `lasso.js`, `brush.js` | Lasso and brush for region selection |
| `region-preview.js` | Preview of a region cut: caps, inserts, inside tests, overlay |
| `connectors.js` | Connector types and parameters, manual placement |
| `joint-tool.js` | Connectors after the cut: seams, pin suggestions, editing, applying |
| `settings.js` | Settings window: sections, `openSettings(page)`, Ctrl+, ; pages fill themselves on the `settingsshow` event |
| `materials.js` | Material profiles (clearance, shrink, density), settings page "Material und Passung" |
| `split.js` | Automatic split: plan preview and execution (search in `src/chop.js`) |
| `transform.js` | Rotate/move gizmo, lay face flat, automatic orientation |
| `bed.js` | Lay all parts in their best pose on the bed (one undo step) |
| `hand-tool.js` | Ctrl + drag and the parts tool (select, move, delete in the view) |
| `modeling.js` | Primitives, booleans, fit test, recessed and embossed text, flatten bottom |
| `paint.js` | Colour tool for multi-material printing |
| `printer.js` | Printer profiles and build volume (right panel and settings page "Drucker") |
| `export.js`, `project.js` | STL/3MF export; project files and autosave |
| `load.js` | Loading STL, OBJ, 3MF and STEP, one-off import scale, demo model |

## Interface language (`src/i18n.js`, `src/i18n/en.js`)

German is the source language. Every text in the code is written in German and doubles as the key into the
English dictionary `src/i18n/en.js`:

- In the code, texts go through `tl('Text with {placeholder}', { placeholder: value })`; singular/plural through
  `tln(n, 'one form', 'other form', vars)`; numbers through `tlNum(n)` or `toLocaleString(locale)`.
  The function is called `tl`, not `t`, because `t` is a common local variable name in the geometry code.
- Static texts in `index.template.html` need no keys: `translateDom()` translates text, `title`, `placeholder` and
  `aria-label` at start. `data-i18n="no"` leaves an element alone (product names, numbers);
  `data-i18n-ctx="context"` gives a German word with two meanings its own key `context|text`.
- Data that is stored (material names, printer ids, connector side values) stays German and is only translated
  where it is shown.
- The language is fixed while the app runs; a change applies after a reload. The worker gets it from the window
  (`self.__SCHNITTWERK_LANG`, set in front of the worker code).
- A new text without an English entry shows up in German; `npm run test:ui` fails on it (step "Englische
  Oberfläche").

## Typical flow: a cut

1. The user picks a cut in one of the tools (`cut-plane.js`, `contour.js`, `region-tool.js`, `split.js`, ...).
2. `runCut()` (`cut.js`) sends the job with the part's original (or its working mesh, if there is no original)
   to the worker.
3. The worker cuts the original, adds connectors, cuts the working mesh as well when the part has an original,
   and returns the new parts.
4. `parts.js`/`view.js` rebuild the part list and meshes; `history.js` stores the undo entry.
