import { packagedRuntime } from "../helpers/packaged-runtime";
// [LAW:verifiable-goals] `cc-candybar install` changes the user's files whole
// or not at all: an install that fails at any step leaves every file under
// the home as it found it, and the statusLine command it writes is the
// staged entry alone, by the rule it states. Each install runs in a home of
// its own, its commands through a fake launcher, for darwin as for linux, so
// nothing here touches the machine's own settings or Launch Services.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { hostOf } from "../../scripts/lib/host";
import {
  install,
  runInstall,
  runInstallUrlHandler,
} from "../../src/install/index";
import type { RecordWorld } from "../../src/install/world";
import { hostBundlePath, remoteSocketDir } from "../../src/daemon/paths";
import { readHostBundle } from "../../src/daemon/host-bundle";
import {
  machinePlatform,
  PLATFORM_PACKAGES,
} from "../../src/install/platforms";
import { printedBundle } from "../../src/cli-flags";
import { shellWord } from "../../src/shell-word";
import type { LaunchOpts, LaunchResult } from "../../src/proc/launcher";
import { installerProbe, stagedClientOutput } from "../helpers/installer-probe";

import { systemTimekeeper } from "../../scripts/lib/system-clock";
import { PACKAGE_VERSION } from "../../src/version";

async function installCommand(
  bundle: string,
  w: RecordWorld,
  args: string[] = [],
) {
  const registry = jest
    .spyOn(globalThis, "fetch")
    .mockResolvedValue(Response.json({ latest: PACKAGE_VERSION }));
  try {
    const exitCode = await runInstall(
      args,
      bundle,
      { ...w, clock: systemTimekeeper },
      "darwin",
    );
    expect(registry).not.toHaveBeenCalled();
    return exitCode;
  } finally {
    registry.mockRestore();
  }
}

let root: string;
let home: string;
let out: string[];
let restore: Array<() => void>;

beforeEach(() => {
  // The real path, as a staged entry's adjacency resolves it: the OS temp
  // dir is itself a symlink on macOS.
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "install-")));
  home = path.join(root, "home");
  fs.mkdirSync(home);
  out = [];
  restore = (["stdout", "stderr"] as const).map((stream) => {
    const spy = jest
      .spyOn(process[stream], "write")
      .mockImplementation((chunk) => {
        out.push(String(chunk));
        return true;
      });
    return () => spy.mockRestore();
  });
});
afterEach(() => {
  for (const r of restore) r();
  fs.rmSync(root, { recursive: true, force: true });
});

// A checkout's build at `version`, laid out as install reads one: the bundle,
// the attach launcher and its preload, the node shim and the built forwarder.
function checkout(version: string): string {
  const dir = path.join(root, `checkout-${version}`);
  const files: Record<string, string> = {
    "dist/index.mjs": `// bundle ${version}\n`,
    "dist/cc-extra/src/bun-attach.js": `// launcher ${version}\n`,
    "dist/cc-extra/bun-supervisor.cjs": `// supervisor ${version}\n`,
    "dist/attach-preload.cjs": `// preload ${version}\n`,
    "bin/cc-candybar": `#!/bin/sh\n# shim ${version}\n`,
    "bin/cc-candybar-url-handler-native": `MACHO ${version}`,
  };
  fs.mkdirSync(path.join(dir, "src"), { recursive: true });
  for (const [file, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    fs.writeFileSync(path.join(dir, file), text);
  }
  packagedRuntime(dir, version);
  return path.join(dir, "dist", "index.mjs");
}

// A launcher that records each command and answers as told, by binary name;
// `during` runs inside the named command, as the machine would go on while
// it ran. The shell asked which bundle a statusline runs answers for the
// client each command in `clients` reaches; the command install writes
// reaches the staged client, which names the staged bundle.
function world(
  answers: Partial<Record<string, Partial<LaunchResult>>> = {},
  during: Partial<Record<string, () => void | Promise<void>>> = {},
  clients: Readonly<Record<string, string>> = {},
) {
  const ran: string[] = [];
  // Each command whole, as `bin args…`.
  const commands: string[] = [];
  const reached: Record<string, string> = {
    [shellWord(stagedBin())]: stagedDist(),
    [shellWord(linuxStaged("bin/cc-candybar"))]: linuxStaged("dist/index.mjs"),
    ...clients,
  };
  const launcher: RecordWorld["launcher"] = {
    launch: async (opts: LaunchOpts): Promise<LaunchResult> => {
      const bin = path.basename(opts.bin);
      ran.push(bin);
      commands.push([opts.bin, ...opts.args].join(" "));
      await during[bin]?.();
      const bundle = bin === "sh" ? reached[opts.args![1]!] : undefined;
      return {
        ok: true,
        stdout:
          bundle === undefined
            ? stagedClientOutput(opts)
            : printedBundle(bundle),
        stderr: "",
        exitCode: 0,
        ...answers[bin],
      } as LaunchResult;
    },
  };
  return {
    ran,
    commands,
    world: {
      host: hostOf({}, { home, tmp: root }),
      launcher,
      probe: installerProbe(),
      claudeSettings: { managedDir: managedDir(), userFile: settingsFile() },
      // Antigravity CLI is not on this machine: its directory is never made.
      antigravitySettings: path.join(
        home,
        ".gemini",
        "antigravity-cli",
        "settings.json",
      ),
    },
  };
}

const settingsFile = () => path.join(home, ".claude", "settings.json");
const managedDir = () => path.join(root, "managed");
const linuxStaged = (file: string) =>
  path.join(home, ".local", "share", "cc-candybar", file);
const stagedBin = () =>
  path.join(
    home,
    "Library",
    "Application Support",
    "CCCandybar",
    "bin",
    "cc-candybar",
  );
const stagedDist = () =>
  path.join(
    home,
    "Library",
    "Application Support",
    "CCCandybar",
    "dist",
    "index.mjs",
  );
const record = () => hostBundlePath(hostOf({}, { home, tmp: root }));

// Every entry under the home: each directory, each file's bytes and mode, and
// each link's target.
function tree(): Record<string, string> {
  const seen: Record<string, string> = {};
  const walk = (dir: string): void => {
    for (const name of fs.readdirSync(dir).sort()) {
      const at = path.join(dir, name);
      const key = path.relative(home, at);
      const st = fs.lstatSync(at);
      if (st.isSymbolicLink()) seen[key] = `-> ${fs.readlinkSync(at)}`;
      else if (st.isDirectory()) {
        seen[key] = "dir";
        walk(at);
      } else
        seen[key] =
          `${(st.mode & 0o777).toString(8)} ${fs.readFileSync(at, "utf8")}`;
    }
  };
  walk(home);
  return seen;
}

const writeSettings = (settings: object): void => {
  fs.mkdirSync(path.dirname(settingsFile()), { recursive: true });
  fs.writeFileSync(settingsFile(), JSON.stringify(settings, null, 2));
};

const statusLineCommand = (): unknown =>
  JSON.parse(fs.readFileSync(settingsFile(), "utf8")).statusLine.command;

describe("an install that lands", () => {
  test("stages the runtime and the app, sets the staged entry alone as the statusLine command, and records the bundle", async () => {
    const { ran, world: w } = world({
      killall: { ok: false, reason: "non-zero", exitCode: 1 },
    });
    expect(await installCommand(checkout("v1"), w)).toBe(0);

    expect(statusLineCommand()).toBe(shellWord(stagedBin()));
    expect(fs.readFileSync(stagedDist(), "utf8")).toBe("// bundle v1\n");
    expect(fs.statSync(stagedBin()).mode & 0o777).toBe(0o755);
    expect(readHostBundle(w.host)).toEqual({ kind: "ok", value: stagedDist() });
    expect(fs.statSync(remoteSocketDir(home)).mode & 0o777).toBe(0o700);
    // The statusline is asked which bundle it runs once the staged runtime is
    // in place, and the record lands before the app is registered.
    expect(ran).toEqual([
      "codesign",
      "codesign",
      "cc-candybar",
      "sh",
      "killall",
      "lsregister",
    ]);
    expect(out.join("")).toContain(settingsFile());
    expect(out.join("")).toContain(
      `Claude Code is configured to use ${stagedDist()}`,
    );
    expect(out.at(-1)).toMatch(/Installation complete\.\n$/);
    // No name the install staged or kept aside is left behind.
    expect(Object.keys(tree()).filter((k) => k.endsWith(".tmp"))).toEqual([]);
  });

  test("on a machine with no URL handler, checks the installed client and the configured command", async () => {
    const { ran, world: w } = world();
    await install([], checkout("v1"), w, "linux");
    expect(statusLineCommand()).toBe(shellWord(linuxStaged("bin/cc-candybar")));
    expect(ran).toEqual(["cc-candybar", "sh"]);
    expect(readHostBundle(w.host)).toEqual({
      kind: "ok",
      value: linuxStaged("dist/index.mjs"),
    });
    expect(out.join("")).not.toContain("macOS");
  });

  test("the staged bundle can reinstall its actual runtime, entry and existing forwarder", async () => {
    await install([], checkout("v1"), world().world, "darwin");
    const before = tree();
    await install([], stagedDist(), world().world, "darwin");
    expect(tree()).toEqual(before);
  });

  test("a re-install replaces every staged file, and leaves none of the old ones", async () => {
    await install([], checkout("v1"), world().world, "darwin");
    const stale = path.join(path.dirname(stagedDist()), "cc-extra", "gone.js");
    fs.writeFileSync(stale, "// from an older release\n");
    await install([], checkout("v2"), world().world, "darwin");
    expect(fs.readFileSync(stagedDist(), "utf8")).toBe("// bundle v2\n");
    expect(fs.existsSync(stale)).toBe(false);
    expect(Object.keys(tree()).filter((k) => k.endsWith(".tmp"))).toEqual([]);
  });

  test("the package and checkout take turns upgrading the same native client and cold host", async () => {
    const { world: w } = world();
    const source = checkout("local");
    const pkg = checkout("published");
    const packageRoot = path.resolve(pkg, "../..");
    fs.rmdirSync(path.join(packageRoot, "src"));
    const native = path.join(
      packageRoot,
      "node_modules",
      PLATFORM_PACKAGES[machinePlatform("linux")]!,
      "bin/cc-candybar",
    );
    fs.mkdirSync(path.dirname(native), { recursive: true });
    fs.writeFileSync(native, "published client", { mode: 0o755 });
    fs.writeFileSync(
      path.resolve(source, "../../bin/cc-candybar-native"),
      "local client",
      { mode: 0o755 },
    );
    const staged = linuxStaged("dist/index.mjs");
    const client = linuxStaged("bin/cc-candybar");
    const registry = jest
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(Response.json({ latest: PACKAGE_VERSION }));
    try {
      for (const [entry, build] of [
        [source, "local"],
        [pkg, "published"],
        [source, "local"],
      ] as const) {
        expect(
          await runInstall(
            [],
            entry,
            { ...w, clock: systemTimekeeper },
            "linux",
          ),
        ).toBe(0);
        expect(readHostBundle(w.host)).toEqual({ kind: "ok", value: staged });
        expect(statusLineCommand()).toBe(shellWord(client));
        expect(fs.readFileSync(staged, "utf8")).toBe(`// bundle ${build}\n`);
        expect(fs.readFileSync(client, "utf8")).toBe(`${build} client`);
      }
      expect(registry).toHaveBeenCalledTimes(1);
    } finally {
      registry.mockRestore();
    }
  });
});

// The rule install states: the command it writes is the staged entry alone,
// and a command it did not write is the user's.
describe("what install does to a command it did not write", () => {
  test.each([[["--style=minimal"]], [["--force", "--theme=nord"]]])(
    "an argument other than --force (%j) is refused before anything changes",
    async (args) => {
      await expect(
        install(args, checkout("v1"), world().world, "darwin"),
      ).rejects.toThrow(/install takes only --force/);
      expect(tree()).toEqual({});
    },
  );

  test("a command of the user's whose client runs the staged bundle is kept, and the bundle is recorded", async () => {
    const theirs = `~/bin/candybar-launcher --config /x.json5`;
    const { world: w } = world({}, {}, { [theirs]: stagedDist() });
    await install([], checkout("v1"), w, "darwin");
    writeSettings({ statusLine: { type: "command", command: theirs } });
    fs.writeFileSync(record(), "/old/dist/index.mjs\n");

    await install([], checkout("v2"), w, "darwin");
    expect(statusLineCommand()).toBe(theirs);
    expect(out.join("")).toContain("Kept the custom statusline command");
    expect(readHostBundle(w.host)).toEqual({ kind: "ok", value: stagedDist() });

    await install(["--force"], checkout("v2"), w, "darwin");
    expect(statusLineCommand()).toBe(shellWord(stagedBin()));
  });

  test("a command that cannot identify itself is kept and the installed bundle is recorded", async () => {
    const { world: w } = world();
    writeSettings({
      statusLine: { type: "command", command: "/usr/bin/other" },
    });
    expect(await installCommand(checkout("v1"), w)).toBe(1);
    expect(statusLineCommand()).toBe("/usr/bin/other");
    expect(readHostBundle(w.host)).toEqual({ kind: "ok", value: stagedDist() });
    expect(out.join("")).toContain("install --force");
    expect(out.join("")).toContain(
      "Could not verify the Claude Code statusline.",
    );
  });

  test.each([
    ["the installing checkout", "source", null],
    ["a separate checkout on first install", "elsewhere", null],
    [
      "a separate checkout with a stale host record",
      "elsewhere",
      "/gone/dist/index.mjs",
    ],
  ] as const)(
    "a managed command naming %s cannot redirect the cold host",
    async (_, selected, previous) => {
      const source = checkout("source");
      const active = selected === "source" ? source : checkout(selected);
      const command = "/opt/managed/cc-candybar";
      const { world: w } = world({}, {}, { [command]: active });
      const settings = path.join(managedDir(), "managed-settings.json");
      fs.mkdirSync(managedDir());
      fs.writeFileSync(
        settings,
        JSON.stringify({ statusLine: { type: "command", command } }),
      );
      if (previous !== null) {
        fs.mkdirSync(path.dirname(record()), { recursive: true });
        fs.writeFileSync(record(), previous + "\n");
        writeSettings({
          statusLine: { type: "command", command: "my-personal-launcher" },
        });
      }
      expect(await installCommand(source, w, ["--force"])).toBe(1);
      if (previous === null) expect(fs.existsSync(settingsFile())).toBe(false);
      else expect(statusLineCommand()).toBe("my-personal-launcher");
      expect(readHostBundle(w.host)).toEqual({
        kind: "ok",
        value: stagedDist(),
      });
      const report = out.join("");
      expect(report).toContain(`Managed settings  ${settings}`);
      expect(report).toContain(active);
      expect(report).toContain(stagedDist());
      expect(report).toContain("points to a different bundle");
      expect(report).not.toContain("Installation complete.");
      expect(report).not.toContain("install --force");
    },
  );

  test("a disabled managed statusline needs no activation or personal settings change", async () => {
    const { world: w } = world();
    const settings = path.join(managedDir(), "managed-settings.json");
    fs.mkdirSync(managedDir());
    fs.writeFileSync(settings, JSON.stringify({ statusLine: {} }));

    expect(await installCommand(checkout("source"), w, ["--force"])).toBe(0);
    expect(fs.existsSync(settingsFile())).toBe(false);
    expect(readHostBundle(w.host)).toEqual({ kind: "ok", value: stagedDist() });
    expect(out.join("")).toContain(
      `No statusline command is configured in ${settings}`,
    );
  });

  // A statusline that never answers says nothing of which bundle the bar runs,
  // and nothing else the install does rests on the answer.
  test("a statusline that gives no answer cannot keep a stale host record", async () => {
    const { world: w } = world({
      sh: {
        ok: false,
        reason: "timeout",
        error: "timed out after 10000ms",
        stdout: "",
      },
    });
    fs.mkdirSync(path.dirname(record()), { recursive: true });
    fs.writeFileSync(record(), "/old/dist/index.mjs\n");

    expect(await installCommand(checkout("v1"), w)).toBe(1);

    expect(statusLineCommand()).toBe(shellWord(stagedBin()));
    expect(fs.readFileSync(stagedDist(), "utf8")).toBe("// bundle v1\n");
    expect(readHostBundle(w.host)).toEqual({ kind: "ok", value: stagedDist() });
    expect(out.join("")).toContain("timed out after 10000ms");
  });

  test("a malformed statusLine refuses the install, naming the file, before anything changes", async () => {
    writeSettings({ statusLine: "cc-candybar" });
    const before = tree();
    await expect(
      install(["--force"], checkout("v1"), world().world, "darwin"),
    ).rejects.toThrow(
      `cannot read ${settingsFile()}: statusLine is "cc-candybar", not an object`,
    );
    expect(tree()).toEqual(before);
  });
});

// [LAW:no-silent-failure] A failed install puts back what it changed. Each
// case starts from a first install, then changes what the next install must
// write over (a legacy command, a record naming other code), so a failure
// after any step has something to put back.
describe("an install that fails", () => {
  test("a first checkout migration restores the active client, record and existing shell commands", async () => {
    const previous = checkout("active");
    const root = path.resolve(previous, "../..");
    const entry = path.join(root, "bin/cc-candybar-native");
    fs.writeFileSync(entry, "native A", { mode: 0o755 });
    const next = checkout("commit");
    fs.writeFileSync(
      path.resolve(next, "../../bin/cc-candybar-native"),
      "native B",
      { mode: 0o755 },
    );
    fs.mkdirSync(path.dirname(record()), { recursive: true });
    fs.writeFileSync(record(), previous + "\n");
    const bin = path.join(home, ".local/bin");
    fs.mkdirSync(bin, { recursive: true });
    const existing = path.join(bin, "cndy");
    fs.writeFileSync(existing, "personal command", { mode: 0o755 });
    const before = tree();
    const { world: w } = world(
      { lsregister: { ok: false, reason: "non-zero", exitCode: 1 } },
      {
        lsregister: () => {
          expect(fs.readFileSync(entry, "utf8")).toBe("native B");
          expect(fs.readlinkSync(path.join(bin, "cc-candybar"))).toBe(
            stagedBin(),
          );
          expect(fs.readFileSync(existing, "utf8")).toBe("personal command");
        },
      },
    );
    const host = hostOf(
      { CC_CANDYBAR_DEPLOY_CHECKOUT: root, PATH: bin },
      { home, tmp: root },
    );
    await expect(install([], next, { ...w, host }, "darwin")).rejects.toThrow(
      /lsregister failed[^]*All file changes were rolled back/,
    );
    expect(fs.readFileSync(entry, "utf8")).toBe("native A");
    expect(fs.readFileSync(previous, "utf8")).toBe("// bundle active\n");
    expect(tree()).toEqual(before);
  });

  async function installedThenStale() {
    await install([], checkout("v1"), world().world, "darwin");
    writeSettings({
      env: { A: "1" },
      statusLine: {
        type: "command",
        command: "pnpm dlx @promptctl/cc-candybar@1.0.0",
        refreshInterval: 1,
      },
    });
    fs.writeFileSync(record(), "/old/dist/index.mjs\n");
    return tree();
  }

  test("at its last step leaves every file under the home as it was", async () => {
    const before = await installedThenStale();
    const { ran, world: w } = world({
      lsregister: { ok: false, reason: "non-zero", exitCode: 1 },
    });
    await expect(install([], checkout("v2"), w, "darwin")).rejects.toThrow(
      /lsregister failed[^]*All file changes were rolled back/,
    );
    expect(ran).toEqual([
      "codesign",
      "codesign",
      "cc-candybar",
      "sh",
      "killall",
      "lsregister",
    ]);
    expect(tree()).toEqual(before);
  });

  // The record is the install's last file, written as one of its changes: a
  // write it cannot make puts back the runtime and the settings it published.
  test("when the record cannot be written, keeps the record as it stands and puts back the rest", async () => {
    const before = await installedThenStale();
    const { world: w } = world(
      {},
      {
        "cc-candybar": () =>
          fs.writeFileSync(record(), "/theirs/dist/index.mjs\n"),
      },
    );
    await expect(install([], checkout("v2"), w, "darwin")).rejects.toThrow(
      `${record()} changed while the install ran, so the install did not write it`,
    );
    expect(tree()).toEqual({
      ...before,
      [path.relative(home, record())]: "644 /theirs/dist/index.mjs\n",
    });
  });

  // Managed settings are read before the first change.
  test("a managed settings file that does not parse refuses the install, naming it, before anything changes", async () => {
    const before = await installedThenStale();
    const broken = path.join(managedDir(), "managed-settings.json");
    fs.mkdirSync(managedDir());
    fs.writeFileSync(broken, JSON.stringify({ statusLine: "candybar" }));
    await expect(
      install([], checkout("v2"), world().world, "darwin"),
    ).rejects.toThrow(
      `cannot read ${broken}: statusLine is "candybar", not an object`,
    );
    expect(tree()).toEqual(before);
  });

  test("while signing the app leaves the staged runtime and the app as they were", async () => {
    const before = await installedThenStale();
    const { world: w } = world(
      { codesign: { ok: false, reason: "non-zero", exitCode: 1 } },
      {
        codesign: () => {
          const live = tree();
          for (const [name, bytes] of Object.entries(before))
            expect(live[name]).toBe(bytes);
        },
      },
    );
    await expect(install([], checkout("v2"), w, "darwin")).rejects.toThrow(
      /codesign failed/,
    );
    expect(tree()).toEqual(before);
  });

  test("on a first install leaves no directory it made", async () => {
    const { world: w } = world({
      lsregister: { ok: false, reason: "non-zero", exitCode: 1 },
    });
    await expect(install([], checkout("v1"), w, "darwin")).rejects.toThrow(
      /lsregister failed/,
    );
    expect(tree()).toEqual({});
  });

  test("rollback preserves a settings edit made by another process after publication", async () => {
    await installedThenStale();
    const old = fs.readFileSync(settingsFile(), "utf8");
    const theirs = JSON.stringify({ env: { SET_DURING_REGISTRATION: "1" } });
    const { world: w } = world(
      { lsregister: { ok: false, reason: "non-zero", exitCode: 1 } },
      { lsregister: () => fs.writeFileSync(settingsFile(), theirs) },
    );
    await expect(install([], checkout("v2"), w, "darwin")).rejects.toThrow(
      /settings\.json: changed after publication; kept the current path; previous contents kept at/,
    );
    expect(fs.readFileSync(settingsFile(), "utf8")).toBe(theirs);
    const backups = fs
      .readdirSync(path.dirname(settingsFile()))
      .filter((name) => name.endsWith(".tmp"));
    expect(backups).toHaveLength(1);
    expect(
      fs.readFileSync(
        path.join(path.dirname(settingsFile()), backups[0]!),
        "utf8",
      ),
    ).toBe(old);
    expect(fs.readFileSync(stagedDist(), "utf8")).toBe("// bundle v1\n");
  });

  test("a second install cannot land files in an install that may still roll back", async () => {
    const before = await installedThenStale();
    const other = checkout("v3");
    const { world: w } = world(
      { lsregister: { ok: false, reason: "non-zero", exitCode: 1 } },
      {
        lsregister: async () => {
          await expect(
            runInstallUrlHandler(other, world().world, "darwin"),
          ).rejects.toThrow(/Another install holds/);
          await expect(
            install([], other, world().world, "darwin"),
          ).rejects.toThrow(/Another install holds/);
        },
      },
    );
    await expect(install([], checkout("v2"), w, "darwin")).rejects.toThrow(
      /lsregister failed/,
    );
    expect(tree()).toEqual(before);
    await install([], other, world().world, "darwin");
    expect(fs.readFileSync(stagedDist(), "utf8")).toBe("// bundle v3\n");
  });

  test("a private directory that acquired an SSH forward during install survives rollback", async () => {
    const socketDir = remoteSocketDir(home);
    const forwarded = path.join(socketDir, "other.sock");
    const { world: w } = world(
      { lsregister: { ok: false, reason: "non-zero", exitCode: 1 } },
      { lsregister: () => fs.writeFileSync(forwarded, "forward in use") },
    );
    await expect(install([], checkout("v1"), w, "darwin")).rejects.toThrow(
      /could not be restored:[^]*kept the directory because it contains files added during installation/,
    );
    expect(fs.readFileSync(forwarded, "utf8")).toBe("forward in use");
    expect(Object.keys(tree()).sort()).toEqual([
      path.relative(home, path.dirname(socketDir)),
      path.relative(home, socketDir),
      path.relative(home, forwarded),
    ]);
  });

  test("an existing unsafe SSH directory refuses the install and keeps the previous runtime", async () => {
    await installedThenStale();
    fs.chmodSync(remoteSocketDir(home), 0o755);
    const before = tree();
    await expect(
      install([], checkout("v2"), world().world, "darwin"),
    ).rejects.toThrow(/unsafe permissions/);
    expect(tree()).toEqual(before);
    expect(fs.statSync(remoteSocketDir(home)).mode & 0o777).toBe(0o755);
  });

  // The settings file is written while the install runs (Claude Code's own
  // `/autocompact` writes it): the install does not write over it, and puts
  // back everything else.
  test("when the settings file changes under it, keeps that change and puts back the rest", async () => {
    const before = await installedThenStale();
    const theirs = JSON.stringify({ autoCompactWindow: 200000 });
    const { world: w } = world(
      {},
      { codesign: () => fs.writeFileSync(settingsFile(), theirs) },
    );
    await expect(install([], checkout("v2"), w, "darwin")).rejects.toThrow(
      `${settingsFile()} changed while the install ran, so the install did not write it`,
    );
    expect(tree()).toEqual({
      ...before,
      [path.relative(home, settingsFile())]: `644 ${theirs}`,
    });
  });
});

test("an upgrade retains the approved window image and replaces its page; a changed helper source replaces the image", async () => {
  const w = world().world;
  await install([], checkout("first"), w, "darwin");
  const helper = path.join(path.dirname(stagedBin()), "cc-candybar-window");
  const previous = fs.statSync(helper).ino;
  const source = checkout("second");
  const candidate = path.resolve(
    path.dirname(source),
    "../bin/cc-candybar-window",
  );
  fs.writeFileSync(candidate, "a separately signed build");
  fs.writeFileSync(
    path.join(path.dirname(source), "bar-window/index.html"),
    "updated page",
  );
  await install([], source, w, "darwin");
  expect(fs.statSync(helper).ino).toBe(previous);
  expect(fs.readFileSync(path.join(path.dirname(helper),"cc-candybar-process.node"))).toEqual(
    fs.readFileSync(path.join(path.dirname(candidate),"cc-candybar-process.node")),
  );
  expect(
    fs.readFileSync(
      path.join(path.dirname(stagedDist()), "bar-window/index.html"),
      "utf8",
    ),
  ).toBe("updated page");
  fs.writeFileSync(candidate + ".source", "b".repeat(64) + "\n");
  await install([], source, w, "darwin");
  expect(fs.statSync(helper).ino).not.toBe(previous);
  expect(fs.readFileSync(helper, "utf8")).toBe("a separately signed build");
});

describe("an install on a machine with Muse", () => {
  const museData = () => path.join(home, ".local", "share", "muse");
  const pluginDir = () => linuxStaged("muse-plugin");
  const place = () => path.join(museData(), "plugins", "data", "cc-candybar");

  test("writes Muse's plugin and install's record, then installs and trusts the plugin", async () => {
    fs.mkdirSync(museData(), { recursive: true });
    const w = world();
    const installed = await install([], checkout("v1"), w.world, "linux");
    expect(installed.feederFailures).toEqual([]);
    const manifest = JSON.parse(
      fs.readFileSync(path.join(pluginDir(), ".muse-plugin", "plugin.json"), "utf8"),
    );
    expect(manifest).toMatchObject({
      name: "cc-candybar",
      capabilities: {
        hooks: [
          { event: "SessionStart", command: ["sh", "hooks/feed.sh"] },
        ],
      },
    });
    // The hook starts the feeder through the staged command, for Muse's own
    // process and the data directory Muse's plugin directory sits in.
    expect(fs.readFileSync(path.join(pluginDir(), "hooks", "feed.sh"), "utf8")).toContain(
      `exec '${linuxStaged("bin/cc-candybar")}' feed muse --for "$PPID" --place "$MUSE_PLUGIN_DATA_DIR"`,
    );
    expect(
      JSON.parse(fs.readFileSync(path.join(place(), "install.json"), "utf8")),
    ).toEqual({ env: expect.any(Object) });
    expect(w.commands.filter((c) => c.startsWith("muse "))).toEqual([
      `muse plugins install ${pluginDir()} --scope user`,
      "muse plugins approve cc-candybar",
    ]);
  });

  test("says a muse command that failed, and the rest of the install stands", async () => {
    fs.mkdirSync(museData(), { recursive: true });
    const w = world({
      muse: { ok: false, reason: "non-zero", stderr: "not trusted" } as never,
    });
    const installed = await install([], checkout("v1"), w.world, "linux");
    // The approval waits on the install it approves, so only the first runs.
    expect(installed.feederFailures).toHaveLength(1);
    expect(installed.feederFailures[0]).toContain("not trusted");
    expect(w.commands.filter((c) => c.startsWith("muse "))).toEqual([
      `muse plugins install ${pluginDir()} --scope user`,
    ]);
    expect(readHostBundle(w.world.host).kind).toBe("ok");
    expect(fs.existsSync(path.join(place(), "install.json"))).toBe(true);
  });

  // The plugin names the files the transaction wrote, so a plugin command
  // runs only once they have committed, and nothing it does puts them back.
  test("keeps the committed files when a muse command throws", async () => {
    fs.mkdirSync(museData(), { recursive: true });
    const w = world({}, {
      muse: () => {
        throw new Error("muse vanished");
      },
    });
    await expect(install([], checkout("v1"), w.world, "linux")).rejects.toThrow(
      "muse vanished",
    );
    expect(fs.existsSync(path.join(pluginDir(), "hooks", "feed.sh"))).toBe(true);
    expect(fs.existsSync(path.join(place(), "install.json"))).toBe(true);
    expect(readHostBundle(w.world.host).kind).toBe("ok");
  });

  test("gives Muse nothing on another agent's install, and no other agent anything on Muse's", async () => {
    fs.mkdirSync(museData(), { recursive: true });
    fs.mkdirSync(path.join(home, ".gemini", "antigravity-cli"), { recursive: true });
    const other = world();
    await install(["--antigravity"], checkout("v1"), other.world, "linux");
    expect(fs.existsSync(pluginDir())).toBe(false);
    expect(other.commands.filter((c) => c.startsWith("muse "))).toEqual([]);
    const muse = world();
    await install(["--muse"], checkout("v1"), muse.world, "linux");
    expect(fs.existsSync(pluginDir())).toBe(true);
    expect(fs.existsSync(settingsFile())).toBe(false);
  });

  test("installs nothing for Muse where Muse has never run, and says so", async () => {
    const w = world();
    const out = jest.spyOn(process.stdout, "write").mockReturnValue(true);
    try {
      await install([], checkout("v1"), w.world, "linux");
      expect(out.mock.calls.map(([text]) => String(text)).join("")).toContain(
        `Skipped Muse: ${museData()} does not exist`,
      );
    } finally {
      out.mockRestore();
    }
    expect(fs.existsSync(pluginDir())).toBe(false);
    expect(w.commands.filter((c) => c.startsWith("muse "))).toEqual([]);
  });
});
