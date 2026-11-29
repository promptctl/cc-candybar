import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { until } from "../scripts/lib/until";
import { clientKey, type Availability } from "../src/bar-window/availability";
import { WindowLayout } from "../src/bar-window/layout";
import { holdReservation } from "../src/bar-window/reservation";
import { tmuxExecutable } from "../src/proc/tmux";
import { WORLD } from "./helpers/host";
import { tmuxServer } from "./helpers/private-tmux";

// tmux owns the real reservation. Two synthetic terminal observations let
// this test exercise minimize, restore and scrollback without a display.
test("one panel follows a visible attachment and retires only its unusable reservation", async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "ccb-attachments-"));
  const tmux = tmuxServer(dir, { cols: 80, rows: 24 });
  const a = { tty: "/dev/ttys001", pid: 1001 },
    b = { tty: "/dev/ttys002", pid: 1002 };
  const held = await holdReservation(dir);
  const { title } = held.reservation;
  const executable = await tmuxExecutable(WORLD.launcher, "bar-window.tmux");
  const observations = new Map<string, Availability>();
  let attached = [a, b];
  // Every tmux command the layout runs but its two reads changes the server.
  let writes = 0;
  let survivor = false;
  try {
    const [session, window] = tmux
      .run(
        "display-message",
        "-p",
        "-t",
        tmux.pane,
        "#{session_id} #{window_id}",
      )
      .trim()
      .split(" ");
    const layout = new WindowLayout(
      {
        launch: async (spec) => {
          if (!["list-panes", "list-clients"].includes(spec.args?.[2] ?? ""))
            writes++;
          if (spec.args?.[2] !== "list-clients")
            return WORLD.launcher.launch(spec);
          const stdout = attached
            .map((c, i) =>
              [
                c.tty,
                c.pid,
                session,
                window,
                0,
                0,
                0,
                "bottom",
                "on",
                10 - i,
              ].join("|"),
            )
            .join("\n");
          return { ok: true, stdout, stderr: "", exitCode: 0 };
        },
      },
      { socket: tmux.socket, pane: tmux.pane },
      held.reservation,
      executable,
    );
    const visible = (client: typeof a) =>
      observations.set(clientKey(client), {
        kind: "availability",
        ...client,
        state: "visible",
        columns: 80,
        rows: 24,
      });
    const hidden = (client: typeof a) =>
      observations.set(clientKey(client), {
        kind: "availability",
        ...client,
        state: "hidden",
        reason: "Terminal minimized",
      });
    visible(a);
    visible(b);
    const locate = (placement: "inset" | "docked", preferred = a, rows = 2) =>
      layout.locate(placement, rows, preferred, observations);
    expect((await locate("docked")).selected).toEqual(a);
    hidden(a);
    expect((await locate("docked")).selected).toEqual(b);
    hidden(b);
    const neither = await locate("docked", b);
    expect(neither.selected).toBeUndefined();
    expect(neither.clients).toHaveLength(2);
    visible(a);
    expect((await locate("docked", b)).selected).toEqual(a);
    if (
      !tmux
        .run("list-commands")
        .split("\n")
        .find((command) => command.startsWith("split-window "))
        ?.includes("[-T title]")
    )
      return;
    const reserved = () =>
      tmux
        .run("list-panes", "-a", "-F", "#{pane_title}")
        .trim()
        .split("\n")
        .filter((t) => t === title);
    expect((await locate("inset")).layout).toMatchObject({
      placement: "inset",
      pid: a.pid,
      width: 80,
      height: 2,
    });
    expect(reserved()).toHaveLength(1);
    // The counter sees the split that reserved those rows.
    expect(writes).toBeGreaterThan(0);
    observations.set(clientKey(a), {
      kind: "availability",
      ...a,
      state: "locating",
    });
    expect((await locate("inset")).layout.placement).toBe("hidden");
    expect(reserved()).toHaveLength(1);
    observations.set(clientKey(a), {
      kind: "availability",
      ...a,
      state: "remeasuring",
    });
    expect((await locate("inset")).layout.placement).toBe("hidden");
    expect(reserved()).toHaveLength(1);
    observations.set(clientKey(a), {
      kind: "availability",
      ...a,
      state: "visible",
      reason: "No measured grid",
    });
    expect((await locate("inset")).issue).toBe("No measured grid");
    expect(reserved()).toHaveLength(0);
    visible(b);
    expect((await locate("inset")).selected).toEqual(b);
    expect(reserved()).toHaveLength(1);
    attached = [];
    expect((await locate("inset", b)).selected).toBeUndefined();
    expect(reserved()).toHaveLength(0);
    attached = [b];
    expect(await locate("inset", b, 50)).toMatchObject({
      issue: expect.stringMatching(/too small/),
      measureHeight: true,
    });
    const before = writes;
    expect((await locate("inset", b, 50)).measureHeight).toBe(true);
    expect(writes).toBe(before);
    observations.set(clientKey(b), {
      kind: "availability",
      ...b,
      state: "visible",
      columns: 79,
      rows: 24,
    });
    expect((await locate("inset", b, 50)).measureHeight).toBe(false);
    hidden(b);
    expect((await locate("inset", b, 50)).measureHeight).toBe(false);
    visible(b);
    expect(reserved()).toHaveLength(0);
    expect((await locate("inset", b)).selected).toEqual(b);
    // With 24 source rows, the divider and Claude each need one row.
    // A resize clamped by the real server releases its old reservation.
    expect((await locate("inset", b, 23)).measureHeight).toBe(true);
    expect(reserved()).toHaveLength(0);
    expect((await locate("inset", b)).selected).toEqual(b);
    tmux.run("new-session", "-d", "-s", "survivor");
    survivor = true;
    // A pane kept after Claude's process exited holds no Claude.
    tmux.run("set-option", "-p", "-t", tmux.pane, "remain-on-exit", "on");
    tmux.run("respawn-pane", "-k", "-t", tmux.pane, "true");
    await until(
      () =>
        tmux
          .run("display-message", "-p", "-t", tmux.pane, "#{pane_dead}")
          .trim() === "1",
      "Claude's pane kept after its process exited",
    );
    expect((await locate("inset", b)).closed).toBe(true);
    tmux.run("kill-pane", "-t", tmux.pane);
    expect((await locate("inset", b)).closed).toBe(true);
    // A closed source retires the follower, and its reservation goes with it.
    await held.release();
    await until(() => reserved().length === 0, "the reservation removed");
    expect(tmux.run("list-sessions", "-F", "#{session_name}").trim()).toBe(
      "survivor",
    );
  } finally {
    await held.release();
    if (survivor) tmux.run("kill-session", "-t", "survivor");
    tmux.kill();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("closing the last docked source retires the follower when the tmux server exits", async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "ccb-last-pane-"));
  const server = tmuxServer(dir, { cols: 80, rows: 24 });
  try {
    const layout = new WindowLayout(
      WORLD.launcher,
      server,
      { title: "cc-candybar-window-last", holder: path.join(dir, "w.sock") },
      "tmux",
    );
    server.run("kill-pane", "-t", server.pane);
    expect(await layout.locate("docked", 2, undefined, new Map())).toEqual({
      clients: [],
      layout: { kind: "layout", placement: "hidden" },
      closed: true,
      issue: "Claude's tmux pane closed",
    });
  } finally {
    server.kill();
    rmSync(dir, { recursive: true, force: true });
  }
});
