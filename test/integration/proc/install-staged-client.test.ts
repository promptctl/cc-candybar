import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { REPO } from "../../../scripts/lib/repo.cjs";
import { systemTimekeeper } from "../../../scripts/lib/system-clock";
import { PRINT_BUNDLE_ENV, printedBundle } from "../../../src/cli-flags";
import { install, runInstall } from "../../../src/install";
import { readHostBundle } from "../../../src/daemon/host-bundle";
import { shellWord } from "../../../src/shell-word";
import { fixtureLauncher } from "../../helpers/host";
import { installerProbe } from "../../helpers/installer-probe";
import { seedHostBundle } from "../../helpers/host-bundle";
import { packagedRuntime } from "../../helpers/packaged-runtime";

// The actual staged entry loads the adjacent CLI. Only the managed launcher's
// CLI should see its settings environment. Both queries get EOF on stdin.
function checkout(dir: string, managed = false) {
  const entry = path.join(dir, "bin/cc-candybar");
  const bundle = path.join(dir, "dist/index.mjs");
  fs.mkdirSync(path.dirname(entry), { recursive: true });
  fs.copyFileSync(path.join(REPO, "bin/cc-candybar"), entry);
  fs.writeFileSync(path.join(dir, "package.json"), "{}");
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

function machine() {
  const root = fs.realpathSync(
    fs.mkdtempSync(path.join(os.tmpdir(), "ccb-staged-probe-")),
  );
  const home = path.join(root, "home");
  const managedDir = path.join(root, "managed");
  const userFile = path.join(home, ".claude/settings.json");
  const host = {
    home,
    tmp: root,
    env: {
      HOME: home,
      PATH: [path.dirname(process.execPath), "/usr/bin", "/bin"].join(path.delimiter),
    },
  };
  const world = {
    host,
    launcher: fixtureLauncher({ inherited: host.env }),
    probe: installerProbe(),
    clock: systemTimekeeper,
    claudeSettings: { managedDir, userFile },
    antigravitySettings: path.join(home, ".gemini/antigravity-cli/settings.json"),
  };
  fs.mkdirSync(home);
  fs.mkdirSync(managedDir);
  return { root, home, managedDir, host, world };
}

test("a managed launcher in an older checkout reaches the new runtime on its very first probe", async () => {
  const { root, home, managedDir, host, world } = machine();
  const out = jest.spyOn(process.stdout, "write").mockReturnValue(true);
  try {
    const previous = checkout(path.join(root, "previous"));
    seedHostBundle(host, previous.bundle);
    fs.writeFileSync(
      path.join(managedDir, "managed-settings.json"),
      JSON.stringify({
        statusLine: { type: "command", command: shellWord(previous.entry) },
      }),
    );
    const { bundle } = checkout(path.join(root, "new"));
    const { checks } = await install([], bundle, world, "linux");
    const installed = path.join(home, ".local/share/cc-candybar/dist/index.mjs");
    expect(checks).toMatchObject([{ check: { kind: "verified", bundle: installed } }]);
    expect(readHostBundle(host)).toEqual({ kind: "ok", value: installed });
  } finally {
    out.mockRestore();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test.each([
  "four-byte native client",
  "wrong bundle",
  "correct answer followed by exit 7",
])("rolls back a %s behind a working managed launcher", async (fault) => {
  const { root, home, managedDir, host, world } = machine();
  const output: string[] = [];
  const stdout = jest
    .spyOn(process.stdout, "write")
    .mockImplementation((chunk) => {
      output.push(String(chunk));
      return true;
    });
  const stderr = jest
    .spyOn(process.stderr, "write")
    .mockImplementation((chunk) => {
      output.push(String(chunk));
      return true;
    });
  try {
    const active = checkout(path.join(root, "foreign"), true);
    fs.writeFileSync(
      path.join(managedDir, "managed-settings.json"),
      JSON.stringify({
        env: { MANAGED_CLIENT: "1" },
        statusLine: { type: "command", command: `node ${shellWord(active.bundle)}` },
      }),
    );
    const source = path.join(root, "checkout");
    const { bundle } = checkout(source);
    const installed = path.join(home, ".local/share/cc-candybar");
    const expected = path.join(installed, "dist/index.mjs");
    expect(await runInstall([], bundle, world, "linux")).toBe(1);
    expect(readHostBundle(host)).toEqual({ kind: "ok", value: expected });
    expect(output.join("")).toContain(active.bundle);
    const before = installedFiles(home);
    output.length = 0;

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
    stderr.mockRestore();
    fs.rmSync(root, { recursive: true, force: true });
  }
});
