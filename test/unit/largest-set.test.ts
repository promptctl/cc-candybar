import {
  largestLoadingSet,
  type Verdict,
} from "../../src/config/loader/largest-set";

// A judge over named files: a set loads unless it holds a file that fails
// alone, or every member of a pair that conflicts. A refusal names its set.
function judgeOf(
  failsAlone: readonly string[],
  conflicts: readonly (readonly [string, string])[],
) {
  const asked: string[] = [];
  const judge = (set: readonly string[]): Verdict<string, string> => {
    const name = set.join("+") || "none";
    asked.push(name);
    const bad =
      set.some((f) => failsAlone.includes(f)) ||
      conflicts.some(([a, b]) => set.includes(a) && set.includes(b));
    return bad
      ? { kind: "refused", value: `refused ${name}` }
      : { kind: "loaded", value: `loaded ${name}` };
  };
  return { judge, asked };
}

test("a chain that loads whole is judged once and leaves nothing out", () => {
  const { judge, asked } = judgeOf([], []);
  expect(largestLoadingSet(["u", "p", "l"], judge)).toEqual({
    kind: "chosen",
    loaded: "loaded u+p+l",
    left: [],
  });
  expect(asked).toEqual(["u+p+l"]);
});

test("a file that fails alone is left out with its own refusal", () => {
  const { judge } = judgeOf(["p"], []);
  expect(largestLoadingSet(["u", "p", "l"], judge)).toEqual({
    kind: "chosen",
    loaded: "loaded u+l",
    left: [{ file: "p", refused: "refused u+p" }],
  });
});

// Of one size, the set that keeps lower files wins: `p` and `l` conflict,
// and `u+p` is taken over `u+l`.
test("a file that loads over the files beneath it is blamed with the kept set's refusal with it added", () => {
  const { judge } = judgeOf([], [["p", "l"]]);
  expect(largestLoadingSet(["u", "p", "l"], judge)).toEqual({
    kind: "chosen",
    loaded: "loaded u+p",
    left: [{ file: "l", refused: "refused u+p+l" }],
  });
});

// Size wins before height: a lower file conflicting with both files above it
// is the one left out, since leaving it out keeps two.
test("a file conflicting with both files above it is left out, keeping the two", () => {
  const { judge } = judgeOf(
    [],
    [
      ["u", "p"],
      ["u", "l"],
    ],
  );
  const chosen = largestLoadingSet(["u", "p", "l"], judge);
  expect(chosen).toMatchObject({ kind: "chosen", loaded: "loaded p+l" });
});

test("each set is judged once, however many questions ask about it", () => {
  const { judge, asked } = judgeOf(["u", "p", "l"], []);
  largestLoadingSet(["u", "p", "l"], judge);
  expect(new Set(asked).size).toBe(asked.length);
});

test("a chain whose empty set is refused says that refusal", () => {
  const judge = (set: readonly string[]): Verdict<string, string> => ({
    kind: "refused",
    value: `refused ${set.join("+") || "none"}`,
  });
  expect(largestLoadingSet(["u"], judge)).toEqual({
    kind: "none",
    refused: "refused none",
  });
});
