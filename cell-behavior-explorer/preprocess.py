"""
Turn the ground-truth (GT) CSV files into the small JSON files the dashboard loads.

Usage:   python preprocess.py path/to/GT   [output folder, default: data]

It finds every .csv under the GT folder. The cell line is read from the file's
path (a folder or file name containing MCF10A, HEK293T, U87 or MDA-MB-231);
the sequence name is the file name without .csv (e.g. FLD_102).

Outputs
  data/sequences.json      one entry per sequence: cell line, frame count, cells per frame
  data/tracks.json         one row per track: duration, net displacement, divisions, ...
  data/paths/<seq>.json    every observation of every track in that sequence (for View 3)
"""
import csv, json, math, os, re, sys
from collections import defaultdict

LINES = [("MDA-MB-231", r"MDA[-_ ]?MB[-_ ]?231|MDA"), ("MCF10A", r"MCF[-_ ]?10A"),
         ("HEK293T", r"HEK[-_ ]?293T?"), ("U87", r"U[-_ ]?87")]
ORDER = ["HEK293T", "MCF10A", "MDA-MB-231", "U87", "Unknown"]

def cell_line(path):
    for name, pat in LINES:
        if re.search(pat, path, re.I):
            return name
    return "Unknown"

def truthy(v):
    return str(v).strip().lower() in ("true", "1", "yes")

# accepted names for each column (case-insensitive); the course files use either style
ALIASES = {
    "frame": ["FRAME", "frame_t"],
    "cell": ["Cell_ID", "cell_id"],
    "track": ["Track_ID", "track_id"],
    "parent": ["PARENT_ID", "parent_id"],
    "x": ["POSITION_X", "position_x_t"],
    "y": ["POSITION_Y", "position_y_t"],
    "div": ["IS_DIVISION", "is_division"],
}

def column_map(header):
    lower = {h.strip().lower(): h for h in header}
    return {k: next((lower[a.lower()] for a in names if a.lower() in lower), None) for k, names in ALIASES.items()}

def natural(s):
    return [int(t) if t.isdigit() else t for t in re.split(r"(\d+)", s)]

def main(gt, out):
    files = []
    for root, _, names in os.walk(gt):
        for n in names:
            if n.lower().endswith(".csv"):
                files.append(os.path.join(root, n))
    if not files:
        sys.exit(f"No .csv files found under {gt}")
    os.makedirs(os.path.join(out, "paths"), exist_ok=True)

    seqs, tracks = [], []
    used_ids = set()
    for path in files:
        line = cell_line(os.path.relpath(path, gt))
        name = os.path.splitext(os.path.basename(path))[0]
        name = re.sub(r"^GT[_-]", "", name)
        sid = re.sub(r"[^A-Za-z0-9_-]", "_", f"{line}_{name}")
        while sid in used_ids: sid += "_b"
        used_ids.add(sid)

        obs = defaultdict(list)          # Track_ID -> rows
        counts = defaultdict(int)        # FRAME -> number of cells
        with open(path, newline="", encoding="utf-8-sig") as fh:
            reader = csv.DictReader(fh)
            c = column_map(reader.fieldnames or [])
            if not all(c[k] for k in ("frame", "cell", "track", "x", "y")):
                print(f"  skipped (not a track file): {os.path.relpath(path, gt)}"); used_ids.discard(sid); continue
            for r in reader:
                try:
                    f = int(float(r[c["frame"]])); x = float(r[c["x"]]); y = float(r[c["y"]])
                    cell = int(float(r[c["cell"]]))
                    parent = int(float(r[c["parent"]] or -1)) if c["parent"] else -1
                except (TypeError, ValueError):
                    continue
                counts[f] += 1
                obs[r[c["track"]]].append((f, cell, parent, x, y, truthy(r[c["div"]]) if c["div"] else False))
        if not counts:
            print(f"  skipped (no rows): {path}"); continue

        max_f = max(counts); min_f = min(counts)
        series = [counts.get(f, 0) for f in range(0, max_f + 1)]
        seqs.append(dict(id=sid, line=line, name=name, firstFrame=min_f, lastFrame=max_f,
                         counts=series, peak=max(series), nTracks=len(obs), nObs=sum(series)))

        paths = {}
        for tid, rows in obs.items():
            rows.sort(key=lambda r: (r[0], r[1]))
            index = {r[1]: i for i, r in enumerate(rows)}
            first = rows[0]
            last_f = rows[-1][0]
            last = next(r for r in rows if r[0] == last_f)
            frames = {r[0] for r in rows}
            tracks.append([sid, tid, len(frames), round(math.hypot(last[3]-first[3], last[4]-first[4]), 1),
                           sum(r[5] for r in rows), first[0], last_f])
            # each point: frame, x, y, index of parent point in this track (-1 = none), division flag
            paths[tid] = [[r[0], round(r[3], 1), round(r[4], 1), index.get(r[2], -1), 1 if r[5] else 0] for r in rows]
        with open(os.path.join(out, "paths", sid + ".json"), "w") as fh:
            json.dump(paths, fh, separators=(",", ":"))
        print(f"  {line:11s} {name:12s} frames {min_f}-{max_f}  tracks {len(obs):5d}  rows {sum(series)}")

    seqs.sort(key=lambda s: (ORDER.index(s["line"]) if s["line"] in ORDER else 9, natural(s["name"])))
    with open(os.path.join(out, "sequences.json"), "w") as fh:
        json.dump(seqs, fh, separators=(",", ":"))
    with open(os.path.join(out, "tracks.json"), "w") as fh:
        json.dump({"columns": ["seq", "track", "duration", "netDisp", "divisions", "start", "end"], "rows": tracks},
                  fh, separators=(",", ":"))
    print(f"\n{len(seqs)} sequences, {len(tracks)} tracks, {sum(s['nObs'] for s in seqs)} observations -> {out}/")

if __name__ == "__main__":
    if len(sys.argv) < 2: sys.exit(__doc__)
    main(sys.argv[1], sys.argv[2] if len(sys.argv) > 2 else "data")
