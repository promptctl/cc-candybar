import { randomBytes } from "node:crypto";
import {
  ObserverServer,
  editsHookTable,
  holdsObserverHook,
  observerHook,
} from "../../../src/daemon/tmux-observer-hooks";
import { readServer } from "../../../src/daemon/pane-visibility";
import {
  OWNER_CONTEXT,
  whyFailed,
  type Launcher,
} from "../../../src/proc/launcher";
import { spawn, execFileSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { throughout } from "../../../scripts/lib/until";
import { productionTmuxServerObserver } from "../../../src/daemon/tmux-server-observer";
import { serverObserverHookPrefix as prefix } from "../../../src/proc/tmux";
import { WORLD } from "../../helpers/host";
import { tmuxServer } from "../../helpers/private-tmux";
import {
  atTestEnd,
  eventually,
  testDir,
  untilTestEnds,
} from "../../helpers/test-end";

const bundle = path.resolve(__dirname, "../../../dist/index.mjs");
// [LAW:no-ambient-temporal-coupling] A guardian or the tmux server answers
// when the machine gets to it, so a wait on either ends at its answer or at its
// test's end, never at a budget, and names what it last saw.
function setup() {
  const dir = testDir("ccb-obs-");
  const server = tmuxServer(dir, { cols: 100, rows: 30 });
  const { run, socket } = server;
  const pidFile = path.join(dir, "guardian.pid");
  const entry = path.join(dir, "node");
  writeFileSync(
    entry,
    '#!/bin/sh\necho "$$" > "' +
      pidFile +
      '"\nexec "' +
      process.execPath +
      '" "$@"\n',
    { mode: 0o700 },
  );
  const observer = productionTmuxServerObserver(
    WORLD.launcher,
    [entry],
    bundle,
    dir,
  );
  const follows = new Set<() => void>();
  function follow() {
    const seen: string[] = [];
    const failures: string[] = [];
    const close = observer.observe(socket, {
      snapshot: (s) => seen.push(s),
      lost: (r) => failures.push(r),
    });
    follows.add(close);
    const next = async (predicate: (s: string) => boolean, what: string) => {
      await eventually(
        () => failures.length > 0 || seen.some(predicate),
        () => what + "; last snapshot: " + seen.at(-1),
      );
      expect(failures).toEqual([]);
      return seen.find(predicate)!;
    };
    return { seen, failures, close, next };
  }
  // Every hook table on the server: the global ones, and each session's,
  // window's and pane's own.
  const ids = (...list: string[]) =>
    run(...list)
      .trim()
      .split("\n");
  const hooks = () =>
    [
      ["-g"],
      ["-gw"],
      ...ids("list-sessions", "-F", "#{session_id}").map((id) => ["-t", id]),
      ...ids("list-windows", "-a", "-F", "#{window_id}").map((id) => [
        "-w",
        "-t",
        id,
      ]),
      ...ids("list-panes", "-a", "-F", "#{pane_id}").map((id) => [
        "-p",
        "-t",
        id,
      ]),
    ]
      .map((table) => run("show-hooks", ...table))
      .join("");
  let left: string[] = [];
  const gone = () =>
    eventually(
      () => {
        left = hooks().split("\n").filter(holdsObserverHook);
        return left.length === 0;
      },
      () => "observer hook retirement; left: " + left.join(" | "),
    );
  // Released before the server, which registered first: every observation
  // closes and its hooks retire while the server still answers.
  atTestEnd("the observations", async () => {
    for (const close of follows) close();
    await gone();
  });
  return {
    dir,
    server,
    run,
    follow,
    hooks,
    gone,
    pid: () => Number(readFileSync(pidFile, "utf8")),
  };
}

test("an unattached observer sees scoped edits, quiet pane exit, selections and zoom across sessions", async () => {
  const r = setup();
  r.run("new-session", "-d", "-s", "other", "cat");
  r.run(
    "set-hook",
    "-g",
    "after-select-window[42]",
    "set-option -s @user_global yes",
  );
  r.run(
    "set-hook",
    "-t",
    "other",
    "after-select-window[7]",
    "set-option -s @user_local yes",
  );
  const original = r.hooks();
  const source = r
    .run(
      "split-window",
      "-d",
      "-t",
      "other",
      "-P",
      "-F",
      "#{pane_id}",
      "read x",
    )
    .trim();
  const selected = r
    .run("new-window", "-d", "-t", "other", "-P", "-F", "#{pane_id}", "cat")
    .trim();
  const id = r
    .run("display-message", "-p", "-t", "other", "#{session_id}")
    .trim();
  const a = r.follow(),
    b = r.follow();
  const hasSource = (s: string) => s.includes("P " + source + " " + id + " 0");
  await Promise.all([
    a.next(hasSource, "first source"),
    b.next(hasSource, "second source"),
  ]);
  expect(r.run("list-clients")).toBe("");
  expect(
    r.run("display-message", "-p", "-t", "other", "#{session_attached}").trim(),
  ).toBe("0");
  a.close();
  r.run("select-window", "-t", selected);
  await b.next(
    (s) => s.includes("P " + selected + " " + id + " 0 1"),
    "other session selects its second window",
  );
  expect(r.run("show-options", "-sv", "@user_local").trim()).toBe("yes");
  r.run("select-window", "-t", source);
  r.run("resize-pane", "-Z", "-t", source);
  await b.next(
    (s) => s.includes("P " + source + " " + id + " 0 1 1 1"),
    "other session zooms the source",
  );
  r.run("set", "-t", "other", "mou", "on");
  await b.next(
    (s) => s.includes("P " + source + " " + id + " 0 1 1 1 1"),
    "mouse is active at source",
  );
  // A newly overriding table must include the observer before the next
  // natural exit. A user's local entry must remain after both leases retire.
  const scope = "pane-exited";
  r.run(
    "set-hook",
    "-p",
    "-t",
    source,
    scope + "[18]",
    "set-option -s @user_exit yes",
  );
  let table = "";
  await eventually(
    () => {
      table = r.run("show-hooks", "-p", "-t", source, scope);
      return table.includes(prefix);
    },
    () => "new overriding hook covered; table: " + table,
  );
  // Exercise the user's local entry while its pane is still a valid hook
  // target. Old tmux may resolve a natural pane-exited after removing it.
  r.run("set-hook", "-R", "-t", source, scope);
  expect(r.run("show-options", "-sv", "@user_exit").trim()).toBe("yes");
  const at = b.seen.length;
  r.run("send-keys", "-t", source, "x", "Enter");
  await eventually(
    () => b.seen.slice(at).some((s) => !hasSource(s)) || b.failures.length > 0,
    () =>
      "quiet source disappears; real=" +
      r.run("list-panes", "-a", "-F", "#{pane_id} #{pane_dead}") +
      "; snapshots=" +
      JSON.stringify(b.seen.slice(at)) +
      "; failed=" +
      b.failures,
  );
  expect(b.failures).toEqual([]);
  b.close();
  await r.gone();
  expect(r.hooks()).toBe(original);
  expect(r.run("list-clients")).toBe("");
}, 25000);

// Two guardians meet on a server when one starts while another installs or
// retires. A peer's hook-table edit can land after an observer's read has
// cleared its dirty bit and before the read ends, because the read is one tmux
// program. A hook on the read's E line, after its rows and still inside the
// read, holds it there and opens the peer's edit, which waits already
// connected. The edit's client then switches the window and releases the read.
// The held rows predate the switch, so the current state shows only if the
// observer discards that read and reads again. Each program is sent as
// `source-file -`, which tmux reads to its end and parses before it runs any
// of it, so while the read is held the peer's remaining commands run in the
// server alone, with no process started.
test.each(["installs", "retires"] as const)(
  "an observer whose first read is crossed by a peer that %s publishes the current state",
  async (crossing) => {
    const r = setup();
    const parked = "ccb_test_parked",
      cross = "ccb_test_cross",
      released = "ccb_test_release";
    const signal = (channel: string) => r.run("wait-for", "-S", channel);
    r.run(
      "set-hook",
      "-g",
      "after-display-message[1]",
      "if-shell -F '#{&&:#{@ccb_test_gate},#{m:E *,#{hook_argument_0}}}' " +
        `{ set-option -su @ccb_test_gate ; wait-for -S ${cross} ; wait-for ${released} }`,
    );
    const sid = r.run("display-message", "-p", "#{session_id}").trim();
    const other = r
      .run("new-window", "-d", "-P", "-F", "#{pane_id}", "cat")
      .trim();
    const current = (s: string) =>
      s.includes("P " + other + " " + sid + " 0 1");
    let parking: AbortSignal | undefined;
    const launcher: Launcher = {
      ...WORLD.launcher,
      launch: (opts) => {
        const ended = parking;
        if (
          ended === undefined ||
          typeof opts.stdinInput !== "string" ||
          !editsHookTable(opts.stdinInput)
        )
          return WORLD.launcher.launch(opts);
        parking = undefined;
        // [LAW:no-ambient-temporal-coupling] Channels order the crossing. The
        // parked edit waits on the observer's guardian, which the machine
        // paces, so it ends at its answer or its test's end, never at a timer.
        return WORLD.launcher.launch({
          ...opts,
          timeoutMs: undefined,
          signal: ended,
          stdinInput: [
            `wait-for -S ${parked}`,
            `wait-for ${cross}`,
            opts.stdinInput,
            `select-window -t ${other}`,
            `wait-for -S ${released}`,
          ].join("\n"),
        });
      },
    };
    const peer = new ObserverServer(
      launcher,
      r.server.socket,
      randomBytes(16).toString("hex"),
      r.run("display-message", "-p", "#{pid}").trim(),
    );
    const peerHooked = () => r.hooks().includes(observerHook(peer.token));
    let edit: Promise<void> | undefined;
    // [LAW:single-enforcer] One release, in the one order it needs: nothing
    // stays parked or held, the peer's edit settles even when the server
    // refuses a signal, and only then does the peer retire.
    atTestEnd("the peer observer", async () => {
      parking = undefined;
      try {
        signal(cross);
        signal(released);
      } finally {
        await Promise.allSettled([edit]);
      }
      await peer.retire();
    });
    if (crossing === "retires") {
      await peer.arm();
      expect(peerHooked()).toBe(true);
    }
    const editing = untilTestEnds((ended) => {
      parking = ended;
      return crossing === "installs" ? peer.arm() : peer.retire();
    }, "the peer's edit inside the observer's first read");
    edit = editing;
    // An edit that fails before it parks ends this wait with its own error.
    await untilTestEnds(async (ended) => {
      const heard = await Promise.race([
        WORLD.launcher.launch({
          ...OWNER_CONTEXT,
          bin: "tmux",
          args: ["-S", r.server.socket, "wait-for", parked],
          signal: ended,
          category: "tmux",
        }),
        editing.then(() => {
          throw new Error("the peer's edit ended before it parked");
        }),
      ]);
      if (!heard.ok) throw new Error(whyFailed(heard));
    }, "the peer's edit parked before the observer starts");
    r.run("set-option", "-s", "@ccb_test_gate", "1");
    const b = r.follow();
    // Only the gate opens the edit, so its end means it ran inside the read.
    await editing;
    expect(peerHooked()).toBe(crossing === "installs");
    await b.next(current, "held observer's first publication");
    expect(b.seen.filter((s) => !current(s))).toEqual([]);
  },
  20000,
);

test("a killed guardian's existing hooks retire through its host", async () => {
  const r = setup();
  const original = r.hooks();
  const f = r.follow();
  await f.next((s) => s.includes("P "), "attached private observer");
  expect(r.hooks()).toContain(prefix);
  process.kill(r.pid(), "SIGKILL");
  await eventually(
    () => f.failures.length > 0,
    () => "guardian loss reaches host; last snapshot: " + f.seen.at(-1),
  );
  await r.gone();
  expect(r.hooks()).toBe(original);
}, 15000);

test("SIGKILL of the host restores the server's original hooks and client count", async () => {
  const r = setup();
  const child = spawn(
    process.execPath,
    [
      "--import",
      "tsx",
      path.resolve(__dirname, "../../fixtures/tmux-observer-host.ts"),
      r.server.socket,
      bundle,
      r.dir,
    ],
    { stdio: ["pipe", "pipe", "pipe"] },
  );
  atTestEnd("the observer host", () => child.kill());
  const original = r.hooks();
  const ready = new Promise<void>((resolve, reject) => {
    child.stdout.once("data", () => resolve());
    child.once("error", reject);
    child.once("exit", () =>
      reject(new Error("host exited before its first snapshot")),
    );
  });
  await ready;
  expect(r.hooks()).toContain(prefix);
  child.kill("SIGKILL");
  await r.gone();
  expect(r.hooks()).toBe(original);
  expect(r.run("list-clients")).toBe("");
}, 15000);

function heldCommand(dir: string, pattern: string) {
  const native = execFileSync("/bin/sh", ["-c", "command -v tmux"], {
    encoding: "utf8",
  }).trim();
  const ready = path.join(dir, "held"),
    permit = path.join(dir, "release"),
    arm = path.join(dir, "hold-next");
  const log = path.join(dir, "observer-wire");
  const bin = path.join(dir, "tmux");
  writeFileSync(
    bin,
    `#!/bin/sh
echo "$*" >> "${dir}/tmux-calls"
case "$*" in
  *"source-file -")
    body=$(cat)
    result="${dir}/output.$$"
    printf '%s\\n' "$body" | "${native}" "$@" >"$result"
    status=$?
    case "$body" in
      *"${pattern}"*)
        if mv "${arm}" "${arm}.claimed" 2>/dev/null; then
          cp "$result" "${ready}.tmp" && mv "${ready}.tmp" "${ready}"
          # A real tmux command has already completed. Its client still holds
          # the response, so no ownership decision can use this result yet.
          read answer < "${permit}"
        fi ;;
    esac
    cat "$result" >> "${log}"
    cat "$result"
    rm -f "$result"
    exit "$status" ;;
  *"wait-for ccb_observer_"*) echo $$ >"${dir}/waiter.pid" ;;
esac
exec "${native}" "$@"
`,
    { mode: 0o700 },
  );
  execFileSync("mkfifo", [permit]);
  return {
    ready,
    arm: () => writeFileSync(arm, ""),
    open: () => writeFileSync(permit, "release\n"),
    launcher: {
      ...WORLD.launcher,
      launchDetachedSync: (
        opts: Parameters<typeof WORLD.launcher.launchDetachedSync>[0],
      ) =>
        WORLD.launcher.launchDetachedSync({
          ...opts,
          envOverlay: {
            ...opts.envOverlay,
            PATH: dir + ":" + process.env.PATH,
          },
        }),
    },
    log,
  };
}

test("an event arriving while a snapshot is in flight cannot publish the old result", async () => {
  const r = setup();
  const held = heldCommand(r.dir, "B #{pid}");
  const seen: string[] = [];
  const lost: string[] = [];
  const stop = productionTmuxServerObserver(
    held.launcher,
    [process.execPath],
    bundle,
    r.dir,
  ).observe(r.server.socket, {
    snapshot: (s) => seen.push(s),
    lost: (r) => lost.push(r),
  });
  atTestEnd("the held observation", stop);
  const sid = r.run("display-message", "-p", "#{session_id}").trim();
  const other = r
    .run("new-window", "-d", "-P", "-F", "#{pane_id}", "cat")
    .trim();
  await eventually(
    () => seen.some((s) => s.includes("P " + other + " " + sid + " 0 0")),
    () => "initial visibility; last snapshot: " + seen.at(-1),
  );
  held.arm();
  r.run("select-window", "-t", other);
  await eventually(
    () => existsSync(held.ready),
    () => "old visibility response held after server read; lost: " + lost,
  );
  expect(readFileSync(held.ready, "utf8")).toContain(
    "P " + other + " " + sid + " 0 1",
  );
  const count = seen.length;
  r.run("select-window", "-t", r.server.pane);
  held.open();
  await eventually(
    () => seen.length > count || lost.length > 0,
    () => "fresh visibility after release; last snapshot: " + seen.at(-1),
  );
  expect(lost).toEqual([]);
  expect(
    seen
      .slice(count)
      .every((s) => s.includes("P " + other + " " + sid + " 0 0")),
  ).toBe(true);
  // A private producer writes into an observed actual pane. A later mouse
  // change proves the observer remains live after the bytes were produced.
  const marker = "CANDYBAR_TEST_TERMINAL_BYTES";
  const done = path.join(r.dir, "produced");
  r.run(
    "split-window",
    "-d",
    `i=0; while [ $i -lt 3000 ]; do echo ${marker}; i=$((i+1)); done; touch '${done}'; exec cat`,
  );
  await eventually(() => existsSync(done), "private output producer finished");
  const before = seen.length;
  r.run("set-option", "-g", "mouse", "on");
  await eventually(
    () => seen.length > before,
    () =>
      "observer responds after pane output; last snapshot: " +
      seen.at(-1) +
      "; lost: " +
      lost,
  );
  const wire = readFileSync(held.log, "utf8");
  expect(wire).toContain("B ");
  expect(wire).not.toMatch(
    /CANDYBAR_TEST_TERMINAL_BYTES|%extended-output|%output/,
  );
  const pidFile = path.join(r.dir, "waiter.pid");
  let waiter = 0;
  let args = "";
  await eventually(
    () => {
      waiter = Number(readFileSync(pidFile, "utf8"));
      try {
        args = execFileSync("ps", ["-p", String(waiter), "-o", "args="], {
          encoding: "utf8",
        });
        return (
          args.includes(r.server.socket) &&
          args.includes("wait-for ccb_observer_")
        );
      } catch {
        return false;
      }
    },
    () =>
      "blocking waiter for this exact private socket; " +
      waiter +
      " runs: " +
      args,
  );
  const calls = path.join(r.dir, "tmux-calls"),
    idle = readFileSync(calls, "utf8");
  // Two former daemon polling periods and four pane periods elapse here.
  await throughout(
    () => readFileSync(calls, "utf8") === idle,
    "no tmux processes started while idle",
    2100,
  );
  process.kill(waiter, "SIGKILL");
  await eventually(
    () => lost.length > 0,
    () => "guardian reported waiter loss; last snapshot: " + seen.at(-1),
  );
  await r.gone();
}, 20000);

test("killing the guardian after hook installation and before its first frame cleans its partial registration", async () => {
  const r = setup(),
    held = heldCommand(r.dir, "'-qo'");
  const frames: string[] = [];
  const errors: string[] = [];
  held.arm();
  const stop = productionTmuxServerObserver(
    held.launcher,
    [path.join(r.dir, "node")],
    bundle,
    r.dir,
  ).observe(r.server.socket, {
    snapshot: (s) => frames.push(s),
    lost: (s) => errors.push(s),
  });
  atTestEnd("the held observation", stop);
  await eventually(
    () => existsSync(held.ready),
    () => "server committed the hook program; lost: " + errors,
  );
  expect(frames).toHaveLength(0);
  expect(r.hooks()).toContain(prefix);
  process.kill(r.pid(), "SIGKILL");
  await eventually(
    () => errors.length > 0,
    () => "host detects interrupted registration; frames: " + frames.length,
  );
  await r.gone();
  expect(r.run("show-options", "-s")).not.toContain(prefix);
}, 15000);

test("the addressed server publishes linked and grouped panes, break/join and real client attachment changes", async () => {
  const r = setup();
  const peers: ReturnType<typeof spawn>[] = [];
  atTestEnd("the peer clients", () => {
    for (const child of peers) child.kill();
  });
  r.run("new-session", "-d", "-s", "other", "cat");
  r.run("new-session", "-d", "-s", "group", "-t", "bar");
  const id = (name: string) =>
    r.run("display-message", "-p", "-t", name, "#{session_id}").trim();
  const bar = id("bar"),
    group = id("group"),
    other = id("other");
  const f = r.follow();
  const membership = (s: string, p: string, session: string) =>
    s.includes("P " + p + " " + session + " ");
  await f.next(
    (s) =>
      membership(s, r.server.pane, bar) && membership(s, r.server.pane, group),
    "group shares its window",
  );
  const apart = r
    .run("split-window", "-d", "-t", "bar", "-P", "-F", "#{pane_id}", "cat")
    .trim();
  await f.next(
    (s) => membership(s, apart, group),
    "split reaches grouped session",
  );
  r.run("break-pane", "-d", "-s", apart, "-t", "other:");
  await f.next(
    (s) => membership(s, apart, other) && !membership(s, apart, bar),
    "break moves pane to other session",
  );
  const target = r
    .run("display-message", "-p", "-t", "bar", "#{pane_id}")
    .trim();
  r.run("join-pane", "-d", "-s", apart, "-t", target);
  await f.next(
    (s) => membership(s, apart, bar) && !membership(s, apart, other),
    "join returns pane to bar",
  );
  const w = r
    .run("new-window", "-d", "-t", "other", "-P", "-F", "#{pane_id}", "cat")
    .trim();
  r.run("link-window", "-s", w, "-t", "bar:81");
  await f.next(
    (s) => [bar, group, other].every((sid) => membership(s, w, sid)),
    "all window memberships survive link",
  );
  const beforeUnlink = f.seen.length;
  r.run("unlink-window", "-t", "bar:81");
  await eventually(
    () =>
      f.seen
        .slice(beforeUnlink)
        .some(
          (s) =>
            membership(s, w, other) &&
            !membership(s, w, bar) &&
            !membership(s, w, group),
        ),
    () =>
      "unlink removes only grouped membership; last snapshot: " + f.seen.at(-1),
  );
  r.run("move-window", "-s", w, "-t", "bar:82");
  await f.next(
    (s) => membership(s, w, bar) && !membership(s, w, other),
    "moved window leaves original session",
  );

  const control = spawn(
    "tmux",
    ["-S", r.server.socket, "-C", "attach-session", "-t", "other"],
    { stdio: ["pipe", "ignore", "pipe"] },
  );
  peers.push(control);
  await f.next(
    (s) => s.includes("C " + other + " 1"),
    "third-party control client joins other",
  );
  // Another disposable tmux server supplies a real tty for an ordinary
  // client of the observed server. Its sole program exits on detach.
  const ttySocket = path.join(r.dir, "terminal.sock");
  execFileSync("tmux", [
    "-f",
    "/dev/null",
    "-S",
    ttySocket,
    "new-session",
    "-d",
    "-s",
    "terminal",
    "env",
    "-u",
    "TMUX",
    "tmux",
    "-S",
    r.server.socket,
    "attach-session",
    "-t",
    "bar",
  ]);
  await f.next(
    (s) => s.includes("C " + bar + " 0") && s.includes("C " + other + " 1"),
    "regular terminal and third-party control coexist",
  );
  const next = f.seen.length;
  r.run("detach-client", "-s", "bar");
  await eventually(
    () =>
      f.seen
        .slice(next)
        .some(
          (s) =>
            !s.includes("C " + bar + " 0") && s.includes("C " + other + " 1"),
        ),
    () => "only the regular terminal detached; last snapshot: " + f.seen.at(-1),
  );
  expect(f.failures).toEqual([]);
}, 25000);

// A window follower re-lays out on every read, so what moves cells on screen
// without changing topology must still wake one.
test("a client resize and a viewport pan wake a read that moves the layout; a status redraw does not wake one", async () => {
  const r = setup();
  const bar = r
    .run("display-message", "-p", "-t", "bar", "#{session_id}")
    .trim();
  // Another disposable tmux server supplies a real tty for an ordinary
  // client of the observed server, and resizing its window resizes that client.
  const terminal = tmuxServer(testDir("ccb-obs-terminal-"), {
    cols: 100,
    rows: 30,
  });
  terminal.run(
    "respawn-pane",
    "-k",
    "-t",
    terminal.pane,
    `env -u TMUX tmux -S ${r.server.socket} attach-session -t bar`,
  );
  const f = r.follow();
  await f.next((s) => s.includes("C " + bar + " 0"), "terminal attached");
  const client = r.run("list-clients", "-F", "#{client_name}").trim();
  const woken = (what: string) => {
    const before = f.seen.length;
    return eventually(() => f.seen.length > before, what);
  };
  let read = woken("a client resize wakes a read");
  terminal.run("resize-window", "-t", "bar", "-x", "90");
  await read;
  read = woken("a window larger than its client wakes a read");
  r.run("set-option", "-w", "-t", "bar", "window-size", "manual");
  r.run("resize-window", "-t", "bar", "-x", "200");
  await read;
  const quiet = f.seen.length;
  r.run("refresh-client", "-t", client, "-S");
  await throughout(
    () => f.seen.length === quiet,
    "a status redraw wakes no read",
    1000,
  );
  // What a follower lays out from, as the host compares it between reads.
  const layout = () => readServer(f.seen.at(-1)!).layout;
  const settled = layout();
  read = woken("an option set wakes a read");
  r.run("set-option", "-g", "@ccb-unrelated", "1");
  await read;
  expect(layout()).toBe(settled);
  read = woken("a viewport pan wakes a read");
  r.run("refresh-client", "-t", client, "-R", "10");
  await read;
  expect(layout()).not.toBe(settled);
  expect(f.failures).toEqual([]);
}, 20000);

test("a replaced server at the same socket requires a new observation", async () => {
  const r = setup();
  const first = r.follow();
  const pid = r.run("display-message", "-p", "#{pid}").trim();
  await first.next(
    (s) => s.startsWith("B " + pid + "\n"),
    "first server answers",
  );
  const ended = await r.server.kill();
  await eventually(
    () => first.failures.length > 0,
    () => "server loss reached subscriber; last snapshot: " + first.seen.at(-1),
  );
  const count = first.seen.length;
  ended.start();
  const fresh = r.follow();
  const next = r.run("display-message", "-p", "#{pid}").trim();
  expect(next).not.toBe(pid);
  await fresh.next(
    (s) =>
      s.startsWith("B " + next + "\n") && s.trimEnd().endsWith("E " + next),
    "replacement incarnation answers",
  );
  expect(first.seen).toHaveLength(count);
}, 15000);

test("replacing a hook and unsetting its local override preserves the user's exact configuration", async () => {
  const r = setup();
  const hook = "after-select-window",
    scope = "bar";
  r.run("set-hook", "-t", scope, hook + "[6]", "display-message prior");
  const f = r.follow();
  await f.next((s) => s.startsWith("B "), "hook discovery complete");
  const global = r
    .run("show-hooks", "-g", hook)
    .split("\n")
    .find((line) => line.includes(prefix));
  if (!global) throw new Error("missing managed global hook");
  const ref = global.split(" ")[0]!;
  const config = path.join(r.dir, "edit.conf");
  writeFileSync(
    config,
    [
      `set-hook -g '${ref}' 'display-message user-replaced'`,
      `set-hook -u -t '${scope}' '${hook}'`,
      `set-hook -t '${scope}' 'after-select-pane[7]' 'display-message new-override'`,
    ].join("\n") + "\n",
  );
  r.run("source-file", config);
  let table = "";
  await eventually(
    () => {
      table = r.run("show-hooks", "-t", scope, "after-select-pane");
      return table.includes(prefix);
    },
    () => "new local override adopted after source-file; table: " + table,
  );
  expect(r.run("show-hooks", "-t", scope, hook).trim()).toBe("");
  f.close();
  await r.gone();
  expect(r.run("show-hooks", "-g", ref).trim()).toBe(
    ref + " display-message user-replaced",
  );
  expect(r.run("show-hooks", "-t", scope, hook).trim()).toBe("");
  expect(r.run("show-hooks", "-t", scope, "after-select-pane").trim()).toBe(
    "after-select-pane[7] display-message new-override",
  );
}, 15000);

test("an unread registration returns from wait without a native signal", async () => {
  const r = setup();
  const token = randomBytes(16).toString("hex");
  const server = new ObserverServer(
    WORLD.launcher,
    r.server.socket,
    token,
    r.run("display-message", "-p", "#{pid}").trim(),
  );
  const lifetime = new AbortController();
  let waiting: Promise<void> | undefined;
  atTestEnd("the registered observer", async () => {
    lifetime.abort();
    await waiting?.catch(() => {});
    await server.retire();
  });
  await server.arm();
  // Registration starts dirty before the first native waiter exists.
  // A peer may install its own hooks during this first generation.
  expect((await server.pending()).dirty).toBe(true);
  let returned = false;
  waiting = server.wait(lifetime.signal).then(() => {
    returned = true;
  });
  await eventually(
    () => returned,
    "unread registration without a queued wait-for signal",
  );
  expect(await server.snapshot()).toContain("P " + r.server.pane + " ");
});

test.each(["direct", "sourced"])(
  "%s hook-table replacement recovers on the next independent pane event",
  async (mode) => {
    const r = setup();
    r.run("set", "-t", "bar", "mouse", "off");
    const other = r
      .run("split-window", "-d", "-t", "bar", "-P", "-F", "#{pane_id}", "cat")
      .trim();
    const a = r.follow();
    const pane = r.server.pane;
    const mouse = (s: string, on: boolean) =>
      s.split("\n").some((row) => {
        const fields = row.split(" ");
        return (
          fields[0] === "P" &&
          fields[1] === pane &&
          fields[7] === (on ? "1" : "0")
        );
      });
    await a.next((s) => mouse(s, false), "initial mouse off");
    const edits = [
      ["set-hook", "-g", "after-set-hook", "display-message installed"],
      ["set-hook", "-t", "bar", "after-set-option", "display-message changed"],
    ];
    if (mode === "direct") for (const command of edits) r.run(...command);
    else {
      const file = path.join(r.dir, "user-hooks.conf");
      writeFileSync(
        file,
        edits
          .map((words) => words.map((word) => "'" + word + "'").join(" "))
          .join("\n"),
      );
      r.run("source-file", file);
    }
    r.run("set", "-t", "bar", "mou", "on");
    // Overwriting the trigger can suppress its own notification. A real
    // selection still invokes a separate hook and discovers both edits.
    r.run("select-pane", "-t", other);
    await a.next(
      (s) => mouse(s, true),
      "mouse and overridden hook rediscovered",
    );
    const count = a.seen.length;
    r.run("set", "-t", "bar", "mou", "off");
    await eventually(
      () => a.seen.slice(count).some((s) => mouse(s, false)),
      () =>
        "mouse delivered through the repaired local table; last snapshot: " +
        a.seen.at(-1),
    );
    a.close();
    await r.gone();
    expect(r.run("show-hooks", "-g", "after-set-hook").trim()).toBe(
      "after-set-hook[0] display-message installed",
    );
    expect(r.run("show-hooks", "-t", "bar", "after-set-option").trim()).toBe(
      "after-set-option[0] display-message changed",
    );
  },
);
