// The env value as both runtimes read it (positiveU32, pinned in
// positive-u32.test.ts), then the TTY's answer, then nothing.
import { detectTermExtent } from "../../../src/term-extent";

describe("detectTermExtent", () => {
  test("an env value read as a positive u32 wins over the TTY", () => {
    expect(detectTermExtent("80", 24)).toBe(80);
  });

  test.each(["", "0", "80abc"])(
    "an env value %j that reads as none falls through to the TTY",
    (env) => {
      expect(detectTermExtent(env, 24)).toBe(24);
      expect(detectTermExtent(env, 0)).toBeUndefined();
    },
  );

  test("no env value: the TTY answer, or nothing", () => {
    expect(detectTermExtent(undefined, 24)).toBe(24);
    expect(detectTermExtent(undefined, 0)).toBeUndefined();
    expect(detectTermExtent(undefined, undefined)).toBeUndefined();
  });
});
