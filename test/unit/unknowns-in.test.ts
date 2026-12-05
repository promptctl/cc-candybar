// What another build sent that this build has no form for is found wherever
// it sits in a read value, and named where a refusal would name its place:
// a field the wire declares by its name, a data key only by its position.

import {
  noFormFor,
  UNKNOWN,
  UNKNOWN_FIELDS,
  UNKNOWN_TAG,
} from "../../src/renderer-interface/unknown";
import { unknownsIn } from "../../src/renderer-interface/unknowns-in";

test("finds every unknown form and field, at any depth, data keys by position", () => {
  const value = {
    output: {
      subscriptions: {
        PRIVATE_KEY: {
          kind: UNKNOWN_TAG,
          named: "later",
          id: 1,
          [UNKNOWN]: "kind",
        },
      },
      effects: [{ id: 1 }, { id: 2, [UNKNOWN_FIELDS]: ["shade", "digest"] }],
    },
  };
  expect(unknownsIn(value)).toEqual([
    { what: "kind", where: "output.subscriptions[key 1]", named: "later" },
    { what: "field", where: "output.effects[1]", named: "shade" },
    { what: "field", where: "output.effects[1]", named: "digest" },
  ]);
});

test("names the root as nowhere", () => {
  expect(unknownsIn({ [UNKNOWN_FIELDS]: ["shade"] })).toEqual([
    { what: "field", where: "", named: "shade" },
  ]);
});

test("finds nothing in a value this build reads whole", () => {
  expect(unknownsIn({ input: { a: [1, null, "x"] }, named: "n" })).toEqual([]);
  expect(unknownsIn(null)).toEqual([]);
});

test("says an item this build has no form for in one sentence", () => {
  expect(noFormFor("daemon", "effect", "glow")).toBe(
    'this daemon has no effect "glow"',
  );
  expect(noFormFor("renderer", "subscription", 'a "b"')).toBe(
    'this renderer has no subscription "a \\"b\\""',
  );
});
