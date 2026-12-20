# Regression tests

`tests/regression.mjs` tests the geometry core (`src/core.js`, `src/region.js`, `src/fittest.js`) without the user interface on large test models and compares the results with a saved reference.

## Setup

The test models are not part of this repository. Copy `tests/modelle.example.json` to `tests/modelle.json` and enter the folder containing your STL files and the models to test:

```json
{
  "ordner": "/path/to/your/models",
  "modelle": [
    { "name": "Figure", "datei": "figure.stl", "schnitthoehe": 0.5 }
  ]
}
```

- `schnitthoehe`: height of the test cut, as a fraction of the model height
- `segmentierung` (optional): a reference segmentation (STL with one body per part) used to measure the hit rate of the part suggestions

`tests/modelle.json`, `tests/vergleichsstand.json` (reference results) and `tests/ergebnisse/` (reports) are local files and are not committed.

## Running

```
npm install
npm test                      # all models
npm test -- --nur <name>      # only models whose name contains <name>
npm test -- --neu             # save the current results as the new reference
npm test -- --config <file>   # use another config file
```

The first run on a computer stores the reference, including computation times. A report is written to `tests/ergebnisse/` as a Markdown table.

## What is checked

| Check | Result on failure |
|---|---|
| Model loads watertight, working mesh is created | error |
| Magic wand at fixed spots with three tolerances: selection sizes | deviation |
| Magic wand followed by a brush stroke: selection stays complete | error |
| Plane cut without connectors: parts watertight, volume preserved | error |
| Plane cut with dowel, pin, magnet, ball joint, pivot pin: parts watertight, connector count, collisions | error or deviation |
| Magic wand cut with tapered pin: parts watertight, separation lines | error or deviation |
| Lasso around the model: area found, share | error or deviation |
| Part suggestions: count, and hit rate against the reference segmentation if given | deviation |
| Fit-test print: all parts watertight, no intersections | error |
| Slide-in check: straight pocket fits, undercut jams, oblique pocket only at an angle | error |
| Computation times | "slower" if more than 30 % slower than the reference |

## Limitations

- Only the geometry core is tested, not mouse interaction, rendering or the worker flow of the UI.
- The brush is simulated (a band along the boundary), not painted with real mouse movements.
- The engraving in the fit-test print is replaced by simple rectangles; the real font is only used by the app.

## User interface smoke test

`tests/ui.mjs` opens the web build in a headless Chromium and uses every tool once on the built-in example figure. Each step fails on a JavaScript error in the page or when the expected result is missing.

```
npm i --no-save playwright && npx playwright install chromium   # once
npm run build:web
npm run test:ui
```

## Continuous integration

`.github/workflows/checks.yml` runs on every pull request and push to `main`, and as the first stage of every release:

- regression tests on a generated model: `node tests/ci-model.mjs <folder>` writes the example figure as an STL file and a config, then `npm test -- --config <folder>/modelle.json`. Without a saved reference only the hard checks can fail;
- the user interface smoke test on the web build with the desktop security policy (`SCHNITTWERK_CSP=1 npm run build:web`);
- `node tools/audit-shipped.mjs`: dependency audit including the bundled devDependencies.
