// [LAW:decomposition] Which of a chain's files load together: the largest set
// a judge accepts, and why each file outside it is left out. Pure over the
// judge, so who is left out and why is judged here and nowhere else.

// A judge's verdict on one set of files.
export type Verdict<L, R> =
  | { readonly kind: "loaded"; readonly value: L }
  | { readonly kind: "refused"; readonly value: R };

export type LargestSet<F, L, R> =
  | {
      readonly kind: "chosen";
      readonly loaded: L;
      // Each file left out, in chain order, with the refusal that left it
      // out: the one it earns over the kept files beneath it, or, when it
      // loads there, the one the kept set earns with it added.
      readonly left: ReadonlyArray<{ readonly file: F; readonly refused: R }>;
    }
  // Not even the empty set loads.
  | { readonly kind: "none"; readonly refused: R };

/**
 * The largest set of `files` the judge accepts, trying the whole chain first
 * (a good chain pays one judgement), and of one size the set that keeps lower
 * files. Each set is judged once, however many questions ask about it.
 */
export function largestLoadingSet<F, L, R>(
  files: readonly F[],
  judge: (set: readonly F[]) => Verdict<L, R>,
): LargestSet<F, L, R> {
  const verdicts = new Map<string, Verdict<L, R>>();
  const judged = (set: readonly F[]): Verdict<L, R> => {
    const inOrder = files.filter((f) => set.includes(f));
    const key = inOrder.map((f) => files.indexOf(f)).join(",");
    const known = verdicts.get(key);
    if (known !== undefined) return known;
    const verdict = judge(inOrder);
    verdicts.set(key, verdict);
    return verdict;
  };
  for (const kept of setsLargestFirst(files)) {
    const won = judged(kept);
    if (won.kind === "refused") continue;
    const left = files
      .filter((f) => !kept.includes(f))
      .map((file) => {
        const below = kept.filter(
          (k) => files.indexOf(k) < files.indexOf(file),
        );
        const own = judged([...below, file]);
        const verdict = own.kind === "refused" ? own : judged([...kept, file]);
        // [LAW:no-silent-failure] Every larger set holding `file` was judged
        // before `kept`, so a verdict that loads is a defect of this search.
        if (verdict.kind === "loaded")
          throw new Error(
            "the search left out a file that loads with the set it kept",
          );
        return { file, refused: verdict.value };
      });
    return { kind: "chosen", loaded: won.value, left };
  }
  const bottom = judged([]);
  if (bottom.kind === "loaded")
    throw new Error("the search passed over the empty set, which loads");
  return { kind: "none", refused: bottom.value };
}

// Every subset of `files`, largest first, and of one size in the order that
// keeps lower files: each set in chain order. A chain holds at most one file
// per layer role, so the sets stay few.
function* setsLargestFirst<T>(files: readonly T[]): Generator<readonly T[]> {
  for (let size = files.length; size >= 0; size--)
    yield* combinations(files, size);
}

function* combinations<T>(
  files: readonly T[],
  size: number,
  from = 0,
): Generator<readonly T[]> {
  if (size === 0) {
    yield [];
    return;
  }
  for (let i = from; i <= files.length - size; i++)
    for (const rest of combinations(files, size - 1, i + 1))
      yield [files[i]!, ...rest];
}
