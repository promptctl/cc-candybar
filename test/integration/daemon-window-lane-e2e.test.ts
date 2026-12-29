import { noTmuxReads } from "../helpers/tmux-reads";
import { sessionIdOf } from "../../src/daemon/foundations/session-id";
import { textOf } from "../../src/render/frame";
import { decodeAnsi } from "@promptctl/rich-js";
import { renderRequestOf } from "../../scripts/lib/daemon/requests";
import { hungUpBefore, TAKEN } from "../../src/daemon/foundations/delivery";
import { exits, shell } from "../../src/proc/spawner-fake";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { scriptedPrograms } from "../../scripts/lib/draw-fixtures/fake-launcher";
import { logLines } from "../../scripts/lib/daemon/log";
import type { TmuxServerObserver } from "../../src/daemon/tmux-server-observer";
import { daemonClock } from "../../src/host";
import { tmuxCall } from "../helpers/tmux-guard";
import {
  click,
  configFlag,
  linkTo,
  render,
  renderBody,
  type ReportedHints,
} from "../helpers/daemon-e2e";
import { readDiagnostics } from "../helpers/diagnostics-viewer";
import {
  replyOf,
  startDaemon,
  type InWorkerDaemon,
} from "../helpers/in-worker-daemon";
import { prepareIsolatedDaemonEnv } from "../helpers/spawn-isolated-daemon";
import { eventually, testDir } from "../helpers/test-end";

type Events = Parameters<TmuxServerObserver["observe"]>[2];

const socket = "/tmp/window-lane-e2e";
const sid = "window-lane";
// [LAW:single-enforcer] The display binds to the one session focus evidence
// names. Here nothing names one, so adding sessions adds no display work.
test("new sessions and alternating pane targets share a single observer, and none is followed while nothing names one focused", async () => {
  const isolated = prepareIsolatedDaemonEnv("ccb-window-lane");
  const projectDir = testDir("ccb-window-lane-");
  let daemon: InWorkerDaemon | undefined;
  try {
    const config = path.join(projectDir, "bar.json5");
    writeFileSync(
      config,
      `{ globals: { renderer: "web" }, segments: { mark: { template: 'mark' } }, root: { h: ['mark'] } }`,
    );
    const observed = new Map<string, Events>();
    const clock = daemonClock();
    const { started, launcher } = scriptedPrograms(clock);
    const opened: string[] = [];
    daemon = startDaemon(isolated.env, {
      clock,
      nativeWindowSupported: true,
      tmuxObserver: () => ({
        ...noTmuxReads,
        observe(socket, _format, events) {
          opened.push(socket);
          observed.set(socket, events);
          return { readEarly: () => 1, close() {} };
        },
      }),
      launcher,
    });
    const speak = (session = sid, pane = "%7") =>
      render(
        daemon!,
        session,
        projectDir,
        { tmux: { socket, pane, server: 9, truecolor: null } },
        ["cc-candybar", "--config", config],
      );
    await speak();
    await eventually(
      () => observed.has(socket),
      "the follower's server observed",
    );
    const events = observed.get(socket)!;
    const panels = Array.from({ length: 29 }, (_, i) => i + 7);
    const snapshot = (ids: number[]) => events.snapshot(serverRead(ids), 0);
    snapshot(panels);
    for (const id of panels.slice(1)) await speak("session-" + id, "%" + id);
    await speak(sid, "%8");
    await speak();
    expect(opened).toEqual([socket]);
    expect(started().filter(({ args }) => args.includes("bar-window"))).toEqual(
      [],
    );
    const tmux = started()
      .filter(({ bin }) => bin === "tmux")
      .flatMap(({ args }) =>
        args.includes("if-shell") ? tmuxCall(args).commands : [args],
      );
    expect(
      tmux.filter(
        ([command, flag, format]) =>
          command === "list-clients" ||
          (command === "list-panes" && flag === "-a" && format === "-F"),
      ),
    ).toEqual([]);
    snapshot(panels.slice(1));
    snapshot(panels);
    await speak();
    // The window's bar says why the host cannot observe its server, in the
    // words every lane that needs the server uses.
    events.lost({ kind: "failed", reason: "server exited" });
    const lost = "The host cannot observe this tmux server: server exited";
    await eventually(
      async () =>
        (await messagesOf(daemon!, sid, projectDir, config)).includes(
          `⚠ ${lost}`,
        ),
      "the window's bar says the server is lost",
    );
    // No session was bound, so no follower read a pane or placed a panel.
    expect(
      logLines(isolated.env).filter((line) =>
        /window (bound sid|sid=".*" (pane|presence)=)/.test(line),
      ),
    ).toEqual([]);
  } finally {
    await daemon?.stop();
  }
});

// A read of the server showing a window and pane for each id, each viewed.
const serverRead = (ids: number[]) =>
  [
    "B 9",
    ...ids.flatMap((id) => [
      `W @${id}|b25d,80x24,0,0,${id}|`,
      `P %${id} $0 1 0 1 1 ${id + 10} /dev/pts/${id}`,
      `L %${id}|$0|@${id}|0|0|80|24|0|1|1|`,
      `R %${id} 0`,
    ]),
    "C $0 terminal",
    "C $9 no-output",
    "E 9",
  ].join("\t");

// Every message a session's bar offers through its viewer, each led by its
// level's glyph.
async function messagesOf(
  daemon: InWorkerDaemon,
  session: string,
  projectDir: string,
  config: string,
  pane = "%7",
): Promise<string[]> {
  const hints = { tmux: { socket, pane, server: 9, truecolor: null } };
  const args = ["cc-candybar", "--config", config];
  const bar = await render(daemon, session, projectDir, hints, args);
  const pages = await readDiagnostics(
    daemon,
    session,
    projectDir,
    bar,
    hints,
    args,
  );
  return pages.map(({ text }) => text);
}

test("a tmux pane bar on a server the host cannot observe says why until it is observed again; a session whose lane needs no observation says nothing", async () => {
  const isolated = prepareIsolatedDaemonEnv("ccb-pane-loss");
  const projectDir = testDir("ccb-pane-loss-");
  let daemon: InWorkerDaemon | undefined;
  try {
    const configOf = (renderer: string) => {
      const file = path.join(projectDir, `${renderer}.json5`);
      writeFileSync(
        file,
        `{ globals: { renderer: "${renderer}" }, segments: { mark: { template: 'mark' } }, root: { h: ['mark'] } }`,
      );
      return file;
    };
    const tmuxConfig = configOf("tmux");
    const nativeConfig = configOf("native");
    const observed = new Map<string, Events>();
    // [LAW:no-ambient-temporal-coupling] The observation's retry is held, so
    // the test says when the host observes the server again.
    const retries: (() => unknown)[] = [];
    const real = daemonClock();
    const clock: typeof real = {
      ...real,
      after: (name, ms, fire, options) => {
        if (!name.startsWith("tmux observation retry"))
          return real.after(name, ms, fire, options);
        retries.push(fire);
        return () => {};
      },
    };
    const { launcher } = scriptedPrograms(clock);
    daemon = startDaemon(isolated.env, {
      clock,
      nativeWindowSupported: true,
      tmuxObserver: () => ({
        ...noTmuxReads,
        observe(socket, _format, events) {
          observed.set(socket, events);
          return { readEarly: () => 1, close() {} };
        },
      }),
      launcher,
    });
    const paneSession = "pane-lane";
    const nativeSession = "native-lane";
    await messagesOf(daemon, paneSession, projectDir, tmuxConfig);
    await eventually(
      () => observed.has(socket),
      "the pane lane's server observed",
    );
    observed.get(socket)!.lost({
      kind: "failed",
      reason: "tmux listed no clients: candybar needs tmux 3.4 or later",
    });
    const lost =
      "The host cannot observe this tmux server: tmux listed no clients: candybar needs tmux 3.4 or later";
    await eventually(
      async () =>
        (
          await messagesOf(daemon!, paneSession, projectDir, tmuxConfig)
        ).includes(`⚠ ${lost}`),
      "the pane bar says why its server cannot be observed",
    );
    expect(
      await messagesOf(daemon, nativeSession, projectDir, nativeConfig, "%8"),
    ).not.toContainEqual(expect.stringContaining("cannot observe"));
    // The host observes the server again: the bar's warning goes.
    await eventually(() => retries.length > 0, "the observation's retry held");
    retries.shift()!();
    observed.get(socket)!.snapshot(serverRead([7]), 0);
    await eventually(
      async () =>
        !(await messagesOf(daemon!, paneSession, projectDir, tmuxConfig)).some(
          (text) => text.includes("cannot observe"),
        ),
      "the pane bar's warning goes once the server is observed",
    );
    // The log says which bar was told, and when it stopped.
    for (const said of [lost, "clear"])
      await eventually(
        () =>
          logLines(isolated.env).some((line) =>
            line.includes(`tmux sid="${paneSession}" ${said}`),
          ),
        `the log says the pane bar's ${said}`,
      );
  } finally {
    await daemon?.stop();
  }
});

// [LAW:verifiable-goals] Hold the real reply between drawing and delivery.
// A source that launches asynchronously before that point still costs a fork.
test("the first configured reply precedes command reads and new tmux observation", async () => {
  const isolated = prepareIsolatedDaemonEnv("ccb-first");
  const project = testDir("ccb-first-");
  const clock = daemonClock();
  const { started, launcher, spawner } = scriptedPrograms(clock);
  const observed: string[] = [];
  const names: string[] = [];
  const command = "printf gathered";
  spawner.program(shell(command), exits(0, "gathered"));
  const running = startDaemon(isolated.env, {
    clock,
    launcher,
    nativeWindowSupported: true,
    tmuxObserver: () => ({
      ...noTmuxReads,
      async name(hint) {
        names.push(hint.pane);
        return "first";
      },
      observe(socket) {
        observed.push(socket);
        return { readEarly: () => 1, close() {} };
      },
    }),
  });
  try {
    mkdirSync(path.join(project, ".git/refs/heads"), { recursive: true });
    const config = path.join(project, "bar.json5");
    writeFileSync(
      config,
      `{
      globals: { renderer: "web" },
      variables: { fact: {kind: "shell", command: "${command}", cache: {never: true}} },
      segments: { mark: {template: "configured"}, value: {template: "{{ .fact }}"} },
      root: { h: ["mark", "value"] }
    }`,
    );
    const { daemon } = running;
    const ask = (
      session: string,
      cwd = project,
      pane = "%7",
      serverSocket = socket,
      accepted = daemon.stats.accept(),
    ) =>
      daemon.reply(
        renderRequestOf(
          renderBody(
            session,
            cwd,
            {
              termCols: 130,
              termRows: 36,
              tmux: { socket: serverSocket, pane, server: 9, truecolor: null },
            },
            ["cc-candybar", "--config-only", config],
          ),
        ),
        () => false,
        accepted,
        () => false,
      );
    // A reconnecting feed learns the selected lane as soon as the
    // configuration is known, even with the initial poll still open.
    const refused = jest.fn();
    const frame = jest.fn((_json: string, done: (taken: boolean) => void) =>
      done(true),
    );
    const leave = daemon.subscribe(sessionIdOf("first"), {
      lane: "statusline",
      owner: null,
      drawing: () => true,
      display: { kind: "over-session" },
      frame,
      refused,
    });
    const first = await ask("first");
    const next = await ask("first");
    first.settled(hungUpBefore("the client left"));
    const early = [...started().map(({ bin }) => bin), ...observed, ...names];
    const switched = refused.mock.calls.length;
    next.settled(TAKEN);
    leave();
    expect(switched).toBe(1);
    expect(frame).not.toHaveBeenCalled();
    expect(
      next.resp.ok &&
        "output" in next.resp &&
        decodeAnsi(next.resp.output).plain,
    ).toContain("configured");
    expect(early).toEqual([]);
    const read = () =>
      started().filter(({ bin, args }) => shell(command)(bin, args));
    await eventually(
      () =>
        observed.length === 1 &&
        read().length === 1 &&
        names.length === 1 &&
        started().some(({ bin }) => bin === "git"),
      "all initial reads and one observer without another request",
    );
    expect(names).toEqual(["%7"]);
    expect(started().filter(({ bin }) => bin === "tmux")).toEqual([]);
    const warm = await render(
      running,
      "first",
      project,
      {
        termCols: 130,
        termRows: 36,
        tmux: { socket, pane: "%7", server: 9, truecolor: null },
      },
      ["cc-candybar", "--config-only", config],
    );
    expect(textOf(warm)).toContain("gathered");
    const shared = await ask("second");
    shared.settled(TAKEN);
    expect(
      shared.resp.ok &&
        "output" in shared.resp &&
        decodeAnsi(shared.resp.output).plain,
    ).toContain("gathered");
    expect(read()).toHaveLength(1);

    // The session changes directories and panes while its previous answer
    // is in transit. Only the new answer can release the new keys.
    const moved = testDir("ccb-moved-");
    mkdirSync(path.join(moved, ".git/refs/heads"), { recursive: true });
    const previous = await ask("first");
    const olderBody = daemon.stats.accept();
    const before = started().length;
    const current = await ask("first", moved, "%8", "/tmp/another-server");
    // A different session refreshes the shared window list while the
    // changed reply is held. The old placement still owns the window.
    const other = await ask("second");
    other.settled(TAKEN);
    previous.settled(TAKEN);
    const late = await ask("first", project, "%7", socket, olderBody);
    late.settled(TAKEN);
    expect(
      current.resp.ok &&
        "output" in current.resp &&
        decodeAnsi(current.resp.output).plain,
    ).toContain("configured");
    expect(started()).toHaveLength(before);
    expect(names).toEqual(["%7"]);
    expect(observed).toEqual([socket]);
    current.settled(TAKEN);
    expect(names).toEqual(["%7", "%8"]);
    await eventually(
      () =>
        names.includes("%8") &&
        observed.includes("/tmp/another-server") &&
        started()
          .slice(before)
          .some(({ bin }) => bin === "git") &&
        read().length === 2,
      "new Git, shell and tmux reads after a changed reply",
    );
  } finally {
    await running.stop();
  }
});

test("two live processes showing one conversation keep one focused follower and type into the pane that drew each action", async () => {
  const isolated = prepareIsolatedDaemonEnv("ccb-shared-conversation");
  const dir = testDir("ccb-shared-conversation-");
  const config = path.join(dir, "bar.json5");
  writeFileSync(
    config,
    `{
    actions: { compact: { slash: '/compact' } },
    segments: { command: { template: '{{ action "compact" "compact" }}' } },
    root: {h:['command']}
  }`,
  );
  const followed: (string | null)[] = [];
  const typed: string[] = [];
  let observed: Events | undefined;
  let ticket = 0;
  const screen = ["─".repeat(30), "❯ ", "─".repeat(30)];
  const daemon = startDaemon(isolated.env, {
    nativeWindowSupported: true,
    tmuxObserver: () => ({
      ...noTmuxReads,
      follow: (source) => {
        followed.push(source?.pane ?? null);
      },
      observe(_socket, _format, events) {
        observed = events;
        return { readEarly: () => ++ticket, close() {} };
      },
    }),
    tmuxSourceEdges: () => ({
      async inspect(pane, claims) {
        const claim = claims.find((c) => c.pid === pane.pid);
        return claim
          ? { kind: "confirmed", ...claim, through: pane.pid }
          : { kind: "unknown", reason: "no claimant" };
      },
    }),
    claudeInput: () => ({
      read: async () => ({
        kind: "screen",
        snapshot: { inMode: false, screen, styledScreen: screen },
      }),
      type: async (pane, line) => {
        typed.push(`${pane.pane} ${line}`);
        return { kind: "typed" };
      },
    }),
  });
  const hints = (id: number) => ({
    parentPid: id + 10,
    tmux: { socket, server: 9, pane: `%${id}`, truecolor: null },
  });
  const conversation = sessionIdOf(sid);
  let seq = 0;
  const focus = (id: number, ended = false) =>
    daemon.daemon.observeClaude(
      {
        pid: id + 10,
        copy: `hook-${id}`,
        seq: ++seq,
        said: ended
          ? { kind: "ended" }
          : { kind: "present", focus: "focused", conversation },
      },
      daemon.daemon.stats.accept().id,
      { end: () => {} },
    );
  const poll = async (id: number, env?: ReportedHints["env"]) => {
    await replyOf(daemon.daemon, {
      ...renderRequestOf(
        renderBody(sid, dir, { ...hints(id), env }, configFlag(config)),
      ),
      encoding: "ansi",
    });
    if (!observed) throw new Error("missing tmux observation");
    observed.snapshot(serverRead([92, 67]), ticket, {
      server: 9,
      pane: "%92",
      run: { bottom: 22, count: 1 },
    });
  };
  const command = async (id: number) =>
    linkTo(
      await render(daemon, sid, dir, hints(id), configFlag(config)),
      "compact",
    );
  try {
    focus(92);
    await poll(92);
    // A remote poll must leave the local process’s window in place.
    await poll(67, { SSH_CONNECTION: "127.0.0.1 1 127.0.0.1 22" });
    await poll(92);
    await poll(67);
    expect(followed).toEqual(["%92"]);
    const a = await command(92);
    const b = await command(67);
    await click(daemon, a);
    focus(67);
    await click(daemon, b);
    focus(67, true);
    expect(followed).toEqual(["%92", "%67", "%92"]);
    expect(typed).toEqual(["%92 /compact", "%67 /compact"]);
  } finally {
    await daemon.stop();
  }
});
