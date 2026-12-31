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
const ids = Array.from({ length: 5 }, () => Symbol("source"));
const spans: readonly TextSpan[] = [
  { start: 0, end: 1, action: undefined },
  { start: 1, end: 3, action: Symbol("accent") },
  { start: 3, end: 4, action: Symbol("first A") },
  { start: 4, end: 5, action: Symbol("second A") },
  { start: 5, end: 6, action: actionName },
];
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
function textItems(g: CellGrid, face: TerminalFont): FitItem<PlacedCluster>[] {
  const layout = fitCells(" e\u0301AA界", spans, g, face);
  return layout.clusters.map((ink, i) => ({
    source: ids[i]!,
    destination: { x: ink.column * g.width, y: ink.row * g.height },
    ink,
  }));
}
const fitRef = result(
  world.install({ id: Symbol(), initial: emptyFit<PlacedCluster>() }, (v) => v),
);
function begin() {
  const next = beginRefit(result(world.read(fitRef)));
  result(world.set(fitRef, next));
  return next.request;
}
function finish(request: symbol, items: Iterable<FitItem<PlacedCluster>>) {
  const next = finishRefit(
    result(world.read(fitRef)),
    request,
    items,
    (v) => v,
  );
  if (next.kind === "fitted") result(world.set(fitRef, next.fit));
  return next;
}
const initial = finish(begin(), textItems(grid, font("primary")));
check(initial.kind === "fitted", "initial fit");
const wide = initial.fit.placements[4]!;
const oldInk = wide.ink;
check(wide.destination.x === 32 && wide.destination.y === 0, "initial wide");
const moved = finish(
  begin(),
  textItems({ ...grid, columns: 5 }, font("primary")),
);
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

// Command lifetime is independent of the previously captured ink.
const [command] = result(
  world.edit((d) => [
    installAction(d, {
      key: "wide",
      name: "Wide",
      available: true,
      effect: undefined,
      edit() {},
    }),
  ]),
);
check(command, "action");
const host = actionHost(world, () => {});
const older = begin(),
  newer = begin();
const prior = result(world.read(fitRef));
result(world.withdraw(command));
function* broken(): Generator<FitItem<PlacedCluster>> {
  yield reversed[0]!;
  throw Error("second row failed");
}
let failed = false;
try {
  finish(newer, broken());
} catch {
  failed = true;
}
check(
  failed &&
    result(world.read(fitRef)) === prior &&
    host.command(command).kind === "refused",
  "failed fit retains complete ink and retires command",
);
const repaired = finish(
  newer,
  reversed.filter((item) => item.source !== ids[1]),
);
check(
  repaired.kind === "fitted" && repaired.departed.length === 1,
  "repaired fit",
);
check(
  !livePlacement(repaired.fit, initial.fit.placements[1]!.identity) &&
    repaired.departed[0]?.ink.patches.length,
  "retired ink remains readable",
);
let touched = false;
function* obsolete(): Generator<FitItem<PlacedCluster>> {
  touched = true;
  yield reversed[0]!;
}
check(
  finish(older, obsolete()).kind === "stale" && !touched,
  "late result ignored",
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
