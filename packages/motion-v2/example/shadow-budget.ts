import {
  retainedBudgetWitness,
  retainedWitness,
  witness,
} from "./shadow-fixture.js";

function check(condition: unknown, message: string): asserts condition {
  if (!condition) throw Error(message);
}

function near(actual: number, expected: number) {
  check(
    Math.abs(actual - expected) < 1e-12,
    `${actual} differs from ${expected}`,
  );
}

async function compare(count: number) {
  const record = witness(count, false);
  const reversed = witness(count, true);
  const [upper, lower] = record.screens;
  check(upper && lower, "missing shadow comparison");
  const upperSwatch = upper[0];
  const lowerSwatch = lower[0];
  check(upperSwatch && lowerSwatch, "missing centre swatch");
  near(upperSwatch.exact.value, 1 - 1 / count);
  near(upperSwatch.bounded.value, 1 - 1 / count);
  near(lowerSwatch.exact.value, 1 / count);
  near(lowerSwatch.bounded.value, 1 - 7 / count);
  near(lowerSwatch.bounded.value - lowerSwatch.exact.value, 1 - 8 / count);
  check(record.acquisition.visits === count, "source count changed");
  check(
    record.acquisition.selectionVisits === 8,
    "nomination scanned unrelated sources",
  );
  for (const { exact, bounded } of [...upper, ...lower]) {
    check(exact.work.rays === count, "meter skipped an exact shadow path");
    check(bounded.work.rays === 8, "view exceeded its shadow budget");
    check(bounded.work.visited === count, "view dropped a source");
    check(bounded.work.fillTerms === count - 8, "view lost residual light");
  }
  check(
    record.actualCalls.length === 2 &&
      record.actualCalls.every((calls) => calls === 2 * (count + 8)),
    "trace count disagrees with the stencil calls",
  );
  check(
    JSON.stringify(record.screens) === JSON.stringify(reversed.screens),
    "packed source traversal changed shading",
  );
  const pixels = record.screens.flatMap((swatches, shutter) =>
    swatches.map(({ exact, bounded }, pixel) => ({
      shutter: shutter === 0 ? "upper" : "lower",
      pixel,
      exact: exact.value,
      bounded: bounded.value,
      error: Math.abs(bounded.value - exact.value),
    })),
  );
  const worst = pixels.sort((a, b) => b.error - a.error)[0];
  check(
    worst?.shutter === "lower" && worst.pixel === 0,
    "worst swatch changed",
  );
  near(worst.error, 1 - 8 / count);

  const retained = await retainedBudgetWitness(count);
  check(
    retained.bounded.selectionVisits === 8,
    "a caster edit rebuilt the source selection",
  );
  check(
    retained.bounded.uploads === retained.bounded.released,
    "bounded ink leaked",
  );
  check(
    retained.exact.uploads === retained.exact.released,
    "exhaustive ink leaked",
  );
  return { count, selection: record.acquisition, worst, retained };
}

export const readings = await Promise.all([compare(100), compare(1_000)]);
export const surfaceLoss = await retainedWitness();
check(
  surfaceLoss.bounded.released === surfaceLoss.bounded.uploads &&
    surfaceLoss.exact.released === surfaceLoss.exact.uploads &&
    surfaceLoss.recovered.released === surfaceLoss.recovered.uploads,
  "lost or closed surface retained uploads",
);
check(
  surfaceLoss.bounded.rays === 5 &&
    surfaceLoss.exact.rays === 4 &&
    surfaceLoss.recovered.rays === 2,
  "view work continued after loss or disposal",
);
