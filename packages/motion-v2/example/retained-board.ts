import { result } from "./result.js";
import {
  argumentContract,
  createWorld,
  displayAction,
  installArgumentAction,
  RasterUpload,
  rasterPicture,
  rasterSurface,
  presenter,
  Region,
  type DisplayedAction,
  type RasterLayer,
  type RasterInk,
  type RasterTarget,
  beginRefit,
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
  damagedPixels: number;
  copiedBytes: number;
  readbackBytes: number;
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
    damagedPixels: 0,
    copiedBytes: 0,
    readbackBytes: 0,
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
    damagedPixels: after.damagedPixels - before.damagedPixels,
    copiedBytes: after.copiedBytes - before.copiedBytes,
    readbackBytes: after.readbackBytes - before.readbackBytes,
    submissions: after.submissions - before.submissions,
    releases: after.releases - before.releases,
  };
}
const vertex = (x: number, y: number): InkVertex => ({ x, y, u: x, v: y });
function triangle(a: InkVertex, b: InkVertex, c: InkVertex): FontPatch {
  return { artwork: "printed ink", vertices: [a, b, c] };
}

const scope = Symbol("board"),
  inkFrame = Symbol("ink");
type Control = TextSpan & {
  readonly action: symbol;
  readonly command: DisplayedAction<typeof scope>;
};
function controls() {
  const world = createWorld(scope);
  const selection = result(world.install({ id: Symbol(), initial: Symbol() }));
  const contract = argumentContract((position: number) => position);
  function install(spans: readonly TextSpan[]) {
    const refs = result(
      world.edit((d) =>
        spans.map(({ start, action }) =>
          installArgumentAction(d, {
            contract,
            name: String(action),
            available: true,
            effect: undefined,
            edit(change, position) {
              check(position === start, "wrong displayed argument");
              change.set(selection, action!);
            },
          }),
        ),
      ),
    );
    return spans.map(({ start, end, action }, n) => ({
      start,
      end,
      action: action!,
      command: displayAction(world, refs[n]!, start)!,
    }));
  }
  function fire(command: Pick<DisplayedAction<typeof scope>, "activate">) {
    check(
      command.activate(world, () => undefined).kind === "completed",
      "displayed action refused",
    );
    return result(world.read(selection));
  }
  return { install, fire, dispose: () => result(world.dispose()) };
}

interface PlacementSource {
  readonly source: symbol;
  readonly row: number;
  readonly column: number;
  readonly spans: readonly Control[];
  readonly runs: ReadonlyArray<{
    identity: symbol;
    revision: number;
    start: number;
    end: number;
    face: string;
  }>;
  readonly text: string;
}
function sources(commands: ReturnType<typeof controls>): PlacementSource[] {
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
        spans: commands.install(spans),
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
      const shaped: Array<Parameters<TerminalFont["shape"]>[1][number]> = [];
      const glyphs: Array<
        ReturnType<TerminalFont["shape"]>["clusters"][number]
      > = [];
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
  readonly layout: CellLayout;
  readonly runs: ReadonlyArray<
    PlacementSource["runs"][number] & {
      targets: Array<RasterTarget<typeof scope>>;
      clusters: CellLayout["clusters"];
      left: number;
      top: number;
      width: number;
      height: number;
    }
  >;
}

function outline(vertices: readonly InkVertex[]) {
  return new Region(inkFrame, [
    vertices.map((v) => ({ ...v, frame: inkFrame })),
  ]);
}

// Fitted coverage travels with its displayed command, independently of tint.
function fitted(source: PlacementSource, counts: Work): BoardInk {
  const layout = fit(source, counts);
  const runs = source.runs.map((run) => {
    const clusters = layout.clusters.filter(
      (c) => c.start >= run.start && c.start < run.end,
    );
    const left = Math.min(...clusters.map((c) => c.column * 2));
    const top = Math.min(...clusters.map((c) => c.row * 2));
    const width =
      Math.max(...clusters.map((c) => (c.column + c.columns) * 2)) - left;
    const height = Math.max(...clusters.map((c) => (c.row + 1) * 2)) - top;
    return {
      ...run,
      clusters,
      left,
      top,
      width,
      height,
      targets: clusters.flatMap((c) => {
        const control = source.spans.find((s) => s.action === c.action)!;
        return c.patches.map((p) => ({
          id: control.action,
          region: outline(p.vertices),
          rule: { kind: "surface" as const, action: control.command },
        }));
      }),
    };
  });
  return { layout, runs };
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
  run: BoardInk["runs"][number],
  tint: number,
  samples: 1 | 4,
  counts: Work | undefined,
  reference: boolean,
): RasterInk {
  const { clusters, left, top, width, height } = run;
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
function upload(image: RasterInk, counts: Work) {
  const texture = new RasterUpload(image);
  counts.uploadedBytes += texture.byteLength;
  return texture;
}
function release(image: RasterUpload, counts: Work): undefined {
  check(image.live, "repeated release");
  image.dispose();
  check(!image.live, "upload still resident");
  counts.releases++;
}
function paint<W extends symbol, V extends symbol>(
  view: V,
  width: number,
  height: number,
  layers: ReadonlyArray<RasterLayer<W>>,
  counts: Work,
  basis: ReturnType<typeof rasterPicture<V, W>> | undefined,
) {
  const frame = rasterPicture(view, mapping, { width, height }, layers, basis);
  counts.batches += frame.batches;
  if (frame.damage)
    counts.damagedPixels += frame.damage.width * frame.damage.height;
  counts.copiedBytes += frame.copiedBytes;
  return frame;
}
function blit(
  target: Uint8Array,
  width: number,
  height: number,
  image: RasterInk,
  x: number,
  y: number,
) {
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
// [LAW:locality-or-seam] A printed patch is clipped to its own plate before
// compositing with the next supplied set.
function blitPrint(
  target: Uint8Array,
  width: number,
  image: RasterInk,
  plateX: number,
  plateY: number,
  x: number,
  y: number,
) {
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

const mapping = { x: 0, y: 0, scale: 1 };
const width = 260,
  height = 28;
interface Draw {
  board: Refitted<BoardInk>;
  scroll: number;
  samples: 1 | 4;
  left?: number;
  tints: ReadonlyMap<symbol, number>;
}

function boardView(counts: Work) {
  const view = Symbol("board window");
  const surface = rasterSurface<typeof view, typeof scope>(view);
  const cache = retained<symbol, string, RasterUpload>((image) => {
    release(image, counts);
  });
  function submit({ board, scroll, samples, left = 0, tints }: Draw) {
    const layers: Array<RasterLayer<typeof scope>> = [];
    const expected = new Uint8Array(width * height);
    const used: symbol[] = [];
    for (const p of board.placements) {
      const x = p.destination.x,
        y = p.destination.y - scroll * 2;
      if (y >= height) continue;
      for (const run of p.ink.runs) {
        if (
          y + run.top >= height ||
          y + run.top + run.height <= 0 ||
          x + run.left >= width ||
          x + run.left + run.width <= left
        )
          continue;
        const tint = tints.get(run.identity) ?? 200;
        used.push(run.identity);
        let built = false;
        const image = cache.get(
          run.identity,
          [run.revision, tint, samples].join("/"),
          () => {
            built = true;
            counts.rebuilt++;
            return upload(raster(run, tint, samples, counts, false), counts);
          },
        );
        if (!built) counts.reused++;
        layers.push({
          ink: image,
          destination: { x, y },
          blend: "replace nonzero",
          clip: { x: left, y: 0, width: width - left, height },
          targets: run.targets,
        });
        blit(
          expected,
          width,
          height,
          raster(run, tint, samples, undefined, true),
          x,
          y,
        );
      }
    }
    for (let row = 0; row < height; row++)
      expected.fill(0, row * width, row * width + left);
    const picture = paint(view, width, height, layers, counts, surface.read());
    cache.keep(used);
    const pixels = picture.pixels();
    counts.readbackBytes += pixels.byteLength;
    check(
      equalPixels(pixels, expected),
      "retained board differs from uncached reference",
    );
    const ticket = surface.submit(picture);
    counts.submissions++;
    return { ticket, pixels };
  }
  const callbacks = new Set<() => void>();
  const pending: Array<ReturnType<typeof submit>> = [];
  const camera = presenter<Draw>(
    (callback) => {
      callbacks.add(callback);
      return () => {
        callbacks.delete(callback);
      };
    },
    (scene) => {
      pending.push(submit(scene));
    },
  );
  function opportunity() {
    check(callbacks.size === 1, "one draw request");
    for (const callback of callbacks) {
      callbacks.delete(callback);
      callback();
    }
    const frame = pending.shift();
    check(frame, "scheduled submission");
    return frame;
  }
  function draw(scene: Draw) {
    camera.request(scene);
    const frame = opportunity();
    check(surface.complete(frame.ticket), "display failed");
    return frame.pixels;
  }
  return {
    draw,
    surface,
    request: camera.request,
    opportunity,
    dispose() {
      camera.dispose();
      surface.dispose();
      cache.dispose();
      check(
        !callbacks.size && counts.releases === counts.rebuilt,
        "view release",
      );
    },
  };
}

/** Fit the full board once, then exercise independent edits and viewport draws. */
export function runRetainedBoard() {
  const commands = controls();
  const counts = work(),
    slowCounts = work();
  const rows = sources(commands);
  check(
    rows.length === 112 &&
      rows.reduce((n, r) => n + r.runs.length, 0) === 473 &&
      rows.reduce((n, r) => n + r.spans.length, 0) === 562,
    "board inventory",
  );
  const layouts = new Map<symbol, BoardInk>();
  for (const row of rows) layouts.set(row.source, fitted(row, counts));
  let board = refit(emptyFit<BoardInk>(), rows, layouts);
  const fullFit = { ...counts };
  const fast = boardView(counts),
    slow = boardView(slowCounts);
  const tints = new Map<symbol, number>();
  function scene(scroll = 0, samples: 1 | 4 = 4, left = 0) {
    return { board, scroll, samples, left, tints: new Map(tints) };
  }
  function expect(
    x: number,
    y: number,
    target: Control | undefined,
    camera = fast,
  ) {
    const hit = camera.surface.pick({ x, y });
    if (!target) check(hit.kind === "miss", "unexpected target");
    else
      check(
        hit.kind === "surface" &&
          hit.id === target.action &&
          hit.action &&
          commands.fire(hit.action) === target.action,
        "wrong displayed command",
      );
  }
  const firstRow = rows[0]!,
    menu = firstRow.spans[0]!;
  const first = fast.draw(scene());
  slow.draw(scene());
  check(
    first[0] === 150 && first[1] === 0,
    "fractional edge or separator lost",
  );
  expect(0.3, 0.4, menu);
  expect(0.9, 0.4, undefined);
  expect(0.3, 28.4, undefined);
  const cold = delta(counts, fullFit);
  const beforeWarm = { ...counts };
  fast.draw(scene());
  const warm = delta(counts, beforeWarm);
  check(
    warm.rebuilt === 0 &&
      warm.reused === cold.rebuilt &&
      cold.batches === cold.rebuilt &&
      warm.batches === 0 &&
      !warm.damagedPixels &&
      !warm.copiedBytes,
    "warm board rebuilt ink",
  );
  fast.draw(scene(0, 1));
  expect(0.3, 0.4, menu);
  fast.draw(scene());

  const extension = sources(commands).map((row) => ({
    ...row,
    row: row.row + 27,
  }));
  const beforeExtension = { ...counts };
  for (const row of extension) layouts.set(row.source, fitted(row, counts));
  board = refit(board, [...rows, ...extension], layouts);
  const extensionFit = delta(counts, beforeExtension);
  const beforeAfterExtension = { ...counts };
  check(
    equalPixels(first, fast.draw(scene())),
    "offscreen extension changed viewport",
  );
  const extensionDraw = delta(counts, beforeAfterExtension);
  check(extensionDraw.rebuilt === 0, "offscreen extension rebuilt visible ink");

  const beforeTint = { ...counts };
  tints.set(firstRow.runs[0]!.identity, 100);
  check(fast.draw(scene())[0] === 75, "changed tint");
  expect(0.3, 0.4, menu);
  const tint = delta(counts, beforeTint);
  check(
    !tint.fits &&
      !tint.measurements &&
      !tint.shapedRuns &&
      tint.rebuilt === 1 &&
      tint.batches === 1 &&
      tint.damagedPixels === 12 &&
      tint.reused === cold.rebuilt - 1,
    "single-run paint",
  );
  const old = board.placements[0]!;
  const beforeWrap = { ...counts };
  const edited = {
    ...firstRow,
    text: firstRow.text.replace("界", "▣"),
    runs: firstRow.runs.map((run, index) =>
      index === firstRow.runs.length - 1
        ? { ...run, revision: run.revision + 1 }
        : run,
    ),
  };
  rows[0] = edited;
  layouts.set(edited.source, fitted(edited, counts));
  board = refit(board, [...rows, ...extension], layouts);
  const moved = board.placements[0]!;
  check(
    moved.identity === old.identity &&
      old.ink.layout.clusters.at(-1)?.row === 0 &&
      moved.ink.layout.clusters.at(-1)?.row === 1,
    "wrapping survivor",
  );
  fast.request(scene());
  const wrapped = fast.opportunity();
  expect(1.3, 2.4, undefined);
  check(fast.surface.complete(wrapped.ticket), "wrapped presentation");
  const upper = rows[5]!.spans[0],
    lower = edited.spans[6];
  check(
    wrapped.pixels[2 * width] === 150 && wrapped.pixels[2 * width + 1] === 200,
    "wrapped blit order",
  );
  expect(0.3, 2.4, upper);
  expect(0.9, 2.4, lower); // Same raster pixel as .3, outside the upper triangle.
  expect(1.3, 2.4, lower);
  const wrap = delta(counts, beforeWrap);
  check(
    wrap.rebuilt === 1 &&
      wrap.fits === 1 &&
      wrap.batches > 1 &&
      wrap.batches < cold.batches,
    "wrap must also redraw overlapping neighbours",
  );
  // Fit again without any retained readings. This oracle follows individual
  // triangles from the font in paint order, without a target or layer lookup.
  const fullStart = { ...counts };
  const fresh = rows.map((source) => ({
    x: source.column * 2,
    y: source.row * 2,
    layout: fit(source, counts),
  }));
  const fullRefit = delta(counts, fullStart);
  check(
    fullRefit.fits === 112 && fullRefit.shapedRuns === 473,
    "full refit control",
  );
  function reference(x: number, y: number, inset: number) {
    if (x < inset || x >= width || y < 0 || y >= height) return undefined;
    let found: symbol | undefined;
    for (const row of fresh)
      for (const cluster of row.layout.clusters)
        if (
          cluster.patches.some((patch) => inside(patch, x - row.x, y - row.y))
        )
          found = cluster.action;
    return found;
  }
  function compare(x: number, y: number, inset = 0) {
    const hit = fast.surface.pick({ x, y });
    const expected = reference(x, y, inset);
    check(
      expected === undefined
        ? hit.kind === "miss"
        : hit.kind === "surface" && hit.id === expected,
      "fresh fit pick",
    );
  }
  for (const cluster of fresh[0]!.layout.clusters)
    compare(cluster.column * 2 + 0.3, cluster.row * 2 + 0.4);
  compare(0.9, 2.4);
  compare(1.3, 2.4);
  check(fast.draw(scene(0, 4, 1))[2 * width] === 0, "clipped foreground");
  compare(0.3, 2.4, 1);
  compare(1.3, 2.4, 1);
  expect(0.3, 2.4, undefined);
  expect(1.3, 2.4, lower);
  const beforeAll = { ...counts };
  for (const row of rows.filter((r) => r.row < 14))
    for (const run of row.runs) tints.set(run.identity, 150);
  fast.draw(scene());
  const allVisible = delta(counts, beforeAll);
  check(
    !allVisible.fits && allVisible.rebuilt === cold.rebuilt,
    "visible tint",
  );

  tints.clear();
  for (const scroll of [1, 4, 5, 13]) slow.request(scene(scroll));
  const a = fast.draw(scene(4));
  expect(0.3, 0.4, rows[20]!.spans[0]);
  fast.request(scene(13));
  const discarded = fast.opportunity();
  fast.request(scene(5));
  const b = fast.opportunity();
  check(equalPixels(a, b.pixels), "identical-looking rows");
  check(
    fast.surface.discard(discarded.ticket) &&
      !fast.surface.complete(discarded.ticket),
    "superseded submission",
  );
  expect(0.3, 0.4, rows[20]!.spans[0]);
  check(fast.surface.complete(b.ticket), "scroll presentation");
  expect(0.3, 0.4, rows[24]!.spans[0]);
  check(slowCounts.submissions === 1, "slow view ran with fast view");
  const last = slow.opportunity();
  check(last.pixels[0] === first[0], "same colour after scrolling");
  expect(0.3, 0.4, menu, slow);
  check(slow.surface.complete(last.ticket), "slow presentation");
  expect(0.3, 0.4, rows[56]!.spans[0], slow);
  expect(228.3, 26.4, rows[111]!.spans[4], slow);
  slow.request(scene());
  slow.dispose();
  expect(0.3, 0.4, rows[24]!.spans[0]);
  fast.dispose();
  commands.dispose();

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
    slow: slowCounts,
  };
}

interface PrintedPatch {
  readonly identity: symbol;
  readonly plate: number;
  readonly x: number;
  readonly y: number;
  readonly ink: readonly FontPatch[];
  readonly region: Region<typeof inkFrame>;
}
// [LAW:one-source-of-truth] The supplied triangles are the artwork; each
// placement has its own identity even when another plate uses the same shape.
function printed(count: number, shift: number): PrintedPatch[] {
  const patches: PrintedPatch[] = [];
  const a = vertex(0.25 + shift, 0.25),
    b = vertex(1.75 + shift, 0.25),
    c = vertex(1.75 + shift, 1.75),
    d = vertex(0.25 + shift, 1.75);
  const region = outline([a, b, c, d]),
    ink = [triangle(a, b, c), triangle(a, c, d)];
  for (let i = 0; i < count; i++) {
    const plate = i % 24,
      slot = Math.floor(i / 24);
    const x = (slot % 45) * 2,
      y = Math.floor(slot / 45) * 2;
    patches.push({
      identity: Symbol(`plate ${plate} print ${slot}`),
      plate,
      x,
      y,
      ink,
      region,
    });
  }
  return patches;
}
function rasterPrint(
  patch: PrintedPatch,
  samples: 1 | 4,
  counts: Work | undefined,
  reference: boolean,
): RasterInk {
  const width = 3,
    height = 2;
  const pixels = new Uint8Array(width * height);
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      let coverage = 0;
      for (const [dx, dy] of samples === 1
        ? [[0.5, 0.5]]
        : [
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
      pixels[y * width + x] = Math.round((200 * coverage) / samples);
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
    sets: ReadonlyArray<readonly PrintedPatch[]>,
    visiblePlates: number,
  ) {
    const counts = work();
    const cache = retained<symbol, number, RasterUpload>((image) => {
      release(image, counts);
    });
    const width = 6 * 92,
      height = Math.ceil(visiblePlates / 6) * 32;
    const view = Symbol("prints");
    const surface = rasterSurface<typeof view, symbol>(view);
    function draw(samples: 1 | 4) {
      const layers: Array<RasterLayer<symbol>> = [];
      const expected = new Uint8Array(width * height);
      const visible: symbol[] = [];
      for (const set of sets)
        for (const patch of set) {
          if (patch.plate >= visiblePlates) continue;
          visible.push(patch.identity);
          let built = false;
          const image = cache.get(patch.identity, samples, () => {
            built = true;
            counts.rebuilt++;
            return upload(rasterPrint(patch, samples, counts, false), counts);
          });
          if (!built) counts.reused++;
          const px = (patch.plate % 6) * 92;
          const py = Math.floor(patch.plate / 6) * 32;
          layers.push({
            ink: image,
            destination: { x: px + patch.x, y: py + patch.y },
            clip: { x: px, y: py, width: 90, height: 30 },
            targets: [
              {
                region: patch.region,
                id: patch.identity,
                rule: { kind: "surface", action: undefined },
              },
            ],
            blend: "over",
          });
          blitPrint(
            expected,
            width,
            rasterPrint(patch, samples, undefined, true),
            px,
            py,
            patch.x,
            patch.y,
          );
        }
      const frame = paint(view, width, height, layers, counts, surface.read());
      cache.keep(visible);
      const pixels = frame.pixels();
      counts.readbackBytes += pixels.byteLength;
      const ticket = surface.submit(frame);
      counts.submissions++;
      check(surface.complete(ticket), "print presentation");
      const hit = surface.pick({ x: 1, y: 0.5 });
      check(
        hit.kind === "surface" && hit.id === sets.at(-1)![0]!.identity,
        "front print",
      );
      check(surface.pick({ x: 90.1, y: 0.5 }).kind === "miss", "plate clip");
      if (sets.length === 2)
        check(
          pixels.some((v) => v > 200),
          "overlapping prints did not composite",
        );
      check(equalPixels(pixels, expected), "printed plate reference");
    }
    for (const samples of [1, 4] as const) {
      draw(samples);
      const cold = { ...counts };
      draw(samples);
      const warm = delta(counts, cold);
      check(
        !warm.rebuilt && !warm.batches && !warm.damagedPixels,
        "printed plate warm reuse",
      );
    }
    surface.dispose();
    const beforeDispose = { ...counts };
    cache.dispose();
    const disposal = delta(counts, beforeDispose);
    check(counts.releases === counts.rebuilt, "printed plate release");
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
