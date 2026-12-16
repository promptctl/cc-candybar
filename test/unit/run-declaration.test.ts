import {
  runDeclaration,
  runDeclaresEnvironment,
  type RunAction,
} from "../../src/config/action";

const RUN: RunAction = {
  run: ["echo", "said"],
  env: {},
  refreshes: [],
  cwd: "/nowhere",
};

// [LAW:one-source-of-truth] A declaration's layout is its speller's alone, so
// what it says of an environment is asked of the module that spells it.
test("a run's declaration says whether it declares an environment, and a text that is no declaration does not read", () => {
  expect(runDeclaresEnvironment(runDeclaration(RUN))).toEqual({
    kind: "ok",
    value: false,
  });
  expect(
    runDeclaresEnvironment(
      runDeclaration({ ...RUN, env: { EXAMPLE: "value" } }),
    ),
  ).toEqual({ kind: "ok", value: true });
  // A bundled run has no directory, and declares as any other does.
  expect(
    runDeclaresEnvironment(
      runDeclaration({ ...RUN, cwd: null, env: { EXAMPLE: "" } }),
    ),
  ).toEqual({ kind: "ok", value: true });
  for (const other of [
    "",
    "echo said",
    "{}",
    "[]",
    '[["echo"]]',
    '[["echo"], {"EXAMPLE": "value"}, null, []]',
    '[["echo"], [], null, [], "one part more"]',
  ])
    expect([other, runDeclaresEnvironment(other).kind]).toEqual([
      other,
      "failed",
    ]);
});
