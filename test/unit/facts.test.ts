import { restamp, type AssertWire } from "../../src/facts/fact";
import type { WorldState } from "../../src/facts/world-state";
import type {
  EventInput,
  RendererOutput,
} from "../../src/renderer-interface/interface";
import type { GitInfo, PullRequest } from "../../src/segments/git";
import { instantOf, type Instant } from "../../src/utils/instant";
import { ABSENT, PENDING, failed, ok, type Reading } from "../../src/utils/outcome";

const at = (seconds: number): Instant => instantOf(new Date(seconds * 1000));

// [LAW:types-are-the-program] The document crosses a process as JSON, so a
// value type that JSON would corrupt must not compile into it. These lines are
// the compile-time half of the contract: typecheck fails here, naming the type.
describe("what can cross as JSON", () => {
  const worldStateCross: AssertWire<WorldState> = true;
  // Every input the host hands its renderer and every output it answers
  // with, so the renderer can leave the host's process as it is.
  const inputCrosses: AssertWire<EventInput> = true;
  const outputCrosses: AssertWire<RendererOutput> = true;
  // @ts-expect-error a Map becomes `{}`
  const mapDoesNot: AssertWire<{ sums: ReadonlyMap<string, number> }> = true;
  // A PR not answered yet crosses as the plain pending.
  const waitingCrosses: AssertWire<{ pr: Reading<PullRequest> }> = true;
  const composedGitCrosses: AssertWire<GitInfo> = true;

  it("holds for the whole facts document", () => {
    expect([
      worldStateCross,
      inputCrosses,
      outputCrosses,
      waitingCrosses,
      composedGitCrosses,
    ]).toEqual([
      true,
      true,
      true,
      true,
      true,
    ]);
    // The one above only exists to be refused.
    expect([mapDoesNot]).toHaveLength(1);
  });
});

describe("restamp: at is the instant this answer first differed", () => {
  const found = (value: unknown) => ok(value);

  it("a first answer takes the instant", () => {
    expect(restamp(undefined, found(1), at(10))).toEqual({
      kind: "ok",
      value: 1,
      at: at(10),
    });
  });

  it("the same answer again keeps the prior fact, instant and all", () => {
    const prior = restamp(undefined, found({ a: 1, b: [2] }), at(10));
    // Another object, equal by structure, key order apart.
    const again = restamp(prior, found({ b: [2], a: 1 }), at(99));
    expect(again).toBe(prior);
  });

  it.each([
    ["a new value", found(2)],
    ["no value", ABSENT],
    ["a failure", failed("boom", "read")],
  ])("%s takes the new instant", (_name, next) => {
    const prior = restamp(undefined, found(1), at(10));
    expect(restamp(prior, next, at(20))).toMatchObject({ at: at(20) });
  });

  it("a failure with another reason, or in another phase, is a change", () => {
    const prior = restamp(undefined, failed("boom", "read"), at(10));
    expect(restamp(prior, failed("boom", "read"), at(20))).toBe(prior);
    expect(restamp(prior, failed("other", "read"), at(20))).toMatchObject({
      at: at(20),
    });
    expect(restamp(prior, failed("boom", "parse"), at(30))).toMatchObject({
      failedAt: "parse",
      at: at(30),
    });
  });

  it("pending comes out as the plain pending, and an answer after it takes the instant", () => {
    const fact = restamp(undefined, PENDING, at(10));
    expect(fact).toEqual({ kind: "pending" });
    expect(Object.keys(fact)).toEqual(["kind"]);
    expect(restamp(fact, found(1), at(20))).toMatchObject({ at: at(20) });
    expect(
      restamp(restamp(fact, found(1), at(20)), PENDING, at(30)),
    ).toEqual(PENDING);
  });
});
