import manifest from "../../package.json" with { type: "json" };

// A global install of the package links each `bin` name onto PATH. `cndy` is
// a short name for `cc-candybar`, so both run the one entry and every
// subcommand means the same under either.
test("installing the package puts cndy on PATH running the same entry as cc-candybar", () => {
  expect(manifest.bin.cndy).toBe(manifest.bin["cc-candybar"]);
});
