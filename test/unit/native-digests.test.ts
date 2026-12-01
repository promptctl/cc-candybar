import { digestFailures, parseDigests } from "../../scripts/lib/native-digests";

const PLATFORMS = ["darwin-arm64", "linux-x64"];
const A = "a".repeat(64);
const B = "b".repeat(64);

describe("the build job's digests", () => {
  test("name each published platform's binary", () => {
    expect(
      parseDigests(JSON.stringify({ "darwin-arm64": A, "linux-x64": B }), PLATFORMS),
    ).toEqual(new Map([["darwin-arm64", A], ["linux-x64", B]]));
  });

  test("are refused when a published platform is missing", () => {
    expect(() => parseDigests(JSON.stringify({ "darwin-arm64": A }), PLATFORMS)).toThrow(
      "native digests: none for linux-x64",
    );
  });

  test("are refused when they name a platform not published", () => {
    expect(() =>
      parseDigests(
        JSON.stringify({ "darwin-arm64": A, "linux-x64": B, "win32-x64": A }),
        PLATFORMS,
      ),
    ).toThrow("native digests: not a sha256 of a published platform at win32-x64");
  });

  test.each([["short", "abc"], ["uppercase", A.toUpperCase()], ["not a string", 7]])(
    "are refused when a digest is not a sha256 (%s)",
    (_, digest) => {
      expect(() =>
        parseDigests(JSON.stringify({ "darwin-arm64": A, "linux-x64": digest }), PLATFORMS),
      ).toThrow("native digests: not a sha256 of a published platform at linux-x64");
    },
  );

  test.each(["[]", "null"])("are refused when not an object (%j)", (json) => {
    expect(() => parseDigests(json, PLATFORMS)).toThrow(
      "native digests: not a sha256 of a published platform at the top",
    );
  });
});

describe("a downloaded binary ships only as its build made it", () => {
  const built = new Map([["darwin-arm64", A], ["linux-x64", B]]);

  test("every binary matching passes", () => {
    expect(digestFailures(built, new Map([["darwin-arm64", A], ["linux-x64", B]]))).toEqual([]);
  });

  test("each one that differs or is missing is named", () => {
    expect(digestFailures(built, new Map([["darwin-arm64", B], ["linux-x64", undefined]]))).toEqual([
      `darwin-arm64: sha256 ${B}, but its build made ${A}`,
      "linux-x64: no binary was downloaded",
    ]);
  });
});
