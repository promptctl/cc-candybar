import { rendererAssetName, rendererAssetOf, RUNTIME_MANIFEST } from "../../src/install/renderer-asset";
import { packagedRuntime } from "../helpers/packaged-runtime";
// brandon-menus-sjhy.amf — lane B restarts Claude Code under the attach
// launcher beside the bundle (src/attach-launcher.ts), so an install stages
// it with the bundle: the daemon an install starts runs the staged bundle.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { __test__ as installer } from "../../src/install/index";
import { installerProbe, stagedClientOutput } from "../helpers/installer-probe";
const runStageRuntime = (source: string, dir: string, platform: NodeJS.Platform) =>
  installer.runStageRuntime(source, dir, platform, {
    launcher: { launch: async (opts) => ({ok:true, exitCode:0, stdout:stagedClientOutput(opts), stderr:""}) },
    probe: installerProbe(),
  });
import { attachLauncherOf, attachPreloadOf, bunSupervisorOf, ATTACH_DIR } from "../../src/attach-launcher";

describe("staging the runtime", () => {
  // Every stage names its own directory: the default is the user's real
  // stable path, which a test's env cannot move (os.homedir() reads the
  // process's HOME).
  let home: string;
  let stage: string;
  let write: typeof process.stdout.write;

  beforeEach(() => {
    home = fs.mkdtempSync(path.join(os.tmpdir(), "stage-attach-"));
    stage = path.join(home, "staged");
    write = process.stdout.write;
    process.stdout.write = (() => true) as typeof process.stdout.write;
  });
  afterEach(() => {
    process.stdout.write = write;
    fs.rmSync(home, { recursive: true, force: true });
  });

  // A package as it lays on disk: the bundle, the launcher and its preload
  // beside it, the node shim.
  const pkg = (launcher: string | null, preload: string | null = "// preload\n"): string => {
    const root = path.join(home, "pkg");
    fs.mkdirSync(path.join(root, "dist"), { recursive: true });
    fs.mkdirSync(path.join(root, "bin"), { recursive: true });
    fs.writeFileSync(path.join(root, "dist", "index.mjs"), "// bundle\n");
    fs.writeFileSync(path.join(root, "bin", "cc-candybar"), "#!/bin/sh\n");
    if (launcher !== null) {
      const bundle = path.join(root, "dist", "index.mjs");
      fs.mkdirSync(path.dirname(attachLauncherOf(bundle)), { recursive: true });
      fs.writeFileSync(attachLauncherOf(bundle), launcher);
      fs.writeFileSync(bunSupervisorOf(bundle), "// bun supervisor\n");
    }
    if (preload !== null) {
      fs.writeFileSync(attachPreloadOf(path.join(root, "dist", "index.mjs")), preload);
    }
    packagedRuntime(root);
    return path.join(root, "dist", "index.mjs");
  };

  test("the launcher is staged beside the staged bundle, and a stale one is replaced whole", async () => {
    const staged = await runStageRuntime(pkg("// launcher v1\n"), stage, process.platform);
    expect(fs.readFileSync(bunSupervisorOf(staged.distPath), "utf8")).toBe("// bun supervisor\n");
    const stale = path.join(path.dirname(staged.distPath), ATTACH_DIR, "src", "gone.js");
    fs.writeFileSync(stale, "// from an older release\n");
    fs.writeFileSync(attachLauncherOf(path.join(home, "pkg", "dist", "index.mjs")), "// launcher v2\n");
    await runStageRuntime(path.join(home, "pkg", "dist", "index.mjs"), stage, process.platform);
    expect(staged.distPath.startsWith(stage)).toBe(true);
    expect(fs.readFileSync(attachLauncherOf(staged.distPath), "utf8")).toBe("// launcher v2\n");
    expect(fs.existsSync(stale)).toBe(false);
  });

  test("an installed executable is replaced without changing bytes held by old readers", async () => {
    const sourceDist = pkg("// launcher\n");
    const source = path.join(home, "pkg", "bin", "cc-candybar");
    const old = "#!/bin/sh\necho first\n";
    const next = "#!/bin/sh\necho second\n";
    fs.writeFileSync(source, old);
    const { binPath } = await runStageRuntime(sourceDist, stage, process.platform);
    const installed = fs.openSync(binPath, "r");
    try {
      fs.writeFileSync(source, next);
      await runStageRuntime(sourceDist, stage, process.platform);
      expect(fs.readFileSync(installed, "utf8")).toBe(old);
      expect(fs.readFileSync(binPath, "utf8")).toBe(next);
      const info = fs.statSync(binPath);
      expect(info.ino).not.toBe(fs.fstatSync(installed).ino);
      expect(info.mode & 0o777).toBe(0o755);
    } finally {
      fs.closeSync(installed);
    }
  });

  test("a package with no launcher is refused, naming where it looked", async () => {
    await expect(runStageRuntime(pkg(null), stage, process.platform)).rejects.toThrow(
      /attach launcher was not found at .*dist\/cc-extra/,
    );
  });

  test.each([attachLauncherOf, bunSupervisorOf])("a package missing either entry preserves the installed launcher and supervisor (%p)", async (missing) => {
    const source = pkg("// launcher v1");
    const { distPath } = await runStageRuntime(source, stage, process.platform);
    fs.writeFileSync(attachLauncherOf(source), "// launcher v2");
    fs.unlinkSync(missing(source));
    await expect(runStageRuntime(source, stage, process.platform)).rejects.toThrow(missing(source));
    expect(fs.readFileSync(attachLauncherOf(distPath), "utf8")).toBe("// launcher v1");
    expect(fs.readFileSync(bunSupervisorOf(distPath), "utf8")).toBe("// bun supervisor\n");
  });

  test("staging from the staged runtime itself leaves the launcher in place", async () => {
    const staged = await runStageRuntime(pkg("// launcher\n"), stage, process.platform);
    await runStageRuntime(staged.distPath, stage, process.platform);
    expect(fs.readFileSync(attachLauncherOf(staged.distPath), "utf8")).toBe("// launcher\n");
  });

  test("the preload that starts Claude Code under the launcher is staged beside the staged bundle", async () => {
    const staged = await runStageRuntime(pkg("// launcher\n", "// preload v1\n"), stage, process.platform);
    fs.writeFileSync(attachPreloadOf(path.join(home, "pkg", "dist", "index.mjs")), "// preload v2\n");
    await runStageRuntime(path.join(home, "pkg", "dist", "index.mjs"), stage, process.platform);
    expect(fs.readFileSync(attachPreloadOf(staged.distPath), "utf8")).toBe("// preload v2\n");
  });

  test("an upgrade retains the previous renderer and collects older modules", async () => {
    const source = pkg("// launcher");
    const dist = path.join(stage, "dist");
    const installVersion = async (version: string) => {
      packagedRuntime(path.dirname(path.dirname(source)), version);
      await runStageRuntime(source, stage, process.platform);
      return rendererAssetName(rendererAssetOf(dist).digest);
    };
    const first = await installVersion("first");
    const previous = await installVersion("previous");
    const current = await installVersion("current");
    expect(fs.existsSync(path.join(dist, first))).toBe(false);
    expect(fs.existsSync(path.join(dist, previous))).toBe(true);
    expect(fs.existsSync(path.join(dist, current))).toBe(true);
  });

  test("a damaged renderer leaves the installed runtime intact", async () => {
    const source = pkg("// launcher");
    const destination = await runStageRuntime(source, stage, process.platform);
    const dist = path.dirname(source);
    const asset = rendererAssetOf(dist);
    fs.writeFileSync(path.join(dist, rendererAssetName(asset.digest)), "damaged");
    await expect(runStageRuntime(source, stage, process.platform)).rejects.toThrow(/does not match its digest/);
    expect(rendererAssetOf(path.dirname(destination.distPath))).toEqual(asset);
    fs.unlinkSync(path.join(dist, RUNTIME_MANIFEST));
    await expect(runStageRuntime(source, stage, process.platform)).rejects.toThrow(/runtime\.json/);
    expect(rendererAssetOf(path.dirname(destination.distPath))).toEqual(asset);
  });

  test("a CLI from another build cannot be staged with a valid renderer", async () => {
    const source = pkg("// launcher");
    const { distPath } = await runStageRuntime(source, stage, process.platform);
    const previous = rendererAssetOf(path.dirname(distPath));
    fs.writeFileSync(source, "// CLI from another build");
    await expect(runStageRuntime(source, stage, process.platform)).rejects.toThrow(/CLI content does not match/);
    expect(rendererAssetOf(path.dirname(distPath))).toEqual(previous);
  });

  test("a valid package repairs a damaged destination manifest", async () => {
    const source = pkg("// launcher");
    const { distPath } = await runStageRuntime(source, stage, process.platform);
    const dir = path.dirname(distPath);
    fs.writeFileSync(path.join(dir, RUNTIME_MANIFEST), "corrupt");
    await runStageRuntime(source, stage, process.platform);
    expect(rendererAssetOf(dir)).toEqual(rendererAssetOf(path.dirname(source)));
  });

  test("a package with no preload is refused, naming where it looked", async () => {
    await expect(runStageRuntime(pkg("// launcher\n", null), stage, process.platform)).rejects.toThrow(
      /attach preload was not found at .*dist\/attach-preload\.cjs/,
    );
  });
});
