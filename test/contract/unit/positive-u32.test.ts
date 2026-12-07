// [LAW:one-source-of-truth] The same table as rust-client/src/main.rs's
// positive_u32 test: both runtimes must read the same environment value as
// the same count or id, or neither.
import { positiveU32 } from "../../../src/utils/positive-u32";

describe("positiveU32 reads exactly what the Rust client reads", () => {
  test.each([
    ["80", 80],
    ["+80", 80],
    ["080", 80],
    ["4294967295", 4294967295],
  ])("accepts %j as %d", (text, n) => {
    expect(positiveU32(text)).toBe(n);
  });

  test.each([
    "",
    "0",
    " 80",
    "80 ",
    "80.5",
    "80\n",
    "80abc",
    "-80",
    "1e3",
    "0x10",
    "4294967296",
  ])("rejects %j", (text) => {
    expect(positiveU32(text)).toBeUndefined();
  });

  test("an unset variable is no value", () => {
    expect(positiveU32(undefined)).toBeUndefined();
  });
});
