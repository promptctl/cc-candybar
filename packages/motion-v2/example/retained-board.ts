import {
  beginRefit,
  cellSourcesAt,
  emptyFit,
  finishRefit,
  fitCells,
  retained,
  sampleInkPatch,
  type CellLayout,
  type FontPatch,
  type InkVertex,
  type Refitted,
  type TerminalFont,
  type TextSpan,
} from "@promptctl/candymotion";

// [LAW:verifiable-goals] Counts are taken at the font, raster, upload, submit,
// and release boundaries. The reference paints directly from the fitted ink.
function check(value: unknown, reason: string): asserts value {
  if (!value) throw Error(reason);
}

interface Work {
  measurements: number;
  shapedRuns: number;
  fits: number;
  rebuilt: number;
  reused: number;
  samples: number;
  uploadedBytes: number;
  batches: number;
  submissions: number;
  releases: number;
}
function work(): Work {
  return {
    measurements: 0,
    shapedRuns: 0,
    fits: 0,
    rebuilt: 0,
    reused: 0,
    samples: 0,
    uploadedBytes: 0,
    batches: 0,
    submissions: 0,
    releases: 0,
  };
}
function delta(after: Work, before: Work): Work {
  return {
    measurements: after.measurements - before.measurements,
    shapedRuns: after.shapedRuns - before.shapedRuns,
    fits: after.fits - before.fits,
    rebuilt: after.rebuilt - before.rebuilt,
    reused: after.reused - before.reused,
    samples: after.samples - before.samples,
    uploadedBytes: after.uploadedBytes - before.uploadedBytes,
    batches: after.batches - before.batches,
    submissions: after.submissions - before.submissions,
    releases: after.releases - before.releases,
  };
}
const vertex = (x: number, y: number): InkVertex => ({ x, y, u: x, v: y });
function triangle(a: InkVertex, b: InkVertex, c: InkVertex): FontPatch {
  return { artwork: "printed ink", vertices: [a, b, c] };
}

interface PlacementSource {
  readonly source: symbol;
  readonly row: number;
  readonly column: number;
  readonly spans: readonly TextSpan[];
  readonly runs: readonly {
    identity: symbol;
    revision: number;
    start: number;
    end: number;
    face: string;
  }[];
  readonly text: string;
}
function sources(): PlacementSource[] {
  const result: PlacementSource[] = [];
  for (let row = 0; row < 27; row++) {
    const count = row < 4 ? 5 : 4;
    for (let col = 0; col < count; col++) {
      const index = result.length;
      const text = "abcdefghijklmnopqr界";
      const controls = index < 1 ? 7 : 5;
      const spans: TextSpan[] = [];
      for (let n = 0; n < controls; n++) {
        spans.push({
          start: Math.floor((n * text.length) / controls),
          end: Math.floor(((n + 1) * text.length) / controls),
          action: Symbol(
            index === 0 && n === 0 ? "Board menu" : `control ${index}/${n}`,
          ),
        });
      }
      const runCount = index < 25 ? 5 : 4;
      const runs = Array.from({ length: runCount }, (_, n) => ({
        identity: Symbol(`styled run ${index}/${n}`),
        revision: 0,
        start: Math.floor((n * text.length) / runCount),
        end: Math.floor(((n + 1) * text.length) / runCount),
        face: `face ${n % 2}`,
      }));
      result.push({
        source: Symbol(`placement ${index}`),
        row,
        column: col * (count === 5 ? 26 : 32),
        text,
        spans,
        runs,
      });
    }
  }
  return result;
}

// [LAW:locality-or-seam] The font measures and shapes only the requested
// placement. The one-pixel gap and fractional edge are part of its artwork.
function fontFor(source: PlacementSource, counts: Work): TerminalFont {
  return {
    shape(_text, clusters) {
      const shaped: Parameters<TerminalFont["shape"]>[1][number][] = [];
      const glyphs: ReturnType<TerminalFont["shape"]>["clusters"][number][] =
        [];
      for (const run of source.runs) {
        counts.shapedRuns++;
        for (const c of clusters) {
          if (c.start < run.start || c.start >= run.end) continue;
          shaped.push(c);
          counts.measurements++;
          const wide = c.text === "界";
          const expanded = c.text === "▣";
          const right = expanded ? 14.75 : wide ? 2.75 : 0.75;
          glyphs.push({
            start: c.start,
            end: c.end,
            font: run.face,
            advance: expanded ? 16 : wide ? 4 : 2,
            patches: [
              triangle(
                vertex(0.25, -1.25),
                vertex(right, -1.25),
                vertex(0.25, 0.25),
              ),
            ],
          });
        }
      }
      check(shaped.length === clusters.length, "font omitted a cluster");
      return {
        requestedFont: "board face",
        ascent: 1.5,
        descent: 0.5,
        clusters: glyphs,
      };
    },
  };
}
function fit(source: PlacementSource, counts: Work): CellLayout {
  counts.fits++;
  return fitCells(
    source.text,
    source.spans,
    {
      columns: 24,
      width: 2,
      height: 2,
      baseline: 1.5,
      cells: (c) => (c.text === "▣" ? 8 : c.text === "界" ? 2 : 1),
    },
    fontFor(source, counts),
  );
}
interface BoardInk {
  readonly source: PlacementSource;
  readonly layout: CellLayout;
}
function refit(
  prior: Refitted<BoardInk>,
  rows: readonly PlacementSource[],
  layouts: ReadonlyMap<symbol, BoardInk>,
): Refitted<BoardInk> {
  const pending = beginRefit(prior);
  const result = finishRefit(
    pending,
    pending.request,
    rows.map((row) => ({
      source: row.source,
      destination: { x: row.column * 2, y: row.row * 2 },
      ink: layouts.get(row.source)!,
    })),
    (ink) => ink,
  );
  check(result.kind === "fitted", "fit rejected");
  return result.fit;
}

interface Raster {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly pixels: Uint8Array;
}
// Independent edge test for the uncached reference.
function inside(p: FontPatch, x: number, y: number): boolean {
  const [a, b, c] = p.vertices;
  const edge = (u: InkVertex, v: InkVertex) =>
    (v.x - u.x) * (y - u.y) - (v.y - u.y) * (x - u.x);
  const ab = edge(a, b),
    bc = edge(b, c),
    ca = edge(c, a);
  return (ab >= 0 && bc >= 0 && ca >= 0) || (ab <= 0 && bc <= 0 && ca <= 0);
}
function raster(
  layout: CellLayout,
  run: PlacementSource["runs"][number],
  tint: number,
  samples: 1 | 4,
  counts: Work | undefined,
  reference: boolean,
): Raster {
  const clusters = layout.clusters.filter(
    (c) => c.start >= run.start && c.start < run.end,
  );
  const left = Math.min(...clusters.map((c) => c.column * 2));
  const top = Math.min(...clusters.map((c) => c.row * 2));
  const width =
    Math.max(...clusters.map((c) => (c.column + c.columns) * 2)) - left;
  const height = Math.max(...clusters.map((c) => (c.row + 1) * 2)) - top;
  const pixels = new Uint8Array(width * height);
  const offsets =
    samples === 1
      ? [[0.5, 0.5]]
      : [
          [0.25, 0.25],
          [0.75, 0.25],
          [0.25, 0.75],
          [0.75, 0.75],
        ];
  for (const c of clusters) {
    const b = c.bounds;
    if (!b) continue;
    for (let y = Math.floor(b.y); y < Math.ceil(b.y + b.height); y++)
      for (let x = Math.floor(b.x); x < Math.ceil(b.x + b.width); x++) {
        let covered = 0;
        for (const [dx, dy] of offsets) {
          if (counts) counts.samples++;
          const sx = x + dx!,
            sy = y + dy!;
          if (
            c.patches.some((p) =>
              reference
                ? inside(p, sx, sy)
                : sampleInkPatch(p, sx, sy) !== undefined,
            )
          )
            covered++;
        }
        const at = (y - top) * width + x - left;
        pixels[at] = Math.max(
          pixels[at]!,
          Math.round((tint * covered) / samples),
        );
      }
  }
  return { x: left, y: top, width, height, pixels };
}
function upload(image: Raster, counts: Work): Raster {
  const pixels = image.pixels.slice();
  counts.uploadedBytes += pixels.byteLength;
  return {
    x: image.x,
    y: image.y,
    width: image.width,
    height: image.height,
    pixels,
  };
}
function release(image: Raster, counts: Work) {
  image.pixels.fill(0);
  counts.releases++;
}
function blit(
  target: Uint8Array,
  width: number,
  height: number,
  image: Raster,
  x: number,
  y: number,
  counts: Work | undefined,
) {
  if (counts) counts.batches++;
  for (let iy = 0; iy < image.height; iy++) {
    const ty = y + image.y + iy;
    if (ty < 0 || ty >= height) continue;
    for (let ix = 0; ix < image.width; ix++) {
      const tx = x + image.x + ix;
      if (tx < 0 || tx >= width) continue;
      const value = image.pixels[iy * image.width + ix]!;
      if (value) target[ty * width + tx] = value;
    }
  }
}
function submit(pixels: Uint8Array, counts: Work): Uint8Array {
  counts.submissions++;
  return pixels.slice();
}
// [LAW:locality-or-seam] A printed patch is clipped to its own plate before
// compositing with the next supplied set.
function blitPrint(
  target: Uint8Array,
  width: number,
  image: Raster,
  plateX: number,
  plateY: number,
  x: number,
  y: number,
  counts: Work | undefined,
) {
  if (counts) counts.batches++;
  for (let iy = 0; iy < image.height && y + iy < 30; iy++)
    for (let ix = 0; ix < image.width && x + ix < 90; ix++) {
      const alpha = image.pixels[iy * image.width + ix]!;
      const at = (plateY + y + iy) * width + plateX + x + ix;
      if (alpha)
        target[at] = Math.round(alpha + (target[at]! * (255 - alpha)) / 255);
    }
}
function equalPixels(a: Uint8Array, b: Uint8Array) {
  return a.length === b.length && a.every((v, i) => v === b[i]);
}

/** Fit the full board once, then exercise independent edits and viewport draws. */
export function runRetainedBoard() {
  const counts = work();
  const rows = sources();
  check(
    rows.length === 112 &&
      rows.reduce((n, r) => n + r.runs.length, 0) === 473 &&
      rows.reduce((n, r) => n + r.spans.length, 0) === 562,
    "board inventory",
  );
  const layouts = new Map<symbol, BoardInk>();
  const initial = { ...counts };
  for (const row of rows)
    layouts.set(row.source, {
      source: row,
      layout: fit(row, counts),
    });
  let board = refit(emptyFit<BoardInk>(), rows, layouts);
  const fullFit = delta(counts, initial);
  const cache = retained<symbol, string, Raster>((image) =>
    release(image, counts),
  );
  const tints = new Map<symbol, number>();
  const width = 260,
    height = 28;
  function draw(scroll: number, samples: 1 | 4) {
    const pixels = new Uint8Array(width * height);
    const expected = new Uint8Array(width * height);
    const visible = board.placements.filter(
      (p) =>
        p.destination.y < (scroll + 14) * 2 && p.destination.y + 4 > scroll * 2,
    );
    const used: symbol[] = [];
    for (const p of visible) {
      const x = p.destination.x,
        y = p.destination.y - scroll * 2;
      for (const run of p.ink.source.runs) {
        const tint = tints.get(run.identity) ?? 200;
        used.push(run.identity);
        let built = false;
        const image = cache.get(
          run.identity,
          `${run.revision}/${tint}/${samples}`,
          () => {
            built = true;
            counts.rebuilt++;
            return upload(
              raster(p.ink.layout, run, tint, samples, counts, false),
              counts,
            );
          },
        );
        if (!built) counts.reused++;
        blit(pixels, width, height, image, x, y, counts);
        blit(
          expected,
          width,
          height,
          raster(p.ink.layout, run, tint, samples, undefined, true),
          x,
          y,
          undefined,
        );
      }
    }
    cache.keep(used);
    const result = submit(pixels, counts);
    check(
      equalPixels(result, expected),
      "retained board differs from uncached reference",
    );
    return result;
  }
  const beforeDraw = { ...counts };
  const first = draw(0, 4);
  check(
    first[0] === 150 && first[1] === 0,
    "fractional edge or separator lost",
  );
  const menu = rows[0]!;
  const menuLayout = layouts.get(menu.source)!.layout;
  check(
    cellSourcesAt(menuLayout, 0.3, 0.4).some(
      (s) => s.action === menu.spans[0]!.action,
    ),
    "fitted menu hit",
  );
  const cold = delta(counts, beforeDraw);
  const beforeWarm = { ...counts };
  draw(0, 4);
  const warm = delta(counts, beforeWarm);
  check(warm.rebuilt === 0 && warm.reused > 0, "warm board rebuilt ink");
  draw(0, 1);
  draw(0, 4);

  // Extend the offscreen content without refitting any existing placement.
  const extension = sources().map((r) => ({ ...r, row: r.row + 27 }));
  const beforeExtension = { ...counts };
  for (const row of extension)
    layouts.set(row.source, {
      source: row,
      layout: fit(row, counts),
    });
  board = refit(board, [...rows, ...extension], layouts);
  const extensionFit = delta(counts, beforeExtension);
  const beforeAfterExtension = { ...counts };
  check(equalPixels(first, draw(0, 4)), "offscreen extension changed viewport");
  const extensionDraw = delta(counts, beforeAfterExtension);
  check(extensionDraw.rebuilt === 0, "offscreen extension rebuilt visible ink");

  const selected = rows[0]!;
  const beforeTint = { ...counts };
  tints.set(selected.runs[0]!.identity, 100);
  draw(0, 4);
  const tint = delta(counts, beforeTint);
  check(
    tint.fits === 0 && tint.measurements === 0 && tint.rebuilt === 1,
    "tint should rebuild only its own ink",
  );

  const old = board.placements.find((p) => p.source === selected.source)!;
  const beforeWrap = { ...counts };
  // Change one token to an eight-cell glyph on the same 24-column grid.
  const edited = {
    ...selected,
    text: selected.text.replace("界", "▣"),
    runs: selected.runs.map((run, index) =>
      index === selected.runs.length - 1
        ? { ...run, revision: run.revision + 1 }
        : run,
    ),
  };
  rows[0] = edited;
  const wrapped = fit(edited, counts);
  layouts.set(selected.source, {
    source: edited,
    layout: wrapped,
  });
  board = refit(board, [...rows, ...extension], layouts);
  const moved = board.placements.find((p) => p.source === selected.source)!;
  const newToken = wrapped.clusters.at(-1)!;
  const oldToken = old.ink.layout.clusters.at(-1)!;
  const pick = (layout: CellLayout, column: number, row: number) =>
    cellSourcesAt(layout, column * 2 + 0.3, row * 2 + 0.4);
  check(
    moved.identity === old.identity &&
      newToken.row === 1 &&
      oldToken.row === 0 &&
      pick(wrapped, newToken.column, newToken.row).some(
        (s) => s.action === selected.spans.at(-1)?.action,
      ) &&
      pick(old.ink.layout, oldToken.column, oldToken.row).some(
        (s) => s.action === selected.spans.at(-1)?.action,
      ),
    "wrapping survivor",
  );
  // Independently refit the edited source and compare its pixels and hit.
  const fresh = fit(edited, work());
  check(
    pick(fresh, newToken.column, newToken.row)[0]?.action ===
      pick(wrapped, newToken.column, newToken.row)[0]?.action,
    "fresh wrap hit",
  );
  draw(0, 4);
  for (const run of edited.runs) {
    const colour = tints.get(run.identity) ?? 200;
    const retainedRun = cache.get(
      run.identity,
      `${run.revision}/${colour}/4`,
      () => {
        throw Error("wrapped run was not retained");
      },
    );
    const reference = raster(fresh, run, colour, 4, undefined, true);
    check(
      retainedRun.x === reference.x &&
        retainedRun.y === reference.y &&
        retainedRun.width === reference.width &&
        retainedRun.height === reference.height &&
        equalPixels(retainedRun.pixels, reference.pixels),
      "wrapped retained ink differs from fresh fit",
    );
  }
  for (const cluster of wrapped.clusters) {
    const retainedHit = pick(wrapped, cluster.column, cluster.row)[0]?.action;
    const freshHit = pick(fresh, cluster.column, cluster.row)[0]?.action;
    check(
      retainedHit !== undefined && retainedHit === freshHit,
      "wrapped retained control differs from fresh fit",
    );
  }
  const wrap = delta(counts, beforeWrap);
  check(
    wrap.rebuilt === 1 && wrap.fits === 1,
    "only the edited wrapping run rebuilt",
  );

  const beforeAll = { ...counts };
  for (const row of rows.filter((r) => r.row < 14))
    for (const run of row.runs) tints.set(run.identity, 150);
  draw(0, 4);
  const allVisible = delta(counts, beforeAll);
  check(allVisible.fits === 0, "visible tint refitted text");

  draw(13, 4);
  const last = rows.at(-1)!;
  const lastFit = board.placements.find((p) => p.source === last.source)!;
  const token = lastFit.ink.layout.clusters.at(-1)!;
  const hit = cellSourcesAt(
    lastFit.ink.layout,
    token.column * 2 + 0.3,
    token.row * 2 + 0.4,
  );
  check(
    hit.some((s) => s.action === last.spans.at(-1)?.action),
    "last scrolled action",
  );
  cache.dispose();
  check(old.ink.layout.clusters.length > 0, "departing ink expired");

  // A deliberate full refit provides a separate measurement of that cost.
  const fullStart = { ...counts };
  for (const row of rows) fit(row, counts);
  const fullRefit = delta(counts, fullStart);
  check(
    fullRefit.fits === 112 && fullRefit.shapedRuns === 473,
    "full refit control",
  );
  return {
    fullFit,
    cold,
    warm,
    extensionFit,
    extensionDraw,
    tint,
    wrap,
    allVisible,
    fullRefit,
    total: { ...counts },
  };
}

interface PrintedPatch {
  readonly identity: symbol;
  readonly plate: number;
  readonly x: number;
  readonly y: number;
  readonly ink: readonly FontPatch[];
}
// [LAW:one-source-of-truth] The supplied triangles are the artwork; each
// placement has its own identity even when another plate uses the same shape.
function printed(count: number, shift: number): PrintedPatch[] {
  const patches: PrintedPatch[] = [];
  for (let i = 0; i < count; i++) {
    const plate = i % 24,
      slot = Math.floor(i / 24);
    const x = (slot % 45) * 2,
      y = Math.floor(slot / 45) * 2;
    const a = vertex(0.25 + shift, 0.25),
      b = vertex(1.75 + shift, 0.25);
    const c = vertex(1.75 + shift, 1.75),
      d = vertex(0.25 + shift, 1.75);
    patches.push({
      identity: Symbol(`plate ${plate} print ${slot}`),
      plate,
      x,
      y,
      ink: [triangle(a, b, c), triangle(a, c, d)],
    });
  }
  return patches;
}
function rasterPrint(
  patch: PrintedPatch,
  counts: Work | undefined,
  reference: boolean,
): Raster {
  const width = 3,
    height = 2;
  const pixels = new Uint8Array(width * height);
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      let coverage = 0;
      for (const [dx, dy] of [
        [0.25, 0.25],
        [0.75, 0.25],
        [0.25, 0.75],
        [0.75, 0.75],
      ]) {
        if (counts) counts.samples++;
        const sx = x + dx!,
          sy = y + dy!;
        if (
          patch.ink.some((p) =>
            reference
              ? inside(p, sx, sy)
              : sampleInkPatch(p, sx, sy) !== undefined,
          )
        )
          coverage++;
      }
      pixels[y * width + x] = Math.round((200 * coverage) / 4);
    }
  return { x: 0, y: 0, width, height, pixels };
}

/** Draw supplied print geometry on 24 90×30 px plates in six columns. */
export function runPrintedPlates() {
  const cases: Array<{
    patches: number;
    visiblePlates: number;
    sets: number;
    work: Work;
    disposal: Work;
  }> = [];
  function run(
    sets: readonly (readonly PrintedPatch[])[],
    visiblePlates: number,
  ) {
    const counts = work();
    const cache = retained<symbol, number, Raster>((image) =>
      release(image, counts),
    );
    const width = 6 * 92,
      height = Math.ceil(visiblePlates / 6) * 32;
    function draw() {
      const pixels = new Uint8Array(width * height),
        expected = new Uint8Array(width * height);
      const visible: symbol[] = [];
      for (const set of sets)
        for (const patch of set) {
          if (patch.plate >= visiblePlates) continue;
          visible.push(patch.identity);
          let built = false;
          const image = cache.get(patch.identity, 0, () => {
            built = true;
            counts.rebuilt++;
            return upload(rasterPrint(patch, counts, false), counts);
          });
          if (!built) counts.reused++;
          const px = (patch.plate % 6) * 92;
          const py = Math.floor(patch.plate / 6) * 32;
          blitPrint(pixels, width, image, px, py, patch.x, patch.y, counts);
          blitPrint(
            expected,
            width,
            rasterPrint(patch, undefined, true),
            px,
            py,
            patch.x,
            patch.y,
            undefined,
          );
        }
      cache.keep(visible);
      if (sets.length === 2)
        check(
          pixels.some((v) => v > 200),
          "overlapping prints did not composite",
        );
      check(
        equalPixels(submit(pixels, counts), expected),
        "printed plate reference",
      );
    }
    draw();
    const cold = { ...counts };
    draw();
    check(delta(counts, cold).rebuilt === 0, "printed plate warm reuse");
    const beforeDispose = { ...counts };
    cache.dispose();
    const disposal = delta(counts, beforeDispose);
    check(disposal.releases === cold.rebuilt, "printed plate release");
    return {
      patches: sets.reduce((n, set) => n + set.length, 0),
      visiblePlates,
      sets: sets.length,
      work: { ...counts },
      disposal,
    };
  }
  for (const count of [108, 216, 2704]) {
    const set = printed(count, 0);
    cases.push(run([set], 24));
    cases.push(run([set], 6)); // Same total, smaller visible surface.
  }
  cases.push(run([printed(2704, 0), printed(2704, 0.5)], 24));
  // Add work only to hidden plates. The visible density and work stay fixed.
  const base = printed(108, 0);
  const extended = [...base, ...printed(108, 0.5).filter((p) => p.plate >= 6)];
  const sparse = run([base], 6),
    hidden = run([extended], 6);
  check(
    sparse.work.rebuilt === hidden.work.rebuilt &&
      sparse.work.samples === hidden.work.samples &&
      sparse.work.uploadedBytes === hidden.work.uploadedBytes,
    "hidden printed density changed visible work",
  );
  return { cases, sparse, hidden };
}
