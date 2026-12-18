// candybar-animation-wbxz.2yl.gnp — lane B starts from one variable and
// `claude`: BUN_OPTIONS preloads src/attach-preload.ts inside Claude Code,
// which replaces the process with the attach launcher. The exec itself runs
// only under Bun (measured live; see the ticket); these pin the decision.

import { execFileSync } from "node:child_process";
import { HOST } from "../../scripts/lib/host";
import path from "node:path";
import {
  ATTACH_BUN,
  CHILD_BUN_ENV,
  attachCommandLine,
  attachLauncherOf,
  attachPreloadOf,
  bunSupervisorOf,
  preloadOption,
} from "../../src/attach-launcher";
import { stableAttachPreload } from "../../src/install";
import {
  bunWords,
  planExec,
  withoutPreload,
  type PreloadFacts,
} from "../../src/attach-preload";
import { executableOn } from "../../src/path-search";

const DIST = "/opt/cc candybar/dist";
const SELF = attachPreloadOf(path.join(DIST, "index.mjs"));
const CLAUDE = "/home/u/.local/share/claude/versions/2.1.289";

const facts = (over: Partial<PreloadFacts> = {}): PreloadFacts => ({
  self: SELF,
  executable: CLAUDE,
  cwd: () => "/my project",
  argv: ["bun", "/$bunfs/root/cli", "--resume", "abc", "--model", "opus"],
  env: {
    PATH: "relative/bin:/usr/local/bin:/usr/bin",
    HOME: "/home/u",
    BUN_OPTIONS: preloadOption(SELF),
  },
  exists: (f) => f === attachLauncherOf(SELF),
  isExecutable: (f) => f === "/usr/local/bin/node" || f === "relative/bin/node",
  canonical: (f) => path.resolve(f),
  runProbe: () => { throw new Error("unexpected Bun probe"); },
  ...over,
});

test("a preload path is written for Bun with each space and backslash escaped", () => {
  expect(preloadOption("/opt/cc candybar/a\\b.js")).toBe(
    "--preload /opt/cc\\ candybar/a\\\\b.js",
  );
});

describe("the attach preload", () => {
  test.each([
    [{}, ["FORCE_HYPERLINK=1"]],
    [{ FORCE_HYPERLINK: "0" }, ["FORCE_HYPERLINK=0"]],
    [{ TERM_PROGRAM: "tmux", TMUX_PANE: "%9" }, ["TERM_PROGRAM=tmux", "TMUX_PANE=%9"]],
  ] as const)("a Juiced restart keeps links without changing the terminal supplied by %j", (terminal, expected) => {
    const plan = planExec(facts({
      env: { PATH: "/usr/local/bin", CC_CANDYBAR_LAUNCH_ID: "click", ...terminal },
    }));
    expect(plan.kind === "exec" && plan.env).toEqual([
      "PATH=/usr/local/bin", "CC_CANDYBAR_LAUNCH_ID=click", ...expected,
    ]);
  });

  const bun = "/opt/bun 1.4/bin/bun";
  const bunFacts = (env: PreloadFacts["env"]): PreloadFacts => facts({
    env: { [ATTACH_BUN]: bun, ...env },
    exists: (file) => file === bunSupervisorOf(SELF),
    isExecutable: (file) => file === bun,
    runProbe: () => "cc-candybar:ok\n",
  });

  test("execs the selected Bun and keeps child startup options out of the supervisor", () => {
    const childOptions = "--smol -r /my/preload.cjs";
    const input = bunFacts({
      BUN_OPTIONS: `${preloadOption(SELF)} ${childOptions}`,
      BUN_BE_BUN: "1",
      BUN_INSPECT_CONNECT_TO: "/my/socket",
    });
    expect(planExec(input)).toEqual({
      kind: "exec",
      file: bun,
      argv: [bun, "--cwd=/", "--no-env-file", "--config=/dev/null", bunSupervisorOf(SELF), CLAUDE, ...input.argv.slice(2)],
      env: [
        `${ATTACH_BUN}=${bun}`,
        `${CHILD_BUN_ENV}=${JSON.stringify({ cwd: "/my project", env: { BUN_OPTIONS: childOptions, BUN_INSPECT_CONNECT_TO: "/my/socket" } })}`,
      ],
    });
  });

  test.each(["", "bin/bun", "/missing/bun", CLAUDE])("refuses an unusable standalone Bun path %j", (file) => {
    const input = bunFacts({ [ATTACH_BUN]: file, PATH: "/usr/local/bin" });
    expect(planExec({ ...input, isExecutable: (p) => p === CLAUDE || p === "/usr/local/bin/node" })).toEqual({
      kind: "refused", why: expect.stringContaining(ATTACH_BUN),
    });
  });

  test("an executable that silently accepts all arguments cannot replace Claude", () => {
    const file = "/usr/bin/true";
    const input = bunFacts({ [ATTACH_BUN]: file });
    expect(planExec({ ...input, isExecutable: (p) => p === file,
      runProbe: ([binary, ...args]) => execFileSync(binary!, args, {encoding: "utf8", env: {}}),
    })).toEqual({
      kind: "refused", why: expect.stringContaining(file),
    });
  });

  test("reports the detected version of an older Bun", () => {
    expect(planExec({ ...bunFacts({}), runProbe: () => "cc-candybar:old:1.2.23\n" })).toEqual({
      kind: "refused", why: expect.stringContaining("running 1.2.23"),
    });
  });

  test.each(["--version", "-v", "--help", "-h"])("%s completes in the original process", (flag) => {
    const input = facts({ argv: ["bun", "/$bunfs/root/cli", flag], exists: () => false });
    expect(planExec(input)).toEqual({ kind: "stock", bunOptions: null });
  });

  test("a flag in user text does not bypass the launcher", () => {
    expect(planExec(facts({ argv: ["bun", "/$bunfs/root/cli", "--", "--help"] })).kind).toBe("exec");
  });

  test("execs the launcher beside it on this binary, with every argument the user typed", () => {
    const plan = planExec(facts());
    expect(plan).toEqual({
      kind: "exec",
      file: "/usr/local/bin/node",
      argv: [
        "/usr/local/bin/node",
        path.join(DIST, "cc-extra", "src", "bun-attach.js"),
        CLAUDE,
        "--resume",
        "abc",
        "--model",
        "opus",
      ],
      env: ["PATH=relative/bin:/usr/local/bin:/usr/bin", "HOME=/home/u"],
    });
  });

  test("takes itself out of BUN_OPTIONS, so no Bun process the session starts runs it again", () => {
    const other = "--smol";
    const plan = planExec(
      facts({
        env: {
          PATH: "/usr/local/bin",
          BUN_OPTIONS: `${other} ${preloadOption(SELF)} -r /x/mine.js`,
        },
      }),
    );
    expect(plan.kind === "exec" && plan.env).toEqual([
      "PATH=/usr/local/bin",
      "BUN_OPTIONS=--smol -r /x/mine.js",
    ]);
    // `--preload=` keeps a backslash (measured), so Bun reads it only for a
    // path with no space.
    const plain = "/opt/cc-candybar/dist/attach-preload.cjs";
    const is = (self: string) => (f: string) => f === self;
    expect(withoutPreload(`--preload=${plain}`, is(plain))).toBeNull();
    expect(withoutPreload(preloadOption(SELF).replace("--preload", "-r"), is(SELF))).toBeNull();
  });

  test("every other word reaches the session with the bytes it was typed with", () => {
    // `--preload=` keeps its backslash, so rewriting the word would name
    // another file.
    expect(
      withoutPreload(`--preload=/x\\y.js  -r /a\\ b.js ${preloadOption(SELF)}`, (f) => f === SELF),
    ).toBe("--preload=/x\\y.js -r /a\\ b.js");
  });

  test("knows itself through a link, as Bun hands it over resolved", () => {
    const typed = "/tmp/cc/dist/attach-preload.cjs";
    const loaded = "/private/tmp/cc/dist/attach-preload.cjs";
    const plan = planExec(
      facts({
        self: loaded,
        exists: (f) => f === attachLauncherOf(loaded),
        canonical: (f) => f.replace(/^\/tmp\//, "/private/tmp/"),
        env: { PATH: "/usr/local/bin", BUN_OPTIONS: `--preload ${typed}` },
      }),
    );
    expect(plan.kind === "exec" && plan.env).toEqual(["PATH=/usr/local/bin"]);
  });

  test("starts nothing in place of a process that is not a Bun-compiled Claude Code", () => {
    // An exported BUN_OPTIONS reaches `bun install` too.
    expect(
      planExec(facts({ executable: "/u/.bun/bin/bun", argv: ["/u/.bun/bin/bun", "install"] })),
    ).toEqual({
      kind: "refused",
      why: expect.stringContaining("/u/.bun/bin/bun is not a Bun-compiled Claude Code"),
    });
  });

  test("refuses a `node` on PATH that is Bun", () => {
    expect(
      planExec(
        facts({
          canonical: (f) => (f === "/usr/local/bin/node" ? "/u/.bun/bin/bun" : f),
        }),
      ),
    ).toEqual({
      kind: "refused",
      why: "the `node` on PATH (/usr/local/bin/node) is Bun; set CC_CANDYBAR_BUN to the standalone Bun executable",
    });
  });

  test("refuses, saying why, when there is no launcher beside it or no node on PATH", () => {
    expect(planExec(facts({ exists: () => false }))).toEqual({
      kind: "refused",
      why: expect.stringContaining(`attach launcher is not at ${attachLauncherOf(SELF)}`),
    });
    expect(
      planExec(facts({ env: { PATH: "relative/bin:/nowhere" } })),
    ).toEqual({ kind: "refused", why: expect.stringContaining("no `node` on PATH") });
  });

  test("finds node only in absolute PATH entries, first first", () => {
    const has = new Set(["/a/node", "/b/node", "rel/node"]);
    expect(executableOn("node", "rel:/b:/a", (f) => has.has(f))).toBe("/b/node");
    expect(executableOn("node", undefined, () => true)).toBeNull();
  });

  test("reads BUN_OPTIONS as Bun does: whitespace splits, a backslash keeps the next character", () => {
    expect(bunWords("  --preload /a\\ b/x.js\t-r  /c\\\\d ")).toEqual([
      { text: "--preload", raw: "--preload" },
      { text: "/a b/x.js", raw: "/a\\ b/x.js" },
      { text: "-r", raw: "-r" },
      { text: "/c\\d", raw: "/c\\\\d" },
    ]);
  });

  // `claude`, typed in `/` with nothing else on it.
  const BARE_CLAUDE = { dir: "/", env: [], program: "claude", args: [] };

  test("the line a user types gives Bun the preload's path, whatever it holds", () => {
    for (const preload of [
      "/Users/u/code/cc-candybar/dist/attach-preload.cjs",
      "/Users/u/Library/Application Support/CCCandybar/dist/attach-preload.cjs",
      "/tmp/it's here/attach-preload.cjs",
    ]) {
      const line = attachCommandLine(preload, BARE_CLAUDE);
      expect(line.endsWith(" claude")).toBe(true);
      const assignment = line.slice(0, -" claude".length);
      const value = execFileSync(
        "sh",
        ["-c", `${assignment} sh -c 'printf %s "$BUN_OPTIONS"'`],
        { encoding: "utf8" },
      );
      expect(bunWords(value).map((w) => w.text)).toEqual(["--preload", preload]);
    }
    expect(attachCommandLine("/Users/u/code/cc-candybar/dist/attach-preload.cjs", BARE_CLAUDE)).toBe(
      "cd / && BUN_OPTIONS='--preload /Users/u/code/cc-candybar/dist/attach-preload.cjs' claude",
    );
  });

  test("the line --help prints names a preload that outlives an upgrade", () => {
    const root = path.resolve(__dirname, "../..");
    // A checkout's own build…
    expect(stableAttachPreload(path.join(root, "src", "index.ts"), HOST, process.platform)).toBe(
      path.join(root, "dist", "attach-preload.cjs"),
    );
    // …else the staged runtime, never the package's store path.
    const store = "/u/pnpm/global/.pnpm/@promptctl+cc-candybar@1.0.0/node_modules/@promptctl/cc-candybar/dist/index.mjs";
    expect(stableAttachPreload(store, HOST, process.platform)).not.toContain("@1.0.0");
    expect(stableAttachPreload(store, HOST, process.platform).endsWith(path.join("dist", "attach-preload.cjs"))).toBe(true);
  });
});
