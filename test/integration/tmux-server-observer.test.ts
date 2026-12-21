// [LAW:verifiable-goals] The read a tmux server is heard by, as a real tmux
// expands it through the observer's control client: the facts visibility takes
// from it, that observing leaves nothing on the server, and how the client's
// end and the server's are told apart.

import { writeFileSync } from "node:fs";
import { composeBar } from "../../src/render/frame";
import {
  markStatusline,
  printedRows,
  reserveStatusline,
} from "../../src/render/printed-statusline";
import { execFile, spawn } from "node:child_process";
import { isDeepStrictEqual, promisify } from "node:util";
import { systemTimekeeper } from "../../scripts/lib/system-clock";
import { UNMETERED } from "../../src/proc/stats-handle";
import type { LayoutCell } from "../../src/tmux-layout";
import {
  readServer,
  SERVER_READ,
  type PaneFacts,
  type ServerRead,
} from "../../src/daemon/pane-visibility";
import {
  productionTmuxServerObserver,
  type ObservationLoss,
} from "../../src/daemon/tmux-server-observer";
import { systemLauncher } from "../../src/proc/system-launcher";
import { atTestEnd, eventually, testChanges } from "../helpers/test-end";

const run = promisify(execFile);
let servers = 0;

// A private tmux server with one session, `a`.
async function server() {
  const name = `ccbobs${process.pid}-${(servers += 1)}`;
  const tmux = (...args: string[]) =>
    run("tmux", ["-L", name, ...args], { env: process.env }).then((r) =>
      r.stdout.trim(),
    );
  await tmux("-f", "/dev/null", "new-session", "-d", "-s", "a");
  const socket = await tmux("display-message", "-p", "#{socket_path}");
  let serving = true;
  atTestEnd("the test's tmux server", () => serving && tmux("kill-server"));
  return {
    socket,
    tmux,
    // Each client: its pid, its session and its flags.
    clients: async () =>
      (
        await tmux(
          "list-clients",
          "-F",
          "#{client_pid} #{session_name} #{client_flags}",
        )
      )
        .split("\n")
        .filter(Boolean),
    // A control client of the test's own on `session`.
    attach: (session: string, ...flags: string[]) => {
      const client = spawn(
        "tmux",
        ["-L", name, "-C", "attach-session", "-t", session, ...flags],
        { env: process.env, stdio: ["pipe", "ignore", "ignore"] },
      );
      atTestEnd(`the control client on ${session}`, () => client.stdin.end());
    },
    kill: async () => {
      serving = false;
      await tmux("kill-server");
    },
  };
}

// The observer on `socket`, read as visibility reads it, by a daemon whose
// environment is `inherited`.
function observe(socket: string, inherited = process.env) {
  const ending = new AbortController();
  const launcher = systemLauncher(
    {
      inherited,
      signal: ending.signal,
      stats: UNMETERED,
      observeWarnings: () => {},
    },
    systemTimekeeper,
  );
  atTestEnd("the observer's launcher", async () => {
    ending.abort();
    expect(await launcher.settled()).toEqual({ unreaped: [] });
  });
  const reads: ServerRead[] = [];
  const lost: ObservationLoss[] = [];
  const logged: string[] = [];
  const heard = testChanges();
  const observer = productionTmuxServerObserver(launcher, (_level, line) => {
    logged.push(line);
  });
  const { close, readEarly } = observer.observe(socket, SERVER_READ, {
    // As visibility does, a read that does not parse loses the server.
    snapshot: (raw) => {
      const read = readServer(raw);
      if (read.kind === "read") reads.push(read);
      else lost.push(read);
      heard.notify();
    },
    lost: (why) => {
      lost.push(why);
      heard.notify();
    },
  });
  atTestEnd("the observation", close);
  return {
    observer,
    reads,
    lost,
    logged,
    close,
    readEarly,
    // The latest read once it holds, or the loss that ends the wait.
    read: async (what: string, holds: (read: ServerRead) => boolean) => {
      await heard.waitFor(
        () => lost.length > 0 || (reads.length > 0 && holds(reads.at(-1)!)),
        what,
      );
      expect(lost).toEqual([]);
      return reads.at(-1)!;
    },
    heard,
  };
}

test("the same pane follows Claude's printed rows through scrolling, wrapping and copy mode", async () => {
  const s = await server();
  const [pane, tty] = (
    await s.tmux(
      "new-window",
      "-t",
      "a",
      "-P",
      "-F",
      "#{pane_id} #{pane_tty}",
      "sleep 900",
    )
  ).split(" ");
  const observed = observe(s.socket);
  const paint = (
    via: "poll" | "juiced",
    first: number,
    reserved: number,
    ...labels: string[]
  ) => {
    const frame = markStatusline(
      reserveStatusline(
        {
          depth: "none",
          rows: labels.map((text) => ({ kind: "bar", runs: [{ text }] })),
          nextChange: Infinity,
          motion: "still",
          pending: [],
        },
        reserved,
      ),
      via,
    );
    writeFileSync(
      tty!,
      "\x1b[2J\x1b[" + first + ";1H" + composeBar(frame) + "  hint",
    );
  };
  const position = async (
    what: string,
    expected: ReturnType<typeof printedRows>,
  ) => {
    await observed.read(what, ({ geometry }) => {
      if (geometry.kind !== "ok") return false;
      const at = geometry.value.panes.get(pane!)?.footer;
      return !!at && isDeepStrictEqual(printedRows(at), expected);
    });
  };
  paint("poll", 6, 0, "  🍫 Theme");
  await position("a short classic transcript", {
    top: 5,
    rows: 1,
    via: "poll",
  });
  for (const via of ["poll", "juiced"] as const) {
    paint(via, 9, 7, "   Theme", "  🍫 Theme");
    await position("five reserved rows above two visible rows", {
      top: 8,
      rows: 7,
      via,
    });
  }
  paint("juiced", 18, 1, "   Theme", "  🍫 Theme");
  await position("both wrapped Juiced rows", {
    top: 17,
    rows: 2,
    via: "juiced",
  });
  await s.tmux("copy-mode", "-t", pane!);
  await position("copy mode hides a marked line", null);
  await s.tmux("send-keys", "-t", pane!, "-X", "cancel");
  await position("back to the same marked lines", {
    top: 17,
    rows: 2,
    via: "juiced",
  });
}, 15000);

test("the read gives every pane's facts, and only a client that takes pane output views its session", async () => {
  const s = await server();
  await s.tmux("new-window", "-t", "a");
  await s.tmux("split-window", "-t", "a:1");
  await s.tmux("resize-pane", "-Z", "-t", "a:1");
  await s.tmux("new-session", "-d", "-s", "b");
  await s.tmux("set-option", "-g", "mouse", "on");
  await s.tmux("set-option", "-t", "b", "mouse", "off");
  // Another reader like the observer's on a, and a control client viewing b.
  s.attach("a", "-f", "no-output");
  s.attach("b");
  await eventually(
    async () => (await s.clients()).length === 2,
    "the test's two control clients",
  );
  const panes = new Map<string, PaneFacts>(
    (
      await s.tmux(
        "list-panes",
        "-a",
        "-F",
        "#{pane_id} #{session_name} #{window_zoomed_flag} #{pane_pid} #{pane_tty}",
      )
    )
      .split("\n")
      .map((row) => {
        const [id, session, zoomed, pid, tty] = row.split(" ");
        return [
          id!,
          {
            shown: session === "b",
            zoomed: zoomed === "1",
            mouse: session === "a",
            process: { pid: Number(pid), tty: tty! },
          },
        ];
      }),
  );
  const { view, geometry, panels } = await observe(s.socket).read(
    "a read of every pane",
    ({ view }) => isDeepStrictEqual(view.panes, panes),
  );
  expect(view.panes).toEqual(panes);
  expect(view.serverPid).toBe(
    Number(await s.tmux("display-message", "-p", "#{pid}")),
  );
  // Where each pane is tiled, as tmux's own list places it, in a window whose
  // layout the control client's read holds.
  const places = (
    await s.tmux(
      "list-panes",
      "-a",
      "-F",
      "#{pane_id} #{window_id} #{pane_top} #{pane_height}",
    )
  )
    .split("\n")
    .map((row) => row.split(" "));
  const panesIn = (cell: LayoutCell): string[] =>
    cell.kind === "pane" ? [cell.pane] : cell.cells.flatMap(panesIn);
  expect(panels).toMatchObject({
    kind: "ok",
    value: {
      clients: expect.arrayContaining([
        expect.objectContaining({ activity: expect.any(Number) }),
      ]),
    },
  });
  expect(geometry.kind === "ok" && geometry.value.serverPid).toBe(
    view.serverPid,
  );
  expect(
    geometry.kind === "ok" &&
      new Map(
        [...geometry.value.panes].map(([id, p]) => [
          id,
          [p.window, p.top, p.height, panesIn(p.windowLayout).includes(id)],
        ]),
      ),
  ).toEqual(
    new Map(
      places.map(([id, window, top, height]) => [
        id!,
        [window, Number(top), Number(height), true],
      ]),
    ),
  );
});

test("observing leaves nothing on the server, and adds one client that views nothing", async () => {
  const s = await server();
  const settings = () =>
    Promise.all(
      [
        ["show-hooks", "-g"],
        ["show-hooks", "-gw"],
        ["show-hooks", "-gp"],
        ["show-options", "-g"],
        ["show-options", "-gw"],
        ["show-options", "-s"],
      ].map((args) => s.tmux(...args)),
    );
  const before = await settings();
  await observe(s.socket).read("a first read", () => true);
  expect(await settings()).toEqual(before);
  expect(await s.clients()).toEqual([
    expect.stringMatching(/^\d+ a \S*\bno-output\b/),
  ]);
});

test("a change in a session the client is not attached to reaches the read", async () => {
  const s = await server();
  await s.tmux("new-session", "-d", "-s", "b");
  const o = observe(s.socket);
  await o.read("a first read", () => true);
  const [own] = await s.clients();
  const other = own!.split(" ")[1] === "a" ? "b" : "a";
  const pane = await s.tmux("display-message", "-p", "-t", other, "#{pane_id}");
  // A client attaching.
  s.attach(other);
  await o.read(
    "the other session's pane shown",
    ({ view }) => view.panes.get(pane)?.shown === true,
  );
  // A split and a zoom, which tmux announces to no control client elsewhere.
  const split = await s.tmux(
    "split-window",
    "-P",
    "-F",
    "#{pane_id}",
    "-t",
    other,
  );
  await s.tmux("resize-pane", "-Z", "-t", split);
  await o.read(
    "the split, zoomed",
    ({ view }) =>
      view.panes.get(split)?.shown === true &&
      view.panes.get(pane)?.zoomed === true,
  );
  // A focus move: the test's client follows the new current window.
  const window = await s.tmux(
    "new-window",
    "-P",
    "-F",
    "#{window_id}",
    "-t",
    other,
  );
  await o.read("the viewing client on the new window", ({ layout }) =>
    layout
      .split("\n")
      .some((row) => row.startsWith("K ") && row.split("|")[3] === window),
  );
  // A pane closing.
  await s.tmux("kill-pane", "-t", split);
  await o.read("the split gone", ({ view }) => !view.panes.has(split));
});

test("a daemon started inside tmux attaches its client all the same", async () => {
  const s = await server();
  // An empty pane has no tty, and neither has a client on pipes.
  await s.tmux("split-window", "-t", "a", "");
  await observe(s.socket, {
    ...process.env,
    TMUX: `${s.socket},1,0`,
  }).read("a first read", () => true);
});

test("a client the user detaches fails its observation, and the next client finds a server that has gone gone, in tmux's words", async () => {
  const s = await server();
  const detached = observe(s.socket);
  await detached.read("a first read", () => true);
  await s.tmux("detach-client", "-s", "a");
  await detached.heard.waitFor(
    () => detached.lost.length > 0,
    "the detached client's loss",
  );
  expect(detached.lost).toEqual([
    { kind: "failed", reason: "tmux control client ended" },
  ]);
  await s.kill();
  const gone = observe(s.socket);
  await gone.heard.waitFor(
    () => gone.lost.length > 0,
    "the gone server's loss",
  );
  expect(gone.lost).toEqual([
    { kind: "gone", reason: `no server running on ${s.socket}` },
  ]);
});

test("an early read is answered by the server as it stands, with nothing changed there to report", async () => {
  const s = await server();
  const o = observe(s.socket);
  const first = await o.read("a first read", () => true);
  o.readEarly();
  // The answer is a read the observation had not seen when it asked.
  await o.read("the early read's answer", (read) => read !== first);
  expect(o.logged).toContain(
    `visibility socket=${JSON.stringify(s.socket)} early read ran`,
  );
});

test("closing the observation ends its client and loses nothing", async () => {
  const s = await server();
  const o = observe(s.socket);
  await o.read("a first read", () => true);
  o.close();
  await eventually(
    async () => (await s.clients()).length === 0,
    "the observer's client gone",
  );
  expect(o.lost).toEqual([]);
});

test("names and managed panes share one live client and reject another server generation", async () => {
  const { socket, tmux, clients } = await server();
  const serverPid = Number(await tmux("display-message", "-p", "#{pid}"));
  const pane = await tmux("display-message", "-p", "#{pane_id}");
  const hint = { socket, server: serverPid, pane, truecolor: null };
  await tmux("new-session", "-d", "-s", "linked", "-t", "a");
  const expected = await tmux("display-message", "-p", "-t", pane, "#S");
  const { observer, close, readEarly, lost } = observe(socket, {
    ...process.env,
    TMUX: "/other,1,1",
    TMUX_PANE: "%88",
  });
  const release = observer.retain(socket);
  try {
    readEarly();
    const [name, missing, absent] = await Promise.all([
      observer.name(hint),
      observer.managed(hint, "candybar-pane-missing"),
      observer.name({ ...hint, pane: "%99999" }),
    ]);
    expect([name, missing, absent]).toEqual([expected, "", ""]);
    const marker = "candybar-pane-test";
    const added = await tmux(
      "new-window",
      "-d",
      "-P",
      "-F",
      "#{pane_id}",
      "exec sleep 30 # " + marker + " instance",
    );
    expect(await observer.managed(hint, marker)).toContain(added + " ");
    const attached = await clients();
    expect(attached).toHaveLength(1);
    const stale = { ...hint, server: serverPid + 1 };
    await expect(observer.name(stale)).rejects.toThrow("server was replaced");
    await expect(
      observer.managed(stale, "candybar-pane-missing"),
    ).rejects.toThrow("server was replaced");
    close();
    await tmux("rename-session", "-t", expected, "renamed");
    expect(await observer.name(hint)).toBe(
      await tmux("display-message", "-p", "-t", pane, "#S"),
    );
    expect((await clients())[0]?.split(" ")[0]).toEqual(
      attached[0]?.split(" ")[0],
    );
    expect(lost).toEqual([]);
  } finally {
    release();
  }
  await eventually(
    async () => (await clients()).length === 0,
    "last name reference released",
  );
});
