import { result } from "./result.js";
import {
  BOARD_GEOMETRY,
  createFoundryBoard,
  type FoundryBoard,
  type FoundryScene,
  type RapierFork,
} from "./installed-surfaces/src/board.js";
import {
  actionHost,
  activate,
  beginRefit,
  cellSourcesAt,
  createTimedWorld,
  emptyFit,
  finishRefit,
  fitCells,
  installAction,
  retained,
  sampleInkPatch,
  samplePosition,
  type CellLayout,
  type FontPatch,
  type InkVertex,
  type Refitted,
  type TerminalFont,
  type TextSpan,
} from "@promptctl/candymotion";

// [LAW:one-source-of-truth] The installed V12 fitted inventory (130 columns,
// 14 visible over 27 content rows, 112 placements, 473 styled runs, 562
// controls) and overlapping seed-813 printed sets (24 plates, 2 x 2,704
// patches) supply both the native and standalone browser measurement runs.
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
  foundrySteps: number;
  foundryDispatches: number;
  foundryRefits: number;
  foundryResizes: number;
  foundryReopens: number;
  foundrySubmissions: number;
  foundryCompletions: number;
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
    foundrySteps: 0,
    foundryDispatches: 0,
    foundryRefits: 0,
    foundryResizes: 0,
    foundryReopens: 0,
    foundrySubmissions: 0,
    foundryCompletions: 0,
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
  readonly runs: ReadonlyArray<{
    identity: symbol;
    revision: number;
    start: number;
    end: number;
    face: string;
  }>;
  readonly text: string;
}

function sources(): PlacementSource[] {
  const list: PlacementSource[] = [];
  for (let row = 0; row < 27; row++) {
    const count = row < 4 ? 5 : 4;
    for (let col = 0; col < count; col++) {
      const index = list.length;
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
      list.push({
        source: Symbol(`placement ${index}`),
        row,
        column: col * (count === 5 ? 26 : 32),
        text,
        spans,
        runs,
      });
    }
  }
  return list;
}

function fontFor(source: PlacementSource, counts: Work): TerminalFont {
  return {
    shape(_text, clusters) {
      const glyphs: Array<
        ReturnType<TerminalFont["shape"]>["clusters"][number]
      > = [];
      for (const run of source.runs) {
        counts.shapedRuns++;
        for (const c of clusters) {
          if (c.start < run.start || c.start >= run.end) continue;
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
      check(glyphs.length === clusters.length, "font omitted a cluster");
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
  const outcome = finishRefit(
    pending,
    pending.request,
    rows.map((row) => ({
      source: row.source,
      destination: { x: row.column * 2, y: row.row * 2 },
      ink: layouts.get(row.source)!,
    })),
    (ink) => ink,
  );
  check(outcome.kind === "fitted", "fit rejected");
  return outcome.fit;
}

interface Raster {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly pixels: Uint8Array;
}

function raster(
  layout: CellLayout,
  run: PlacementSource["runs"][number],
  tint: number,
  counts: Work,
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
  const offsets: ReadonlyArray<readonly [number, number]> = [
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
          counts.samples++;
          if (
            c.patches.some((p) => sampleInkPatch(p, x + dx, y + dy) !== undefined)
          )
            covered++;
        }
        const at = (y - top) * width + x - left;
        pixels[at] = Math.max(pixels[at]!, Math.round((tint * covered) / 4));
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
  return undefined;
}

function blit(
  target: Uint8Array,
  width: number,
  height: number,
  image: Raster,
  x: number,
  y: number,
  counts: Work,
) {
  counts.batches++;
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

interface PrintedPatch {
  readonly identity: symbol;
  readonly plate: number;
  readonly x: number;
  readonly y: number;
  readonly ink: readonly FontPatch[];
}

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

function rasterPrint(patch: PrintedPatch, counts: Work): Raster {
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
      ] as const) {
        counts.samples++;
        if (
          patch.ink.some((p) => sampleInkPatch(p, x + dx, y + dy) !== undefined)
        )
          coverage++;
      }
      pixels[y * width + x] = Math.round((200 * coverage) / 4);
    }
  return { x: 0, y: 0, width, height, pixels };
}

function blitPrint(
  target: Uint8Array,
  width: number,
  image: Raster,
  plateX: number,
  plateY: number,
  x: number,
  y: number,
  counts: Work,
) {
  counts.batches++;
  const left = Math.floor(x),
    fraction = x - left;
  for (let iy = 0; iy < image.height && y + iy < 30; iy++)
    for (let ix = 0; ix <= image.width && left + ix < 90; ix++) {
      const here = ix < image.width ? image.pixels[iy * image.width + ix]! : 0;
      const prior = ix > 0 ? image.pixels[iy * image.width + ix - 1]! : 0;
      const alpha = Math.round(here * (1 - fraction) + prior * fraction);
      const at = (plateY + y + iy) * width + plateX + left + ix;
      if (alpha)
        target[at] = Math.round(alpha + (target[at]! * (255 - alpha)) / 255);
    }
}

export type InputOutcome =
  | { readonly accepted: false }
  | {
      readonly accepted: true;
      readonly physicalTick?: number;
      readonly external?: boolean;
      readonly routeId?: string;
    };

export interface BoardAdvance {
  readonly simulationMs: number;
  readonly tick: number;
  readonly remainderMs: number;
}

export interface BoardPicture {
  readonly pixels: Uint8Array;
  readonly scene: number;
  readonly fingerprint: string;
  readonly revision: number;
  readonly tick: number;
  readonly work: Work;
  readonly foundryScene: FoundryScene;
  readonly overview: ReturnType<FoundryBoard["capturePicture"]>;
  readonly detail: ReturnType<FoundryBoard["capturePicture"]>;
}

/** The installed V12 fitted board and overlapping seed-813 printed inventory,
 * exposed to the measurement host. The engine owns live admissions, displayed
 * hit resolution and simulation ticks; the host owns OS input, capture and
 * clock correlation. */
export function measuredBoard(
  fork: RapierFork,
  onEffect: (name: string, routeId: string) => void = () => undefined,
) {
  const counts = work();
  const rows = sources();
  check(
    rows.length === 112 &&
      rows.reduce((n, r) => n + r.runs.length, 0) === 473 &&
      rows.reduce((n, r) => n + r.spans.length, 0) === 562,
    "board inventory",
  );
  const world = createTimedWorld(Symbol("measured board"), {
    unit: "simulation ms",
    value: 10,
  });
  // [LAW:one-source-of-truth] The moving print is driven by the same admitted
  // Rapier board as the public Foundry. Its fitted text and print inventory
  // remain independently authored, so V12's workload is still measured.
  const px = (value: number) => ({ unit: "px" as const, value });
  function openFoundry() {
    const viewport = { width: px(552), height: px(312), focalLength: px(430) };
    const next = createFoundryBoard(fork, {
      overviewViewport: viewport, detailViewport: viewport, onEffect,
    });
    next.replaceOutput("overview");
    next.replaceOutput("detail");
    return next;
  }
  let foundry = openFoundry();
  let foundryOriginTick = world.time.tick.value;
  const foundryGrips = new Map<number, { activate: boolean; routeId: string }>();
  const moving = Symbol("supplied print movement");
  let physicalSteps = 0,
    drawCalls = 0,
    currentPos = 20;
  // [LAW:one-source-of-truth] Each accepted simulation tick commits an
  // immutable scalar pose. Queued inputs/interrupts affect only future ticks
  // and never mutate already-committed history or leak before eligibility.
  const committedPoses = new Map<number, number>([[0, currentPos]]);
  function poseAt(tick: number): number {
    return committedPoses.get(tick) ?? currentPos;
  }

  result(
    world.trace([], (entry) => {
      if (entry.cause.kind === "interval" && entry.evaluated.length) {
        physicalSteps++;
        const before = foundry.read().nativeSteps;
        const step = foundry.advance(1);
        check(step.accepted, "Foundry physics step");
        const physical = foundry.read();
        counts.foundrySteps += physical.nativeSteps - before;
        // A material marker on the moving carrier drives the printed plates.
        const carrier = physical.carriers[0]!;
        currentPos = 20 + 20 * Math.sin(carrier.angle * 12 + (carrier.x + 1.215));
        const tick = world.time.tick.value;
        // Quiet intervals may advance the outer clock without advancing the
        // sleeping Foundry. Rejoin their clocks when motion resumes.
        foundryOriginTick = tick - physical.tick;
        committedPoses.set(tick, currentPos);
        if (committedPoses.size > 512)
          committedPoses.delete(committedPoses.keys().next().value!);
      }
    }),
  );

  function startMotion() {
    return result(
      world.edit(
        (d) =>
          [
            d.onInterval(() => ({
              needs: [{ kind: "advance", cause: "moving supplied prints" }],
              occurrences: [],
            })),
          ] as const,
      ),
    )[0];
  }

  let motion: ReturnType<typeof startMotion> | undefined;
  let active = false;
  function setActive(next: boolean) {
    if (next === active) return;
    if (next) motion = startMotion();
    else if (motion) {
      result(world.withdraw(motion));
      motion = undefined;
    }
    active = next;
  }

  const selected = result(
    world.install({ id: Symbol("selection"), initial: "" }),
  );
  const references = result(
    world.edit((draft) =>
      rows.flatMap((row) =>
        row.spans.map((span) =>
          installAction(draft, {
            key: String(span.action),
            name: String(span.action),
            available: true,
            effect: undefined,
            edit(change) {
              change.set(selected, String(span.action));
            },
          }),
        ),
      ),
    ),
  );
  const actions = new Map<symbol, (typeof references)[number]>();
  let index = 0;
  for (const row of rows)
    for (const span of row.spans) actions.set(span.action!, references[index++]!);
  const host = actionHost(world, () => undefined);
  const layouts = new Map<symbol, BoardInk>();
  for (const row of rows)
    layouts.set(row.source, { source: row, layout: fit(row, counts) });
  let board = refit(emptyFit<BoardInk>(), rows, layouts);
  const cache = retained<symbol, string, Raster>((image) =>
    release(image, counts),
  );
  const prints = retained<symbol, number, Raster>((image) =>
    release(image, counts),
  );

  // Seed 813 permutes the supplied placement order while preserving each
  // patch's independent identity and retained lifetime.
  let seed = 813;
  function random() {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 4294967296;
  }
  const sets = [printed(2704, 0), printed(2704, 0.5)];
  for (const set of sets)
    for (let plate = 0; plate < 24; plate++) {
      const indices = set.flatMap((p, i) => (p.plate === plate ? [i] : []));
      for (let i = indices.length - 1; i > 0; i--) {
        const j = Math.floor(random() * (i + 1)),
          a = indices[i]!,
          b = indices[j]!;
        const left = set[a]!,
          right = set[b]!;
        set[a] = { ...left, x: right.x, y: right.y };
        set[b] = { ...right, x: left.x, y: left.y };
      }
    }

  let scroll = 0,
    scrollCue = 0,
    scrollEdge: "none" | "top" | "bottom" = "none",
    ackCount = 0,
    hover: symbol | undefined,
    disposed = false;
  let revision = 0,
    previous = "",
    scene = 0;
  // [LAW:no-ambient-temporal-coupling] Each pointer owns its pressed control
  // until that same pointer releases or loses capture.
  const held = new Map<number, symbol>();
  const submitted = new Map<
    number,
    {
      board: Refitted<BoardInk>;
      scroll: number;
      tickets: readonly [symbol, symbol];
      foundryScene: FoundryScene;
      overview: ReturnType<FoundryBoard["capturePicture"]>;
      overviewDone: boolean;
      detailDone: boolean;
    }
  >();
  let completedScene = 0;
  let completedDetail = 0;
  function discard(ticket: readonly [symbol, symbol]) {
    foundry.discardPicture("overview", ticket[0]);
    foundry.discardPicture("detail", ticket[1]);
  }
  // [LAW:one-source-of-truth] Pointer hits resolve only against a completed
  // picture reported by the display boundary. Keyboard actions stay live
  // through the world's admitted commands without a picture.
  let displayed: {
    board: Refitted<BoardInk>;
    scroll: number;
    foundryScene: FoundryScene;
    overview: ReturnType<FoundryBoard["capturePicture"]>;
  } | undefined;
  const SURFACE_WIDTH = 552,
    SURFACE_HEIGHT = 156,
    BOARD_WIDTH = 260,
    BOARD_HEIGHT = 28;

  function live() {
    if (disposed) throw Error("board disposed");
  }

  function refitLabel() {
    const row = rows[0]!;
    const text = row.text.includes("▣")
      ? row.text.replace("▣", "界")
      : row.text.replace("界", "▣");
    const next = {
      ...row,
      text,
      runs: row.runs.map((r, i) =>
        i === row.runs.length - 1 ? { ...r, revision: r.revision + 1 } : r,
      ),
    };
    rows[0] = next;
    layouts.set(next.source, { source: next, layout: fit(next, counts) });
    board = refit(board, rows, layouts);
    const state = foundry.read();
    const carrier = state.carriers.find((c) => c.routeId === state.selectedRouteId) ?? state.carriers[0]!;
    foundry.refitRowLabel(
      carrier.routeId,
      carrier.label.includes("•") ? "North" : "North • revised",
    );
    counts.foundryRefits++;
  }

  function at(x: number, y: number): symbol | undefined {
    // [LAW:one-source-of-truth] Pointer picking uses the exact visible board
    // clip [0, BOARD_WIDTH) x [0, BOARD_HEIGHT) painted by draw().
    if (
      !displayed ||
      x < 0 ||
      x >= BOARD_WIDTH ||
      y < 0 ||
      y >= BOARD_HEIGHT
    )
      return undefined;
    for (const p of displayed.board.placements) {
      const hits = cellSourcesAt(
        p.ink.layout,
        x - p.destination.x,
        y + displayed.scroll * 2 - p.destination.y,
      );
      for (const hit of hits) if (hit.action !== undefined) return hit.action;
    }
    return undefined;
  }

  function queuePhysical() {
    const state = foundry.read();
    const carrier = state.carriers.find((c) => c.routeId === state.selectedRouteId) ?? state.carriers[0]!;
    check(foundry.strikeCarrier(carrier.routeId, 0.75, 0.2).accepted, "Foundry impulse");
    return world.time.tick.value + 1;
  }

  function dispatchCarrier() {
    const target = foundry.read().carriers.find((c) => c.status === "waiting");
    if (!target) return false;
    const outcome = foundry.dispatchAccessible(target.routeId);
    check(outcome?.kind === "completed", "Foundry dispatch");
    counts.foundryDispatches++;
    return true;
  }

  function hasWaitingRoutes() {
    return foundry.read().carriers.some((carrier) => carrier.status === "waiting");
  }

  function replaceFoundry() {
    for (const pointer of foundryGrips.keys()) foundry.pointerCancel("overview", pointer);
    foundry.dispose();
    submitted.clear();
    foundry = openFoundry();
    foundryOriginTick = world.time.tick.value;
    foundryGrips.clear();
    displayed = undefined;
    previous = "";
    revision++;
  }

  return {
    width: SURFACE_WIDTH,
    height: SURFACE_HEIGHT,
    complete(presentedScene: number, camera: "overview" | "detail" = "overview") {
      live();
      if (presentedScene <= (camera === "overview" ? completedScene : completedDetail)) return false;
      const snapshot = submitted.get(presentedScene);
      if (!snapshot) return false;
      const index = camera === "overview" ? 0 : 1;
      if (!foundry.completePicture(camera, snapshot.tickets[index])) return false;
      counts.foundryCompletions++;
      if (camera === "overview" && presentedScene > completedScene) {
          snapshot.overviewDone = true;
          displayed = snapshot;
          completedScene = presentedScene;
          for (const [id, pending] of submitted) {
            if (id < presentedScene) {
              discard(pending.tickets);
              submitted.delete(id);
            }
          }
      } else if (camera === "detail") {
        snapshot.detailDone = true;
        completedDetail = presentedScene;
      }
      if (snapshot.overviewDone && snapshot.detailDone) submitted.delete(presentedScene);
      return true;
    },
    targets() {
      if (!displayed) return undefined;
      const projection = displayed.overview.projection;
      return {
        scene: completedScene,
        selected: displayed.foundryScene.selectedRouteId,
        routes: displayed.foundryScene.carriers.flatMap((carrier) => {
          if (carrier.status !== "waiting") return [];
          const point = projection.project([carrier.x, carrier.y, BOARD_GEOMETRY.cardZ]);
          return point ? [{ id: carrier.routeId, x: point.x, y: point.y }] : [];
        }),
      };
    },
    foundryState() {
      return foundry.read();
    },
    hasWaitingRoutes,
    replenish() {
      live();
      if (hasWaitingRoutes()) return false;
      replaceFoundry();
      return true;
    },
    foundryInput(kind: "press" | "release" | "move" | "key", x: number, y: number, pointer = 1): InputOutcome {
      live();
      if (kind === "move") {
        const routeId = foundry.hover("overview", { x, y });
        if (!routeId) return { accepted: false };
        revision++;
        return { accepted: true, routeId };
      }
      if (kind === "press") {
        if (foundryGrips.has(pointer)) return { accepted: false };
        const selected = foundry.read().selectedRouteId;
        const hit = foundry.pointerDown("overview", pointer, { x, y });
        if (hit.kind !== "surface" || !hit.gestureId) return { accepted: false };
        foundryGrips.set(pointer, { activate: hit.routeId === selected, routeId: hit.routeId });
        revision++;
        return { accepted: true, routeId: hit.routeId };
      }
      if (kind === "release") {
        const grip = foundryGrips.get(pointer);
        if (!grip) return { accepted: false };
        foundryGrips.delete(pointer);
        const outcome = foundry.pointerUp("overview", pointer, grip.activate);
        if (!outcome) return { accepted: false };
        revision++;
        if (outcome.activation?.kind === "completed") {
          counts.foundryDispatches++;
          check(foundry.read().ledger.at(-1)?.routeId === grip.routeId, "released route identity");
          return { accepted: true, physicalTick: world.time.tick.value + 1, external: true, routeId: grip.routeId };
        }
        return { accepted: true, routeId: grip.routeId };
      }
      const routeId = foundry.read().selectedRouteId;
      const outcome = foundry.pressKey("Enter");
      if (outcome?.kind !== "completed") return { accepted: false };
      if (!active) setActive(true);
      counts.foundryDispatches++;
      revision++;
      return { accepted: true, physicalTick: world.time.tick.value + 1, external: true, ...(routeId ? { routeId } : {}) };
    },
    cancelPointer(surface: "foundry" | "workload", pointer: number) {
      live();
      if (surface === "foundry") {
        if (!foundryGrips.delete(pointer)) return;
        foundry.pointerCancel("overview", pointer);
      } else if (!held.delete(pointer)) return;
      revision++;
    },
    rest() {
      live();
      setActive(false);
      revision++;
    },
    work() {
      return { physicalSteps, drawCalls, ...counts };
    },
    advance(elapsed: number): BoardAdvance {
      live();
      if (elapsed > 0)
        result(world.time.elapse({ unit: "host ms", value: elapsed }));
      const tick = world.time.tick.value;
      const remainderMs = Number(world.time.remainder.decimal);
      return { simulationMs: tick * 10 + remainderMs, tick, remainderMs };
    },
    rate(value: number) {
      live();
      result(world.time.setRate(value));
    },
    input(
      kind: "press" | "release" | "move" | "wheel" | "key",
      x: number,
      y: number,
      delta = 0,
      pointer = 1,
    ): InputOutcome {
      live();
      if (kind === "wheel") {
        const next = Math.max(0, Math.min(13, scroll + Math.sign(delta)));
        if (next !== scroll) {
          scroll = next;
          scrollEdge = "none";
        } else if (delta !== 0) {
          scrollEdge = delta < 0 ? "top" : "bottom";
          scrollCue = (scrollCue % 3) + 1;
        } else {
          return { accepted: false };
        }
        revision++;
        return { accepted: true };
      }
      if (kind === "move") {
        const next = at(x, y);
        if (next === undefined || next === hover) return { accepted: false };
        hover = next;
        revision++;
        return { accepted: true };
      }
      if (kind === "press") {
        const target = at(x, y);
        if (target === undefined || held.has(pointer)) return { accepted: false };
        held.set(pointer, target);
        revision++;
        return { accepted: true };
      }
      if (kind === "release") {
        const released = held.get(pointer);
        if (released === undefined) return { accepted: false };
        held.delete(pointer);
        const target = actions.get(released);
        if (!target) return { accepted: false };
        const outcome = activate(world, target, "pointer", () => undefined);
        if (outcome.kind !== "completed") return { accepted: false };
        ackCount++;
        revision++;
        return { accepted: true };
      }
      const first = rows[0]!.spans[0]!.action;
      const target = first === undefined ? undefined : actions.get(first);
      if (!target || !host.focus(target)) return { accepted: false };
      const outcome = host.key("Enter", [target]);
      if (outcome?.kind !== "completed") return { accepted: false };
      if (!active) setActive(true);
      ackCount++;
      revision++;
      return { accepted: true };
    },
    refitLabel() {
      live();
      refitLabel();
      revision++;
    },
    reopen() {
      live();
      for (const pointer of foundryGrips.keys()) foundry.pointerCancel("overview", pointer);
      foundry.replaceOutput("overview");
      foundry.replaceOutput("detail");
      foundryGrips.clear();
      held.clear();
      submitted.clear();
      counts.foundryReopens++;
      displayed = undefined;
      previous = "";
      scroll = 0;
      scrollEdge = "none";
      revision++;
    },
    resize() {
      live();
      const width = 552 - (counts.foundryResizes % 2) * 4;
      foundry.resize("overview", {
        width: px(width), height: px(312), focalLength: px(430),
      }, undefined, undefined, false);
      foundry.resize("detail", {
        width: px(width), height: px(312), focalLength: px(430),
      }, undefined, undefined, false);
      counts.foundryResizes++;
      refitLabel();
      revision++;
    },
    start() {
      live();
      setActive(true);
      revision++;
    },
    dispatch() {
      live();
      if (!dispatchCarrier()) {
        // A new departure board begins after all carriers have left the tray.
        replaceFoundry();
        check(dispatchCarrier(), "new Foundry board dispatch");
      }
      setActive(true);
      revision++;
      return world.time.tick.value + 1;
    },
    interrupt() {
      // [LAW:dataflow-not-control-flow] Interrupt the live carrier through an
      // admitted impulse, which takes effect at the next accepted tick.
      live();
      queuePhysical();
      revision++;
    },
    draw(simulationMs: number): BoardPicture {
      live();
      drawCalls++;
      const pixels = new Uint8Array(SURFACE_WIDTH * SURFACE_HEIGHT);
      const used: symbol[] = [];
      for (const p of board.placements) {
        const y = p.destination.y - scroll * 2;
        if (y >= BOARD_HEIGHT || y + 4 <= 0) continue;
        for (const run of p.ink.source.runs) {
          used.push(run.identity);
          const image = cache.get(run.identity, `${run.revision}/4`, () => {
            counts.rebuilt++;
            return upload(raster(p.ink.layout, run, 200, counts), counts);
          });
          blit(
            pixels,
            SURFACE_WIDTH,
            BOARD_HEIGHT,
            image,
            p.destination.x,
            y,
            counts,
          );
        }
      }
      cache.keep(used);
      // Immediate input feedback lives strictly inside the board band above
      // BOARD_HEIGHT: held and hover render independently so a move while held
      // stays distinguishable, and the scroll rail / command bar render
      // immediate wheel boundary cues and command acknowledgements.
      function markControl(
        target: symbol | undefined,
        rowsOnly: "both" | "bottom",
      ) {
        if (target === undefined) return;
        for (const p of board.placements) {
          const y = p.destination.y - scroll * 2;
          const span = p.ink.source.spans.find((s) => s.action === target);
          if (!span || y < 0 || y + 2 > BOARD_HEIGHT) continue;
          const cluster = p.ink.layout.clusters.find(
            (c) => c.action === target,
          );
          if (!cluster) continue;
          const yStart = rowsOnly === "bottom" ? y + 1 : y;
          for (let yy = yStart; yy < y + 2; yy++)
            for (
              let xx = p.destination.x + cluster.column * 2;
              xx < p.destination.x + (cluster.column + 1) * 2;
              xx++
            ) {
              const i = yy * SURFACE_WIDTH + xx;
              pixels[i] =
                rowsOnly === "both" ? 255 - pixels[i]! : pixels[i]! ^ 0x90;
            }
        }
      }
      for (const target of new Set(held.values())) markControl(target, "both");
      if (hover !== undefined && ![...held.values()].includes(hover)) markControl(hover, "bottom");
      const thumbY = Math.min(BOARD_HEIGHT - 2, scroll * 2);
      for (let yy = thumbY; yy < thumbY + 2; yy++)
        for (let xx = BOARD_WIDTH + 2; xx < BOARD_WIDTH + 6; xx++)
          pixels[yy * SURFACE_WIDTH + xx] = 220;
      if (scrollEdge !== "none") {
        const edgeY = scrollEdge === "top" ? 0 : BOARD_HEIGHT - 2;
        const shade = 75 + scrollCue * 55;
        for (let yy = edgeY; yy < edgeY + 2; yy++)
          for (let xx = BOARD_WIDTH + 6; xx < BOARD_WIDTH + 10; xx++)
            pixels[yy * SURFACE_WIDTH + xx] = shade;
      }
      if (ackCount > 0) {
        const shade = 80 + ((ackCount % 4) + 1) * 40;
        for (let yy = 0; yy < 4; yy++)
          for (let xx = BOARD_WIDTH + 12; xx < BOARD_WIDTH + 16; xx++)
            pixels[yy * SURFACE_WIDTH + xx] = shade;
      }
      if (active) {
        // Both overlapping seed-813 sets occupy the 24 plates. Interpolate
        // strictly between two immutable committed ticks so queued inputs
        // never leak before eligibility or rewrite earlier ticks.
        const committedTick = world.time.tick.value;
        const committed = committedTick * 10;
        const clamped = Math.max(0, Math.min(simulationMs, committed));
        const leftTick = Math.floor(clamped / 10);
        const rightTick = Math.min(leftTick + 1, committedTick);
        const pose = (tick: number) => ({
          id: moving,
          at: { unit: "simulation ms" as const, value: tick * 10 },
          point: { frame: "world" as const, x: poseAt(tick), y: 0 },
        });
        const shift = samplePosition(pose(leftTick), pose(rightTick), {
          unit: "simulation ms",
          value: clamped,
        }).point.x;
        for (let set = 0; set < sets.length; set++) {
          for (const patch of sets[set]!) {
            const px = (patch.plate % 6) * 92,
              py = BOARD_HEIGHT + Math.floor(patch.plate / 6) * 32;
            const image = prints.get(patch.identity, 0, () => {
              counts.rebuilt++;
              return upload(rasterPrint(patch, counts), counts);
            });
            const x = Math.max(
              0,
              Math.min(87, patch.x + (set ? shift * 0.5 : -shift * 0.5)),
            );
            blitPrint(pixels, SURFACE_WIDTH, image, px, py, x, patch.y, counts);
          }
        }
      } else {
        prints.keep([]);
      }
      counts.submissions++;
      const output = pixels.slice();
      let hash = 2166136261;
      for (const byte of output) hash = Math.imul(hash ^ byte, 16777619);
      // A new departure board starts its own clock at the current world tick.
      const foundryMs = Math.max(0, simulationMs - foundryOriginTick * 10);
      const foundryScene = foundry.read(foundryMs);
      const overview = foundry.capturePicture("overview", foundryMs);
      const detail = foundry.capturePicture("detail", foundryMs);
      // [LAW:one-source-of-truth] The composite includes the actual projected
      // carriers and their selection, hover and material mark.
      const visual = JSON.stringify([
        foundryScene.carriers.map((c) => [c.x, c.y, c.angle, c.status, c.selected, c.hovered, c.label]),
        foundryScene.pickedMark,
        counts.foundryResizes,
      ]);
      for (let i = 0; i < visual.length; i++) hash = Math.imul(hash ^ visual.charCodeAt(i), 16777619);
      const fingerprint = String(hash >>> 0);
      if (fingerprint !== previous) {
        previous = fingerprint;
        scene++;
      }
      if (scene > completedScene && !submitted.has(scene)) {
        const tickets = [
          foundry.submitCapturedPicture("overview", overview),
          foundry.submitCapturedPicture("detail", detail),
        ] as const;
        counts.foundrySubmissions += 2;
        submitted.set(scene, { board, scroll, tickets, foundryScene, overview, overviewDone: false, detailDone: false });
      }
      if (submitted.size > 512) {
        const oldest = submitted.keys().next().value!;
        discard(submitted.get(oldest)!.tickets);
        submitted.delete(oldest);
      }
      return {
        pixels: output,
        scene,
        fingerprint,
        revision,
        // [LAW:one-source-of-truth] A sampled segment first contains its
        // right endpoint after the left boundary, including at slow rates.
        tick: Math.min(world.time.tick.value, Math.max(0, Math.ceil(simulationMs / 10))),
        work: { ...counts },
        foundryScene,
        overview,
        detail,
      };
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      cache.dispose();
      prints.dispose();
      foundry.dispose();
      world.dispose();
    },
  };
}

/** Exercise the same displayed Foundry routes and fitted workload used by the host. */
export function verifyMeasuredBoard(fork: RapierFork) {
  const board = measuredBoard(fork);
  board.start();
  const coldKey = board.foundryInput("key", 0, 0);
  check(coldKey.accepted && coldKey.external, "cold keyboard before first picture");
  check(!board.foundryInput("press", 113, 90).accepted, "cold pointer without picture");
  check(!board.foundryInput("move", 113, 90).accepted, "cold hover without picture");
  check(board.input("wheel", 0, 0, 1).accepted, "cold workload wheel");
  board.reopen();
  const first = board.draw(0);
  check(first.scene === 1, "first picture scene");
  check(!board.foundryInput("press", 189, 90).accepted, "unpresented picture cannot accept pointer");
  check(board.complete(first.scene), "overview completion");
  check(board.complete(first.scene, "detail"), "detail completion");
  function selectedPoint() {
    const targets = board.targets();
    const selected = targets?.routes.find((r) => r.id === targets.selected);
    check(selected, "displayed selected route");
    return selected;
  }
  const selected = selectedPoint();
  const press = board.foundryInput("press", selected.x, selected.y);
  check(press.accepted, "displayed route press");
  board.refitLabel();
  const rel = board.foundryInput("release", selected.x, selected.y);
  check(rel.accepted && rel.external && rel.physicalTick === 1, "held route survives refit");
  check(board.foundryState().ledger.at(-1)?.routeId === selected.id, "the held route departed");
  board.advance(20);
  board.rate(0.045);
  const mid = board.advance(100);
  check(mid.tick === 2, "slow motion has not reached the next tick");
  const due = board.advance(125);
  check(due.tick === 3, "slow motion reaches the next tick");
  board.rate(1);
  board.rest();
  const before = board.work();
  board.advance(3600000);
  const quiet = board.work();
  check(quiet.physicalSteps === before.physicalSteps && quiet.drawCalls === before.drawCalls,
    "quiet hour performed recurring work");
  const wake = board.foundryInput("key", 0, 0);
  check(wake.accepted, "wake keyboard");
  board.advance(10);
  const after = board.work();
  check(after.physicalSteps > quiet.physicalSteps, "wake resumed physical stepping");
  board.advance(20);
  const resumedMs = board.advance(0).simulationMs;
  const resumedBoundary = Math.floor(resumedMs / 10) * 10;
  const resumedLeft = board.draw(resumedBoundary - 10), resumedMid = board.draw(resumedBoundary - 5),
    resumedRight = board.draw(resumedBoundary);
  const resumedPose = (p: BoardPicture) => p.foundryScene.carriers[0]!;
  const rl = resumedPose(resumedLeft), rm = resumedPose(resumedMid), rr = resumedPose(resumedRight);
  check((rl.x !== rr.x || rl.y !== rr.y) && Math.abs(rm.x - (rl.x + rr.x) / 2) < 1e-10 &&
    Math.abs(rm.y - (rl.y + rr.y) / 2) < 1e-10, "quiet wake preserves committed interpolation");
  const outstanding = board.draw(board.advance(0).simulationMs);
  board.reopen();
  check(!board.complete(outstanding.scene), "retired output cannot restore hits");
  check(!board.foundryInput("press", selected.x, selected.y).accepted, "retired overview rejects pointer");
  board.resize();
  const beforeScheduled = board.advance(0).tick;
  const scheduledTick = board.dispatch();
  check(scheduledTick === beforeScheduled + 1 && board.advance(10).tick >= scheduledTick,
    "scheduled dispatch identifies its next physical tick");
  const lifecycle = board.work();
  check(lifecycle.foundrySteps > 0 && lifecycle.foundryDispatches > 0 &&
    lifecycle.foundryRefits > 0 && lifecycle.foundryResizes > 0 &&
    lifecycle.foundryReopens > 0 && lifecycle.foundrySubmissions > 0 &&
    lifecycle.foundryCompletions > 0, "real Foundry lifecycle work");

  // A matched control distinguishes the admitted route's physical result
  // from the background swing. A held input cannot change a committed pose.
  const a = measuredBoard(fork), b = measuredBoard(fork);
  a.start(); b.start();
  const pa = a.draw(0), pb = b.draw(0);
  a.complete(pa.scene); b.complete(pb.scene);
  const targets = a.targets()!;
  const target = targets.routes.find((r) => r.id === targets.selected)!;
  const pose = (state: FoundryScene) => {
    const c = state.carriers.find((r) => r.routeId === target.id)!;
    return [c.x, c.y, c.angle];
  };
  const original = pose(a.foundryState());
  check(a.foundryInput("press", target.x, target.y).accepted, "paired press");
  check(a.foundryInput("release", target.x, target.y).accepted, "paired release");
  check(JSON.stringify(pose(a.foundryState())) === JSON.stringify(original), "no pre-tick pose leak");
  check(b.foundryState().ledger.length === 0 && a.foundryState().ledger.at(-1)?.routeId === target.id,
    "paired dispatch identifies the displayed route");
  a.advance(10); b.advance(10);
  check(JSON.stringify(pose(a.foundryState())) !== JSON.stringify(pose(b.foundryState())),
    "dispatch changes the same route's physical continuation");

  // A half-tick picture must move the visible tag and its hit plane together.
  b.advance(20);
  const left = b.draw(20), middle = b.draw(25), right = b.draw(30);
  const carrierAt = (picture: BoardPicture) => picture.foundryScene.carriers.find((c) => c.routeId === target.id)!;
  const l = carrierAt(left), m = carrierAt(middle), r = carrierAt(right);
  const turn = Math.atan2(Math.sin(r.angle - l.angle), Math.cos(r.angle - l.angle));
  check(left.tick === 2 && middle.tick === 3 && right.tick === 3 &&
    Math.abs(m.x - (l.x + r.x) / 2) < 1e-10 &&
    Math.abs(m.y - (l.y + r.y) / 2) < 1e-10 &&
    Math.abs(Math.sin(m.angle - l.angle - turn / 2)) < 1e-10 &&
    (l.x !== r.x || l.y !== r.y) && middle.scene > left.scene,
    "committed half-tick presentation");
  check(b.complete(middle.scene), "interpolated picture completes");
  const shown = b.targets()!.routes.find((route) => route.id === target.id)!;
  const hit = b.foundryInput("press", shown.x, shown.y, 42);
  check(hit.accepted && hit.routeId === target.id, "interpolated picture owns its hit plane");
  b.cancelPointer("foundry", 42);

  // [LAW:no-ambient-temporal-coupling] An interrupted pointer cannot release
  // a later pointer's route, even when its ID is reused after another selection.
  const effects: string[] = [];
  const interrupted = measuredBoard(fork, (_name, route) => effects.push(route));
  interrupted.start();
  const initial = interrupted.draw(0);
  interrupted.complete(initial.scene);
  const choices = interrupted.targets()!;
  const firstRoute = choices.routes.find((r) => r.id === choices.selected)!;
  const secondRoute = choices.routes.find((r) => r.id !== firstRoute.id)!;
  check(interrupted.foundryInput("press", firstRoute.x, firstRoute.y, 7).accepted, "first pointer pressed");
  check(!interrupted.foundryInput("release", firstRoute.x, firstRoute.y, 8).accepted, "unowned release rejected");
  interrupted.cancelPointer("foundry", 7);
  check(interrupted.foundryInput("press", secondRoute.x, secondRoute.y, 8).accepted, "second pointer pressed");
  check(interrupted.foundryInput("release", secondRoute.x, secondRoute.y, 8).accepted, "second pointer selected");
  const selectedAgain = interrupted.draw(0);
  interrupted.complete(selectedAgain.scene);
  check(interrupted.foundryInput("press", secondRoute.x, secondRoute.y, 7).accepted, "reused pointer pressed");
  const released = interrupted.foundryInput("release", secondRoute.x, secondRoute.y, 7);
  check(released.accepted && released.external && released.routeId === secondRoute.id &&
    effects.length === 1 && effects[0] === secondRoute.id, "reused pointer dispatches only its own route");
  const next = interrupted.foundryState().selectedRouteId;
  check(!interrupted.foundryInput("press", secondRoute.x, secondRoute.y, 7).accepted &&
    interrupted.foundryState().selectedRouteId === next, "retired displayed tag cannot steal focus");
  const keyboard = interrupted.foundryInput("key", 0, 0);
  check(keyboard.accepted && keyboard.routeId === next && effects.at(-1) === next,
    "keyboard dispatch follows the live selected route");
  for (let i = 0; i < choices.routes.length && interrupted.hasWaitingRoutes(); i++)
    check(interrupted.foundryInput("key", 0, 0).accepted, "remaining route dispatch");
  interrupted.advance(100);
  check(!interrupted.hasWaitingRoutes() && interrupted.replenish(), "exhausted board replenishes");
  check(!interrupted.replenish(), "a live board cannot be discarded");
  const fresh = interrupted.draw(0);
  interrupted.complete(fresh.scene);
  check(interrupted.targets()?.routes.length === choices.routes.length, "new board has its full set of routes");
  interrupted.advance(30);
  const freshLeft = interrupted.draw(120), freshMid = interrupted.draw(125), freshRight = interrupted.draw(130);
  const freshPose = (p: BoardPicture) => p.foundryScene.carriers[0]!;
  const fl = freshPose(freshLeft), fm = freshPose(freshMid), fr = freshPose(freshRight);
  check((fl.x !== fr.x || fl.y !== fr.y) && Math.abs(fm.x - (fl.x + fr.x) / 2) < 1e-10 &&
    Math.abs(fm.y - (fl.y + fr.y) / 2) < 1e-10, "replacement board uses its own committed clock");
  interrupted.dispose();
  // The OS driver aims at two placements in the fifth visible row. Verify
  // those points through every scroll position and alternating label refits.
  const fitted = measuredBoard(fork);
  fitted.start();
  for (let scroll = 0; scroll <= 13; scroll++) {
    fitted.refitLabel();
    const picture = fitted.draw(0);
    fitted.complete(picture.scene);
    for (const x of [37, 101]) {
      check(fitted.input("move", x, 8.5).accepted, "scripted workload hover hits distinct ink");
      check(fitted.input("press", x, 8.5).accepted, "scripted workload press hits ink");
      check(fitted.input("release", x, 8.5).accepted, "scripted workload release completes");
    }
    fitted.input("wheel", 0, 0, 1);
  }
  fitted.dispose();
  a.dispose(); b.dispose(); board.dispose();
  let threw = false;
  try { board.advance(10); } catch { threw = true; }
  check(threw, "disposed board rejected advance");
  return { firstScene: first.scene, slowTick: due.tick, quietSteps: 0,
    wakeSteps: after.physicalSteps - quiet.physicalSteps, foundry: lifecycle };
}
