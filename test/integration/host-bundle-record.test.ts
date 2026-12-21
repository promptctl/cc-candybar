import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { hostOf } from "../../scripts/lib/host";
import { testAnswer } from "../helpers/test-end";
import { worldOf } from "../helpers/host";
import { heldClock } from "../helpers/held-clock";
import { heldGrandchild } from "../helpers/held-grandchild";
import type { Timekeeper } from "../../src/time";
import { seedHostBundle } from "../helpers/host-bundle";
import {
  hostBundleRecordText,
  readHostBundle,
  watchedFiles,
  whyUnusable,
  type UnusableRecord,
} from "../../src/daemon/host-bundle";
import { hostBundlePath } from "../../src/daemon/paths";
import { checkConfiguredClients } from "../helpers/installer-probe";
import {
  verificationFailed,
  statusLineReport,
  type StatusLineCheck,
  type TargetCheck,
} from "../../src/install/record";
import type { RecordWorld } from "../../src/install/world";
import {
  PRINT_BUNDLE_ENV,
  parseBundleAnswer,
  printedBundle,
} from "../../src/cli-flags";
import { shellWord, singleQuoted } from "../../src/shell-word";
import { planAfterKick } from "../../src/outcome-plan";
import { formatHostBundleGlyph } from "../../src/render/error-glyph";
import { ABSENT, failed } from "../../src/utils/outcome";

// The record is the one answer to "which code starts a cold host": written by
// the installer, read by a client that found no host.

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

// A machine of its own: a home, a state
// dir, the user's settings file and a managed settings dir.
function machine(clock?: Timekeeper) {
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
  // Antigravity CLI is not on this machine: its directory is never made.
  const world: RecordWorld = {
    ...worldOf(host, clock),
    claudeSettings,
    antigravitySettings: path.join(root, "antigravity", "settings.json"),
  };
  return { root, world, ...claudeSettings };
}

// The one check of a machine where Claude Code is the only agent.
function claudes(checks: readonly TargetCheck[]): StatusLineCheck {
  expect(checks.map(({ target }) => target.agent.id)).toEqual(["claude-code"]);
  return checks[0]!.check;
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

// A client of a checkout at `root/name`: asked which bundle it runs, it names
// the checkout's.
function checkoutClient(root: string, name: string) {
  const bundle = bundleIn(root, name);
  const client = script(
    path.join(root, name, "bin", "cc-candybar"),
    `[ -n "$${PRINT_BUNDLE_ENV}" ] && printf %s ${singleQuoted(printedBundle(bundle))}`,
  );
  return { bundle, client };
}

describe("the record a client reads", () => {
  test("a recorded bundle that exists is the bundle", () => {
    const { root, host } = stateRoot();
    const bundle = bundleIn(root, "install");
    seedHostBundle(host, bundle);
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
    seedHostBundle(host, bundle);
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

  test("the record's text refuses a relative path", () => {
    expect(() => hostBundleRecordText("dist/index.mjs")).toThrow(/absolute/);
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

// [LAW:verifiable-goals] Probe the command through a real shell with the
// same settings and wrappers an agent will use.
describe("checking the configured statusline against the installed runtime", () => {
  test("identifies the effective settings and the client they run", async () => {
    const { root, world, userFile } = machine();
    const { bundle, client } = checkoutClient(root, "checkout");
    writeJson(userFile, running(shellWord(client)));
    const outcome = await checkConfiguredClients(bundle, world);
    expect(outcome).toMatchObject([{ check: { kind: "verified", bundle } }]);
    expect(statusLineReport(outcome)).toBe(
      `Claude Code is configured to use ${bundle}\n  User settings  ${userFile}\n`,
    );
  });

  test.each([
    [
      "a wrapper with its own environment",
      (client: string) => `env FOO=1 ${client} --x`,
    ],
    ["a pipeline", (client: string) => `cat /dev/null | ${client}`],
  ])("through %s", async (_name, command) => {
    const { root, world, userFile } = machine();
    const { bundle, client } = checkoutClient(root, "checkout");
    writeJson(userFile, running(command(client)));
    expect(claudes(await checkConfiguredClients(bundle, world)).kind).toBe("verified");
  });

  // The macOS install path has a space in it, and install writes the command
  // quoted (shellWord); the shell has to read it back as one word.
  test("through a quoted path with a space in it, as install writes one", async () => {
    const { root, world, userFile } = machine();
    const { bundle, client } = checkoutClient(
      root,
      "Application Support/CCCandybar",
    );
    writeJson(userFile, running(shellWord(client)));
    expect(claudes(await checkConfiguredClients(bundle, world)).kind).toBe("verified");
  });

  test("through a launcher script, reached directly or through a symlink", async () => {
    const { root, world, userFile } = machine();
    const { bundle, client } = checkoutClient(root, "checkout");
    const launcher = script(
      path.join(root, "dotfiles", "candybar"),
      `exec ${singleQuoted(client)} "$@"`,
    );
    writeJson(userFile, running(launcher));
    expect(claudes(await checkConfiguredClients(bundle, world)).kind).toBe("verified");

    const linked = path.join(root, "bin-dir", "candybar");
    fs.mkdirSync(path.dirname(linked));
    fs.symlinkSync(launcher, linked);
    writeJson(userFile, running(linked));
    expect(claudes(await checkConfiguredClients(bundle, world)).kind).toBe("verified");
  });

  test("a symlinked installation is identified by its real path", async () => {
    const { root, world, userFile } = machine();
    const { bundle } = checkoutClient(root, "real");
    fs.symlinkSync(path.join(root, "real"), path.join(root, "link"));
    writeJson(userFile, running(path.join(root, "link", "bin", "cc-candybar")));
    const linkedBundle = path.join(root, "link", "dist", "index.mjs");
    expect(claudes(await checkConfiguredClients(linkedBundle, world)).kind).toBe("verified");
  });

  test("a client reaching a nested checkout is a mismatch even when paths have a common prefix", async () => {
    const { root, world, userFile } = machine();
    const { bundle, client } = checkoutClient(root, "checkout");
    const worktree = bundleIn(root, "checkout/.claude/worktrees/w");
    writeJson(userFile, running(client));
    const outcome = await checkConfiguredClients(worktree, world);
    expect(verificationFailed(outcome)).toBe(true);

    expect(statusLineReport(outcome)).toBe(
      `The Claude Code statusline points to a different bundle.\n  Installed  ${worktree}\n  Reported   ${bundle}\n  Command    ${client}\n  User settings  ${userFile}\n`,
    );
  });

  test.each([
    ["prints something else", "echo hello", 'printed "hello"'],
    ["fails", "echo nope >&2; exit 3", "exited with code 3: nope"],
    [
      "names a directory",
      `printf %s ${singleQuoted(printedBundle("/"))}`,
      "named /, which is not a readable file",
    ],
    [
      "names a bundle that is not there",
      `printf %s ${singleQuoted(printedBundle("/gone/dist/index.mjs"))}`,
      "named /gone/dist/index.mjs, which is not there",
    ],
  ])(
    "a statusline that %s does not say which bundle it runs, and fails",
    async (_name, command, why) => {
      const { root, world, userFile } = machine();
      const bundle = bundleIn(root, "checkout");
      writeJson(userFile, running(command));
      const outcome = await checkConfiguredClients(bundle, world);
      expect(verificationFailed(outcome)).toBe(true);
      expect(statusLineReport(outcome)).toBe(
        `Could not verify the Claude Code statusline.\n  User settings  ${userFile}\n  Command   ${command}\n  Reason    ${why}\n`,
      );
    },
  );

  // How the command ended is only the reason there is no answer.
  test("a statusline that never answers does not say which bundle it runs, and fails", async () => {
    const { root, world, userFile } = machine();
    const { bundle, client } = checkoutClient(root, "checkout");
    writeJson(userFile, running(client));
    const unanswering: RecordWorld = {
      ...world,
      launcher: {
        launch: async (opts) =>
          opts.category === "install.statusline"
            ? {
                ok: false,
                reason: "timeout",
                error: "timed out after 10000ms",
                stdout: "",
                stderr: "",
                exitCode: null,
                signal: "SIGKILL",
              }
            : world.launcher.launch(opts),
      },
    };
    const outcome = await checkConfiguredClients(bundle, unanswering);
    expect(verificationFailed(outcome)).toBe(true);
    expect(statusLineReport(outcome)).toBe(
      `Could not verify the Claude Code statusline.\n  User settings  ${userFile}\n  Command   ${client}\n  Reason    timed out after 10000ms\n`,
    );
  });

  // [LAW:verifiable-goals] The question's bound ends the whole command, so a
  // statusline that hangs leaves nothing it started running. The launch's
  // clock is held until the command's process is up, so the bound ends a
  // process that exists.
  test("a statusline that starts a process and hangs times out, and leaves nothing it started running", async () => {
    await using started = await heldGrandchild();
    const clock = heldClock(new Date());
    const { root, world, userFile } = machine(clock);
    writeJson(userFile, running(started.command));
    const asking = checkConfiguredClients(bundleIn(root, "checkout"), world);
    await started.started();
    // The statusline has installed its deadline and its descendant is alive.
    // The command deadline's instant is run where its launcher scheduled it,
    // together with what that instant queued.
    expect(clock.advanceNext(Infinity)).toBe(true);
    clock.advance(0);
    const outcome = await testAnswer(asking, "the timed-out statusline command to finish");
    expect(verificationFailed(outcome)).toBe(true);
    expect(statusLineReport(outcome)).toMatch(
      /Reason    timed out after .+\n$/,
    );
    await started.ended();
  });

  // A wrapper can fail, or hang until it is ended, after its client has
  // answered; the answer is still the client's.
  test("a client that answered is heard though the command around it then fails or is ended", async () => {
    const { root, world, userFile } = machine();
    const { bundle, client } = checkoutClient(root, "checkout");
    writeJson(userFile, running(`${client}; exit 1`));
    expect(claudes(await checkConfiguredClients(bundle, world)).kind).toBe("verified");

    writeJson(userFile, running(client));
    const endedAfterAnswering: RecordWorld = {
      ...world,
      launcher: {
        launch: async (opts) => {
          const r = await world.launcher.launch(opts);
          return opts.category === "install.statusline"
            ? {
                ok: false,
                reason: "timeout",
                error: "timed out after 10000ms",
                stdout: r.stdout,
                stderr: "",
                exitCode: null,
                signal: "SIGTERM",
              }
            : r;
        },
      },
    };
    expect(claudes(await checkConfiguredClients(bundle, endedAfterAnswering)).kind).toBe(
      "verified",
    );
  });

  test.each([
    ["no statusLine", {}],
    ["a statusLine with no command", { statusLine: { type: "command" } }],
    ["a blank command", running("  ")],
  ])(
    "with %s, the report names the files checked",
    async (_name, settings) => {
      const { root, world, userFile, managedDir } = machine();
      writeJson(userFile, settings);
      const outcome = await checkConfiguredClients(bundleIn(root, "checkout"), world);
      expect(statusLineReport(outcome)).toBe(
        "statusLine" in settings
          ? `No statusline command is configured in ${userFile}.\n`
          : `No Claude Code statusline is configured in ${userFile} or ${managedDir}.\n`,
      );
    },
  );

  test("the settings env is laid over the environment the statusline runs in", async () => {
    const { root, world, userFile, managedDir } = machine();
    const { bundle } = checkoutClient(root, "checkout");
    writeJson(userFile, {
      env: { CHECKOUT: "/nowhere", BIN: "bin" },
      ...running(`"$CHECKOUT/$BIN/cc-candybar"`),
    });
    writeJson(path.join(managedDir, "managed-settings.json"), {
      env: { CHECKOUT: path.join(root, "checkout") },
    });
    expect(claudes(await checkConfiguredClients(bundle, world)).kind).toBe("verified");
  });

  describe("managed settings over the user's", () => {
    test("a managed statusLine runs in place of the user's", async () => {
      const { root, world, userFile, managedDir } = machine();
      const user = checkoutClient(root, "user");
      const managed = checkoutClient(root, "managed-checkout");
      writeJson(userFile, running(user.client));
      writeJson(
        path.join(managedDir, "managed-settings.json"),
        running(managed.client),
      );
      expect(claudes(await checkConfiguredClients(user.bundle, world)).kind).toBe(
        "mismatch",
      );
      expect(claudes(await checkConfiguredClients(managed.bundle, world)).kind).toBe(
        "verified",
      );
    });

    test("a zero-byte managed base lets the user's statusline be verified", async () => {
      const { root, world, userFile, managedDir } = machine();
      const { bundle, client } = checkoutClient(root, "checkout");
      writeJson(userFile, running(client));
      fs.mkdirSync(managedDir);
      const managed = path.join(managedDir, "managed-settings.json");
      fs.writeFileSync(managed, "");
      expect(claudes(await checkConfiguredClients(bundle, world)).kind).toBe("verified");
      expect(fs.readFileSync(managed, "utf8")).toBe("");
    });

    test("the managed files merge in order, each visible drop-in over the base, key by key", async () => {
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
      fs.writeFileSync(path.join(dropIns, "50-empty.json"), "");
      expect(claudes(await checkConfiguredClients(later.bundle, world)).kind).toBe(
        "verified",
      );
    });

    // A blank command is set, so a later drop-in's blank replaces the base's
    // command, as an absent one does not.
    test("a blank command in a later drop-in replaces the command before it", async () => {
      const { root, world, managedDir } = machine();
      const { bundle, client } = checkoutClient(root, "checkout");
      writeJson(
        path.join(managedDir, "managed-settings.json"),
        running(client),
      );
      const off = path.join(managedDir, "managed-settings.d", "50-off.json");
      writeJson(off, running(""));
      const outcome = await checkConfiguredClients(bundle, world);
      expect(statusLineReport(outcome)).toBe(
        `No statusline command is configured in ${off}.\n`,
      );
    });

    // The managed statusLine wins whole, so the user's command does not run,
    // and the message names the file that won.
    test("a managed statusLine with no command names no command, saying which file", async () => {
      const { root, world, userFile, managedDir } = machine();
      const { bundle, client } = checkoutClient(root, "checkout");
      writeJson(userFile, running(client));
      const managed = path.join(managedDir, "managed-settings.json");
      writeJson(managed, { statusLine: { refreshInterval: 2 } });
      const outcome = await checkConfiguredClients(bundle, world);
      expect(statusLineReport(outcome)).toBe(
        `No statusline command is configured in ${managed}.\n`,
      );
    });

    test("malformed nonempty managed JSON refuses, naming the file", async () => {
      const { root, world, userFile, managedDir } = machine();
      const { bundle, client } = checkoutClient(root, "checkout");
      writeJson(userFile, running(client));
      fs.mkdirSync(managedDir);
      const broken = path.join(managedDir, "managed-settings.json");
      fs.writeFileSync(broken, "{");
      await expect(checkConfiguredClients(bundle, world)).rejects.toThrow(`cannot read ${broken}:`);
    });

    test("an invalid managed env refuses, naming the file", async () => {
      const { root, world, userFile, managedDir } = machine();
      const { bundle, client } = checkoutClient(root, "checkout");
      writeJson(userFile, running(client));
      const broken = path.join(managedDir, "managed-settings.json");
      writeJson(broken, { env: { N: 1 } });
      await expect(checkConfiguredClients(bundle, world)).rejects.toThrow(
        `cannot read ${broken}: env.N is 1, not a string`,
      );
    });
  });
});

describe("the question a cc-candybar entry answers", () => {
  // The answering side of the Rust routing test: asked with a command line a
  // statusline carries and nothing on stdin, the entry names the file it
  // runs, in the one form the asker reads. `--version` stands for any
  // argument the entry would otherwise act on.
  test.each([[[]], [["--config", "/x.json5"]], [["--version"]]])(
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
      expect(parseBundleAnswer(r.stdout)).toEqual({
        kind: "named",
        bundle: entry,
      });
    },
  );

  test.each([
    ["nothing", "", "printed nothing"],
    ["an unmarked path", "/a/dist/index.mjs\n", 'printed "/a/dist/index.mjs"'],
    [
      "an answer that does not start its line",
      `  ${printedBundle("/a/dist/index.mjs")}`,
      'printed "  cc-candybar bundle /a/dist/index.mjs"',
    ],
    [
      "a relative path",
      printedBundle("dist/index.mjs"),
      'named "dist/index.mjs", which is not an absolute path',
    ],
    [
      "a bar after the answer",
      `${printedBundle("/a/dist/index.mjs")}more\n`,
      'printed more after its answer: "more"',
    ],
  ])("%s is no answer, and says what it was", (_name, stdout, why) => {
    expect(parseBundleAnswer(stdout)).toEqual({ kind: "unanswered", why });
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
