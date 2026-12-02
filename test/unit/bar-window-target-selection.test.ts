import { clientKey, type Availability } from "../../src/bar-window/availability";
import { WindowLayout } from "../../src/bar-window/layout";
import { paneColumns, clientColumns } from "../helpers/tmux-layout-formats";
import { tmuxCall } from "../helpers/tmux-guard";

const target = { socket: "/fixture/server", server: 71, pane: "%0" };
const reservation = {
  title: "cc-candybar-window-test",
  holder: "/fixture/holder",
};

test("one panel follows a visible attachment and retires only its unusable reservation", async () => {
  const a = { tty: "/dev/ttys001", pid: 1001 },
    b = { tty: "/dev/ttys002", pid: 1002 };
  const observations = new Map<string, Availability>();
  let attached = [a, b];
  // Every tmux command the layout runs but its two reads changes the server.
  let writes = 0;
  let reservedRows = 0;
  let source: "live" | "dead" | "gone" = "live";
  const layout = new WindowLayout(
    {
      launch: async (spec) => {
        const call = tmuxCall(spec.args ?? []);
        expect([call.socket, call.server]).toEqual([
          target.socket,
          target.server,
        ]);
        const [cmd] = call.commands;
        let stdout = "";
        switch (cmd![0]) {
          case "list-clients":
            expect(cmd).toEqual([
              "list-clients",
              "-F",
              clientColumns + "|#{client_activity}",
            ]);
            stdout = attached
              .map((c, i) =>
                [
                  c.tty,
                  c.pid,
                  "$0",
                  "@0",
                  0,
                  0,
                  0,
                  "bottom",
                  "on",
                  10 - i,
                ].join("|"),
              )
              .join("\n");
            break;
          case "list-panes": {
            expect(cmd).toEqual([
              "list-panes",
              "-a",
              "-F",
              paneColumns + "|#{==:#{pane_title}," + reservation.title + "}",
            ]);
            const height = reservedRows ? 23 - reservedRows : 24;
            const rows = ["%8|$1|@1|0|0|80|24|0|1|1|0"];
            if (source !== "gone")
              rows.push(
                `%0|$0|@0|0|0|80|${height}|0|1|${Number(source === "live")}|0`,
              );
            if (reservedRows)
              rows.push(`%2|$0|@0|0|${height + 1}|80|${reservedRows}|0|0|1|1`);
            stdout = rows.join("\n");
            break;
          }
          case "split-window":
            expect(cmd!.slice(0, 12)).toEqual([
              "split-window",
              "-d",
              "-v",
              "-l",
              "2",
              "-T",
              reservation.title,
              "-t",
              "%0",
              "-P",
              "-F",
              "#{pane_id}",
            ]);
            reservedRows = 2;
            stdout = "%2\n";
            writes++;
            break;
          case "if-shell":
            expect(cmd!.slice(0, 5)).toEqual([
              "if-shell",
              "-F",
              "-t",
              "%2",
              `#{==:#{pane_title},${reservation.title}}`,
            ]);
            if (cmd![5] === "kill-pane -t %2") reservedRows = 0;
            else {
              expect(cmd![5]).toBe("resize-pane -y 23 -t %2");
              reservedRows = 22; // The divider and source still occupy one row each.
            }
            writes++;
            break;
          default:
            throw Error("unexpected window command: " + cmd!.join(" "));
        }
        return { ok: true, stdout, stderr: "", exitCode: 0 };
      },
    },
    target,
    reservation,
    "/fixture/tmux",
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
  expect((await locate("inset")).layout).toMatchObject({
    placement: "inset",
    pid: a.pid,
    width: 80,
    height: 2,
  });
  expect(reservedRows).toBe(2);
  // The counter sees the split that reserved those rows.
  expect(writes).toBeGreaterThan(0);
  observations.set(clientKey(a), {
    kind: "availability",
    ...a,
    state: "locating",
  });
  expect((await locate("inset")).layout.placement).toBe("hidden");
  expect(reservedRows).toBe(2);
  observations.set(clientKey(a), {
    kind: "availability",
    ...a,
    state: "remeasuring",
  });
  expect((await locate("inset")).layout.placement).toBe("hidden");
  expect(reservedRows).toBe(2);
  observations.set(clientKey(a), {
    kind: "availability",
    ...a,
    state: "visible",
    reason: "No measured grid",
  });
  expect((await locate("inset")).issue).toBe("No measured grid");
  expect(reservedRows).toBe(0);
  visible(b);
  expect((await locate("inset")).selected).toEqual(b);
  expect(reservedRows).toBe(2);
  attached = [];
  expect((await locate("inset", b)).selected).toBeUndefined();
  expect(reservedRows).toBe(0);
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
  expect(reservedRows).toBe(0);
  expect((await locate("inset", b)).selected).toEqual(b);
  // With 24 source rows, the divider and Claude each need one row.
  // A resize clamped by the server releases its old reservation.
  expect((await locate("inset", b, 23)).measureHeight).toBe(true);
  expect(reservedRows).toBe(0);
  expect((await locate("inset", b)).selected).toEqual(b);
  source = "dead";
  expect((await locate("inset", b)).closed).toBe(true);
  source = "gone";
  expect((await locate("inset", b)).closed).toBe(true);
});

test("closing the last docked source retires the follower when the tmux server exits", async () => {
  const layout = new WindowLayout(
    {
      launch: async () => ({
        ok: false,
        reason: "non-zero",
        exitCode: 1,
        signal: null,
        stdout: "",
        stderr: "no server running on " + target.socket,
      }),
    },
    target,
    reservation,
    "/fixture/tmux",
  );
  expect(await layout.locate("docked", 2, undefined, new Map())).toEqual({
    clients: [],
    layout: { kind: "layout", placement: "hidden" },
    closed: true,
    issue: "Claude's tmux pane closed",
  });
});
