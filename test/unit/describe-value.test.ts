// What a diagnostic says about a value it was handed: the text a config error
// or a log line splices in (src/utils/describe-value.ts).

import { runInNewContext } from "node:vm";
import {
  describeValue,
  diagnosticMessage,
  errorMessage,
  UNINSPECTABLE,
} from "../../src/utils/describe-value";

const revoked = (): object => {
  const handle = Proxy.revocable({}, {});
  handle.revoke();
  return handle.proxy;
};

test.each<[string, unknown, string]>([
  ["a string, quoted and escaped", 'it\'s "q"\n', "'it\\'s \\\"q\\\"\\n'"],
  ["a bigint", 12n, "12n"],
  ["a function", () => 1, "[Function]"],
  ["null", null, "null"],
  ["undefined", undefined, "undefined"],
  ["a number", 1.5, "1.5"],
  ["a symbol", Symbol("s"), "Symbol(s)"],
  ["an error", new TypeError("bad"), "TypeError: bad"],
  ["an error with no message", new Error(""), "Error"],
  [
    "an error with a cause",
    new Error("outer", { cause: new Error("inner") }),
    "Error: outer\ncause: Error: inner",
  ],
  [
    "an error with own fields",
    Object.assign(new Error("x"), { code: "E1", n: 2 }),
    "Error: x\ncode: 'E1'\nn: 2",
  ],
  [
    "an AggregateError",
    new AggregateError([new Error("a"), "b"], "many"),
    "AggregateError: many\nerrors[0]: Error: a\nerrors[1]: 'b'",
  ],
  ["a DOMException", new DOMException("dm", "AbortError"), "AbortError: dm"],
  ["a date", new Date(0), "1970-01-01T00:00:00.000Z"],
  ["an invalid date", new Date(NaN), "Invalid Date"],
  ["a regexp", /a.b/gi, "/a.b/gi"],
  [
    "a map",
    new Map<unknown, unknown>([
      ["k", 1],
      [2, { a: [] }],
    ]),
    "Map { 'k' => 1, 2 => { a: [] } }",
  ],
  ["a set", new Set([1, "x"]), "Set { 1, 'x' }"],
  [
    "a sparse array",
    Object.assign(new Array<number>(5), { 0: 1, 2: 3 }),
    "[ 1, <1 empty>, 3, <2 empty> ]",
  ],
  [
    "an array with a named field",
    Object.assign([1], { extra: true }),
    "[ 1, extra: true ]",
  ],
  [
    "an object with a symbol key",
    { a: 1, b: { c: "d" }, [Symbol("k")]: 2 },
    "{ a: 1, b: { c: 'd' }, Symbol(k): 2 }",
  ],
  ["an empty object", {}, "{}"],
  ["an empty array", [], "[]"],
  [
    "an accessor, unread",
    {
      get x() {
        return 1;
      },
    },
    "{ x: [Accessor] }",
  ],
  ["a revoked proxy", revoked(), UNINSPECTABLE],
  [
    "a revoked proxy inside an object",
    { inner: revoked(), ok: 1 },
    "{ inner: [Uninspectable value], ok: 1 }",
  ],
  [
    "nesting past ten levels",
    {
      a: {
        b: { c: { d: { e: { f: { g: { h: { i: { j: { k: 1 } } } } } } } } },
      },
    },
    "{ a: { b: { c: { d: { e: { f: { g: { h: { i: { j: … } } } } } } } } } }",
  ],
])("describes %s", (_, value, text) => {
  expect(describeValue(value)).toBe(text);
});

test("an error from another realm is still an error", () => {
  const foreign: unknown = runInNewContext('new RangeError("far")');
  expect(foreign instanceof Error).toBe(false);
  expect(describeValue(foreign)).toBe("RangeError: far");
  expect(diagnosticMessage(foreign)).toBe("far");
});

test("a DOMException whose message is a data property reads that property", () => {
  const error = new DOMException("slot", "AbortError");
  Object.defineProperty(error, "message", { value: "own" });
  expect(diagnosticMessage(error)).toBe("own");
});

test("a regexp's own properties never stand in for its flags", () => {
  const shadowed = Object.defineProperty(/x/g, "global", { value: false });
  expect(describeValue(shadowed)).toBe("/x/g");
});

test("an object that names itself an Error by its tag is no error", () => {
  const spoof = { [Symbol.toStringTag]: "Error", message: "m" };
  expect(diagnosticMessage(spoof)).toBe(
    "{ message: 'm', Symbol(Symbol.toStringTag): 'Error' }",
  );
});

test("an error whose name is empty shows no name, never 'Error'", () => {
  expect(describeValue(Object.assign(new Error("m"), { name: "" }))).toBe("m");
});

test("an array's trailing holes cost no item of the budget", () => {
  const siblings = Object.fromEntries(
    Array.from({ length: 60 }, (_, i) => ["k" + i, i]),
  );
  const sparse = describeValue({
    a: Object.assign(new Array<number>(3), { 0: 1 }),
    ...siblings,
  });
  const dense = describeValue({ a: [1], ...siblings });
  expect(sparse).toContain("[ 1, <2 empty> ]");
  expect(sparse.replace("[ 1, <2 empty> ]", "[ 1 ]")).toBe(dense);
});

test("a cycle is named, not followed", () => {
  const cycle: Record<string, unknown> = { a: 1 };
  cycle.self = cycle;
  expect(describeValue(cycle)).toBe("{ a: 1, self: [Circular] }");
});

test("a wide object stops at the budget of described items", () => {
  const wide = Object.fromEntries(
    Array.from({ length: 120 }, (_, i) => ["k" + i, i]),
  );
  const shown = Array.from({ length: 49 }, (_, i) => `k${i}: ${i}`);
  expect(describeValue(wide)).toBe(`{ ${shown.join(", ")}, k49: …, … }`);
});

test("a long string is cut at 4096 characters", () => {
  expect(describeValue("x".repeat(5000))).toBe(`'${"x".repeat(4096)}…'`);
});

test("an error another side described is shown in that side's words", () => {
  expect(describeValue(new Error("e"), () => "CROSSED")).toBe("CROSSED");
  expect(describeValue(new Error("e"), () => undefined)).toBe("Error: e");
});

test("a diagnostic message is an error's message, or the value described", () => {
  expect(diagnosticMessage(new Error("outer", { cause: 1 }))).toBe("outer");
  expect(diagnosticMessage(new DOMException("m", "N"))).toBe("m");
  expect(diagnosticMessage({ a: 1 })).toBe("{ a: 1 }");
  expect(errorMessage(new Error(""))).toBe("");
});
