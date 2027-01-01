import {
  bearingCosine,
  captureWorldPoint,
  incidentLight,
  projectIrradiance,
  sampleField,
  sumIrradiance,
  type Bearing,
  type Point,
  type Quantity,
  type Tick,
} from "@promptctl/candymotion";

export interface Spark {
  readonly id: symbol;
  readonly order: number;
  readonly at: Point<"world">;
  readonly wattsPerSteradian: number;
}

export interface SurfaceSample {
  readonly at: Point<"world">;
  readonly normal: Bearing;
}

export type Screen = (from: Point<"world">, to: Point<"world">) => boolean;

export interface ShadowWork {
  visited: number;
  rejected: number;
  rays: number;
  fillTerms: number;
}

export const shadowWork = (): ShadowWork => ({
  visited: 0,
  rejected: 0,
  rays: 0,
  fillTerms: 0,
});

export function authorSparks(rows: Iterable<Spark>) {
  const sparks = [];
  const ids = new Set<symbol>();
  const orders = new Set<number>();
  let visits = 0;
  let comparisons = 0;
  for (const row of rows) {
    visits++;
    const { id, order, at, wattsPerSteradian } = row;
    if (ids.has(id) || orders.has(order) || !Number.isSafeInteger(order))
      throw RangeError("a spark needs one identity and a unique author order");
    ids.add(id);
    orders.add(order);
    // [LAW:effects-at-boundaries] Capturing each source before advancing
    // the iterator lets the producer reuse row and coordinate storage.
    const sourceAt = captureWorldPoint(at);
    sparks.push(
      Object.freeze({
        id,
        order,
        field: incidentLight({
          kind: "point",
          id,
          at: sourceAt,
          intensity: { unit: "W/sr", value: wattsPerSteradian },
        }),
      }),
    );
  }
  sparks.sort((a, b) => {
    comparisons++;
    return a.order - b.order;
  });
  return {
    sparks: Object.freeze(sparks),
    has: (id: symbol) => ids.has(id),
    visits,
    comparisons,
  };
}

export type SparkSet = ReturnType<typeof authorSparks>;

export function budgetedPaths({ sparks, has }: SparkSet, nominated?: symbol) {
  const selected = new Set<symbol>();
  let selectionVisits = 0;
  if (nominated !== undefined) {
    selectionVisits++;
    if (has(nominated)) selected.add(nominated);
  }
  for (const spark of sparks) {
    if (selected.size === 8) break;
    selectionVisits++;
    selected.add(spark.id);
  }
  return {
    selectionVisits,
    selects: (source: symbol) => selected.has(source),
  };
}

type Irradiance = Quantity<"W/m²">;

// [LAW:one-way-deps] The caller chooses which paths receive occlusion tests.
// The exhaustive meter below owns its own choice and has no view state.
function evaluate(
  { sparks }: SparkSet,
  { at, normal }: SurfaceSample,
  when: Tick,
  screen: Screen,
  testPath: (source: symbol) => boolean,
  work = shadowWork(),
) {
  function* terms(): IterableIterator<Irradiance> {
    for (const spark of sparks) {
      work.visited++;
      const [ray] = sampleField(spark.field, at, when).paths;
      if (!ray || ray.kind !== "finite") {
        work.rejected++;
        continue;
      }
      const irradiance = projectIrradiance(
        ray.normal,
        bearingCosine(normal, ray.towardSource),
      );
      if (!irradiance.value) {
        work.rejected++;
        continue;
      }
      if (testPath(spark.id)) {
        work.rays++;
        if (screen(ray.from, at)) continue;
      } else {
        work.fillTerms++;
      }
      yield irradiance;
    }
  }
  return { value: sumIrradiance(terms()).value, work };
}

export function measureLight(
  sources: SparkSet,
  sample: SurfaceSample,
  when: Tick,
  screen: Screen,
) {
  return evaluate(sources, sample, when, screen, () => true);
}

export function shadeView(sources: SparkSet, nominated: symbol | undefined) {
  const choice =
    nominated === undefined
      ? { selectionVisits: 0, selects: () => true }
      : budgetedPaths(sources, nominated);
  return {
    selectionVisits: choice.selectionVisits,
    sample: (
      at: SurfaceSample,
      when: Tick,
      screen: Screen,
      work?: ShadowWork,
    ) => evaluate(sources, at, when, screen, choice.selects, work),
  };
}
