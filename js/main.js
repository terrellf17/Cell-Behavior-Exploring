/* Cell Behavior Explorer — three linked D3 views over the ground-truth tracks (Dataset 1). */

const LINES = ["HEK293T", "MCF10A", "MDA-MB-231", "U87"];
const LINE_COLOR = d3.scaleOrdinal()
  .domain([...LINES, "Unknown"])
  .range(["#2F6FD6", "#E07B39", "#2E9E7A", "#D4A017", "#888888"]);
const LINE_SHAPE = d3.scaleOrdinal()
  .domain([...LINES, "Unknown"])
  .range([d3.symbolSquare, d3.symbolCircle, d3.symbolTriangle, d3.symbolDiamond, d3.symbolCross]);
const NOT_RECORDED = "#CFCCC4";
const PATH_GRAY = "#DDDAD3";
const MAX_PATHS_WITHOUT_SEQUENCE = 40;   // brushed tracks drawn when no single sequence is chosen

const state = {
  line: "All",
  seq: null,          // sequence id
  frames: null,       // [min, max] or null = all
  brushed: new Set(), // "seqId|trackId"
  scatterSel: null,   // brush rectangle in data units, kept across redraws
};

let SEQS = [], TRACKS = [], SEQ_BY_ID = new Map(), FRAME_EXTENT = [0, 1];
const pathCache = new Map();
const tooltip = d3.select("#tooltip");

/* ---------- loading ---------- */
Promise.all([d3.json("data/sequences.json"), d3.json("data/tracks.json")]).then(([seqs, tr]) => {
  SEQS = seqs;
  SEQ_BY_ID = new Map(seqs.map(s => [s.id, s]));
  const c = Object.fromEntries(tr.columns.map((k, i) => [k, i]));
  TRACKS = tr.rows.map(r => {
    const s = SEQ_BY_ID.get(r[c.seq]);
    return {
      key: r[c.seq] + "|" + r[c.track], seq: r[c.seq], track: r[c.track], line: s ? s.line : "Unknown",
      seqName: s ? s.name : r[c.seq], duration: r[c.duration], netDisp: r[c.netDisp],
      divisions: r[c.divisions], start: r[c.start], end: r[c.end],
    };
  });
  FRAME_EXTENT = [d3.min(seqs, s => s.firstFrame ?? 0), d3.max(seqs, s => s.lastFrame)];

  const nObs = d3.sum(seqs, s => s.nObs);
  d3.select("#subtitle").text(
    `Ground truth · ${seqs.length} sequences · ${d3.format(",")(nObs)} cell-frame annotations · ${d3.format(",")(TRACKS.length)} tracks`);

  const lines = LINES.filter(l => seqs.some(s => s.line === l));
  if (seqs.some(s => s.line === "Unknown")) lines.push("Unknown");
  d3.select("#lineSelect").selectAll("option.l").data(lines).join("option").attr("class", "l")
    .attr("value", d => d).text(d => d);

  setupControls();
  update();
  new ResizeObserver(() => update()).observe(document.querySelector("main"));
}).catch(err => {
  d3.select("#subtitle").text("Could not load data/ — run preprocess.py first, and open the page through a web server (see README).");
  console.error(err);
});

/* ---------- controls ---------- */
function setupControls() {
  d3.select("#lineSelect").on("change", function () {
    state.line = this.value;
    if (state.seq && SEQ_BY_ID.get(state.seq).line !== state.line && state.line !== "All") state.seq = null;
    state.brushed.clear();
    update();
  });
  d3.select("#seqSelect").on("change", function () { selectSequence(this.value || null); });
  const frameInput = () => {
    let a = +d3.select("#frameMin").property("value"), b = +d3.select("#frameMax").property("value");
    if (isNaN(a) || isNaN(b)) return;
    if (a > b) [a, b] = [b, a];
    state.frames = (a <= FRAME_EXTENT[0] && b >= FRAME_EXTENT[1]) ? null : [a, b];
    update();
  };
  d3.selectAll("#frameMin,#frameMax").on("change", frameInput);
  d3.select("#reset").on("click", () => {
    state.line = "All"; state.seq = null; state.frames = null; state.brushed.clear();
    update();
  });
}

function selectSequence(id) {
  state.seq = (id && id === state.seq) ? null : id;
  if (state.seq) {
    const s = SEQ_BY_ID.get(state.seq);
    if (state.line !== "All" && s.line !== state.line) state.line = s.line;
  }
  state.brushed.clear();
  update();
}

function syncControls() {
  d3.select("#lineSelect").property("value", state.line);
  const seqs = visibleSeqs();
  d3.select("#seqSelect").selectAll("option.s").data(seqs, d => d.id).join("option").attr("class", "s")
    .attr("value", d => d.id).text(d => `${d.line} ${d.name}`);
  d3.select("#seqSelect").property("value", state.seq || "");
  const [a, b] = state.frames || FRAME_EXTENT;
  d3.select("#frameMin").property("value", a);
  d3.select("#frameMax").property("value", b);
}

/* ---------- filtering ---------- */
const visibleSeqs = () => SEQS.filter(s => state.line === "All" || s.line === state.line);
function visibleTracks() {
  return TRACKS.filter(t =>
    (state.line === "All" || t.line === state.line) &&
    (!state.seq || t.seq === state.seq) &&
    (!state.frames || (t.end >= state.frames[0] && t.start <= state.frames[1])));
}
const inFrames = f => !state.frames || (f >= state.frames[0] && f <= state.frames[1]);

function update() {
  if (!SEQS.length) return;
  // drop brushed tracks that are no longer visible
  const vis = new Set(visibleTracks().map(t => t.key));
  for (const k of [...state.brushed]) if (!vis.has(k)) state.brushed.delete(k);
  if (!state.brushed.size) state.scatterSel = null;
  syncControls();
  drawHeatmap();
  drawScatter();
  drawPaths();
}

/* ---------- tooltip ---------- */
function showTip(event, html) {
  tooltip.html(html).style("opacity", 1);
  const w = tooltip.node().offsetWidth, h = tooltip.node().offsetHeight;
  let x = event.clientX + 14, y = event.clientY + 14;
  if (x + w > innerWidth - 8) x = event.clientX - w - 14;
  if (y + h > innerHeight - 8) y = event.clientY - h - 14;
  tooltip.style("left", x + "px").style("top", y + "px");
}
const hideTip = () => tooltip.style("opacity", 0);
const hours = f => (f * 0.25).toFixed(1) + " h";
const trackTip = t => `<b>Cell track ${t.track}</b> · ${t.line} ${t.seqName}<br>Followed for: ${t.duration} frames (${hours(t.duration)})<br>Start-to-end distance: ${d3.format(",.0f")(t.netDisp)} px<br>Times it divided: ${t.divisions}<br>Seen in frames ${t.start}–${t.end}`;

function svgFor(id) {
  const el = document.getElementById(id);
  const { width, height } = el.getBoundingClientRect();
  const svg = d3.select(el).selectAll("svg").data([0]).join("svg");
  svg.selectAll("*").remove();
  return { svg, width, height };
}

/* ---------- View 1: heatmap ---------- */
function drawHeatmap() {
  const { svg, width, height } = svgFor("heatmap");
  const seqs = visibleSeqs();
  const m = { top: 4, right: 150, bottom: 36, left: 150 };
  const iw = width - m.left - m.right, ih = height - m.top - m.bottom;
  if (iw < 50 || ih < 20) return;

  // rows, with a small gap between cell-line groups
  const gap = 6, groups = d3.groups(seqs, s => s.line);
  const rowH = (ih - gap * (groups.length - 1)) / seqs.length;
  const rowY = new Map(); let y = 0;
  groups.forEach(([, g]) => { g.forEach(s => { rowY.set(s.id, y); y += rowH; }); y += gap; });

  const x = d3.scaleLinear().domain([FRAME_EXTENT[0], FRAME_EXTENT[1] + 1]).range([0, iw]);
  const color = v => d3.interpolateBlues(0.08 + 0.92 * v);
  const g = svg.append("g").attr("transform", `translate(${m.left},${m.top})`);

  // cells: draw runs of the same color bucket as one rect to keep the DOM small
  const cw = iw / (FRAME_EXTENT[1] + 1 - FRAME_EXTENT[0]);
  const rows = g.append("g");
  seqs.forEach(s => {
    const r = rows.append("g").attr("transform", `translate(0,${rowY.get(s.id)})`);
    const cells = [];
    for (let f = FRAME_EXTENT[0]; f <= FRAME_EXTENT[1]; f++) {
      const recorded = f <= s.lastFrame;
      const v = recorded ? (s.counts[f] || 0) / (s.peak || 1) : null;
      const bucket = v === null ? -1 : Math.round(v * 40) / 40;
      const last = cells[cells.length - 1];
      if (last && last.b === bucket) last.n++; else cells.push({ f, n: 1, b: bucket });
    }
    r.selectAll("rect").data(cells).join("rect")
      .attr("x", d => x(d.f)).attr("width", d => d.n * cw + 0.5).attr("height", Math.max(1, rowH - (rowH > 6 ? 1 : 0)))
      .attr("fill", d => d.b < 0 ? NOT_RECORDED : color(d.b));
  });

  // dim frames outside the selected range
  if (state.frames) {
    const [a, b] = state.frames;
    g.append("rect").attr("x", 0).attr("width", Math.max(0, x(a))).attr("height", ih).attr("fill", "#fff").attr("opacity", .65).attr("pointer-events", "none");
    g.append("rect").attr("x", x(b + 1)).attr("width", Math.max(0, iw - x(b + 1))).attr("height", ih).attr("fill", "#fff").attr("opacity", .65).attr("pointer-events", "none");
  }

  // selected row outline
  if (state.seq && rowY.has(state.seq)) {
    g.append("rect").attr("y", rowY.get(state.seq) - 1).attr("width", iw).attr("height", rowH + 1)
      .attr("fill", "none").attr("stroke", "#14213D").attr("stroke-width", 2).attr("pointer-events", "none");
  }

  // row and group labels
  const fs = Math.min(12, Math.max(8, rowH * 0.9));
  g.append("g").selectAll("text").data(seqs).join("text")
    .attr("class", d => "row-label" + (d.id === state.seq ? " sel" : ""))
    .attr("x", -6).attr("y", d => rowY.get(d.id) + rowH / 2).attr("dy", "0.35em").attr("text-anchor", "end")
    .style("font-size", fs + "px").text(d => d.name)
    .on("click", (e, d) => selectSequence(d.id));
  g.append("g").selectAll("text").data(groups).join("text").attr("class", "group-label")
    .attr("x", -m.left + 4).attr("y", ([, gg]) => rowY.get(gg[0].id) + gg.length * rowH / 2).attr("dy", "0.35em")
    .text(([l]) => l);

  // x axis
  g.append("g").attr("class", "axis").attr("transform", `translate(0,${ih})`).call(d3.axisBottom(x).ticks(Math.max(4, iw / 90)).tickFormat(d3.format("d")));
  g.append("text").attr("class", "axis-label").attr("x", iw / 2).attr("y", ih + 32).attr("text-anchor", "middle").text("Time (frame number; 1 frame = 15 minutes)");

  // peak-count bars
  const bx = d3.scaleLinear().domain([0, d3.max(SEQS, s => s.peak)]).nice().range([0, m.right - 50]);
  const bars = g.append("g").attr("transform", `translate(${iw + 14},0)`);
  bars.selectAll("rect").data(seqs).join("rect")
    .attr("y", d => rowY.get(d.id) + rowH * 0.15).attr("height", Math.max(1, rowH * 0.7)).attr("width", d => bx(d.peak))
    .attr("fill", d => d.id === state.seq ? "#14213D" : "#2F6FD6")
    .on("mousemove", (e, d) => showTip(e, `<b>${d.line} ${d.name}</b><br>Highest count: ${d.peak} cells<br>Cell tracks: ${d.nTracks}<br>Frames ${d.firstFrame}–${d.lastFrame}`))
    .on("mouseleave", hideTip).on("click", (e, d) => selectSequence(d.id)).style("cursor", "pointer");
  bars.append("g").attr("class", "axis").attr("transform", `translate(0,${ih})`).call(d3.axisBottom(bx).ticks(2));
  bars.append("text").attr("class", "axis-label").attr("x", 0).attr("y", ih + 32).text("highest cell count");

  // interaction: click = select row, drag = frame range
  const frameAt = px => Math.round(x.invert(px));
  const rowAt = py => seqs.find(s => py >= rowY.get(s.id) && py < rowY.get(s.id) + rowH);
  const brush = d3.brushX().extent([[0, 0], [iw, ih]])
    .on("end", (event) => {
      if (!event.sourceEvent) return;
      if (event.selection) {
        const [a, b] = event.selection.map(frameAt);
        state.frames = b - a < 1 ? null : [a, b];
        state.brushed.clear();
        setTimeout(update);
      } else {
        const [px, py] = d3.pointer(event.sourceEvent, g.node());
        const s = rowAt(py);
        if (s && px >= 0 && px <= iw) setTimeout(() => selectSequence(s.id));
      }
    });
  const bg = g.append("g").attr("class", "brush").call(brush);
  bg.selectAll(".overlay").style("cursor", "pointer")
    .on("mousemove.tip", (event) => {
      const [px, py] = d3.pointer(event, g.node());
      const s = rowAt(py); if (!s) return hideTip();
      const f = frameAt(px);
      const recorded = f <= s.lastFrame;
      showTip(event, `<b>${s.line} ${s.name}</b><br>Frame ${f} (${hours(f)}): ${recorded ? (s.counts[f] || 0) + " cells (" + Math.round(100 * (s.counts[f] || 0) / s.peak) + "% of this video’s highest count)" : "not recorded — this video is shorter"}<br><i>Click to select this video</i>`);
    })
    .on("mouseleave.tip", hideTip);
}

/* ---------- View 2: scatterplot ---------- */
function drawScatter() {
  const { svg, width, height } = svgFor("scatter");
  const data = visibleTracks();
  const m = { top: 10, right: 130, bottom: 40, left: 56 };
  const iw = width - m.left - m.right, ih = height - m.top - m.bottom;
  if (iw < 50 || ih < 50) return;
  d3.select("#v2hint").text(`${d3.format(",")(data.length)} cell tracks${state.seq ? " in " + seqLabel(state.seq) : ""}. Top-left = followed briefly but went far (unusual). Drag a box to select; double-click to clear.`);

  const x = d3.scaleLinear().domain([0, d3.max(TRACKS, d => d.duration) || 1]).nice().range([0, iw]);
  const y = d3.scaleLinear().domain([0, d3.max(TRACKS, d => d.netDisp) || 1]).nice().range([ih, 0]);
  const crowded = data.length > 600;
  const size = d3.scaleSqrt().domain([0, Math.max(1, d3.max(TRACKS, d => d.divisions))]).range(crowded ? [10, 120] : [18, 160]);
  const g = svg.append("g").attr("transform", `translate(${m.left},${m.top})`);

  g.append("g").attr("class", "grid").call(d3.axisLeft(y).ticks(6).tickSize(-iw).tickFormat(""));
  g.append("g").attr("class", "grid").attr("transform", `translate(0,${ih})`).call(d3.axisBottom(x).ticks(8).tickSize(-ih).tickFormat(""));
  g.append("g").attr("class", "axis").attr("transform", `translate(0,${ih})`).call(d3.axisBottom(x).ticks(8));
  g.append("g").attr("class", "axis").call(d3.axisLeft(y).ticks(6));
  g.append("text").attr("class", "axis-label").attr("x", iw / 2).attr("y", ih + 34).attr("text-anchor", "middle").text("How long the cell was followed (frames; 4 frames = 1 hour)");
  g.append("text").attr("class", "axis-label").attr("transform", "rotate(-90)").attr("x", -ih / 2).attr("y", -42).attr("text-anchor", "middle").text("Distance from start to end (pixels)");

  const any = state.brushed.size > 0;
  // draw larger (more divisions) first so small points stay visible; brushed on top
  const sorted = data.slice().sort((a, b) => (state.brushed.has(a.key) - state.brushed.has(b.key)) || (b.divisions - a.divisions));
  const sym = d3.symbol();
  const pts = g.append("g").selectAll("path").data(sorted, d => d.key).join("path")
    .attr("transform", d => `translate(${x(d.duration)},${y(d.netDisp)})`)
    .attr("d", d => sym.type(LINE_SHAPE(d.line)).size(size(d.divisions))())
    .attr("fill", d => LINE_COLOR(d.line))
    .attr("fill-opacity", d => any ? (state.brushed.has(d.key) ? .95 : .12) : (crowded ? .35 : .6))
    .attr("stroke", d => state.brushed.has(d.key) ? "#14213D" : "none").attr("stroke-width", 1.5);

  // brush
  const brush = d3.brush().extent([[0, 0], [iw, ih]])
    .on("end", (event) => {
      if (!event.sourceEvent) return;
      state.brushed.clear();
      state.scatterSel = event.selection ? event.selection.map(([px, py]) => [x.invert(px), y.invert(py)]) : null;
      if (event.selection) {
        const [[x0, y0], [x1, y1]] = event.selection;
        data.forEach(d => { const px = x(d.duration), py = y(d.netDisp); if (px >= x0 && px <= x1 && py >= y0 && py <= y1) state.brushed.add(d.key); });
      }
      setTimeout(update);
    });
  const bg = g.append("g").attr("class", "brush").call(brush);
  if (state.scatterSel && state.brushed.size) bg.call(brush.move, state.scatterSel.map(([dx, dy]) => [x(dx), y(dy)]));
  bg.on("dblclick", () => { state.brushed.clear(); update(); });

  // hover: nearest point within 12 px
  const delaunay = d3.Delaunay.from(data, d => x(d.duration), d => y(d.netDisp));
  bg.selectAll(".overlay").on("mousemove.tip", (event) => {
    if (!data.length) return;
    const [px, py] = d3.pointer(event, g.node());
    const i = delaunay.find(px, py), d = data[i];
    if (Math.hypot(x(d.duration) - px, y(d.netDisp) - py) > 12) return hideTip();
    showTip(event, trackTip(d));
  }).on("mouseleave.tip", hideTip);

  // number labels for a small brushed set
  const br = data.filter(d => state.brushed.has(d.key));
  if (br.length && br.length <= 12) {
    g.append("g").selectAll("text").data(br).join("text")
      .attr("x", d => x(d.duration) + 7).attr("y", d => y(d.netDisp) - 6)
      .attr("font-size", 12).attr("font-weight", 700).attr("fill", "#14213D").attr("pointer-events", "none")
      .text((d, i) => i + 1);
  }

  // legend
  const lines = [...new Set(TRACKS.map(t => t.line))].sort((a, b) => LINE_COLOR.domain().indexOf(a) - LINE_COLOR.domain().indexOf(b));
  const lg = g.append("g").attr("class", "legend").attr("transform", `translate(${iw + 18},6)`);
  lg.append("text").attr("y", 0).text("Cell line (click to filter)");
  lines.forEach((l, i) => {
    const row = lg.append("g").attr("transform", `translate(6,${20 + i * 18})`).style("cursor", "pointer")
      .on("click", () => { state.line = state.line === l ? "All" : l; state.seq = null; state.brushed.clear(); update(); });
    row.append("path").attr("d", sym.type(LINE_SHAPE(l)).size(70)()).attr("fill", LINE_COLOR(l)).attr("opacity", state.line === "All" || state.line === l ? 1 : .25);
    row.append("text").attr("x", 12).attr("dy", "0.35em").text(l);
  });
  const sy = 20 + lines.length * 18 + 14;
  lg.append("text").attr("y", sy).text("Dot size = times divided");
  const maxDiv = Math.max(1, d3.max(TRACKS, d => d.divisions));
  [0, Math.ceil(maxDiv / 2), maxDiv].filter((v, i, a) => a.indexOf(v) === i).forEach((v, i) => {
    const row = lg.append("g").attr("transform", `translate(8,${sy + 20 + i * 22})`);
    row.append("circle").attr("r", Math.sqrt(size(v) / Math.PI)).attr("fill", "none").attr("stroke", "#5A6478");
    row.append("text").attr("x", 16).attr("dy", "0.35em").text(v);
  });
}

const seqLabel = id => { const s = SEQ_BY_ID.get(id); return s ? `${s.line} ${s.name}` : id; };

/* ---------- View 3: track paths ---------- */
async function loadPaths(seqId) {
  if (!pathCache.has(seqId)) pathCache.set(seqId, d3.json(`data/paths/${seqId}.json`));
  return pathCache.get(seqId);
}

let pathsToken = 0;
async function drawPaths() {
  const token = ++pathsToken;
  const brushed = TRACKS.filter(t => state.brushed.has(t.key));
  let background = [], selected = [];

  if (state.seq) {
    const p = await loadPaths(state.seq);
    if (token !== pathsToken) return;
    for (const [tid, pts] of Object.entries(p)) {
      if (!pts.some(q => inFrames(q[0]))) continue;
      const t = TRACKS.find(tt => tt.seq === state.seq && String(tt.track) === tid);
      (state.brushed.has(state.seq + "|" + tid) ? selected : background).push({ t, pts });
    }
    d3.select("#v3title").text(`Where the cells moved — ${seqLabel(state.seq)}`);
    d3.select("#v3hint").text(selected.length
      ? `${selected.length} selected cells in color; the other ${background.length} in this video are gray. Light → dark = early → late · ★ = divided · ○ = start`
      : `All ${background.length} cells in this video${state.frames ? " (in the time range)" : ""} in gray. Drag a box in the middle chart to color some in, or click a gray path.`);
  } else if (brushed.length) {
    const take = brushed.slice(0, MAX_PATHS_WITHOUT_SEQUENCE);
    const files = await Promise.all([...new Set(take.map(t => t.seq))].map(async s => [s, await loadPaths(s)]));
    if (token !== pathsToken) return;
    const bySeq = new Map(files);
    selected = take.map(t => ({ t, pts: bySeq.get(t.seq)[t.track] })).filter(d => d.pts);
    d3.select("#v3title").text("Where the selected cells moved");
    d3.select("#v3hint").text(`${selected.length}${brushed.length > take.length ? " of " + brushed.length : ""} selected cells from different videos, drawn on one image. Pick a video (step 1) to see the cells around them.`);
  } else {
    d3.select("#v3title").text("Where the selected cells moved");
    d3.select("#v3hint").text("Each line is a cell’s path in the microscope image. Light → dark = early → late · ★ = the cell divided · ○ = where it started");
  }

  const { svg, width, height } = svgFor("paths");
  const m = { top: 10, right: 110, bottom: 40, left: 52 };
  const iw = width - m.left - m.right, ih = height - m.top - m.bottom;
  if (iw < 50 || ih < 50) return;
  const g = svg.append("g").attr("transform", `translate(${m.left},${m.top})`);

  if (!selected.length && !background.length) {
    g.append("text").attr("class", "empty-hint").attr("x", iw / 2).attr("y", ih / 2 - 12).attr("text-anchor", "middle")
      .text("Nothing selected yet");
    g.append("text").attr("class", "empty-msg").attr("x", iw / 2).attr("y", ih / 2 + 14).attr("text-anchor", "middle")
      .text("↑ Click a row in the top chart, or ← drag a box in the middle chart");
    return;
  }

  // keep the image's aspect ratio (y grows downward, as in image coordinates)
  const all = [...selected, ...background].flatMap(d => d.pts);
  const W = Math.max(1222, d3.max(all, p => p[1])), H = Math.max(902, d3.max(all, p => p[2]));
  const k = Math.min(iw / W, ih / H);
  const x = d3.scaleLinear().domain([0, W]).range([0, W * k]);
  const y = d3.scaleLinear().domain([0, H]).range([0, H * k]);
  g.append("rect").attr("width", W * k).attr("height", H * k).attr("fill", "#FBFAF7").attr("stroke", "#E3E1DA");
  g.append("g").attr("class", "axis").attr("transform", `translate(0,${H * k})`).call(d3.axisBottom(x).ticks(6));
  g.append("g").attr("class", "axis").call(d3.axisLeft(y).ticks(5));
  g.append("text").attr("class", "axis-label").attr("x", W * k / 2).attr("y", H * k + 34).attr("text-anchor", "middle").text("Position x (px)");
  g.append("text").attr("class", "axis-label").attr("transform", "rotate(-90)").attr("x", -H * k / 2).attr("y", -40).attr("text-anchor", "middle").text("Position y (px)");

  // segments parent -> child, only where both ends are in the frame range
  const segs = pts => pts.map(p => p[3] >= 0 && inFrames(p[0]) && inFrames(pts[p[3]][0]) ? [pts[p[3]], p] : null).filter(Boolean);
  const pathD = pts => segs(pts).map(([a, b]) => `M${x(a[1])},${y(a[2])}L${x(b[1])},${y(b[2])}`).join("");

  const bgG = g.append("g");
  bgG.selectAll("path").data(background).join("path")
    .attr("d", d => pathD(d.pts)).attr("fill", "none").attr("stroke", PATH_GRAY).attr("stroke-width", 1)
    .on("mousemove", (e, d) => { d3.select(e.currentTarget).attr("stroke", "#8E8A80").attr("stroke-width", 2).raise(); if (d.t) showTip(e, trackTip(d.t) + "<br><i>Click to color this cell in</i>"); })
    .on("mouseleave", (e) => { d3.select(e.currentTarget).attr("stroke", PATH_GRAY).attr("stroke-width", 1); hideTip(); })
    .on("click", (e, d) => { if (d.t) { state.brushed.add(d.t.key); state.scatterSel = null; update(); } })
    .style("cursor", "pointer");

  const time = d3.scaleSequential(t => d3.interpolateOranges(0.3 + 0.7 * t)).domain(FRAME_EXTENT);
  const fg = g.append("g");
  selected.forEach((d, i) => {
    const tg = fg.append("g").style("cursor", "default");
    tg.selectAll("line").data(segs(d.pts)).join("line")
      .attr("x1", s => x(s[0][1])).attr("y1", s => y(s[0][2])).attr("x2", s => x(s[1][1])).attr("y2", s => y(s[1][2]))
      .attr("stroke", s => time(s[1][0])).attr("stroke-width", 2).attr("stroke-linecap", "round");
    // wide invisible hit area for hover
    tg.append("path").attr("d", pathD(d.pts)).attr("fill", "none").attr("stroke", "transparent").attr("stroke-width", 10)
      .on("mousemove", (e) => { tg.selectAll("line").attr("stroke-width", 3.5); showTip(e, trackTip(d.t)); })
      .on("mouseleave", () => { tg.selectAll("line").attr("stroke-width", 2); hideTip(); });
    const visible = d.pts.filter(p => inFrames(p[0]));
    const start = visible[0];
    if (start) {
      tg.append("circle").attr("cx", x(start[1])).attr("cy", y(start[2])).attr("r", 5).attr("fill", "#fff").attr("stroke", "#14213D").attr("stroke-width", 2).attr("pointer-events", "none");
      if (selected.length <= 12) tg.append("text").attr("x", x(start[1]) + 7).attr("y", y(start[2]) - 7).attr("font-size", 12).attr("font-weight", 700).attr("fill", "#14213D").attr("pointer-events", "none").text(state.seq ? (brushedOrder(d.t) ?? "") : i + 1);
    }
    tg.selectAll("path.div").data(visible.filter(p => p[4])).join("path").attr("class", "div")
      .attr("transform", p => `translate(${x(p[1])},${y(p[2])})`).attr("d", d3.symbol(d3.symbolStar, 70)())
      .attr("fill", "#D62728").attr("stroke", "#fff").attr("stroke-width", .8).attr("pointer-events", "none");
  });

  // legend
  const lg = g.append("g").attr("class", "legend").attr("transform", `translate(${W * k + 16},6)`);
  lg.append("circle").attr("cx", 6).attr("cy", 0).attr("r", 5).attr("fill", "#fff").attr("stroke", "#14213D").attr("stroke-width", 2);
  lg.append("text").attr("x", 18).attr("dy", "0.35em").text("start");
  lg.append("path").attr("transform", "translate(6,22)").attr("d", d3.symbol(d3.symbolStar, 70)()).attr("fill", "#D62728");
  lg.append("text").attr("x", 18).attr("y", 22).attr("dy", "0.35em").text("divided");
  if (background.length) {
    lg.append("line").attr("x1", 0).attr("x2", 12).attr("y1", 44).attr("y2", 44).attr("stroke", PATH_GRAY).attr("stroke-width", 2);
    lg.append("text").attr("x", 18).attr("y", 44).attr("dy", "0.35em").text("other cells");
  }
  const rampY = 72, rampW = 80;
  const defs = svg.append("defs"), gradId = "timeGrad";
  const grad = defs.append("linearGradient").attr("id", gradId);
  d3.range(0, 1.01, .1).forEach(t => grad.append("stop").attr("offset", t).attr("stop-color", time(FRAME_EXTENT[0] + t * (FRAME_EXTENT[1] - FRAME_EXTENT[0]))));
  lg.append("rect").attr("y", rampY).attr("width", rampW).attr("height", 10).attr("fill", `url(#${gradId})`);
  lg.append("text").attr("y", rampY + 24).text(FRAME_EXTENT[0]);
  lg.append("text").attr("x", rampW).attr("y", rampY + 24).attr("text-anchor", "end").text(FRAME_EXTENT[1]);
  lg.append("text").attr("y", rampY + 40).text("time (frame)");
}

// number shown next to a brushed track = its position in the scatterplot's labels
function brushedOrder(t) {
  const br = visibleTracks().filter(d => state.brushed.has(d.key));
  if (br.length > 12) return null;
  const i = br.findIndex(d => d.key === t.key);
  return i < 0 ? null : i + 1;
}
