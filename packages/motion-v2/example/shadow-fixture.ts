import {
  createTimedWorld,
  displayDevice,
  rasterSurface,
  Region,
  type DisplayReport,
  type DisplayResources,
  type Point,
} from "@promptctl/candymotion";
import { result } from "./result.js";
import { point, tick } from "./source-field.js";
import { step } from "./drive.js";
import { stencil } from "./stencil.js";
import {
  authorSparks,
  budgetedPaths,
  measureLight,
  shadeView,
  type Spark,
} from "./shadow-light.js";
import {
  shadowDrawWork,
  shadowRaster,
  type LightingScene,
  type RasterTarget,
} from "./shadow-raster.js";

function check(value: unknown, label: string): asserts value {
  if (!value) throw Error(label);
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const ready = new Promise<T>((accept) => {
    resolve = accept;
  });
  return { ready, resolve };
}

const face = [-1, 0] as const;
const samples = [point(1, 0), point(1, -0.5)].map((at) => ({
  at,
  normal: face,
}));
const now = tick(0);
const nominee = Symbol("nominated spark");
const material = Symbol("blade");
const local = (x: number, y: number): Point<typeof material> => ({
  frame: material,
  x,
  y,
});
function blade(low: number, high: number) {
  const trace = stencil(
    material,
    new Region(material, [
      [
        local(0.49, low),
        local(0.51, low),
        local(0.51, high),
        local(0.49, high),
      ],
    ]),
    local(0, 0),
    1,
  );
  const pose = { x: 0, y: 0, angle: 0 };
  let calls = 0;
  return {
    screen(from: Point<"world">, to: Point<"world">) {
      calls++;
      return trace(pose, from, to).spans.length > 0;
    },
    get calls() {
      return calls;
    },
  };
}

function sparks(count: number) {
  return Array.from(
    { length: count },
    (_, order): Spark => ({
      id: order === count - 1 ? nominee : Symbol("spark"),
      order,
      at: point(0, order === count - 1 ? 0.75 : -0.75),
      wattsPerSteradian: 125 / (64 * count),
    }),
  );
}

function* packed(rows: readonly Spark[]) {
  const values = Float64Array.from(
    rows.flatMap(({ order, at, wattsPerSteradian }) => [
      order,
      at.x,
      at.y,
      wattsPerSteradian,
    ]),
  );
  const row = {
    id: nominee,
    order: 0,
    at: { frame: "world" as const, x: 0, y: 0 },
    wattsPerSteradian: 0,
    get label() {
      throw Error("unselected author label");
    },
  };
  for (let i = rows.length - 1; i >= 0; i--) {
    row.id = rows[i]!.id;
    row.order = values[4 * i]!;
    row.at.x = values[4 * i + 1]!;
    row.at.y = values[4 * i + 2]!;
    row.wattsPerSteradian = values[4 * i + 3]!;
    yield row;
  }
  row.at.y = 999;
  values.fill(0);
}

export function witness(count: number, reverse: boolean) {
  const rows = sparks(count);
  const sources = authorSparks(reverse ? packed(rows) : rows);
  const budget = shadeView(sources, nominee);
  const replacement = Symbol(nominee.description);
  const reissued = authorSparks([
    ...rows.slice(0, -1),
    { ...rows.at(-1)!, id: replacement },
  ]);
  const retired = budgetedPaths(reissued, nominee);
  check(
    !retired.selects(nominee) && !retired.selects(replacement),
    "reused label inherited nominee",
  );

  const blades = [blade(0.25, 0.5), blade(-0.5, -0.25)];
  return {
    acquisition: {
      visits: sources.visits,
      comparisons: sources.comparisons,
      selectionVisits: budget.selectionVisits,
    },
    screens: blades.map(({ screen }) =>
      samples.map((sample) => ({
        exact: measureLight(sources, sample, now, screen),
        bounded: budget.sample(sample, now, screen),
      })),
    ),
    actualCalls: blades.map((entry) => entry.calls),
  };
}

function shadowStage(initial: LightingScene) {
  const world = createTimedWorld(Symbol("board"), step);
  const current = result(
    world.install({ id: Symbol("lights"), initial }, (reading) => reading),
  );
  const read = () => result(world.read(current));
  const set = (scene: LightingScene) => result(world.set(current, scene));
  const losses: string[] = [];
  let acquisitions = 0;
  const shared = displayDevice(
    ({ defer }) => {
      acquisitions++;
      defer(() => {
        losses.push("device");
      });
      return undefined;
    },
    (error) => {
      throw error;
    },
  );
  async function open<V extends symbol>(
    view: V,
    exact: boolean,
    cost = shadowDrawWork(),
  ) {
    const bytes: number[][] = [];
    let painter: ReturnType<typeof shadowRaster<V>> | undefined;
    let lose: DisplayResources["lose"] | undefined;
    let pending: RasterTarget["submit"] | undefined;
    const output = await shared.open(
      () => rasterSurface<V, symbol>(view),
      (_, resources) => {
        resources.defer(() => {
          losses.push(view.description!);
        });
        lose = resources.lose;
        painter = shadowRaster(
          view,
          samples,
          exact ? undefined : nominee,
          resources,
          cost,
        );
        const target: RasterTarget = {
          submit: (pixels, report) => {
            const hold = pending;
            pending = undefined;
            if (hold) return hold(pixels, report);
            if (report.displayed()) bytes.push(Array.from(pixels));
            return { lastUse: undefined };
          },
        };
        return target;
      },
    );
    check(painter && lose, "surface installed without a painter");
    const draw = painter.paint;
    const end = lose;
    return {
      paint: (pan = 0) => draw(output, read(), pan),
      output,
      bytes,
      cost,
      lose: end,
      hold(pan: number) {
        check(!pending, "another paint is waiting to submit");
        const started = deferred<DisplayReport>();
        const ended = deferred<void>();
        pending = (pixels, report) => {
          started.resolve({
            displayed() {
              if (!report.displayed()) return false;
              bytes.push(Array.from(pixels));
              return true;
            },
            discard: () => report.discard(),
          });
          return { lastUse: ended.ready };
        };
        return {
          report: started.ready,
          finish: () => ended.resolve(undefined),
          result: draw(output, read(), pan),
        };
      },
    };
  }
  return {
    world,
    read,
    set,
    open,
    losses,
    get acquisitions() {
      return acquisitions;
    },
  };
}

export async function retainedBudgetWitness(count: number) {
  const sources = authorSparks(packed(sparks(count)));
  const upper = blade(0.25, 0.5);
  const lower = blade(-0.5, -0.25);
  const { world, read, set, open } = shadowStage({
    sources,
    screen: upper.screen,
    when: now,
  });
  const [bounded, exact] = await Promise.all([
    open(Symbol("bounded ink"), false),
    open(Symbol("exhaustive ink"), true),
  ]);
  const grey = (value: number) => Math.round(255 * (value / (1 + value)));
  async function sample(screen: ReturnType<typeof blade>) {
    const calls = screen.calls;
    check(
      (await bounded.paint()) && (await exact.paint()),
      "spark render refused",
    );
    const rays = screen.calls - calls;
    const scene = read();
    const meter = measureLight(
      scene.sources,
      samples[0]!,
      scene.when,
      scene.screen,
    );
    return {
      rays,
      meter: meter.value,
      bounded: bounded.output.read()?.pixels()[0],
      exact: exact.output.read()?.pixels()[0],
    };
  }
  try {
    const screenedNominee = await sample(upper);
    set({ sources, screen: lower.screen, when: now });
    const screenedRemainder = await sample(lower);
    check(
      screenedNominee.exact === grey(1 - 1 / count) &&
        screenedNominee.exact === screenedNominee.bounded &&
        screenedRemainder.exact === grey(1 / count) &&
        screenedRemainder.bounded === grey(1 - 7 / count),
      "retained views lost their separate shading policies",
    );
    check(
      Math.abs(screenedNominee.meter - (1 - 1 / count)) < 1e-12 &&
        Math.abs(screenedRemainder.meter - 1 / count) < 1e-12,
      "retained shading changed the exhaustive meter",
    );
    check(
      screenedNominee.rays === 2 * (8 + count) &&
        screenedRemainder.rays === 2 * (8 + count) &&
        bounded.cost.rays === 32 &&
        bounded.cost.visited === 4 * count &&
        bounded.cost.fillTerms === 4 * (count - 8) &&
        exact.cost.rays === 4 * count &&
        !world.time.wake,
      "closed budget or physical-clock contract violated",
    );
    return {
      screenedNominee,
      screenedRemainder,
      bounded: bounded.cost,
      exact: exact.cost,
    };
  } finally {
    bounded.output.dispose();
    exact.output.dispose();
    result(world.dispose());
  }
}

export async function retainedWitness() {
  const screen = blade(0.25, 0.5).screen;
  const scene = (y: number): LightingScene => ({
    sources: authorSparks([
      { id: nominee, order: 0, at: point(0, y), wattsPerSteradian: 4 },
    ]),
    screen,
    when: now,
  });
  const initial = scene(0.75);
  const stage = shadowStage(initial);
  const { world, read, set, open, losses } = stage;
  const aId = Symbol("bounded"),
    bId = Symbol("exact");
  const [a, b] = await Promise.all([open(aId, false), open(bId, true)]);
  try {
    check((await a.paint()) && (await b.paint()), "initial paint refused");
    const last = (pixels: number[][]) => pixels.at(-1)!;
    const before = last(a.bytes);
    check(
      before[0] === 0 && before[1]! > 0,
      "initial shadow missed the upper swatch",
    );
    const failedSample = Error("failed to sample the second swatch");
    let samplesBeforeFailure = 0;
    set({
      ...scene(1.25),
      screen(from, to) {
        if (to.y < 0) throw failedSample;
        samplesBeforeFailure++;
        return screen(from, to);
      },
    });
    const completed = a.output.read();
    const beforeFailure = { ...a.cost };
    const failure = await a.paint().then(
      () => undefined,
      (error: unknown) => error,
    );
    check(
      failure === failedSample &&
        samplesBeforeFailure === 1 &&
        a.output.read() === completed &&
        a.cost.uploads === beforeFailure.uploads &&
        a.cost.released === beforeFailure.released,
      "failed sample discarded completed ink",
    );
    check(
      a.cost.lightSamples === beforeFailure.lightSamples + 2 &&
        a.cost.visited === beforeFailure.visited + 2 &&
        a.cost.rays === beforeFailure.rays + 2,
      "failed sample hid work that already ran",
    );
    set(initial);
    check(
      (await a.paint()) && last(a.bytes).join() === before.join(),
      "failed sample poisoned repaint",
    );
    set(scene(1.25));
    check((await a.paint()) && (await b.paint()), "moving shadow refused");
    const after = last(a.bytes);
    check(
      after[0] === before[1] &&
        after[1] === 0 &&
        last(b.bytes).join() === after.join(),
      "stale moving shadow",
    );

    const counts = { ...a.cost };
    check(await a.paint(9), "camera refused");
    check(
      a.cost.lightSamples === counts.lightSamples &&
        a.cost.damagePixels === counts.damagePixels &&
        a.cost.uploads === counts.uploads &&
        a.output.read()?.mapping.x === 9,
      "pan rebuilt shading or failed to display",
    );

    const discarded = a.hold(12);
    const discardedReport = await discarded.report;
    check(
      a.output.read()?.mapping.x === 9 && discardedReport.discard(),
      "submission became current before appearing",
    );
    discarded.finish();
    check(
      !(await discarded.result) && a.output.read()?.mapping.x === 9,
      "discarded raster replaced the displayed raster",
    );

    const held = a.hold(15);
    const heldReport = await held.report;
    check(
      heldReport.displayed() && a.output.read()?.mapping.x === 15,
      "displayed raster waited for backend completion",
    );
    const releasedBeforeLoss = a.cost.released;
    a.lose("surface interrupted with backend use outstanding");
    check(
      (await a.output.ended).kind === "surface" &&
        !a.output.read() &&
        losses.length === 0 &&
        a.cost.released === releasedBeforeLoss &&
        (await b.paint()),
      "losing the view failed to invalidate it, protect retained ink, or keep its peer live",
    );
    held.finish();
    check(
      (await held.result) &&
        losses.join() === "bounded" &&
        a.cost.released === a.cost.uploads,
      "bounded surface failed to release after last use",
    );
    const live = await open(aId, false);
    try {
      check(
        (await b.paint()) &&
          (await live.paint()) &&
          stage.acquisitions === 1 &&
          last(live.bytes).join() === after.join(),
        "recovery lost current light or replaced peer device",
      );
      b.output.dispose();
      check(
        b.cost.released === b.cost.uploads && (await live.paint()),
        "closing exhaustive released its peer",
      );
      set(initial);
      const beforePreparation = { ...live.cost };
      const displayedPictures = live.bytes.length;
      const prepared = live.paint();
      live.lose("surface interrupted before submission");
      check(
        !(await prepared) &&
          live.cost.damagePixels === beforePreparation.damagePixels + 2 &&
          live.cost.previousRasterBytesCopied ===
            beforePreparation.previousRasterBytesCopied + 2 &&
          live.cost.submittedBytes === beforePreparation.submittedBytes &&
          live.bytes.length === displayedPictures,
        "preparation work was lost or sent to a retired backend",
      );
    } finally {
      live.output.dispose();
    }
    const kept = read();
    check(
      world.time.tick.value === 0 &&
        !world.time.wake &&
        losses.join() === "bounded,exact,bounded,device",
      "view operations changed physics or leaked device",
    );
    const headless = samples.map(
      (at) => measureLight(kept.sources, at, kept.when, kept.screen).value,
    );
    check(
      headless[0] === 0 && headless[1]! > 0,
      "closing views changed headless measurement",
    );
    return {
      before,
      after,
      headless,
      acquisitions: stage.acquisitions,
      losses,
      bounded: a.cost,
      exact: b.cost,
      recovered: live.cost,
    };
  } finally {
    b.output.dispose();
    a.output.dispose();
    result(world.dispose());
  }
}
