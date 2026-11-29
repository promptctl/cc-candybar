import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { hostOf } from "../scripts/lib/host";
import { worldOf } from "./helpers/host";
import { runRecordHostBundle } from "../src/install";
import {
  readHostBundle,
  recordHostBundle,
  watchedFiles,
  whyUnusable,
  type UnusableRecord,
} from "../src/daemon/host-bundle";
import { hostBundlePath } from "../src/daemon/paths";
import {
  recordIfInstall,
  recordingMessage,
  type RecordWorld,
} from "../src/install/record";
import {
  PRINT_BUNDLE_ENV,
  bundleOfAnswer,
  printedBundle,
} from "../src/cli-flags";
import { shellWord, singleQuoted } from "../src/shell-word";
import { planAfterKick } from "../src/outcome-plan";
import { formatHostBundleGlyph } from "../src/render/error-glyph";
import { ABSENT, failed } from "../src/utils/outcome";

// The record is the one answer to "which code starts a cold host": written by
// the install's recorder, read by a client that found no host.

const roots: string[] = [];
afterAll(() => {
  for (const r of roots) fs.rmSync(r, { recursive: true, force: true });
});

function stateRoot() {
  // The real path, as Node reports a running bundle: the OS temp dir is itself
  // a symlink on macOS.
  const root = fs.realpathSync(
    fs.mkdtempSync(path.join(os.tmpdir(), "host-bundle-")),
  );
  roots.push(root);
  return { root, host: hostOf({ ...process.env, XDG_STATE_HOME: root }) };
}

function bundleIn(root: string, name: string): string {
  const dist = path.join(root, name, "dist");
  fs.mkdirSync(dist, { recursive: true });
  const bundle = path.join(dist, "index.mjs");
  fs.writeFileSync(bundle, "");
  return bundle;
}

describe("the record a client reads", () => {
  test("a recorded bundle that exists is the bundle", () => {
    const { root, host } = stateRoot();
    const bundle = bundleIn(root, "install");
    recordHostBundle(host, bundle);
    expect(readHostBundle(host)).toEqual({ kind: "ok", value: bundle });
  });

  test("no record is absent, which says to run the install", () => {
    const { host } = stateRoot();
    const record = readHostBundle(host);
    expect(record).toEqual(ABSENT);
    expect(record.kind === "absent" && whyUnusable(record)).toMatch(
      /cc-candybar install/,
    );
  });

  test("a record naming a bundle that is gone fails, naming both", () => {
    const { root, host } = stateRoot();
    const bundle = bundleIn(root, "install");
    recordHostBundle(host, bundle);
    fs.rmSync(bundle);
    const record = readHostBundle(host);
    expect(record.kind).toBe("failed");
    expect(record.kind === "failed" && record.reason).toContain(bundle);
    expect(record.kind === "failed" && record.reason).toContain(
      hostBundlePath(host),
    );
  });

  test("a record that is not an absolute path fails to parse", () => {
    const { host } = stateRoot();
    fs.mkdirSync(path.dirname(hostBundlePath(host)), { recursive: true });
    fs.writeFileSync(hostBundlePath(host), "dist/index.mjs\n");
    expect(readHostBundle(host)).toMatchObject({
      kind: "failed",
      failedAt: "parse",
    });
  });

  test("the writer refuses a relative path", () => {
    const { host } = stateRoot();
    expect(() => recordHostBundle(host, "dist/index.mjs")).toThrow(/absolute/);
    expect(fs.existsSync(hostBundlePath(host))).toBe(false);
  });
});

describe("the files whose change ends a host", () => {
  test("the record is watched beside the bundle and the entry it started through", () => {
    const { host } = stateRoot();
    expect(watchedFiles(host, "/b/index.mjs", "/shim/cc-candybar")).toEqual([
      "/b/index.mjs",
      "/shim/cc-candybar",
      hostBundlePath(host),
    ]);
  });

  test("a bundle run directly is one target, not two", () => {
    const { host } = stateRoot();
    expect(watchedFiles(host, "/b/index.mjs", "/b/index.mjs")).toEqual([
      "/b/index.mjs",
      hostBundlePath(host),
    ]);
    expect(watchedFiles(host, "/b/index.mjs", undefined)).toEqual([
      "/b/index.mjs",
      hostBundlePath(host),
    ]);
  });
});

// [LAW:verifiable-goals] The bundle recorded is the one the statusline's
// client says it runs, asked through a real shell: the command, a wrapper, a
// launcher script, a symlink, whatever stands between them.
describe("the statusline's client says which bundle is recorded", () => {
  // A machine of its own: a home (where the install claim is taken), a state
  // dir, the user's settings file and a managed settings dir.
  function machine() {
    const { root } = stateRoot();
    const home = path.join(root, "home");
    fs.mkdirSync(home);
    const claudeSettings = {
      userFile: path.join(root, "claude", "settings.json"),
      managedDir: path.join(root, "managed"),
    };
    const host = hostOf(
      { ...process.env, XDG_STATE_HOME: root },
      { home, tmp: root },
    );
    const world: RecordWorld = { ...worldOf(host), claudeSettings };
    return { root, world, ...claudeSettings };
  }

  const writeJson = (file: string, value: object): void => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify(value));
  };
  const running = (command: string) => ({
    statusLine: { type: "command", command },
  });

  // An executable shell script at `file`.
  function script(file: string, body: string): string {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, `#!/bin/sh\n${body}\n`, { mode: 0o755 });
    return file;
  }

  // A client of a checkout at `root/name`: asked which bundle it runs, it
  // names the checkout's.
  function checkoutClient(root: string, name: string) {
    const bundle = bundleIn(root, name);
    const client = script(
      path.join(root, name, "bin", "cc-candybar"),
      `[ -n "$${PRINT_BUNDLE_ENV}" ] && printf %s ${singleQuoted(printedBundle(bundle))}`,
    );
    return { bundle, client };
  }

  const recorded = (world: RecordWorld) => readHostBundle(world.host);

  test("the bundle the statusline's client names is recorded", () => {
    const { root, world, userFile } = machine();
    const { bundle, client } = checkoutClient(root, "checkout");
    writeJson(userFile, running(shellWord(client)));
    expect(recordIfInstall(bundle, world)).toEqual({
      kind: "recorded",
      bundle,
    });
    expect(recorded(world)).toEqual({ kind: "ok", value: bundle });
  });

  test.each([
    [
      "a wrapper with its own environment",
      (client: string) => `env FOO=1 ${client} --x`,
    ],
    ["a pipeline", (client: string) => `cat /dev/null | ${client}`],
  ])("through %s", (_name, command) => {
    const { root, world, userFile } = machine();
    const { bundle, client } = checkoutClient(root, "checkout");
    writeJson(userFile, running(command(client)));
    expect(recordIfInstall(bundle, world).kind).toBe("recorded");
  });

  test("through a launcher script, reached directly or through a symlink", () => {
    const { root, world, userFile } = machine();
    const { bundle, client } = checkoutClient(root, "checkout");
    const launcher = script(
      path.join(root, "dotfiles", "candybar"),
      `exec ${singleQuoted(client)} "$@"`,
    );
    writeJson(userFile, running(launcher));
    expect(recordIfInstall(bundle, world).kind).toBe("recorded");

    fs.rmSync(hostBundlePath(world.host));
    const linked = path.join(root, "bin-dir", "candybar");
    fs.mkdirSync(path.dirname(linked));
    fs.symlinkSync(launcher, linked);
    writeJson(userFile, running(linked));
    expect(recordIfInstall(bundle, world).kind).toBe("recorded");
  });

  test("a checkout reached through a symlinked directory is the bundle it names", () => {
    const { root, world, userFile } = machine();
    const { bundle } = checkoutClient(root, "real");
    fs.symlinkSync(path.join(root, "real"), path.join(root, "link"));
    writeJson(userFile, running(path.join(root, "link", "bin", "cc-candybar")));
    const linkedBundle = path.join(root, "link", "dist", "index.mjs");
    expect(recordIfInstall(linkedBundle, world).kind).toBe("recorded");
    expect(recordIfInstall(bundle, world).kind).toBe("recorded");
  });

  test("a bundle the client does not run records nothing and leaves the record, naming the one it runs", () => {
    const { root, world, userFile } = machine();
    const { bundle, client } = checkoutClient(root, "checkout");
    const worktree = bundleIn(root, "checkout/.claude/worktrees/w");
    writeJson(userFile, running(client));
    recordIfInstall(bundle, world);

    const outcome = recordIfInstall(worktree, world);

    expect(recorded(world)).toEqual({ kind: "ok", value: bundle });
    expect(recordingMessage(worktree, outcome, world.claudeSettings)).toBe(
      `Host bundle not recorded: ${worktree} is not the install. The statusLine command in ${userFile} is ${client}, and it runs ${bundle}.\n`,
    );
  });

  test.each([
    ["prints something else", "echo hello", 'it printed "hello"'],
    ["fails", "echo nope >&2; exit 3", "it exited with code 3: nope"],
    [
      "names a bundle that is not there",
      `printf %s ${singleQuoted(printedBundle("/gone/dist/index.mjs"))}`,
      "it named /gone/dist/index.mjs, which is not there",
    ],
  ])(
    "a statusline that %s names no bundle, and says why",
    (_name, command, why) => {
      const { root, world, userFile } = machine();
      const bundle = bundleIn(root, "checkout");
      writeJson(userFile, running(command));
      const outcome = recordIfInstall(bundle, world);
      expect(outcome).toMatchObject({
        kind: "runs-another",
        client: { kind: "unnamed" },
      });
      expect(recordingMessage(bundle, outcome, world.claudeSettings)).toContain(
        `and it names no bundle: ${why}.`,
      );
      expect(recorded(world).kind).toBe("absent");
    },
  );

  test("with no statusLine anywhere, nothing is recorded, and the files read are named", () => {
    const { root, world, userFile, managedDir } = machine();
    writeJson(userFile, { statusLine: { type: "command" } });
    const outcome = recordIfInstall(bundleIn(root, "checkout"), world);
    expect(outcome).toEqual({ kind: "no-statusline" });
    expect(recordingMessage("/b", outcome, world.claudeSettings)).toBe(
      `Host bundle not recorded: no statusLine command is set in ${userFile} or in the managed settings in ${managedDir}.\n`,
    );
  });

  test("the settings env is laid over the environment the statusline runs in", () => {
    const { root, world, userFile, managedDir } = machine();
    const { bundle } = checkoutClient(root, "checkout");
    writeJson(userFile, {
      env: { CHECKOUT: "/nowhere", BIN: "bin" },
      ...running(`"$CHECKOUT/$BIN/cc-candybar"`),
    });
    writeJson(path.join(managedDir, "managed-settings.json"), {
      env: { CHECKOUT: path.join(root, "checkout") },
    });
    expect(recordIfInstall(bundle, world).kind).toBe("recorded");
  });

  describe("managed settings over the user's", () => {
    test("a managed statusLine runs in place of the user's", () => {
      const { root, world, userFile, managedDir } = machine();
      const user = checkoutClient(root, "user");
      const managed = checkoutClient(root, "managed-checkout");
      writeJson(userFile, running(user.client));
      writeJson(
        path.join(managedDir, "managed-settings.json"),
        running(managed.client),
      );
      expect(recordIfInstall(user.bundle, world).kind).toBe("runs-another");
      expect(recordIfInstall(managed.bundle, world).kind).toBe("recorded");
    });

    test("the managed files merge in order, each visible drop-in over the base, key by key", () => {
      const { root, world, userFile, managedDir } = machine();
      const base = checkoutClient(root, "base");
      const later = checkoutClient(root, "later");
      const hidden = checkoutClient(root, "hidden");
      writeJson(userFile, running(base.client));
      writeJson(
        path.join(managedDir, "managed-settings.json"),
        running(base.client),
      );
      const dropIns = path.join(managedDir, "managed-settings.d");
      writeJson(path.join(dropIns, "10-later.json"), running(later.client));
      // A drop-in that sets statusLine without a command keeps the command.
      writeJson(path.join(dropIns, "20-interval.json"), {
        statusLine: { refreshInterval: 2 },
      });
      writeJson(path.join(dropIns, ".30-hidden.json"), running(hidden.client));
      writeJson(path.join(dropIns, "40-notes.txt"), running(hidden.client));
      expect(recordIfInstall(later.bundle, world).kind).toBe("recorded");
    });

    test("a managed file that does not parse refuses, naming it, and records nothing", () => {
      const { root, world, userFile, managedDir } = machine();
      const { bundle, client } = checkoutClient(root, "checkout");
      writeJson(userFile, running(client));
      const broken = path.join(managedDir, "managed-settings.json");
      writeJson(broken, { env: { N: 1 } });
      expect(() => recordIfInstall(bundle, world)).toThrow(
        `cannot read ${broken}: env.N is 1, not a string`,
      );
      expect(recorded(world).kind).toBe("absent");
    });
  });
});

describe("the deploy's recorder", () => {
  test("records the checkout the statusline runs, from no record or over another, and leaves it for a worktree", () => {
    const { root } = stateRoot();
    const home = path.join(root, "home");
    fs.mkdirSync(home);
    const userFile = path.join(root, "claude", "settings.json");
    const world: RecordWorld = {
      ...worldOf(
        hostOf({ ...process.env, XDG_STATE_HOME: root }, { home, tmp: root }),
      ),
      claudeSettings: { userFile, managedDir: path.join(root, "managed") },
    };
    const checkout = bundleIn(root, "checkout");
    const client = path.join(root, "checkout", "bin", "cc-candybar");
    fs.mkdirSync(path.dirname(client));
    fs.writeFileSync(
      client,
      `#!/bin/sh\nprintf %s ${singleQuoted(printedBundle(checkout))}\n`,
      { mode: 0o755 },
    );
    fs.mkdirSync(path.dirname(userFile));
    fs.writeFileSync(
      userFile,
      JSON.stringify({ statusLine: { type: "command", command: client } }),
    );
    const worktree = bundleIn(root, "worktree");
    const out = jest.spyOn(process.stdout, "write").mockReturnValue(true);
    try {
      runRecordHostBundle(worktree, world);
      expect(readHostBundle(world.host).kind).toBe("absent");

      runRecordHostBundle(checkout, world);
      expect(readHostBundle(world.host)).toEqual({
        kind: "ok",
        value: checkout,
      });

      recordHostBundle(world.host, bundleIn(root, "published"));
      runRecordHostBundle(checkout, world);
      expect(readHostBundle(world.host)).toEqual({
        kind: "ok",
        value: checkout,
      });
      expect(out).toHaveBeenLastCalledWith(
        `Recorded ${checkout} as the host's bundle\n`,
      );

      runRecordHostBundle(worktree, world);
      expect(readHostBundle(world.host)).toEqual({
        kind: "ok",
        value: checkout,
      });
    } finally {
      out.mockRestore();
    }
  });
});

describe("the question a cc-candybar entry answers", () => {
  // The answering side of the Rust routing test: asked with any command line
  // a statusline carries and nothing on stdin, the entry names the file it
  // runs, in the one form the asker reads.
  test.each([[[]], [["--config", "/x.json5"]], [["install"]]])(
    "with argv %j, names its own bundle and does nothing else",
    (argv) => {
      const entry = path.join(process.cwd(), "src", "index.ts");
      const r = spawnSync(
        path.join(process.cwd(), "node_modules", ".bin", "tsx"),
        [entry, ...argv],
        {
          env: { ...process.env, [PRINT_BUNDLE_ENV]: "1" },
          encoding: "utf8",
          stdio: ["ignore", "pipe", "pipe"],
        },
      );
      expect(r.status).toBe(0);
      expect(bundleOfAnswer(r.stdout)).toBe(entry);
    },
  );

  test.each([
    ["an unmarked path", "/a/dist/index.mjs\n"],
    ["a relative path", "cc-candybar bundle dist/index.mjs\n"],
    ["a bar after the answer", `${printedBundle("/a/dist/index.mjs")}more\n`],
    ["nothing", ""],
  ])("%s is no answer", (_name, stdout) => {
    expect(bundleOfAnswer(stdout)).toBeNull();
  });
});

describe("what a refused kick shows on the bar", () => {
  const asked = { output: "waiting\n", kick: true, debug: "transient" };

  test("a kick that ran leaves the plan as it was", () => {
    expect(planAfterKick(asked, { kind: "kicked" })).toBe(asked);
    expect(planAfterKick({ ...asked, kick: false }, null).output).toBe(
      "waiting\n",
    );
  });

  const refusals: ReadonlyArray<readonly [UnusableRecord, string]> = [
    [{ kind: "absent" }, "no host bundle recorded — run: cc-candybar install"],
    [
      failed("record names a gone bundle", "read"),
      "recorded host bundle is unusable — run: cc-candybar install",
    ],
  ];
  test.each(refusals)(
    "the refusal replaces the waiting indicator: %#",
    (record, words) => {
      const plan = planAfterKick(asked, { kind: "refused", record });
      expect(plan.output).toBe(formatHostBundleGlyph(record.kind));
      expect(plan.output).toContain(words);
      expect(plan.output).not.toContain("waiting");
      expect(plan.debug).toContain(whyUnusable(record));
      // A refused kick starts nothing, so the plan no longer says it kicks.
      expect(plan.kick).toBe(false);
    },
  );
});
