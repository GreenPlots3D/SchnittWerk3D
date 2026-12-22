# Schnittwerk 3D

**Schnittwerk is a free, open-source desktop app (GPL-3.0) for cutting 3D models along freely chosen contours.** Extract fine details as separate inserts, join parts with pins, dowels, dovetails, magnets or ball joints, and split large models to fit your printer. STL, 3MF, STEP.

🇩🇪 [Deutsche Fassung](README.de.md) · ⌨️ [Keys and tricks](SHORTCUTS.md)

<!-- SCREENSHOT: one image of a model being cut + one exploded view with connectors -->

> **Status:** public beta. The interface is available in English and German.

## Why Schnittwerk?

Most cutting tools split models with straight planes. Schnittwerk cuts along the shape:

- **Contour cuts:** one click on a part such as a helmet, an arm or an eye is enough, and the separation line settles into the model's natural crease.
- **Details as inserts:** fine elements are cut out as separate parts and printed on their own, for example in another colour, without hundreds of filament changes.
- **All common connectors:** pins, dowels, dovetails, magnets and ball joints, keyed against rotation and with clearance per material.
- **Slide-in check:** before printing, Schnittwerk checks whether a part can actually be inserted.
- **Completely free and open source:** no subscription, no account, no cloud. Your models stay on your computer.

## Features

**Selecting what to cut**
- Magic wand: one click selects a whole part up to the next crease; Shift adds, Alt subtracts, a range slider makes the selection smaller or larger
- Brush with round, smooth edges; magnetic lasso that snaps into creases
- Automatic part suggestions: the model is split into likely parts you can pick with one click
- Neck finder: click on a neck, arm or leg and get suggested plane cuts
- Plane cuts (any angle), drawn contours (open lines or closed shapes, with a warning if a line would also cut another part of the model), dovetail profiles

**Cutting and joining**
- Curved cut surfaces that follow the contour, not just flat planes
- Insert cuts with depth, wall angle and clearance for separately printed details
- Connectors: tapered pins, loose dowels, fixed pins with matching holes, magnet holes, dovetails, ball joints and pivot pins
- Connector size adapts to the cut surface; pins are keyed so they only fit one way
- Seam numbers recessed into both cut faces, so you know which parts belong together
- Slide-in check: tests whether a part can actually be inserted
- Fit-test print for all connector types in three tolerances; tolerance saved per material

**Model tools**
- Printer selection with the build volumes of common printers, or custom dimensions
- Split large models to fit the build volume, with a size check per part
- Build plate view: parts are arranged on plates with an adjustable gap; select, move or delete parts directly in the view, and the 3MF export keeps the arrangement
- Flatten the bottom, rotate and auto-orient, primitives (box, cylinder, sphere, cone), boolean union and subtract
- Text: recessed, embossed or as a separate part
- Automatic repair of open or broken meshes (typical for AI-generated models)
- Handles models with millions of triangles; heavy work runs in the background so the window stays responsive

**Files**
- Import: STL, 3MF, OBJ, STEP
- Export: STL per part or as ZIP, 3MF with all parts and colours (opens in Bambu Studio / PrusaSlicer)
- Project files (`.schnittwerk`) with all parts, colours and connectors; autosave with crash recovery
- Undo / redo, exploded view

**Workflow**
- Tools grouped by workflow, with built-in help in every tool panel

## Download

Download the Windows installer (`Schnittwerk-3D-Setup-….exe`) from [Releases](../../releases). Versions marked *Pre-release* are betas: they work, but expect rough edges.

**Windows SmartScreen:** the installer is not code-signed yet, so Windows may show "Windows protected your PC" on the first start. Click **More info** and then **Run anyway**. Each release lists the SHA-256 checksum of the installer; you can compare it in PowerShell with `Get-FileHash .\Schnittwerk-3D-Setup-*.exe`. Code signing is planned.

The app works offline: it makes no network connections and collects no data.

## Build from source

Requirements: [Node.js LTS](https://nodejs.org)

```
npm install
npm start          # build and start the app
npm run dist       # build the Windows installer into release/
npm run build:web  # single HTML file that runs in Chrome or Edge
npm test           # regression tests of the geometry core (see tests/README.md)
npm run test:ui    # user interface smoke test (after npm run build:web)
```

Opening in VS Code: rename the folder `vscode-vorlage` to `.vscode`, then F5 starts the app.

## Tips for printing

Recommended radial tolerance: dowels 0.1–0.2 mm, pins 0.2 mm, magnets 0.1 mm. Tolerance depends heavily on printer and material, so print the fit test first (connector tool, key V).

## Built with

[manifold-3d](https://github.com/elalish/manifold) (robust booleans), [three.js](https://threejs.org) (3D view), [occt-import-js](https://github.com/kovacsv/occt-import-js) (STEP via OpenCascade), [Electron](https://www.electronjs.org). Text uses the Droid Sans font (Apache License 2.0).

## Contributing

Bug reports and ideas are welcome as [issues](../../issues). Please attach the model (or a link) if a cut goes wrong, and only share models you are allowed to share.

## About this project

Schnittwerk is a spare-time project by a maker. Most of the code is written by the AI Claude (Anthropic); the idea, requirements, test prints and decisions come from GreenPlots.

This has only recently become possible, and it does not diminish the value of professional software development. It simply means that today an individual can build, and give away, a tool they were missing themselves.

AI-written code can contain bugs. Every version is tested automatically and new features are checked with real test prints, but bug reports are still a great help.

## Like Schnittwerk?

If Schnittwerk is useful to you, please consider giving the repository a ⭐ with the **Star** button at the top right of this page. It helps others find the project. A free GitHub account is needed for that; downloading and using the app does not require one.

## Support the project

Schnittwerk is and will stay free.

## License

[GNU General Public License v3.0](LICENSE). You may use, change and share Schnittwerk; changed versions must also be released under GPL-3.0.
