import { isReadFailure } from "../../src/utils/regular-text";

const coded = (code: string): Error => Object.assign(new Error(code), { code });

test("a read that failed for a fact about the file is the file's", () => {
  for (const code of ["ENOENT", "EACCES", "EISDIR", "EBUSY", "ENOTFILE"])
    expect(isReadFailure(coded(code))).toBe(true);
  // As a reader wraps it, naming the path.
  expect(
    isReadFailure(
      new Error("/cfg/user.json5: busy", { cause: coded("EBUSY") }),
    ),
  ).toBe(true);
});

test("a failure of the host or of the reader is a defect", () => {
  for (const code of ["EMFILE", "ENFILE", "ENOMEM", "ERR_INVALID_ARG_TYPE"])
    expect(isReadFailure(coded(code))).toBe(false);
  expect(isReadFailure(new TypeError("x is not a function"))).toBe(false);
  expect(isReadFailure("thrown string")).toBe(false);
});
