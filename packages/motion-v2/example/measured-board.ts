import { result } from "./result.js";
import { createFoundryBoard, type RapierFork } from "./installed-surfaces/src/board.js";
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
}

/** The installed V12 fitted board and overlapping seed-813 printed inventory,
 * exposed to the measurement host. The engine owns live admissions, displayed
 * hit resolution and simulation ticks; the host owns OS input, capture and
 * clock correlation. */
export function measuredBoard(fork: RapierFork) {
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
  let foundry = createFoundryBoard(fork);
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
    held: symbol | undefined,
    hover: symbol | undefined,
    disposed = false;
  let revision = 0,
    previous = "",
    scene = 0;
  const submitted = new Map<
    number,
    {
      board: Refitted<BoardInk>;
      scroll: number;
      tickets: readonly [symbol, symbol];
    }
  >();
  let completedScene = 0;
  function discard(ticket: readonly [symbol, symbol]) {
    foundry.discardPicture("overview", ticket[0]);
    foundry.discardPicture("detail", ticket[1]);
  }
  // [LAW:one-source-of-truth] Pointer hits resolve only against a completed
  // picture reported by the display boundary. Keyboard actions stay live
  // through the world's admitted commands without a picture.
  let displayed: { board: Refitted<BoardInk>; scroll: number } | undefined;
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
    const carrier = foundry.read().carriers[0]!;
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
    const carrier = foundry.read().carriers[0]!;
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

  return {
    width: SURFACE_WIDTH,
    height: SURFACE_HEIGHT,
    complete(presentedScene: number) {
      live();
      if (presentedScene <= completedScene) return;
      const snapshot = submitted.get(presentedScene);
      if (snapshot) {
        const overview = foundry.completePicture("overview", snapshot.tickets[0]);
        const detail = foundry.completePicture("detail", snapshot.tickets[1]);
        if (overview && detail) {
          counts.foundryCompletions += 2;
          displayed = snapshot;
          completedScene = presentedScene;
          for (const [id, pending] of submitted) {
            if (id > presentedScene) continue;
            if (id !== presentedScene) discard(pending.tickets);
            submitted.delete(id);
          }
        }
      }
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
        if (target === undefined) return { accepted: false };
        held = target;
        revision++;
        const physicalTick = active ? queuePhysical() : undefined;
        return physicalTick === undefined
          ? { accepted: true }
          : { accepted: true, physicalTick };
      }
      if (kind === "release") {
        if (held === undefined) return { accepted: false };
        const released = held;
        held = undefined;
        const target = actions.get(released);
        if (!target) return { accepted: false };
        const outcome = activate(world, target, "pointer", () => undefined);
        if (outcome.kind !== "completed") return { accepted: false };
        dispatchCarrier();
        ackCount++;
        revision++;
        const physicalTick = active ? queuePhysical() : undefined;
        return physicalTick === undefined
          ? { accepted: true, external: true }
          : { accepted: true, physicalTick, external: true };
      }
      const first = rows[0]!.spans[0]!.action;
      const target = first === undefined ? undefined : actions.get(first);
      if (!target || !host.focus(target)) return { accepted: false };
      const outcome = host.key("Enter", [target]);
      if (outcome?.kind !== "completed") return { accepted: false };
      if (!active) setActive(true);
      dispatchCarrier();
      ackCount++;
      revision++;
      return { accepted: true, external: true };
    },
    refitLabel() {
      live();
      refitLabel();
      revision++;
    },
    reopen() {
      live();
      foundry.replaceOutput("overview");
      foundry.replaceOutput("detail");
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
      const px = (value: number) => ({ unit: "px" as const, value });
      foundry.resize("overview", {
        width: px(760 + (counts.foundryResizes % 2) * 40),
        height: px(420),
        focalLength: px(560),
      });
      foundry.resize("detail", {
        width: px(320 + (counts.foundryResizes % 2) * 20),
        height: px(240),
        focalLength: px(720),
      });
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
        foundry.dispose();
        submitted.clear();
        foundry = createFoundryBoard(fork);
        check(dispatchCarrier(), "new Foundry board dispatch");
        displayed = undefined;
        previous = "";
      }
      setActive(true);
      revision++;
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
      markControl(held, "both");
      if (hover !== held) markControl(hover, "bottom");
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
      const fingerprint = String(hash >>> 0);
      if (fingerprint !== previous) {
        previous = fingerprint;
        scene++;
      }
      if (scene > completedScene && !submitted.has(scene)) {
        const tickets = [
          foundry.submitPicture("overview", false),
          foundry.submitPicture("detail", false),
        ] as const;
        counts.foundrySubmissions += 2;
        submitted.set(scene, { board, scroll, tickets });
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
        tick: world.time.tick.value,
        work: { ...counts },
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

/** Headless verification of the measured board through installed exports:
 * cold keyboard before first picture, pointer requiring completed display,
 * slow-motion eligibility vs immediate feedback, 1-hour rest and wake. */
export function verifyMeasuredBoard(fork: RapierFork) {
  const board = measuredBoard(fork);
  board.start();
  // Before any picture completes, keyboard and wheel work while pointer lacks a target.
  check(board.input("key", 0, 0).accepted, "cold keyboard before first picture");
  check(!board.input("press", 0.5, 0.5).accepted, "cold pointer without picture must refuse");
  check(!board.input("move", 0.5, 0.5).accepted, "cold move without picture must refuse");
  check(board.input("wheel", 0, 0, 1).accepted, "cold wheel");
  board.reopen();

  const first = board.draw(0);
  check(first.scene === 1, "first picture scene");
  // Before complete(1), pointer still has no displayed target.
  check(!board.input("press", 0.5, 0.5).accepted, "unpresented picture cannot accept pointer");
  board.complete(first.scene);

  // Now pointer resolves against the completed frame and holds across a refit.
  check(
    !board.input("press", 0.5, 40).accepted,
    "press outside visible board clip must not hit scrolled-out rows",
  );
  const press = board.input("press", 0.5, 0.5);
  check(press.accepted && press.physicalTick === 1, "displayed press accepted with next tick");
  board.refitLabel();
  const rel = board.input("release", 0.5, 0.5);
  check(rel.accepted && rel.external === true, "held release survives refit");

  // Slow motion at 0.045x: 100 ms host does not finish a 10 ms tick; 223 ms does.
  board.advance(20);
  board.rate(0.045);
  const slowPress = board.input("press", 12.5, 0.5);
  check(slowPress.accepted && slowPress.physicalTick === 3, "slow press targets tick 3");
  const mid = board.advance(100);
  check(mid.tick === 2, "100 ms at 0.045x has not reached next tick");
  const f1 = board.draw(mid.simulationMs - 10);
  const due = board.advance(125);
  check(due.tick === 3, "225 ms at 0.045x reaches tick 3");
  const f2 = board.draw(due.simulationMs - 10);
  check(f2.fingerprint !== f1.fingerprint, "slow playback produces distinct frames");
  board.input("release", 12.5, 0.5);

  // One hour of quiet rest must perform zero physical steps and zero recurring draws.
  board.rate(1);
  board.rest();
  const before = board.work();
  board.advance(3600000);
  const quiet = board.work();
  check(
    quiet.physicalSteps === before.physicalSteps &&
      quiet.drawCalls === before.drawCalls,
    "quiet hour performed recurring work",
  );
  const wake = board.input("key", 0, 0);
  check(wake.accepted, "wake input after quiet hour");
  board.advance(10);
  const after = board.work();
  check(after.physicalSteps > quiet.physicalSteps, "wake resumed physical stepping");
  const beforeLifecycle = board.work();
  const outstanding = board.draw(board.advance(0).simulationMs);
  board.reopen();
  board.complete(outstanding.scene);
  check(!board.input("press", 0.5, 0.5).accepted, "retired output cannot restore pointer hits");
  board.resize();
  board.dispatch();
  const lifecycle = board.work();
  check(
    lifecycle.foundrySteps > 0 &&
      lifecycle.foundryDispatches > 0 &&
      lifecycle.foundryRefits > beforeLifecycle.foundryRefits &&
      lifecycle.foundryResizes > beforeLifecycle.foundryResizes &&
      lifecycle.foundryReopens > beforeLifecycle.foundryReopens &&
      lifecycle.foundrySubmissions > 0 &&
      lifecycle.foundryCompletions > 0,
    "real Foundry lifecycle work",
  );

  // Paired no-input attribution, pre-eligibility isolation, and immutable
  // committed-tick history controls (reproducing reviewer probes 1-4).
  function bandDiff(a: Uint8Array, b: Uint8Array, width: number) {
    let above = 0,
      below = 0;
    const split = 28 * width;
    for (let i = 0; i < a.length; i++) {
      if (a[i] !== b[i]) {
        if (i < split) above++;
        else below++;
      }
    }
    return { above, below };
  }
  const pairedA = measuredBoard(fork),
    pairedB = measuredBoard(fork);
  pairedA.start();
  pairedB.start();
  pairedA.advance(40);
  pairedB.advance(40);
  pairedA.rate(0.045);
  pairedB.rate(0.045);
  const baseA30 = pairedA.draw(30),
    baseB30 = pairedB.draw(30);
  pairedA.complete(baseA30.scene);
  pairedB.complete(baseB30.scene);
  check(
    bandDiff(baseA30.pixels, baseB30.pixels, pairedA.width).above === 0 &&
      bandDiff(baseA30.pixels, baseB30.pixels, pairedA.width).below === 0,
    "paired boards start identical",
  );
  // Clamped wheel at scroll=0 must produce visible cue above row 28, 0 below.
  check(pairedA.input("wheel", 0, 0, -20).accepted, "clamped wheel accepted");
  const afterClamp = bandDiff(
    pairedA.draw(30).pixels,
    pairedB.draw(30).pixels,
    pairedA.width,
  );
  check(
    afterClamp.above > 0 && afterClamp.below === 0,
    "clamped wheel produces visible board feedback without physical leak",
  );
  // Press, move-while-held, and release at tick 4 must not leak into patches
  // below row 28 before tick 5 commits, while each changes board feedback.
  const holdA = pairedA.input("press", 0.5, 0.5);
  const holdB = pairedB.input("press", 0.5, 0.5);
  check(holdA.accepted && holdA.physicalTick === 5, "hold targets tick 5");
  check(holdB.accepted, "paired hold");
  const beforeMove = pairedA.draw(30).pixels;
  check(
    pairedA.input("move", 12.5, 0.5).accepted,
    "move while held accepted on distinct target",
  );
  check(
    !pairedA.input("move", 12.5, 0.5).accepted,
    "repeated move on same target is not credited",
  );
  const moveDiff = bandDiff(
    pairedA.draw(30).pixels,
    beforeMove,
    pairedA.width,
  );
  check(
    moveDiff.above > 0 && moveDiff.below === 0,
    "move while held changes board feedback without physical leak",
  );
  const beforeRel = pairedA.draw(30).pixels;
  const relA = pairedA.input("release", 0.5, 0.5);
  check(relA.accepted && relA.physicalTick === 5, "release targets tick 5");
  const relDiff = bandDiff(pairedA.draw(30).pixels, beforeRel, pairedA.width);
  check(
    relDiff.above > 0 && relDiff.below === 0,
    "release at tick 4 cannot mutate supplied patches before tick 5",
  );
  const beforeKey = pairedA.draw(30).pixels;
  check(pairedA.input("key", 0, 0).accepted, "key accepted at tick 4");
  const keyDiff = bandDiff(pairedA.draw(30).pixels, beforeKey, pairedA.width);
  check(
    keyDiff.above > 0 && keyDiff.below === 0,
    "key at tick 4 produces immediate board cue without physical leak",
  );
  // Advance both paired boards past tick 5: committed tick 3/4 stay immutable,
  // while sampleMs > 40 genuinely diverges below row 28.
  pairedA.rate(1);
  pairedB.rate(1);
  pairedA.advance(10);
  pairedB.advance(10);
  const retro30 = bandDiff(
    pairedA.draw(30).pixels,
    baseA30.pixels,
    pairedA.width,
  );
  check(
    retro30.below === 0,
    "committing tick 5 must not retroactively alter tick 3 patches",
  );
  const atTick4 = bandDiff(
    pairedA.draw(40).pixels,
    pairedB.draw(40).pixels,
    pairedA.width,
  );
  check(
    atTick4.below === 0,
    "sampleMs=40 (tick 4 boundary) does not yet show tick 5 physical delta",
  );
  const pastTick4 = bandDiff(
    pairedA.draw(40.5).pixels,
    pairedB.draw(40.5).pixels,
    pairedA.width,
  );
  check(
    pastTick4.below > 0,
    "sampleMs > 40 genuinely displays tick 5 physical consequence",
  );
  pairedA.dispose();
  pairedB.dispose();

  board.dispose();
  let threw = false;
  try {
    board.advance(10);
  } catch {
    threw = true;
  }
  check(threw, "disposed board rejected subsequent advance");
  return {
    firstScene: first.scene,
    slowTick: due.tick,
    quietSteps: quiet.physicalSteps - before.physicalSteps,
    wakeSteps: after.physicalSteps - quiet.physicalSteps,
    foundry: lifecycle,
  };
}
