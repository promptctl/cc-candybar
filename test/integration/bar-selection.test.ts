// [LAW:behavior-not-structure] The WebKit bar is on one conversation's own
// rows at a time, follows Claude's focus between idle conversations, and
// never lies over rows a /clear's predecessor printed, through the same
// parts the host wires: Claude's instance reports, the take record, process
// continuity, the window followers and the selection.

import { observable, runInAction } from "mobx";

import { BarSelection } from "../../src/daemon/bar-selection";
import {
  ClaudeInstances,
  type ClaimHolder,
} from "../../src/daemon/claude-instances";
import type { Focus } from "../../plugin/hooks/observation";
import {
  sessionIdOf,
  type SessionId,
} from "../../src/daemon/foundations/session-id";
import type { KeyboardAt } from "../../src/bar-window/availability";
import {
  clientPanesOf,
  readServer,
  type ClientPanes,
  type ServerGeometry,
  type ServerRead,
  type TmuxServerView,
} from "../../src/daemon/pane-visibility";
import { SessionContinuity } from "../../src/daemon/session-continuity";
import { StatuslineTakes } from "../../src/daemon/statusline-takes";
import { WindowDemands } from "../../src/daemon/window-demand";
import { WindowFollowers } from "../../src/daemon/window-followers";
import type { RequestId } from "../../src/renderer-interface/interface";
import type { GeometryCommand } from "../../src/bar-window/panel-protocol";

const SOCKET = "/one";
const p7 = { socket: SOCKET, server: 7, pane: "%7", truecolor: null };
const p8 = { ...p7, pane: "%8" };
const s1 = sessionIdOf("s1");
const s2 = sessionIdOf("s2");
const s3 = sessionIdOf("s3");
const PID1 = 101;
const PID2 = 202;

// One window, %7 active on the left and %8 on the right, each with Claude's
// two poll-marked statusline rows at its bottom, shown by client ttys2.
const rows = [
  "W @1|b25d,87x24,0,0{7x24,0,0,7,79x24,8,0,8}|",
  "P %7 $1 1 0 1 1 10 /dev/ttys1",
  "L %7|$1|@1|7|0|7|24|0|1|1|",
  "R %7 22:0:23",
  "P %8 $1 1 0 0 1 11 /dev/ttys4",
  "L %8|$1|@1|15|0|72|24|0|0|1|",
  "R %8 18:0:19",
  "C $2 terminal",
  "K /dev/ttys2|20|$2|@1|0|7|3|top|2|42",
];
const client = { pid: 20, tty: "/dev/ttys2" };

function host() {
  const lines: string[] = [];
  const log = (_level: string, line: string) => lines.push(line);
  // The server's reads: each take asks one, and the test says when the
  // replies through some read have been heard.
  let sent = 0;
  const through = observable.box(0);
  const takes = new StatuslineTakes(() => {
    const read = ++sent;
    return () => through.get() >= read;
  });
  const continuity = new SessionContinuity(() => "started");
  const instances = new ClaudeInstances(log);
  // Where macOS shows the keyboard: in the tab of the tmux client.
  const keyboard = observable.box<KeyboardAt>(
    { kind: "at", clients: [client] },
    { deep: false },
  );
  const typing = observable.map<string, ClientPanes>({}, { deep: false });
  const demands = new WindowDemands(true);
  const selection: BarSelection = new BarSelection(
    () => ({
      focused: instances.focused(),
      instance: (pid) => instances.view(pid),
      taken: (site) => takes.taken(site),
      requested: (pid) => continuity.requested(pid),
      keyboard: keyboard.get(),
      sites: () => demands.sites(),
      clientPanes: (socket) => typing.get(socket) ?? null,
      follows: (session) => demands.get(session)?.kind === "follow",
    }),
    log,
  );
  const views = new Map<string, TmuxServerView>();
  const geometries = new Map<string, ServerGeometry>();
  const panels = new Map<string, ServerRead["panels"]>();
  // What each session's panel was last told about its layout.
  const layouts = new Map<SessionId, GeometryCommand>();
  const windows = new WindowFollowers(
    log,
    demands,
    {
      geometry: (socket) => geometries.get(socket) ?? null,
      view: (socket) => views.get(socket) ?? null,
      panels: (socket) => panels.get(socket) ?? null,
    },
    (session, command) => {
      if (command.kind === "layout") layouts.set(session, command);
    },
    selection,
  );
  // A read of the server, with the keyboard in %7 or, swapped, in %8.
  const read = (active: "%7" | "%8" = "%7") => {
    const swapped =
      active === "%7"
        ? rows
        : rows.map((row) =>
            row
              .replace("P %7 $1 1 0 1", "P %7 $1 1 0 0")
              .replace("P %8 $1 1 0 0", "P %8 $1 1 0 1")
              .replace("|24|0|1|1|", "|24|0|0|1|")
              .replace("|72|24|0|0|1|", "|72|24|0|1|1|"),
          );
    const found = readServer(
      [`B 7`, ...swapped, "C $9 no-output", `E 7`].join("\t"),
    );
    if (found.kind !== "read" || found.geometry.kind !== "ok")
      throw new Error("unreadable fixture");
    views.set(SOCKET, found.view);
    panels.set(SOCKET, found.panels);
    geometries.set(SOCKET, found.geometry.value);
    const panes = clientPanesOf(found);
    runInAction(() =>
      panes ? typing.set(SOCKET, panes) : typing.delete(SOCKET),
    );
    windows.tmuxMoved(SOCKET);
  };
  const follow = (placed: Array<[SessionId, typeof p7]>) =>
    windows.declare(
      new Map(
        placed.map(([session, hint]) => [
          session,
          { target: { kind: "pane", pane: hint } } as const,
        ]),
      ),
    );
  // The bound session's panel measures its content, and the display sees
  // its terminal.
  const measure = (session: SessionId) => {
    windows.geometry(session, {
      session,
      generation: "g",
      attachment: "a",
      kind: "contentHeight",
      rows: 2,
    });
    windows.observed({
      kind: "displayAvailability",
      generation: "g",
      availability: { ...client, state: "visible", columns: 90, rows: 30 },
    });
  };
  // A request reaches the host and Claude's client takes the answer.
  const draws = (pid: number, session: SessionId, pane: typeof p7) => {
    continuity.observe(
      session,
      { kind: "process", pid, recordDir: "/r" },
      true,
    );
    takes.took({ pid, session, site: { kind: "pane", pane }, rows: 2 });
  };
  const heard = () => runInAction(() => through.set(sent));
  const seqs = new Map<number, number>();
  let order = 0;
  const holder: ClaimHolder = { end: () => {} };
  // Claude's plugin reports an instance's focus and conversation.
  const says = (pid: number, focus: Focus, conversation: SessionId) => {
    const seq = (seqs.get(pid) ?? 0) + 1;
    seqs.set(pid, seq);
    instances.take(
      {
        pid,
        copy: `copy-${pid}`,
        seq,
        said: { kind: "present", focus, conversation },
      },
      ++order as RequestId,
      holder,
    );
  };
  // [LAW:single-enforcer] At most one panel is ever placed.
  const insets = () =>
    [...layouts]
      .filter(([, c]) => c.kind === "layout" && c.placement === "inset")
      .map(([session]) => session);
  const reasonOf = (session: SessionId) => {
    const layout = layouts.get(session);
    return layout?.kind === "layout" ? layout.reason : undefined;
  };
  // macOS shows the keyboard somewhere else, or back in the client.
  const typesIn = (at: KeyboardAt) => runInAction(() => keyboard.set(at));
  return {
    selection,
    typesIn,
    follow,
    measure,
    read,
    draws,
    heard,
    says,
    insets,
    reasonOf,
    lines,
    layouts,
    close: () => {
      windows.close();
      selection.close();
    },
  };
}

test("the bar follows Claude's focus between idle conversations, each over its own rows only", () => {
  const h = host();
  h.follow([
    [s1, p7],
    [s2, p8],
  ]);
  h.read();
  h.measure(s1);
  h.measure(s2);
  h.draws(PID1, s1, p7);
  h.draws(PID2, s2, p8);
  // The rows on screen are not yet known to postdate either take.
  expect(h.insets()).toEqual([]);
  h.heard();
  // Before Claude reports focus, the keyboard is in ttys2's active pane, %7.
  expect(h.selection.current()).toMatchObject({ session: s1, by: "macos" });
  expect(h.insets()).toEqual([s1]);
  // Claude reports focus moving to s2, then back, then to s2 again. No
  // request or take happens in between: every conversation is idle.
  h.says(PID2, "focused", s2);
  expect(h.selection.current()).toMatchObject({ session: s2, by: "claude" });
  expect(h.insets()).toEqual([s2]);
  // The display left s1: its panel hides before it detaches.
  expect(h.reasonOf(s1)).toBe("The display moved to another session");
  h.says(PID2, "blurred", s2);
  h.says(PID1, "focused", s1);
  expect(h.insets()).toEqual([s1]);
  h.says(PID1, "blurred", s1);
  h.says(PID2, "focused", s2);
  expect(h.insets()).toEqual([s2]);
  expect(h.layouts.get(s2)).toMatchObject({ row: 16, column: 8, height: 2 });
  h.close();
});

test("after /clear the new conversation waits for its own rows, and a read from before its take never places it", () => {
  const h = host();
  h.follow([[s1, p7]]);
  h.read();
  h.measure(s1);
  h.draws(PID1, s1, p7);
  h.heard();
  h.says(PID1, "focused", s1);
  expect(h.insets()).toEqual([s1]);
  // /clear: the same process now shows s3 and asks for its statusline. Both
  // conversations name pane %7, and s1's rows are still on screen.
  h.says(PID1, "focused", s3);
  h.follow([
    [s1, p7],
    [s3, p7],
  ]);
  h.measure(s3);
  expect(h.selection.current()).toEqual({ kind: "none", why: "rows-not-own" });
  expect(h.insets()).toEqual([]);
  // s3's answer is taken, but the read that would find its rows has not
  // replied; a snapshot from before then arrives late.
  h.draws(PID1, s3, p7);
  h.read();
  expect(h.selection.current()).toEqual({
    kind: "none",
    why: "rows-unconfirmed",
  });
  expect(h.insets()).toEqual([]);
  h.heard();
  expect(h.selection.current()).toMatchObject({
    kind: "selected",
    session: s3,
    pid: PID1,
  });
  expect(h.insets()).toEqual([s3]);
  expect(h.lines).toContainEqual(
    expect.stringMatching(/^bar selection selected sid="s3" pid=101 by=claude/),
  );
  h.close();
});

test("one read that moves the keyboard between panes moves the bar once, through its placement", () => {
  const h = host();
  h.follow([
    [s1, p7],
    [s2, p8],
  ]);
  h.read();
  h.measure(s1);
  h.measure(s2);
  h.draws(PID1, s1, p7);
  h.draws(PID2, s2, p8);
  h.heard();
  expect(h.selection.current()).toMatchObject({ session: s1, by: "macos" });
  const before = h.lines.length;
  // tmux reports %8 active and %7 not, in the same read.
  h.read("%8");
  expect(h.selection.current()).toMatchObject({ session: s2, by: "macos" });
  expect(h.insets()).toEqual([s2]);
  expect(
    h.lines.slice(before).filter((line) => line.startsWith("bar selection")),
  ).toEqual([
    // The display binds to s2 and places it: no other answer between.
    "bar selection none why=placing was=selected",
    expect.stringMatching(/^bar selection selected sid="s2" .* was=none$/),
  ]);
  h.close();
});

test("after /clear in a pane with no word from Claude, the keyboard there names the conversation whose answer was taken last", () => {
  const h = host();
  h.follow([[s1, p7]]);
  h.read();
  h.measure(s1);
  h.draws(PID1, s1, p7);
  h.heard();
  expect(h.selection.current()).toMatchObject({ session: s1, by: "macos" });
  // /clear: s3 now prints in %7, and s1's demand still names it too. One
  // place, not two conversations' rows, has the keyboard.
  h.follow([
    [s1, p7],
    [s3, p7],
  ]);
  h.draws(PID1, s3, p7);
  h.measure(s3);
  h.read();
  h.heard();
  expect(h.selection.current()).toMatchObject({
    kind: "selected",
    session: s3,
    by: "macos",
  });
  expect(h.insets()).toEqual([s3]);
  // The keyboard leaves Claude: no conversation takes the display, and the
  // panel it leaves says so.
  h.typesIn({ kind: "none", why: "Screen locked" });
  expect(h.insets()).toEqual([]);
  expect(h.reasonOf(s3)).toBe("No conversation holds the display");
  h.close();
});
