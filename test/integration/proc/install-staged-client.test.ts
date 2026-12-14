import { UNMETERED } from "../../../src/proc/launch";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { REPO } from "../../../scripts/lib/repo.cjs";
import { systemTimekeeper } from "../../../scripts/lib/system-clock";
import { PRINT_BUNDLE_ENV, printedBundle } from "../../../src/cli-flags";
import { runInstall } from "../../../src/install";
import { shellWord } from "../../../src/shell-word";
import { PACKAGE_VERSION } from "../../../src/version";
import { fixtureLauncher } from "../../helpers/host";
import { installerProbe } from "../../helpers/installer-probe";
import { packagedRuntime } from "../../helpers/packaged-runtime";

// The actual Node entry loads the adjacent CLI. Only the managed launcher's
// CLI should see its settings environment. Both queries get EOF on stdin.
function checkout(dir: string, managed = false) {
  const entry = path.join(dir, "bin/cc-candybar");
  const bundle = path.join(dir, "dist/index.mjs");
  fs.mkdirSync(path.dirname(entry), { recursive: true });
  fs.copyFileSync(path.join(REPO, "bin/cc-candybar"), entry);
  fs.mkdirSync(path.join(dir, "src"));
  fs.mkdirSync(path.join(dir, "dist/cc-extra/src"), { recursive: true });
  for (const file of [
    "cc-extra/src/bun-attach.js",
    "cc-extra/bun-supervisor.cjs",
    "attach-preload.cjs",
  ])
    fs.writeFileSync(path.join(dir, "dist", file), "// fixture");
  fs.writeFileSync(
    bundle,
    `
    import fs from "node:fs";
    import { fileURLToPath } from "node:url";
    if (process.env.${PRINT_BUNDLE_ENV} !== "1" || fs.readFileSync(0).length ||
        (process.env.MANAGED_CLIENT === "1") !== ${managed}) process.exit(2);
    console.log("cc-candybar bundle " + fileURLToPath(import.meta.url));
  `,
  );
  packagedRuntime(dir);
  return { entry, bundle };
}

function installedFiles(home: string) {
  return fs
    .readdirSync(home, { recursive: true, encoding: "utf8" })
    .sort()
    .map((name) => {
      const file = path.join(home, name);
      const stat = fs.lstatSync(file);
      return [name, stat.mode, stat.isFile() ? fs.readFileSync(file) : null];
    });
}

test.each([
  "four-byte native client",
  "wrong bundle",
  "correct answer followed by exit 7",
])("rolls back a %s behind a working managed launcher", async (fault) => {
  const root = fs.realpathSync(
    fs.mkdtempSync(path.join(os.tmpdir(), "ccb-staged-probe-")),
  );
  const home = path.join(root, "home");
  const managedDir = path.join(root, "managed");
  const userFile = path.join(home, ".claude/settings.json");
  const host = { home, tmp: root, env: { HOME: home, PATH: process.env.PATH } };
  const world = {
    host,
    launcher: fixtureLauncher({ stats: UNMETERED, inherited: host.env }),
    probe: installerProbe(),
    clock: systemTimekeeper,
    claudeSettings: { managedDir, userFile },
    antigravitySettings: path.join(
      home,
      ".gemini/antigravity-cli/settings.json",
    ),
  };
  const output: string[] = [];
  const stdout = jest
    .spyOn(process.stdout, "write")
    .mockImplementation((chunk) => {
      output.push(String(chunk));
      return true;
    });
  const registry = jest
    .spyOn(globalThis, "fetch")
    .mockResolvedValue(Response.json({ latest: PACKAGE_VERSION }));
  try {
    fs.mkdirSync(home);
    fs.mkdirSync(managedDir);
    const active = checkout(path.join(root, "foreign"), true);
    fs.writeFileSync(
      path.join(managedDir, "managed-settings.json"),
      JSON.stringify({
        env: { MANAGED_CLIENT: "1" },
        statusLine: { type: "command", command: shellWord(active.entry) },
      }),
    );
    const source = path.join(root, "checkout");
    const { bundle } = checkout(source);
    expect(await runInstall([], bundle, world, "linux")).toBe(0);
    expect(output.join("")).toContain(active.bundle);
    const before = installedFiles(home);
    output.length = 0;

    const installed = path.join(home, ".local/share/cc-candybar");
    const expected = path.join(installed, "dist/index.mjs");
    if (fault === "four-byte native client") {
      fs.writeFileSync(
        path.join(source, "bin/cc-candybar-native"),
        Buffer.from([0xcf, 0xfa, 0xed, 0xfe]),
        { mode: 0o755 },
      );
    } else {
      const wrong = fault === "wrong bundle";
      fs.writeFileSync(
        bundle,
        `process.stdout.write(${JSON.stringify(printedBundle(wrong ? active.bundle : expected))}); process.exitCode = ${wrong ? 0 : 7};`,
      );
    }
    packagedRuntime(source, "replacement");
    const attempt = runInstall([], bundle, world, "linux");
    await expect(attempt).rejects.toThrow(
      "Could not verify the installed statusline client at " +
        path.join(installed, "bin/cc-candybar"),
    );
    await expect(attempt).rejects.toThrow("All file changes were rolled back.");
    if (fault === "wrong bundle")
      await expect(attempt).rejects.toThrow(
        `named ${active.bundle}, expected ${expected}`,
      );
    if (fault === "correct answer followed by exit 7")
      await expect(attempt).rejects.toThrow("exited with code 7");
    expect(installedFiles(home)).toEqual(before);
    expect(output.join("")).not.toMatch(
      /Installed runtime|Installation complete/,
    );
  } finally {
    stdout.mockRestore();
    registry.mockRestore();
    fs.rmSync(root, { recursive: true, force: true });
  }
});
