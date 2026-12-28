# SchnittWerk 3D: keys and tricks

🇩🇪 [Deutsche Fassung](SHORTCUTS.de.md)

All keyboard shortcuts and mouse gestures of SchnittWerk 3D, plus the small tricks for each tool. On a Mac, <kbd>Cmd</kbd> stands for <kbd>Ctrl</kbd>.

## Contents

1. [General keys](#1-general-keys)
2. [Tool keys](#2-tool-keys)
3. [Moving the view](#3-moving-the-view)
4. [Tricks for each tool](#4-tricks-for-each-tool)

## 1. General keys

| Key | Effect |
|---|---|
| <kbd>Ctrl</kbd> + <kbd>O</kbd> | Open a model or project |
| <kbd>Ctrl</kbd> + <kbd>S</kbd> | Save the project (.schnittwerk) |
| <kbd>Ctrl</kbd> + <kbd>Z</kbd> | Undo |
| <kbd>Ctrl</kbd> + <kbd>Shift</kbd> + <kbd>Z</kbd>  or  <kbd>Ctrl</kbd> + <kbd>Y</kbd> | Redo |
| <kbd>Ctrl</kbd> + <kbd>,</kbd> | Open or close the settings |
| <kbd>Del</kbd> | Remove the selected part. <kbd>Ctrl</kbd> + <kbd>Z</kbd> brings it back |
| <kbd>Esc</kbd> | Discard the selection, lasso or path |
| <kbd>Home</kbd> | Show the whole figure: zoom out to all parts, direction and selection stay |
| <kbd>Enter</kbd> | Close the line (lasso, path), run the cut, apply connectors |
| <kbd>F11</kbd> | Desktop app: full screen on and off. <kbd>Esc</kbd> leaves full screen, the header then shows "Exit full screen" and a close button |

<kbd>Ctrl</kbd> + <kbd>Z</kbd> also works while a slider has focus. In a text field, the field's own undo applies. On a Mac, <kbd>Cmd</kbd> stands for <kbd>Ctrl</kbd>.

## 2. Tool keys

| Key | Tool |
|---|---|
| <kbd>H</kbd> | Parts |
| <kbd>W</kbd> | Magic wand |
| <kbd>B</kbd> | Brush |
| <kbd>L</kbd> | Magnetic lasso |
| <kbd>D</kbd> | Path |
| <kbd>P</kbd> | Points |
| <kbd>N</kbd> | Neck |
| <kbd>E</kbd> | Plane |
| <kbd>K</kbd> | Contour |
| <kbd>V</kbd> | Connectors |
| <kbd>R</kbd> | Build plate |
| <kbd>F</kbd> | Paint |
| <kbd>T</kbd> | Bucket (paint) |
| <kbd>G</kbd> | Text |
| <kbd>M</kbd> | Primitives and booleans |

While "Paint" is active, <kbd>W</kbd>, <kbd>B</kbd> and <kbd>L</kbd> are the selection tools for painting. Press <kbd>F</kbd> to go back. The selection for cutting and the selection for painting are separate. <kbd>G</kbd> and <kbd>M</kbd> are in the "More" menu.

## 3. Moving the view

| Movement | How |
|---|---|
| Rotate | Drag with the left mouse button |
| Pan | Drag with the right mouse button |
| Zoom | Mouse wheel, or drag with the middle button |
| In the brush | Rotate with the right button or <kbd>Space</kbd> + drag, pan with the middle button. The left button paints. |

## 4. Tricks for each tool

### Magic wand (key W)

- A click selects the component up to the next crease and replaces the previous selection.
- <kbd>Shift</kbd> + click (or <kbd>Ctrl</kbd> + click) adds.
- <kbd>Alt</kbd> + click or right-click subtracts.
- The "Reach" slider only affects future clicks. What is already marked stays unchanged.
- <kbd>Esc</kbd> clears the selection, <kbd>Ctrl</kbd> + <kbd>Z</kbd> brings it back.
- **Trick:** select roughly with the magic wand first, then refine with the brush.
- **Convert to path:** mark everything first, then press this button. Every separation line becomes a path, and the "Smoothing" slider softens the line while sharp corners stay. Drag points, click on the line to insert one, <kbd>Alt</kbd> + click deletes. A click on another line edits that one.

### Brush (key B)

- The left mouse button paints, <kbd>Alt</kbd> + drag erases.
- <kbd>[</kbd> and <kbd>]</kbd> change the brush size, so does <kbd>Ctrl</kbd> + mouse wheel.
- Rotate the view: right mouse button or <kbd>Space</kbd> + drag.
- The circle shows the size and turns red while erasing.

### Magnetic lasso (key L)

- Each click sets a point. Between the points the line snaps into the creases of the model.
- Close: click the first (orange) point or press <kbd>Enter</kbd>.
- Dragging a point moves it. A click on the line inserts a point. <kbd>Alt</kbd> + click or right-click deletes it. <kbd>Backspace</kbd> removes the last point.
- The result is added to the selection (or subtracted) and can be refined with the magic wand and brush.

### Path (key D)

- Your own cut line, like in a drawing program: straight lines between the points, no snapping to creases.
- Rotate the model in between to set points all the way round. Close with the first point or <kbd>Enter</kbd>.
- Drag points, click on the line to insert one, <kbd>Alt</kbd> + click deletes, <kbd>Backspace</kbd> removes the last point.
- **Trick:** on smooth areas without a crease, such as a neck, the path works better than the lasso.
- **See-through** (<kbd>X</kbd>): the model turns glassy while you edit the path. Points are set and dragged on the surface at the line, through whatever lies in front. Points on the far side cannot be grabbed.
- A path converted from the magic wand behaves like one set by hand; check it all the way round and move points where it does not fit.

### Points (key P)

- A click sets a green point for "this goes". Right-click, <kbd>Shift</kbd> + click or <kbd>Alt</kbd> + click sets a red point for "this stays".
- A click on an existing point deletes it. The program finds the best line between them.

### Neck, plane and contour

- **Neck** <kbd>N</kbd>: click on a neck, arm or foot. The program finds the narrowest spot and suggests cuts.
- **Plane** <kbd>E</kbd>: a straight cut along X, Y or Z, freely movable and tiltable.
- **Contour** <kbd>K</kbd>: the drawing shows the model from the direction of the 3D view and turns along with it; the first point fixes the direction (lock button). Set and drag points in the drawing area, right-click or <kbd>Alt</kbd> + click deletes a point. A click on the first point closes the contour. An open line is extended at both ends. The raster (mm, off at first) helps with precise drawing, with steps down to 0.1 mm; holding <kbd>Alt</kbd> skips it. The mouse wheel zooms towards the pointer, the middle mouse button (or the right one away from a point) pans the drawing. **Limit cut depth** (closed contour): cuts only a set depth instead of through the whole model, e.g. a sleeve fused to a jacket; two handles in the 3D view set start and end.

### Connectors (key V)

- After the cut you place magnets, dowels and pins on the real cut face. Dragging moves one, a click on the green face places a new one.
- <kbd>Alt</kbd> + click on a connector removes it. With a connector selected: <kbd>Del</kbd> deletes, <kbd>Esc</kbd> deselects, <kbd>Enter</kbd> applies.
- **Trick:** print the fit test first and enter the clearance that fits for each material.

### Parts and exploded view (key H)

- A click selects a part, <kbd>Shift</kbd> + click adds or removes more, <kbd>Ctrl</kbd> + <kbd>A</kbd> selects all.
- Dragging selected parts moves them on the plate, <kbd>Del</kbd> removes them. <kbd>Esc</kbd> deselects.
- Rename: double-click the name in the parts list, <kbd>Enter</kbd> confirms, <kbd>Esc</kbd> cancels.
- <kbd>Ctrl</kbd> + drag moves a part by hand, in every tool except Parts and Connectors. <kbd>Ctrl</kbd> + double-click puts it back in place, as do the arrow in the parts list and "All back".
- Pull a single part out at its round handle. After a cut only the new part moves out. "Together" puts all parts back in place for comparing, "Apart" moves them out again. "Names" shows the part names beside the model; a click on a name selects the part.
- Double-click the handle to switch the direction of that part: automatic, sideways, forwards, upwards, back to automatic. <kbd>Ctrl</kbd> + <kbd>Z</kbd> undoes it.

### Reporting a problem

- The button "Report a problem" in the header (also under Settings › About) opens a short report. "Copy to clipboard" puts it where you paste it, for example into a GitHub issue. Nothing is sent; no file names, paths or part names are in the text. The block "To reproduce" can be left out.

### Paint (key F)

- Select an area with the own magic wand, brush or lasso, tap a filament on the left, paint. The colours go into the 3MF.
- <kbd>T</kbd> switches the bucket on: one click paints the whole part. <kbd>Alt</kbd> + click or right-click removes the colour.
- **Trick:** small details are better printed separately as inserts. That saves many colour changes.

### Build plate (key R)

- Rotate a part, lay a face down or flatten the underside.
- "Lay all parts in their best pose" puts every part in its best print position. <kbd>Ctrl</kbd> + <kbd>Z</kbd> undoes it in one step.

### Editing a cut afterwards

- After the cut the "Edit cut" card stays open. Cut kind, stub (length, wall angle, size, tilt, shape) and insert depth can still be changed, and both parts are cut again. "Done" or the next editing step fixes the cut.
- With the stub shapes "round" and "Rectangle with rounded corners" you move, resize and rotate the stub with handles directly in the view. While dragging, the green area shows where the stub fits.
- While the stub settings are open the model turns glassy, so you can see the stub inside. The stub of a straight cut can be moved sideways and up or down, "Centre" puts it back.
