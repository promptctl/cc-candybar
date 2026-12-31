import {
  accepted,
  actionHost,
  beginRefit,
  createTimedWorld,
  emptyFit,
  finishRefit,
  fitCells,
  installAction,
  livePlacement,
  liveRefit,
  sampleInkPatch,
  whole,
  type CellGrid,
  type FitItem,
  type PlacedCluster,
  type TerminalFont,
  type TextSpan,
} from "@promptctl/candymotion";
import { result } from "./result.js";
import { plate } from "./plate.js";

function check(value: unknown, message: string): asserts value {
  if (!value) throw Error(message);
}
const world = createTimedWorld(Symbol("refit"), {
  unit: "simulation ms",
  value: 10,
});
const actionName = Symbol("wide action");
const accentSource = Symbol("accent source");
const spans: ReadonlyArray<TextSpan & { readonly source: symbol }> = [
  { start: 0, end: 1, source: Symbol("space"), action: undefined },
  { start: 1, end: 3, source: accentSource, action: Symbol("accent") },
  { start: 3, end: 4, source: Symbol("first A"), action: Symbol("first A") },
  { start: 4, end: 5, source: Symbol("second A"), action: Symbol("second A") },
  { start: 5, end: 6, source: Symbol("wide"), action: actionName },
];
const sources = new Map(spans.map((span) => [span.start, span.source]));
const font = (name: string, fallback = "fallback"): TerminalFont => ({
  shape(_text, clusters) {
    return {
      requestedFont: name,
      ascent: 10,
      descent: 2,
      clusters: clusters
        .map((c) => ({
          start: c.start,
          end: c.end,
          font: c.text === "界" ? fallback : name,
          advance: c.text === "界" ? 16 : 8,
          patches:
            c.text === " "
              ? []
              : [
                  {
                    artwork: name,
                    vertices: [
                      { x: 0, y: -9, u: 0, v: 0 },
                      { x: 7, y: -9, u: 1, v: 0 },
                      { x: 0, y: 2, u: 0, v: 1 },
                    ] as const,
                  },
                ],
        }))
        .reverse(),
    };
  },
});
const grid: CellGrid = {
  columns: 6,
  width: 8,
  height: 16,
  baseline: 12,
  cells: (c) => (c.text === "界" ? 2 : 1),
};
check(
  font("primary").shape("A", [{ text: "A", start: 0, end: 1 }])
    .requestedFont === "primary",
  "existing two-argument font call",
);
function textItems(
  g: CellGrid,
  face: TerminalFont,
): Array<FitItem<PlacedCluster>> {
  const layout = fitCells(" e\u0301AA界", spans, g, face);
  return layout.clusters.map((ink) => {
    const source = sources.get(ink.start);
    check(source, "shaped ink has an authored source");
    return {
      source,
      destination: { x: ink.column * g.width, y: ink.row * g.height },
      ink,
    };
  });
}
const display = liveRefit<PlacedCluster>();
const captureInk = (ink: PlacedCluster) => ink;
const unwrapped = textItems(grid, font("primary"));
const wrapped = textItems({ ...grid, columns: 5 }, font("primary"));
const initial = display.finish(display.begin(), unwrapped, captureInk);
check(initial.kind === "fitted", "initial fit");
const wide = initial.fit.placements[4]!;
const oldInk = wide.ink;
check(wide.destination.x === 32 && wide.destination.y === 0, "initial wide");
const moved = display.finish(display.begin(), wrapped, captureInk);
check(moved.kind === "fitted", "wrapped fit");
const survivor = livePlacement(moved.fit, wide.identity);
check(
  survivor?.destination.x === 0 &&
    survivor.destination.y === 16 &&
    survivor.source === wide.source &&
    oldInk.patches.length > 0,
  "wide survivor moved",
);
const reversed = textItems(
  { ...grid, direction: "right-to-left" },
  font("primary"),
);
check(
  reversed[2]?.ink.column === 3 &&
    reversed[3]?.ink.column === 2 &&
    reversed[2]?.ink.start === 3 &&
    reversed[3]?.ink.start === 4 &&
    reversed[2]?.ink.action !== reversed[3]?.ink.action,
  "visual reorder preserves source",
);
const resized = textItems(
  { ...grid, width: 10, height: 20, baseline: 15 },
  font("alternate"),
);
check(
  resized[4]?.destination.x === 40 && resized[1]?.ink.font === "alternate",
  "size and fallback",
);
const fallback = textItems(grid, font("primary", "other fallback"));
check(
  fallback[4]?.ink.font === "other fallback",
  "fallback changes independently",
);
let nowrapFailed = false;
try {
  textItems({ ...grid, columns: 5, wrap: false }, font("primary"));
} catch {
  nowrapFailed = true;
}
check(nowrapFailed, "unwrapped constraint");

// One shaped glyph can cover two logical sources. In RTL, the first source
// occupies the right cell and samples the right half of the shared artwork.
const ligature: TerminalFont = {
  shape: () => ({
    requestedFont: "ligature",
    ascent: 10,
    descent: 2,
    clusters: [
      {
        start: 0,
        end: 2,
        font: "ligature",
        advance: 16,
        patches: [
          {
            artwork: "fi",
            vertices: [
              { x: 0, y: -9, u: 0, v: 0 },
              { x: 16, y: -9, u: 1, v: 0 },
              { x: 0, y: 2, u: 0, v: 1 },
            ],
          },
        ],
      },
    ],
  }),
};
const joined = fitCells(
  "fi",
  [
    { start: 0, end: 1, action: spans[2]!.action },
    { start: 1, end: 2, action: spans[3]!.action },
  ],
  { ...grid, direction: "right-to-left" },
  ligature,
);
const rightPatch = joined.clusters[0]!.patches[0]!;
check(
  joined.clusters[0]!.column === 5 &&
    joined.clusters[1]!.column === 4 &&
    (sampleInkPatch(rightPatch, 40.5, 3.5)?.u ?? 0) > 0.5,
  "RTL ligature retains artwork coordinates",
);

// Complete a replacement from inside a borrowed iterator and again from
// inside the older fit's very last ink capture.
const withoutAccent = wrapped.filter((item) => item.source !== accentSource);

function* borrowDestinations(items: ReadonlyArray<FitItem<PlacedCluster>>) {
  const destination = { x: 0, y: 0 };
  for (const item of items) {
    destination.x = item.destination.x;
    destination.y = item.destination.y;
    yield { ...item, destination };
  }
  destination.x = -1;
  destination.y = -1;
}

function replaceDuringCompletion(during: "traversal" | "capture") {
  const layout = liveRefit<PlacedCluster>();
  const first = layout.finish(layout.begin(), unwrapped, captureInk);
  check(first.kind === "fitted", "first complete reading");
  const accent = first.fit.placements[1]!;
  const wide = first.fit.placements[4]!;
  const older = layout.begin();
  let accepted: typeof first.fit | undefined;
  function replace() {
    const items =
      during === "traversal"
        ? borrowDestinations(withoutAccent)
        : withoutAccent;
    const next = layout.finish(layout.begin(), items, captureInk);
    check(next.kind === "fitted", "replacement published");
    check(next.departed[0] === accent, "departing accent snapshot");
    accepted = next.fit;
  }
  function* borrowed() {
    yield unwrapped[0]!;
    if (during === "traversal") replace();
    yield* unwrapped.slice(1);
  }
  const late = layout.finish(older, borrowed(), (ink) => {
    if (during === "capture" && ink === wide.ink) replace();
    return ink;
  });
  const current = layout.read();
  const survivor = livePlacement(current, wide.identity);
  check(
    late.kind === "stale" &&
      current === accepted &&
      survivor?.destination.x === 0 &&
      survivor.destination.y === 16 &&
      !livePlacement(current, accent.identity) &&
      accent.ink.patches.length > 0,
    `late ${during} preserves accepted wrap and retirement`,
  );
}
replaceDuringCompletion("traversal");
replaceDuringCompletion("capture");

// Command lifetime is independent of the previously captured ink.
const accentAction = {
  key: "accent",
  name: "Inspect accent",
  available: true,
  effect: undefined,
  edit: () => undefined,
};
const [command] = result(
  world.edit((d) => [installAction(d, accentAction)] as const),
);
const host = actionHost(world, () => {});
const older = display.begin();
const prior = display.read().placements;
function* broken(): Generator<FitItem<PlacedCluster>> {
  yield reversed[0]!;
  throw Error("second row failed");
}
function* superseded(): Generator<FitItem<PlacedCluster>> {
  yield unwrapped[0]!;
  const newer = display.begin();
  const [replacement] = result(
    world.edit((draft) => {
      draft.withdraw(command);
      return [
        installAction(draft, { ...accentAction, name: "Inspect new accent" }),
      ] as const;
    }),
  );
  let failed = false;
  try {
    display.finish(newer, broken(), captureInk);
  } catch (error) {
    if (!(error instanceof Error) || error.message !== "second row failed")
      throw error;
    failed = true;
  }
  check(
    failed &&
      display.read().request === newer &&
      display.read().placements === prior &&
      host.command(command).kind === "refused" &&
      host.command(replacement).kind === "completed",
    "failed fit retains complete ink and only the new command can act",
  );
  yield* unwrapped.slice(1);
}
check(
  display.finish(older, superseded(), captureInk).kind === "stale" &&
    display.read().placements === prior,
  "older completion cannot replace a failed newer request",
);
const newer = display.read().request;
check(newer && newer !== older, "newer request remains eligible for repair");
const repaired = display.finish(
  newer,
  reversed.filter((item) => item.source !== accentSource),
  captureInk,
);
check(
  repaired.kind === "fitted" && repaired.departed.length === 1,
  "repaired fit",
);
check(
  !livePlacement(repaired.fit, initial.fit.placements[1]!.identity) &&
    repaired.departed[0]?.ink.patches.length &&
    display.read() === repaired.fit,
  "retired ink remains readable",
);
let touched = false;
function* obsolete(): Generator<FitItem<PlacedCluster>> {
  touched = true;
  yield reversed[0]!;
}
check(
  display.finish(older, obsolete(), captureInk).kind === "stale" &&
    display.finish(newer, obsolete(), captureInk).kind === "stale" &&
    !touched &&
    display.read() === repaired.fit,
  "old and repeated repaired results ignored before traversal",
);
const returned = display.finish(display.begin(), wrapped, captureInk);
check(returned.kind === "fitted", "current fit can publish after repair");
check(
  returned.fit.placements.some((item) => item.source === accentSource) &&
    !livePlacement(returned.fit, initial.fit.placements[1]!.identity) &&
    livePlacement(returned.fit, wide.identity)?.destination.y === 16,
  "a reused source gets a fresh placement and the wide placement survives",
);

// Direct icon artwork uses the same placement contract, independently of URLs
// and tint. Only the order/constraints feed the fit and its physical dependent.
const order = result(world.install({ id: Symbol(), initial: 0 }));
const url = result(world.install({ id: Symbol(), initial: "old" }));
const tint = result(world.install({ id: Symbol(), initial: "red" }));
const destination = result(world.install({ id: Symbol(), initial: 0 }));
const body = result(world.install({ id: Symbol(), initial: 0 }));
const iconA = Symbol("icon A"),
  iconB = Symbol("icon B");
let iconFits = 0,
  physical = 0;
function icons(n: number) {
  iconFits++;
  const sources = n ? [iconB, iconA] : [iconA, iconB];
  return sources.map((source, i) => ({
    source,
    destination: { x: i * 16, y: 0 },
    ink: plate,
  }));
}
result(
  world.edit((d) => {
    d.derive(
      destination,
      (n: number) => {
        const started = beginRefit(emptyFit<typeof plate>());
        const fit = finishRefit(started, started.request, icons(n), (v) => v);
        if (fit.kind !== "fitted") throw Error("icon fit");
        return fit.fit.placements.find((p) => p.source === iconA)!.destination
          .x;
      },
      ["icons"],
      { icons: accepted(order) },
      (v) => v,
    );
    d.evolve(
      [whole(body, Object.is)],
      {
        initial: 0,
        evolve(_prior: number, x: number) {
          physical++;
          return { next: x, output: [x], needs: [] };
        },
      },
      [0],
      [accepted(destination)],
      (v) => v,
    );
  }),
);
result(world.time.advance(1));
const baseline = [iconFits, physical];
const [link] = result(
  world.edit((d) => [
    installAction(d, {
      key: "link",
      name: "Replace URL",
      available: true,
      effect: undefined,
      edit(draft) {
        draft.set(url, "new");
      },
    }),
  ]),
);
check(link, "link action");
check(
  host.command(link).kind === "completed" && result(world.read(url)) === "new",
  "URL action",
);
result(world.time.advance(1));
result(world.set(tint, "blue"));
result(world.time.advance(1));
check(
  iconFits === baseline[0] && physical === baseline[1],
  "URL and tint do no fit or physics",
);
result(world.set(order, 1));
result(world.time.advance(1));
// The derived destination is accepted at the end of this interval. Its
// physical dependent consumes that accepted destination in the next one.
result(world.time.advance(1));
check(
  result(world.read(destination)) === 16 &&
    result(world.read(body)) === 16 &&
    iconFits === baseline[0]! + 1 &&
    physical === baseline[1]! + 1,
  "destination wakes its dependent",
);
result(world.dispose());
