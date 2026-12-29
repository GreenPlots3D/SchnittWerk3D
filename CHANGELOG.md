# Changelog

All notable changes to Schnittwerk 3D are documented in this file.

## [Unreleased]

### Fixed
- Path tool: a line round a deep fold (the corner of a mouth) no longer loses part of the selection with "Straight", stubs and inserts after an earlier cut, and "Follows the line" no longer leaves a paper-thin rim there. Where the cut face would run through the selected surface, the cut starts with a short wall into the material along one plug axis (2 mm, deeper only where needed, at most half the material, 5° draft like an insert); flush cuts onto a surface are unchanged. The working mesh of a part is made from the original when its own cut would lose such a fold

## [0.1.0-beta.4] - 2026-12-28

### Added
- Error report: a "Report a problem" button in the header (speech bubble with the words; only the symbol in a narrow window; also under Settings › About and next to every error message) opens a short text about the current state: version, system, tool, size of the selected part, the last cut and the latest messages. "Copy to clipboard" puts it where you paste it (GitHub issue, message). The program sends nothing; the text holds no file names, paths or part names. An optional block "To reproduce" adds the numbers of the last cut (points of the line or path, brush strokes, stub and insert settings, view)
- Path tool: after every cut the program measures how far the cut edge runs from each drawn line and warns from 6 mm; the report contains the measurement
- Path tool: "See-through" switch (key X) makes the model glassy while the path is edited; points are set and dragged on the surface at the line, through whatever lies in front of it. Points on the far side cannot be grabbed
- View: new button "Show the whole figure" (top right of the 3D view, also the Home key) zooms out to all parts in one click; viewing direction, selection and tool stay unchanged
- Exploded view: double-clicking the pull handle switches the direction of that part: automatic, sideways, forwards, upwards, then back to automatic. The choice is per part, can be undone with Ctrl+Z and is saved in the project. Dragging the handle never counts as the first click of a double-click

### Changed
- Path tool: the cut follows the drawn lines exactly. Strokes that cannot be laid on the original at the first try are retried with a turned plane instead of making the whole cut snap along triangle edges. After a short pause the coloured area and the lines are recomputed on the full-resolution original in the background, exactly as the cut lays them, so the blue area ends at the line; any edit or cut stops this at once
- Magic wand "Convert to path": the converted path behaves like a path set by hand (visible points only, straight lines between them, more points where the line bends); on coarse meshes the steps of single triangles no longer each become a point. The status line says that the path is a starting point to check and correct
- Path editing: recalculating after a point is let go is faster on large models
- Stub of a straight cut: the shown stub follows a handle drag or a typed value at once; the exact stub is worked out in the background and replaces it. On a large model a stub change takes about 0.3 s instead of 2.3 s
- Undo (Ctrl+Z) of a cut shows the selection the cut was made from at once instead of working it out again
- Exploded view: a part held at several places (for example an egg against an arm, a jacket and a base) leaves in a direction that is free at every one of them; a part held by opposing faces (a pupil through the eye into the head) keeps its direction
- Release workflow: starts by itself when a merged pull request changes the version in `package.json`; other changes to `package.json` (such as dependency updates) do not start it. "Run workflow" still works by hand, publishing stays manual, and a version that already has a release, a draft or a tag still stops the run

### Fixed
- Cut along the line on a flat base (for example an egg standing on a plinth): the cut face on the base is one even plane again, without fan-shaped triangles, and the edge of the cut part runs straight
- Path cut from a converted magic wand selection could run up to 12 mm beside the drawn line
- Cuts no longer leave extra bodies of 0 mm³ on a part; running out of memory in the background calculation now gives a message with what to do instead of the raw error
- Selection cut next to an air gap (for example a leg inside a boot rim): the cut face no longer spans the gap and leaves a jagged lump; the preview no longer shows a green patch there
- Stub preview with the brush: a straight cut with a stub below a brush selection now shows the stub in the preview and its handles like every other selection
- Stub on a narrow line (a thin brush stroke): the wall and the smoothing radius shrink with the line, so a stub of at least 1.4 mm still fits instead of reporting "stub too small"
- Glassy view while setting a stub or editing a cut: coloured faces turn glassy with the part and come back afterwards
- Pull handle: right after a cut it no longer disappears when the part is pushed back to its start position; a drag on it never counts as a double-click
- Exploded view: a cut face that only covers part of a wall is no longer taken for a firm stub axis, which kept a part from choosing a free direction
- View: the model no longer looks cut open when zooming in very close
- Error report: the graphics card line is no longer cut in the middle of a word

## [0.1.0-beta.3] - 2026-12-23

### Added
- Edit the last cut: after a cut with the magic wand, brush, lasso or path tool the card "Edit cut" stays open. Cut kind, stub (length, wall angle, size, tilt, shape) and insert depth and wall angle can still be changed; the cut is redone in place and both pieces keep their name, colour and position. "Done", Esc or the next step fixes the cut
- Magic wand: "Convert to path" turns the separation lines of a selection into smooth paths with a few anchor points. Drag an anchor to move it, click on the line to add one, Alt + click to delete one; the slider "Smoothing" keeps anchors you placed by hand. "Back to selection" restores the magic wand selection
- Stub shapes "rectangle with rounded corners" and "round" (also oval): width, height and rotation are set in the panel or with handles in the view. While dragging, the allowed area is shown in green; a stub never breaks through the surface, it is made smaller or stops at the edge and the note says so
- Straight cut with a stub: the stub can be moved sideways and up or down and put back with "Centre"; while its settings are open the model turns glassy, so the stub inside stays visible
- Contour tool: the drawing view "Free (follows the 3D view)" is the new default. The drawing shows the model from the direction of the 3D view and turns along with it; the first point fixes the direction (lock button), so the 3D view can be turned to check the cut. A contour drawn in another direction is put aside instead of lost, "Bring contour back" restores it
- Contour tool: "Limit cut depth" for a closed contour cuts only a set depth instead of through the whole model, e.g. to separate a sleeve that is fused to a jacket; two handles in the 3D view set start and end. The drawing area zooms with the mouse wheel, pans with the middle or right mouse button, shows the model shaded with its edges and offers raster steps of 0.1 and 0.5 mm
- Exploded view: pull a single part out at a round handle; after a cut only the new part moves out; "Together" and "Apart" glide all parts back in place and out again. A part with a stub or insert moves out exactly along the stub axis; small parts such as eyes and nose move together with the part they sit in. The handle pulls a part along its own direction relative to the part it sits in, and the parts attached to it move along; a direction snaps to a main axis only when it is within about 30° of it
- Exploded view: the new button "Names" shows the part names in two columns beside the model, with a line to each part. A click on a name selects the part and shows it in the parts list
- Desktop app in full screen: "Exit full screen" and a close button in the header; F11 switches full screen on and off, Esc leaves it

### Changed
- Brush: a fast stroke stays one closed band; the edge of a stroke is round and exact in the preview and in the cut, also with a brush smaller than the triangles of a large model
- Path tool: the selected area ends exactly at the drawn line, also with several lines and after moving, adding or deleting points
- Straight cut with a stub along a steep line (for example around a beak): the stub no longer breaks through the surface beside the line, follows the cut face with its set length and is cut where the preview shows it. Cutting such a line on a large model takes about 11 s instead of 25 s
- Changing only the stub settings recalculates just the stub (about one second) instead of the whole selection
- Parts: nothing counts as selected until you pick a part; Esc deselects (after ending the running tool), and Delete does nothing without a selection. The pull handle and the highlights only show for a chosen part
- Points tool and neck finder: markers are small dots of fixed screen size
- Exploded view: the pull of a single part is no longer saved in the project file (older files open without it), so parts no longer fly far apart after opening a project. Changing the direction and "Apart" after "Together" start from a clean state; "Apart" with the slider at 0 moves the parts a useful distance apart
- Exploded view: the direction menu has three entries, "Automatic (insertion direction)", "Away from the center" and "On the build plate". Projects saved with one of the removed directions open with "Automatic"
- Contour tool: the raster starts switched off; when on, its snap points are shown and holding Alt skips it. Alt + click removes a point

### Fixed
- Path line: a small loop or a point passed twice no longer makes the whole line fall back to rough triangles in the preview; the loop is left out, and a line that still cannot be split is reported
- Rectangle and round stub no longer jump back to the far edge on the next drag
- Edit cut: the glass view ends with "Done", so the magic wand works again at once
- Magic wand reach slider no longer jumps when moving away from "Auto"
- Opening the connector tool after loading a new model no longer throws an error
- Cutting around a part that was cut out earlier (an eye around its pupil, each with a stub) no longer fills the socket of the earlier part: each side of a cut is kept within the model body, and where both sides still claim the same material the selected side keeps it. Parts cut before this fix keep the filled socket and have to be cut again
- Straight cut with a stub: a fold of the surface inside the line that no stub holds (e.g. an eyelid next to an eye) no longer comes out as a loose second body of the cut-out part; it stays with the rest
- Exploded view: the pull handle also shows for a selected part while everything is shown together, and the distance slider reads 0 then; a pupil whose stub reaches through the eye into the head moves with the eye; a round stub in a narrow rim comes off along its axis instead of snapping to a main axis

### Changed (project)
- Release workflow: started only by hand. Publishing a draft no longer starts a second build. A run stops at once with a clear message when the version already has a release, a draft or a tag

### Security
- Build tooling: `plist` (used by electron-builder only for macOS signing) raised to 5.2 to close a high-severity advisory (GHSA-rwwr-mcmf-whxp); not part of the app

## [0.1.0-beta.2] - 2026-12-21

### Security
- Release workflow split into three jobs with the least rights each: checks, build (read-only) and publish (the only job with write access, runs no project code). A release draft is only built when every check passes
- Checks on every pull request and push to main: privacy and secrets scan, dependency audit, regression tests on a generated model and the user interface smoke test
- Dependency audit covers the libraries bundled into the app (they are devDependencies, so a production-only audit would skip them): any known vulnerability in a shipped package blocks, in build tooling from severity high; registry signatures are verified, pull requests are checked for newly added vulnerable dependencies
- GitHub Actions pinned to full commit SHAs, gitleaks download verified by checksum, checkout without stored credentials
- Dependabot opens weekly update pull requests for npm packages and GitHub Actions
- Release assets include a `.sha256` file next to the installer
- three.js updated from 0.170 to 0.187
- Electron fuse `EnableNodeCliInspectArguments` switched off: the installed app ignores `--inspect` and similar switches, so no debugger can be attached to its main process from the command line. Release and smoke-test builds verify that every fuse in the built app matches the configuration (`tools/check-fuses.cjs`)

## [0.1.0-beta.1] - 2026-12-20

First public development snapshot.

### Added
- Desktop app safeguards: a memory guard closes the window when the app uses more than 70 % of the computer's memory, only one copy runs at a time, a reload loop is stopped, and a start log (`start.log` in the user data folder) records load steps, crashes and memory use
- English user interface: the language (Deutsch / English) can be chosen under Settings › Language and appearance and is remembered; the first start follows the language chosen in the Windows setup, otherwise the system language. Changing it restarts the window, the current work is reopened from the autosave
- Windows setup with a language selection (German / English), app icon, publisher and version info; the window menu follows the interface language
- Put parts back to their place: an arrow in the parts list for a single part moved by hand, "Alle zurück" next to the explode slider for all of them (per view, undoable)
- Path tool ("Pfad", key D): an own separation line drawn like in a drawing program. Points are set one by one around the part, the line runs straight between them over the surface (along the plane through both points that stands upright on the surface) instead of snapping into creases; the points stay exact corners of the cut line. Then cut with any cut kind The triangles under the strokes are split along the line before cutting, so the cut edge, the selected area in the preview and the stub or insert sit exactly on the drawn line; dragging a point stays smooth on large models. Strokes whose view plane does not connect their two points (a line across a depth jump) are bridged along an upright plane through both points instead of failing.
- Region cuts with a stub: size in percent (shrinks the stub about its thickest spot) and the shape "round" (the largest circle at the thickest spot), for narrow or curved bases where a stub following the line would be a thin crescent
- Lay parts on the print bed in their best pose: "Alle Teile optimal hinlegen" in the print plate tool, and an option to do it right after the automatic split. Poses are rated by cut face down (hidden after assembly), flat contact, overhang area, fit in the build volume and a stable stand; "Automatisch ausrichten" uses the same rating and steps through the next best poses
- `ARCHITECTURE.md`: short overview of the code structure for contributors
- Region selection with magic wand, round brush and magnetic lasso that snap into the creases of the model
- Automatic part suggestions based on crease detection
- Neck finder, plane cuts, drawn contour cuts and dovetail profiles
- Curved cut surfaces that follow the separation line
- Insert cut with depth, wall angle and clearance for separately printed details
- Connectors: tapered pins, loose dowels, fixed pins, magnet holes, ball joints and pivot pins; keyed pins, automatic size from the cut face, placement after the cut
- Recessed seam numbers, slide-in check and fit-test print; clearance saved per material
- Automatic split to the build volume, flatten bottom, rotate and auto-orient, primitives and booleans, text tool
- Automatic mesh repair; models with millions of triangles processed in background workers
- Import of STL, 3MF, OBJ and STEP; export of STL, ZIP and 3MF with parts and colours
- Project files with autosave and crash recovery, undo/redo, exploded view and build plate view
- Build plate view arranges parts around the largest one with an adjustable gap; the 3MF export uses the same arrangement
- Resizable and collapsible right panel; part names use the full row width
- Hover highlight of the face that will lie on the plate when picking a face in the rotate tool
- Parts tool (H): select parts in the view (Shift for several), move them on the plate, delete them; manual positions in the plate view are kept in the 3MF
- User interface smoke test (`npm run test:ui`) that uses every tool once on the example figure
- Printer selection with build volumes of common printers; manual sizes switch to a custom setting, the choice is stored and saved with the project
- Contour tool: clicking the first point closes the contour; the 3D view faces the drawing direction; a warning when the extension of an open line runs through another part of the model
- Help button in each tool panel and a setting to always show help texts
- Automatic split onto the build volume searches cut plans (beam search over plane cuts on a coarse mesh) and offers up to three previews; fewest parts first, then short seams at narrow spots facing away from the viewer, each cut face able to hold a connector
- Material list with common filaments (PLA variants, PETG, ABS, ASA, HIPS, PC, PA, PP, TPU, PVA, BVOH and fibre-filled grades), each with starting clearances and typical shrink; overview table in the settings, values editable and stored
- Parts that only fit turned flat on the plate are marked "passt ↻" and are turned automatically in the plate view and the 3MF
- Parts list shows an estimated weight per part and in total for the current material; the tooltip adds filament length and print time (two walls, 15 % infill, no supports; the slicer is exact)
- Contour tool: besides the dovetail, a straight line can now become a puzzle profile (round knobs on a neck) or a tongue-and-groove profile
- UI smoke test: `UI_ONLY=<text>` runs only the matching steps
- Screw connector: socket head cap screw (M3, M4 or M5) through one part with the head sunk in a bore from the outside, held in the other part by a hex nut pushed in from the side or by a heat-set threaded insert. The screw length is rounded to standard lengths and reported as a shopping list; a part thinner than the set clamp length gets a through hole with the head resting on its surface; when no short way out for the nut exists within 40 mm, that spot gets an insert hole instead. Warnings for deep head bores and bores that break out sideways
- Connector tool, screws: the head bore is measured on the whole parts before applying (depth, sideways break-out, way in for the nut) and shown in the preview; the head side is chosen automatically where the bore is shorter or does not break out, until the side is swapped by hand
- Rectangular pin connector ("Vierkant-Zapfen") in the connector tool: length, width, height and side wall angle are set freely; the long side is lined up with the long direction of the cut face, the pocket in the other part is grown by the clearance of the material, break-out and wall checks use the rectangular shape
- Connector tool: rectangular pins can be turned around their axis per pin, and "Gerade setzen" resets tilt and turn; after the automatic suggestion for pins and dowels the slide-in check runs by itself, and when only an oblique direction up to 30° is free a button tilts all connectors of the face onto it
- Connector tool: built-in connectors can be changed afterwards. The tool lists them per cut face with "Bearbeiten" (take them out and load them with their settings for moving, tilting and turning), "Entfernen" and "Automatisch reparieren" (when the slide-in check finds the part jams, the pins are tilted onto the free insertion direction and built in again). Only the zone around the connectors and the material it held before are kept, also in project files; any later change of a part's geometry ends this

### Security
- Content Security Policy in the desktop app: the page runs only its own embedded scripts and may not connect to the internet or load anything from outside; a second filter in the app refuses every network request
- The window cannot be navigated away from the app or open new windows; links open in the default browser only for https addresses
- Camera, microphone, location, notifications and device access are refused; spell checking is off, so no dictionaries are downloaded from Google at the first start
- Save dialog: the suggested name is reduced to a plain file name and starts in the Downloads folder; model and project names are cleaned before they become file names
- Project files are checked before use: only known settings, numbers and colours are taken over, references to stored data must point to real data, so a manipulated file cannot change other parts of the app
- Zip bomb protection: 3MF and project files whose unpacked size would exceed 2 GB are refused before unpacking; damaged STL files give a clear message
- Electron 45 (was 33, which no longer received security updates), electron-builder 26, esbuild 0.28. Electron fuses: the installed app cannot be misused as a Node.js interpreter, ignores NODE_OPTIONS, loads only its own checked app archive and encrypts its cookies
- Automatic privacy and secrets scan on every push (personal data, local paths, keys and tokens, forbidden files)

### Changed
- 3D view: drawn at full frame rate only while something happens (input, camera movement, a running calculation); when idle four times a second, which saves processor, graphics and battery
- Desktop app: the developer tools are no longer in the window menu; Ctrl+Shift+I still opens them
- Building in connectors: the status line now names the computing time and, when the whole part had to be computed instead of the zone around the connectors, the reason
- Exploded view "away from the centre": pieces cut out of a surface also come off their cut face instead of sliding along it; the pull direction of a cut face ignores the walls of inserts
- The app starts with an empty view instead of generating the sample figure. A welcome card offers opening a model or loading the sample figure; the sample figure is still available in the Open menu
- Cut kind "Gerade": only the stub length stays visible; wall angle, size, tilt and shape of the stub sit in a collapsed "Feinheiten" section that appears once the stub is longer than 0 mm and is marked "(angepasst)" when a value differs from its default
- Colour tool: up to 16 filaments instead of 8, the number Bambu Studio manages with four AMS units; eight more clearly distinguishable default colours. From nine filaments on, the list switches to two compact columns so the buttons below stay in view
- Colour tool: "+ Farbe" and "− Farbe" no longer turn grey without a reason; when they cannot act, a click says why (16 filaments reached, or the last filament is still used by named parts)
- Region cuts on models with millions of triangles are about 2.5 to 4 times faster in the background calculation: the booleans for the cut face, stub and insert run only on the part of the mesh inside a box around each separation line, and the rest is joined back exactly along the box sides; if a box cannot be used cleanly, the cut falls back to the whole mesh. Long, thin tool triangles are split before the booleans, and the edge weights for refining the selection are computed only near its border. Results are the same up to rounding (seams along the box sides add about 0.1 to 0.2 % triangles)
- Colour tool: the toolbar always marks exactly one tool. The colour tool has its own selection tool row (magic wand, brush, lasso, whole parts), its own selection and its own brush size and magic wand reach; the cut selection is kept aside and comes back when switching back. Toolbar tools and their shortcuts always switch to cutting, and cut edge options are hidden while colouring
- Region cuts with a stub: the preview draws the stub through the model (faint body, edges and end) with the outline where it enters the rest, next to the separation line, so its size can be judged against the opening; the model is no longer cut open around it, and the option for that is gone
- Cutting tools only cut: the magic wand, brush, lasso and points offer one "cut kind" (follows the line, straight with an optional stub, insert); connectors are placed afterwards with the connector tool only. The neck finder, plane and contour tools no longer show connector settings, the tapered plug of the selection tools is replaced by the stub, and the automatic split has its own connector field
- Region cuts: the stub of a flat cut face is a clean prism fitted inside the rest with a wall all round (no more needles along its edge); small side lines get no stub and default to a flat cut face; the stub can be switched per line; flush cuts move only the thin layer between the support surface and the line
- Connector tool: every connector type starts with one connector per cut face (count 1) instead of two; loose dowels, pins, rectangular pins, magnets and screws were set to 2
- Region cuts with a flat cut face: the stub can be set in length, wall angle, tilt (forward/back and sideways) and shape (as the line or smoothed); the preview draws it through the model. The clearance is taken from the stub, so the pocket is exactly the removed region and no longer cuts into nearby walls
- Settings are a window with sections (Drucker, Material und Passung, Import, Darstellung, Über Schnittwerk) instead of one long dialog; opens with Ctrl+, and remembers the last section. The build volume and the import options moved there from the right panel; the printer can still be picked in the right panel
- Material page: list of all materials with search on the left, values of the shown material on the right; any material can be edited without activating it, density is editable and feeds the weight estimate
- Parts list shows total weight, filament length and print time as tiles and weight and print time per part without hovering
- The import scale applies to the next file only and then returns to 1; it is no longer stored in project files
- Region cuts: the cut face can be set to "flat" with a depth. The plane lies below the lowest point of the separation line; the selected part keeps its own cross-section as a stub down to the plane and the rest gets a matching pocket with the material clearance. The visible seam stays on the line (for example in the crease between neck and collar), the flat face is hidden and the part stands flat on the plate
- Region cuts: where the selection stands on a smooth surface (a shoe on a base, a button on a jacket), the cut follows that surface continued under the selection instead of the crease line. The surface stays flat, the selection keeps everything above it, and the edge is a clean curve instead of a path along the triangle edges. The preview shows the new edge; connectors sit on the measured surface. Not used for inserts
- Cut faces of lines that are not exactly planar are always built as a smooth spanned surface; the fan of long thin triangles that showed as streaks on the printed face is gone
- Automatic magnet placement spreads the magnets over large cut faces (up to a share of the face size) and balances them around the middle instead of clustering them near the centre (two magnets on a 150 mm disc: 18 mm apart before, 100 mm now); other connectors keep their placement
- German user interface uses "vertieft"/"einprägen" instead of "gravieren" for lowered text and seam numbers (better suited to 3D printing)
- User interface code split from one large `src/app.js` into 30 modules under `src/ui/`; `src/app.js` is now only the entry point that wires up the modules in a fixed order. No change in behaviour or speed. See `ARCHITECTURE.md` for an overview.
- Fonts (IBM Plex Sans, IBM Plex Mono, Space Grotesk; SIL Open Font License, licence files in `src/fonts/`) are embedded in the app instead of being loaded from Google Fonts, so starting the app makes no request to a font service
- Inscribed radius of detailed cut faces is computed on a 0.02 mm simplified outline (much faster, same result within the bisection step)
- Connectors in the automatic split are placed per loose section of a cut face and checked with cross-sections instead of boolean tests
- Reorganised user interface: tool rail grouped by workflow with a "Mehr" menu, "Drehen" renamed to "Druckplatte" (now including flatten bottom), primitives and booleans as their own tool, main buttons pinned to the bottom of the tool panel, rarely used options collapsed, open and save menus in the header
- Text tool moved to the end of the tool rail
- Insert cut: angled pocket walls are built as one mesh from simplified outlines instead of a boolean union of many thin layers, and when the pockets of several separation lines do not overlap they are added and subtracted in one step (cutting both boots of a 2-million-triangle figure as inserts: 114 s before, 40 s now, same result)
- Region cut: if the rest falls apart into separate pieces (for example a base that was only connected through the cut-out region), each piece becomes its own part instead of loose bodies inside one part
- User interface says "Toleranz" instead of "Spiel" for connector clearance; the magic wand slider is now called "Reichweite"
- Connectors are built in, edited and taken out locally: only a box around each connector group is cut out of the part, drilled and stitched back, with a full-part boolean as fallback. On a part with 3 million triangles building in, editing and taking out a connector take about 6 to 7 s instead of 20 to 24 s; opening the connector tool on a fresh cut takes about 5 s instead of 18 s. After building in or taking out, the cut faces are carried over instead of searched again, and the slide-in check runs in a second background worker that is stopped when connectors are built
- Connector checks (trimming the neighbourhood of the cut face, exact checks, suggestions) run in a worker of their own, so building in a connector no longer waits behind them; the trimmed neighbourhood reaches a quarter beyond a connector instead of twice its reach. Shading normals of large meshes are computed about 45 % faster, and after building in or taking out only the boxes around the connectors are searched for stray slivers

### Fixed
- Memory after loading a large model: the background worker that checked the mesh kept its memory (well over a gigabyte with millions of triangles); it is now ended after the import, the next job starts a fresh one
- Blurred text and icons on the start card, the hint bar and the tool tips: they were centred with a CSS transform that put them on half pixels; they are now centred by layout, and the overlays no longer use a background blur
- Building in connectors on a model with many parts could take many seconds although the computation itself was short: it waited behind the search for shared cut faces between all parts. That search now runs in its own background worker, and after building in only the two new parts are searched
- Brush edge no longer follows the triangles of the working mesh. The brush selects whole triangles, whose corners stuck out of the round brush edge as teeth, very visible on large models where the working mesh is coarse compared with the brush. The preview now takes the distance to the brush stroke itself along the edge; with "smooth cut edge" the separation line is laid onto the round stroke edge (also the cut of parts without a finer original); with magic wand and brush combined, the brush is no longer carried to the original as coarse triangles but painted again with its round edge
- Slicer 3MF: Bambu Studio, OrcaSlicer and PrusaSlicer merged all parts into one multi-part object, so they could not be arranged onto separate plates. The height was taken from the preview mesh while the full-resolution mesh was written, so the parts did not all rest exactly on z = 0; each part is now placed on z = 0 from its written vertices. After saving a 3MF with more than one plate the status line explains that Bambu Studio and OrcaSlicer put all parts on plate 1 and that "Alle Objekte anordnen" (key A) spreads them onto their own plates
- Building in or taking out connectors on painted parts took many seconds longer: the colours were matched again over every triangle of both parts. Now the rest of each part keeps its colours and only the new triangles inside the boxes around the connectors are matched
- Path tool around small details (a button, a rivet): a stroke is now straight as seen on the screen, like in a drawing program (its plane passes through both points and the camera position when the newer point was set), instead of standing upright on the surface, whose normals scatter at the foot of a small detail and made the line wander. The strokes are drawn exactly where they cross the triangles, and the points sit on the line
- Taking out ball joints fell back to the slow boolean on the whole part: where many thin triangles of a cut face cross a box side, two seam points could round to the same position and the seams did not match
- Path tool: the cut now sits exactly on the straight strokes between the points instead of following triangle edges. The line vertices are moved onto the stroke planes (without flipping triangles), the edge is no longer smoothed like a brush edge or shifted onto a support surface, the stroke plane passes through the clicked points and is the same on the working mesh and on the original, and the open line is drawn exactly straight as well
- Magnetic lasso and path: a click on the first point did not close the line (it started dragging the point); a click on the line of an open lasso appended the point at the end instead of inserting it there; the points grew with the model and hid the line, they are now small dots of fixed screen size lying on the line
- Built-in connectors could not be deleted on their own: a click on them placed a new connector on the cut face and Del only removed connectors not yet built. Built-in connectors are now marked with a ring in the connector tool; a click selects one and Del takes it out (the others of its group are built in again, one undo step). "Alle entfernen" becomes "Eingebaute entfernen" when only built-in connectors are left
- Cut-face search became slower with every edit because the search grid was sized from the mean edge length, which the large triangles of flat cut faces push up
- Taking out connectors could leave a tiny zero-volume shell or fail at the seam where a box was stitched back; collapsed seam vertices are restored before stitching
- Region cuts with a stub: the stub and its pocket were built from an outline with a vertex wherever a slice crossed a triangle edge, often only hundredths of a millimetre apart, so their side walls and end faces consisted of thousands of needle-shaped triangles (example figure: three quarters of the cut-out part). The outline is now thinned to within 0.03 mm before the stub is built: clean walls and end faces, the cut-out part has a fifth of the triangles on a domed visor, and the cut is about 1.4 times faster; shape and volume stay the same
- Region cuts of a sunken selection (a recessed eye, the floor of a hollow): the cut part came out inside-out and the rest kept a lid over the recess, which hid an inserted part except where it rose above the lid. A selection that lies below its separation line is now cut as a piece with straight walls along the line down to 1.2 mm below its deepest point, and the rest gets the matching open pocket; an insert keeps its clearance and wall angle and is made at least that deep
- Connector tool: inserts and stubs are recognised as joined to their pocket. They sit in it with the clearance of the material, so the faces never touched exactly and the tool reported "hat keine Schnittfläche zu einem anderen Teil" or a face of 0,0 cm²; seam faces now also count across a gap of up to 0.6 mm, so connectors (e.g. magnets) can be placed on an insert. The break-out check of a connector starts beyond that gap
- Connector tool: no more jump of the view to a tiny face filling the screen; it came from these near-empty seam faces
- Insert cuts: no false "Die Tasche bricht nach außen durch" warning for a curved or sunken selection (a domed visor, an eye socket emptied by an earlier cut); parts of the pocket outside the model that touch the selected surface are its open side, not a break-out. A pocket that really breaks through a thin wall is still reported
- Cuts: the largest piece keeps the colour of the part that was cut; before, a plane cut could give the main body a new colour when it lay on the upper side of the plane
- Flat cut faces (plane cuts and other flat caps) are shaded evenly: they are detected as planes and get their exact plane normal with a sharp edge to the side wall; before, the normals at the rim were blended with a shallow side wall, and the long thin triangles of the cap showed as streaks. The geometry itself was already flat
- Region cuts with a stub: a stub with a size below 100 % or a wall angle on a small detail (an eye) was shrunk twice and failed with "Stummel ließ sich nicht bilden"; size and wall angle are now applied once, the preview shows the stub as it is cut, and a stub that would be too small is reported as such in the line description and after the cut
- Region cuts: with a single separation line, the chosen cut kind always applies; an insert could be cut flat when an earlier per-line choice was left over from another selection. Per-line choices are kept only while the number of lines stays the same
- Region cuts: the hint about very thin parts no longer appears for a part with a stub
- Region cut "folgt der Linie": the flush cut face no longer takes a strip of the surrounding surface beyond the separation line (up to the next crease or a neighbouring cut part) along with the detail; the preview no longer shows a cut edge there
- Ctrl+A no longer selects all interface text that could not be cleared again: interface text is not selectable, Ctrl+A only works in text fields and selects all parts in the parts tool, Esc clears any text selection
- Connector tool: dragging a connector over the part no longer moves it onto a part of the cut face that lies hidden behind the surface (a face in a recess, a curved face seen at a slant), where it vanished inside the part. The connector stops at the last visible spot, as it does at the edge of the face; a click through the part no longer adds a hidden connector either
- Connector tool: the cut face and the connectors follow a part that is turned on the plate in the plate view instead of being drawn unturned beside it
- "Teile dürfen gekippt werden" in the automatic split now actually tips the parts that only fit the build volume on their side; before, they were only planned that way
- Region cuts with a stub: the pocket in the rest no longer has needle-shaped slivers and tiny tunnels around its opening, and the cut-out part no longer has tiny tunnels where the stub meets the cut face. Pocket and stub are now cut with the stub solid itself instead of with a copy that shared the cut face
- Removed the "Rechenkerne" setting: no calculation read it, so changing it had no effect
- Colour tool: with faces selected, clicking a filament (or picking a new colour for it) now colours the selection right away; before, only the button at the bottom did
- Screw connector: the side channel for the nut is limited to 10 mm; a nut lying deeper gets a threaded insert instead (shown in the preview), because a long channel cannot be reached with a tool
- Singular forms in status messages ("1 cut", "1 part", "1 spot") and the plate view text for a single part
- Connector tool no longer shows "0 screws …" while the automatic placement is still searching
- Whole parts kept in the worker for the screw head measurement are freed before the next cut or connector apply
- Insert cut: for a selection that lies sunken in the surface (such as eyes), the pocket could point out of the model and the inserts came out as thin lenses with a breakout warning; the side of the separation line is now taken from its exact vector area, and open space down to the deepest point of the selection no longer counts as a breakout
- Insert cut: the breakout warning now also names the depth that would still fit at that spot
- Build plate view: parts larger than the bed reached into the neighbouring plates and overlapped other parts; such a part now gets a plate slot as wide as itself, outlined in red, and the status names how many parts are too large
- Build plate view: parts moved by hand could float above the plate (Ctrl + drag and the parts tool also moved them in height, and offsets made in the exploded view were applied on the plate). Manual positions on the plate are now kept separately, horizontal only, and are dropped when a later change of the layout would put the part inside another one
- Connector tool: while the magnet positions were still being searched, the hint claimed that no magnet of this height fits and named a larger height that would; the hint now says that the search is running, and when no magnet fits it names the measured reason (face too narrow, too curved or too shallow)
- Connector tool: after selecting another part, the status line still reported the holes drilled on the previous seam; it now names the selected part and seam and how many seams the part has
- Applying a magnet that is marked red because it lies on a curved spot now asks for confirmation like a connector that breaks through the outer wall, and the warning names the actual reason
- Picking the face that should lie on the plate no longer gets blocked by the rotate gizmo
- Build plate outlines were not drawn after the parts had been rebuilt
- Fit-test pieces were hidden in the connector tool when the selected part had no seam
- Tool panel scrollbar jumped while editing values
- Contour tool showed an empty drawing area and no tool preview
- Rotate gizmo stayed visible after switching to another tool
- Faster first click after splitting (ray grids are only built for parts under the pointer)
