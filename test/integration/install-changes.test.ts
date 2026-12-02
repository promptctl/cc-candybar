import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { changeInstallation } from "../../src/install/changes";
import { installerProbe } from "../helpers/installer-probe";

let home: string;
beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), "install-changes-"));
});
afterEach(() => fs.rmSync(home, { recursive: true, force: true }));

const world = () => ({ host: { home }, probe: installerProbe() });

test("a file is never installed over a directory: the install refuses and the directory stands", async () => {
  const dest = path.join(home, "cc-candybar");
  fs.mkdirSync(dest);
  fs.writeFileSync(path.join(dest, "mine"), "kept");

  await expect(
    changeInstallation(world(), async (changes) => {
      changes.replaceFile(dest, "bundle");
      return async () => {};
    }),
  ).rejects.toThrow(/The install put back every change it made/);

  expect(fs.readFileSync(path.join(dest, "mine"), "utf8")).toBe("kept");
  expect(fs.readdirSync(home)).toEqual(["cc-candybar"]);
});

test("a directory replaces a link at its path, and what the link named is untouched", async () => {
  const checkout = path.join(home, "checkout");
  fs.mkdirSync(checkout);
  fs.writeFileSync(path.join(checkout, "launcher.js"), "developer's");
  const dest = path.join(home, "attach");
  fs.symlinkSync(checkout, dest);

  await changeInstallation(world(), async (changes) => {
    await changes.replaceDir(dest, async (staging) => {
      fs.mkdirSync(staging);
      fs.writeFileSync(path.join(staging, "launcher.js"), "staged");
    });
    return async () => {};
  });

  expect(fs.lstatSync(dest).isDirectory()).toBe(true);
  expect(fs.readFileSync(path.join(dest, "launcher.js"), "utf8")).toBe(
    "staged",
  );
  expect(fs.readFileSync(path.join(checkout, "launcher.js"), "utf8")).toBe(
    "developer's",
  );
  expect(fs.readdirSync(home).sort()).toEqual(["attach", "checkout"]);
});
