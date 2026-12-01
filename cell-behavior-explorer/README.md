# Cell Behavior Explorer

CPSC 4030/6030 project, Use Case 1: Explore Cell Behavior (ground-truth tracks, Dataset 1).

A D3.js (v7) dashboard with three linked views:

1. **Cells per frame, by sequence (overview).** A heatmap with one row per sequence, grouped by cell line. Color is the cell count as a share of that sequence's peak. Gray means the frame was not recorded. The bars on the right give each sequence's actual peak count.
2. **Track duration vs. net displacement (zoom and filter).** One point per track. Shape and color show the cell line, and size shows the number of divisions.
3. **Track paths (details on demand).** The selected tracks drawn on the image plane. Shading runs from light (early) to dark (late), ★ marks a division and ○ marks a track start.

## Interactions

| Action | Where | What changes |
| --- | --- | --- |
| Pick a cell line | Filter bar, or click a cell line in View 2's legend | All three views show only that cell line |
| Pick a sequence | Filter bar, or click a row or peak bar in View 1 | The row is outlined, View 2 shows only its tracks, and View 3 draws all its tracks in gray |
| Set a frame range | Drag across View 1, or type it in the filter bar | Frames outside the range fade in View 1. View 2 keeps only tracks within the range, and View 3 draws only that part of each path |
| Brush tracks | Drag in View 2 (double-click to clear) | Brushed points are outlined and numbered (when there are 12 or fewer), and their paths show in color in View 3 |
| Hover | Any view | A tooltip shows track ID, duration, displacement and divisions, or the cell count for a heatmap cell |
| Click a gray path | View 3 | Adds that track to the selection |
| Reset | Filter bar | Clears everything |

## Set up the data

The page reads small JSON files in `data/`. You build them once from the GT CSV files:

```bash
python preprocess.py path/to/GT
```

The script finds every `.csv` under that folder. It reads the cell line from the folder or file name (MCF10A, HEK293T, U87, MDA-MB-231), and the sequence name is the file name, such as `FLD_102`. It needs only the Python standard library.

How the values are computed:

- **Duration** is the number of distinct frames in a track. A Track_ID carries across divisions, so one track is a whole lineage.
- **Net displacement** is the straight-line distance from the track's first observation to its observation in its last frame.
- **Divisions** is the count of rows where IS_DIVISION is True.
- **Paths** are drawn along the cell links, from each PARENT_ID to its Cell_ID, so daughter cells branch correctly.

## Run it locally

Browsers block `fetch` from `file://`, so serve the folder:

```bash
python -m http.server 8000
# then open http://localhost:8000
```

## Publish on GitHub Pages

1. Copy these files to the root of your repository: `index.html`, `style.css`, `js/`, `data/`, `preprocess.py` and `README.md`.
2. Commit and push.
3. On GitHub, go to **Settings → Pages**. Under **Build and deployment**, set Source to *Deploy from a branch* and Branch to `main` with folder `/ (root)`, then save.
4. After a minute or two the site is live at `https://<username>.github.io/<repo>/`.

D3 is included in `js/d3.v7.min.js`, so the page doesn't depend on a CDN.
