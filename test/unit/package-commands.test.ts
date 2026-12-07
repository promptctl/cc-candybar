import manifest from "../../package.json" with { type: "json" };

// A global install of the package links each `bin` name onto PATH. `cndy` is
// a short name for `cc-candybar`, so both run the one entry and every
// subcommand means the same under either.
test("installing the package puts cc-candybar and cndy on PATH, both running the one entry", () => {
  expect(manifest.bin).toEqual({
    "cc-candybar": "./bin/cc-candybar",
    cndy: "./bin/cc-candybar",
  });
});
