import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { PACKAGE_VERSION } from "../../src/version";
import { __test__ as installer } from "../../src/install";
import {
  machinePlatform,
  PLATFORM_PACKAGES,
} from "../../src/install/platforms";
import {
  attachLauncherOf,
  attachPreloadOf,
  bunSupervisorOf,
} from "../../src/attach-launcher";
import { installerProbe, stagedClientOutput } from "../helpers/installer-probe";
import { packagedRuntime } from "../helpers/packaged-runtime";

const shim = Buffer.from("#!/usr/bin/env node\nimport('../dist/index.mjs');\n");
const macho = Buffer.from([0xcf, 0xfa, 0xed, 0xfe]);
const local = Buffer.concat([macho, Buffer.from("checkout")]);
const shipped = Buffer.concat([macho, Buffer.from("optional package")]);
const machine = machinePlatform("darwin");
const pkgName = PLATFORM_PACKAGES[machine]!;

function write(file: string, bytes: string | Buffer, mode = 0o644) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, bytes, { mode });
}

describe("staging the statusline client", () => {
  let root: string;
  let source: string;
  let bundle: string;
  let stage: string;
  let output: string;
  let restoreOutput: () => void;

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), "ccb-stage-client-"));
    source = path.join(root, "package");
    bundle = path.join(source, "dist", "index.mjs");
    stage = path.join(root, "stable");
    write(bundle, "// CLI bundle");
    write(attachLauncherOf(bundle), "// attach launcher");
    write(bunSupervisorOf(bundle), "// supervisor");
    write(attachPreloadOf(bundle), "// preload");
    write(path.join(source, "bin", "cc-candybar"), shim);
    packagedRuntime(source);
    output = "";
    const writer = jest
      .spyOn(process.stdout, "write")
      .mockImplementation((chunk) => {
        output += String(chunk);
        return true;
      });
    restoreOutput = () => writer.mockRestore();
  });

  afterEach(() => {
    restoreOutput();
    fs.rmSync(root, { recursive: true, force: true });
  });

  async function install(from = bundle, os: NodeJS.Platform = "darwin") {
    output = "";
    return installer.runStageRuntime(from, stage, os, {
      probe: installerProbe(),
      launcher: {
        launch: async (opts) => ({
          ok: true,
          exitCode: 0,
          stdout: stagedClientOutput(opts),
          stderr: "",
        }),
      },
    });
  }

  function expectClient(bin: string, bytes: Buffer, description: string) {
    expect(fs.readFileSync(bin)).toEqual(bytes);
    expect(fs.statSync(bin).mode & 0o777).toBe(0o755);
    expect(output).toBe(
      `Installed runtime  ${stage}\nStatusline client  ${description}\n`,
    );
  }

  function platformClient(parent: string, version = PACKAGE_VERSION) {
    write(
      path.join(parent, "node_modules", pkgName, "package.json"),
      JSON.stringify({ name: pkgName, version }),
    );
    write(
      path.join(parent, "node_modules", pkgName, "bin", "cc-candybar"),
      shipped,
      0o755,
    );
  }

  test("a source install prefers its own build to an installed platform package", async () => {
    fs.mkdirSync(path.join(source, "src"));
    write(path.join(source, "bin", "cc-candybar-native"), local, 0o755);
    platformClient(source);
    expectClient((await install()).binPath, local, "Native (source checkout)");
  });

  test("a checkout without a build uses its own matching platform package", async () => {
    fs.mkdirSync(path.join(source, "src"));
    platformClient(source);
    expectClient(
      (await install()).binPath,
      shipped,
      `Native (platform package for ${machine})`,
    );
  });

  test("a checkout skips a directly installed native client from a different version", async () => {
    fs.mkdirSync(path.join(source, "src"));
    platformClient(source, "0.0.0");
    expectClient(
      (await install()).binPath,
      shim,
      "Node.js (no native build in this checkout). Run just install-rust to build it.",
    );
  });

  test("a checkout without a native build ignores an ancestor's package and replaces the old staged binary with its own Node.js client", async () => {
    fs.mkdirSync(path.join(source, "src"));
    write(path.join(stage, "bin", "cc-candybar"), local, 0o755);
    platformClient(root);
    const { binPath } = await install();
    expectClient(
      binPath,
      shim,
      "Node.js (no native build in this checkout). Run just install-rust to build it.",
    );
  });

  test("a packaged install ignores a checkout-named binary and identifies its unavailable optional client", async () => {
    write(path.join(source, "bin", "cc-candybar-native"), local, 0o755);
    expectClient(
      (await install()).binPath,
      shim,
      `Node.js (native client unavailable from optional package ${pkgName})`,
    );
  });

  test("a platform without a published client stages the Node.js client", async () => {
    const { binPath } = await install(bundle, "freebsd");
    expectClient(
      binPath,
      shim,
      `Node.js (no prebuilt client published for ${machinePlatform("freebsd")})`,
    );
  });

  test.each([
    { kind: "Native", bytes: shipped },
    { kind: "Node.js", bytes: shim },
  ])(
    "reinstalling from the stable runtime keeps its $kind client",
    async ({ kind, bytes }) => {
      if (kind === "Native") platformClient(source);
      const first = await install();
      const origin =
        kind === "Native"
          ? `platform package for ${machine}`
          : `native client unavailable from optional package ${pkgName}`;
      expectClient(first.binPath, bytes, `${kind} (${origin})`);
      // Only the stable runtime survives. Node can resolve this unrelated,
      // hoisted package from it, and it must never replace the staged client.
      fs.rmSync(source, { recursive: true });
      write(
        path.join(root, "node_modules", pkgName, "bin", "cc-candybar"),
        local,
        0o755,
      );
      const again = await install(first.distPath);
      expectClient(again.binPath, bytes, `${kind} (existing staged runtime)`);
    },
  );
});
