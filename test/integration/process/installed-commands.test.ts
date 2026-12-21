// [LAW:behavior-not-structure] A real shell resolves both command names,
// including a package already on PATH when a checkout is deployed. The
// installed CLI must still work after its installer is gone.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { PRINT_BUNDLE_ENV, printedBundle } from "../../../src/cli-flags";
import { install } from "../../../src/install";
import { readHostBundle } from "../../../src/daemon/host-bundle";
import { fixtureLauncher } from "../../helpers/host";
import { installerProbe } from "../../helpers/installer-probe";
import { packagedRuntime } from "../../helpers/packaged-runtime";
import { testDir } from "../../helpers/test-end";

test("package and checkout installs replace both commands after the package runner exits", async () => {
  const root = fs.realpathSync(testDir("one runtime-"));
  const home = path.join(root, "user");
  const local = path.join(home, ".local/bin");
  const old = path.join(root, "global");
  const env = {
    HOME: home,
    XDG_STATE_HOME: path.join(home, "custom state"),
    PATH: [local, old, path.dirname(process.execPath), "/usr/bin", "/bin"].join(
      path.delimiter,
    ),
  };
  const runner = path.join(root, "node_modules/.bin");
  const installing = { ...env, PATH: runner + path.delimiter + env.PATH };
  const world = {
    host: { home, tmp: root, env: installing },
    launcher: fixtureLauncher({ inherited: installing }),
    probe: installerProbe(),
    claudeSettings: {
      managedDir: path.join(root, "managed"),
      userFile: path.join(home, ".claude/settings.json"),
    },
    antigravitySettings: path.join(
      home,
      ".gemini/antigravity-cli/settings.json",
    ),
  };
  const run = (cmd: string, args: string[], extra = {}) =>
    execFileSync(cmd, args, { encoding: "utf8", env: { ...env, ...extra } });
  const which = (cmd: string) => run(cmd, [], { [PRINT_BUNDLE_ENV]: "1" });

  fs.mkdirSync(home);
  fs.mkdirSync(old);
  fs.mkdirSync(runner, { recursive: true });
  const names = ["cc-candybar", "cndy"];
  for (const name of names)
    fs.writeFileSync(path.join(old, name), "#!/bin/sh\necho old\n", {
      mode: 0o755,
    });
  expect(run("cndy", ["--version"])).toBe("old\n");

  const source = path.join(root, "checkout");
  const pkg = path.join(root, "package");
  const entry = (dir: string) => path.join(dir, "bin/cc-candybar");
  const cli = (dir: string) => path.join(dir, "dist/index.mjs");
  for (const dir of [source, pkg]) {
    fs.mkdirSync(path.join(dir, "bin"), { recursive: true });
    fs.copyFileSync("bin/cc-candybar", entry(dir));
    fs.copyFileSync("package.json", path.join(dir, "package.json"));
    fs.cpSync("dist", path.join(dir, "dist"), { recursive: true });
  }
  fs.mkdirSync(path.join(source, "src"));
  fs.writeFileSync(
    cli(source),
    `
    import {fileURLToPath} from "node:url";
    console.log(process.env.CC_CANDYBAR_PRINT_BUNDLE
      ? "cc-candybar bundle " + fileURLToPath(import.meta.url)
      : "checkout " + process.argv[2]);
  `,
  );
  packagedRuntime(source);
  for (const name of names) fs.symlinkSync(entry(pkg), path.join(runner, name));

  const output = jest.spyOn(process.stdout, "write").mockReturnValue(true);
  try {
    await install([], cli(pkg), world, "linux");
    expect(output.mock.calls.flat().join("")).toContain("hash -r");
    fs.rmSync(runner, { recursive: true });
    for (const name of names)
      expect(run(name, ["schema"])).toBe(
        fs.readFileSync("schema/cc-candybar.schema.json", "utf8"),
      );
    const checkout = {
      ...world,
      host: { ...world.host, env },
      launcher: fixtureLauncher({ inherited: env }),
    };
    await install([], cli(source), checkout, "linux");
    expect(run("cc-candybar", ["schema"])).toBe("checkout schema\n");
    expect(run(entry(pkg), ["schema"])).toBe("checkout schema\n");

    await install([], cli(pkg), world, "linux");
    fs.rmSync(pkg, { recursive: true });
    const bundle = path.join(home, ".local/share/cc-candybar/dist/index.mjs");
    expect(readHostBundle(world.host)).toEqual({ kind: "ok", value: bundle });
    for (const name of [...names, entry(source)])
      expect(which(name)).toBe(printedBundle(bundle));
    expect(run("cndy", ["schema"])).toBe(
      fs.readFileSync("schema/cc-candybar.schema.json", "utf8"),
    );
    expect(run("cc-candybar", ["tmux-clicks"])).toContain(bundle);
    expect(run(entry(source), ["install"])).toBe("checkout install\n");
    expect(
      run(entry(source), ["schema"], {
        CC_CANDYBAR_SOCKET: path.join(root, "test.sock"),
      }),
    ).toBe("checkout schema\n");
    expect(run(path.join(old, "cndy"), [])).toBe("old\n");
  } finally {
    output.mockRestore();
  }
});
