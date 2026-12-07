# Kami — paper folding studio

A browser app for folding a square sheet of paper with the mouse. Grab a point
and drag: the paper folds along a crease that runs between where you grabbed
and where you let go, so the grabbed point lands under the cursor. Drag a flap
back the way it came and it opens again — the crease stays.

## Run it

Open `index.html` in a current browser. There is nothing to install or build,
and it works straight from the file system.

If you prefer a local server:

```
python -m http.server 8000
```

then visit <http://localhost:8000/>.

It needs WebGL 2, which every current Chrome, Edge, Firefox and Safari has.

## Folding

| | |
|---|---|
| **Fold** | Drag any point of the paper. The flap lifts and swings over as you drag. |
| **Unfold** | Drag a flap back the way it came, or press `U`. The crease remains. |
| **Fold the whole stack** | Hold `Shift` while dragging. Without it, pulling a flap back opens it. |
| **Turn the paper over** | `F`, or the flip button. Folding on the back makes mountain creases. |
| **Look around** | Drag the mat (or right-drag anywhere) to orbit, scroll to zoom, `T` for a top-down view. |
| **Cancel a drag** | `Esc` or right-click. |
| **Undo / redo** | `Ctrl+Z` / `Ctrl+Shift+Z`. |

Points snap to corners, edge midpoints and mirror images across existing
creases, so folding a corner exactly onto the centre, or back along a crease
you already made, is easy. `S` toggles snapping, `G` snaps to a quarter grid,
`C` shows the mountain/valley diagram on the paper, `P` opens the crease
pattern (downloadable as SVG).

The **Folds** panel lists every fold. Each one can be switched off and on
again on its own; a flap pinned under another fold shows a striped switch and
has to wait until the fold on top of it is opened.

The **Watch an example** buttons play a few traditional folds step by step.
Click the mat to stop.

## How it works

- `js/geom.js` — 2D geometry: isometries, lines, convex polygon splitting.
- `js/model.js` — the sheet. The paper is cut into convex facets; each facet
  knows its outline on the unfolded paper, its crease lines, its rigid
  placement in the folded model and its layer in the stack. A fold reflects
  every facet on one side of a line and reverses their order. Unfolding is the
  same reflection applied again, so creases are permanent.
- `js/renderer.js` — WebGL 2. Two-sided lit paper, embossed creases, a blurred
  shadow mask projected on the table, and a contact shadow wherever one layer
  lies on another.
- `js/app.js` — drag gestures, animation, undo history, examples.
- `js/ui.js`, `js/audio.js`, `js/camera.js` — toolbar and panels, synthesised
  paper sounds, orbit camera.

## Tests

The folding engine has a test suite that checks, after every operation, that
the paper keeps its area, that no facet is torn from its neighbour, that
stacked facets never share a layer, and that every model can be unfolded
completely:

```
node tests/model.test.js          # or: node tests/model.test.js <seed>
```
