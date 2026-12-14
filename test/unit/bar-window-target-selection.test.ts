import { clientKey, type Availability } from "../../src/bar-window/availability";
import { WindowLayout } from "../../src/bar-window/layout";
import { splitStatuslineRows } from "../../src/utils/statusline-extent";

// The strip a bar taller than the statusline takes of a 24-row pane: the
// rows the statusline shows beside it, of the 23 the two divide.
const TALL = splitStatuslineRows(23);
import { paneColumns, clientColumns } from "../helpers/tmux-layout-formats";
import { tmuxCall } from "../helpers/tmux-guard";

const target = { socket: "/fixture/server", server: 71, pane: "%0" };
const reservation = {
  title: "cc-candybar-window-test",
  holder: "/fixture/holder",
};

test.each(["compact", "JSON"])("one panel follows a visible attachment and retires only its unusable reservation using %s layouts", async (format) => {
  let floatingSource = false;
  let floatBorder = "";
  const a = { tty: "/dev/ttys001", pid: 1001 },
    b = { tty: "/dev/ttys002", pid: 1002 };
  const observations = new Map<string, Availability>();
  let attached = [a, b];
  // Every tmux command the layout runs but its two reads changes the server.
  let writes = 0;
  let reservedRows = 0;
  let clamp = false;
  let refuseResize = false;
  let textColumns = 80;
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
              paneColumns + "|#{m:/bin/sh -c * " + reservation.title + " *,#{pane_start_command}}|#{?#{==:#{pane_id},%0},#{window_layout},}",
            ]);
            const height = reservedRows ? 23 - reservedRows : 24;
            const compact = reservedRows
              ? `80x24,0,0[80x${height},0,0,0,80x${reservedRows},0,${height + 1},2]`
              : "80x24,0,0,0";
            const tile = (I: string, i: number, y: number, h: number) => ({
              t: "p", I, i, x: 0, y, w: 80, h,
            });
            const original = tile("%0", 1, 0, height);
            const layout = format === "compact" ? "1234," + compact : JSON.stringify({
              V: 2, L: reservedRows ? {t: "v", c: [original, tile("%2", 0, height + 1, reservedRows), ...(floatBorder ? [{...tile("%3", 3, height - 1, 2), w: 8, z: 0}] : [])]} : original,
            });
            const rows = ["%8|$1|@1|0|0|80|24|0|1|1||0"];
            if (source !== "gone")
              rows.push(
                `%0|$0|@0|0|0|${textColumns}|${height}|0|1|${Number(source === "live")}|${floatingSource ? "single" : ""}|0|${layout}`,
              );
            if (reservedRows)
              rows.push(`%2|$0|@0|0|${height + 1}|80|${reservedRows}|0|0|1||1`);
            if (floatBorder) rows.push(`%3|$0|@0|0|${height - 1}|8|2|0|1|1|${floatBorder}|0|`);
            stdout = rows.join("\n");
            break;
          }
          case "split-window":
            expect(cmd!.slice(0, 10)).toEqual([
              "split-window",
              "-d",
              "-v",
              "-l",
              expect.stringMatching(new RegExp(`^(2|${TALL})$`)),
              "-t",
              "%0",
              "-P",
              "-F",
              "#{pane_id}",
            ]);
            reservedRows = Number(cmd![4]);
            stdout = "%2\n";
            writes++;
            break;
          case "if-shell":
            expect(cmd!.slice(0, 5)).toEqual([
              "if-shell",
              "-F",
              "-t",
              "%2",
              `#{m:/bin/sh -c * ${reservation.title} *,#{pane_start_command}}`,
            ]);
            if (cmd![5] === "kill-pane -t %2") reservedRows = 0;
            else {
              expect(cmd![5]).toBe(`resize-pane -y ${TALL} -t %2`);
              if (refuseResize)
                return {
                  ok: false,
                  reason: "non-zero",
                  exitCode: 1,
                  signal: null,
                  stdout: "",
                  stderr: "can't find pane: %2",
                };
              reservedRows = clamp ? TALL - 1 : TALL;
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
  const locate = (preferred = a, rows = 2) =>
    layout.locate(rows, preferred, observations);
  expect((await locate()).selected).toEqual(a);
  hidden(a);
  expect((await locate()).selected).toEqual(b);
  hidden(b);
  const neither = await locate(b);
  expect(neither.selected).toBeUndefined();
  expect(neither.clients).toHaveLength(2);
  visible(a);
  expect((await locate(b)).selected).toEqual(a);
  expect((await locate()).layout).toMatchObject({
    placement: "inset",
    pid: a.pid,
    width: 80,
    height: 2,
  });
  expect(reservedRows).toBe(2);
  // Claude's pane and the strip divide the same rows whatever the strip
  // holds of them: 24 less the divider between the two.
  expect((await locate()).splitRows).toBe(23);
  if (format === "JSON") {
    const beforeCover = writes;
    floatBorder = "single";
    expect((await locate()).layout.placement).toBe("hidden");
    expect(writes).toBe(beforeCover);
    floatBorder = "none";
    expect((await locate()).layout.placement).toBe("inset");
    expect(writes).toBe(beforeCover);
    floatBorder = "";
    floatingSource = true;
    expect((await locate()).issue).toMatch(/tiled tmux pane/);
    expect(reservedRows).toBe(0);
    floatingSource = false;
    expect((await locate()).layout.placement).toBe("inset");
  }
  // The counter sees the split that reserved those rows.
  expect(writes).toBeGreaterThan(0);
  observations.set(clientKey(a), {
    kind: "availability",
    ...a,
    state: "locating",
  });
  const locating = await locate();
  expect(locating.layout.placement).toBe("hidden");
  // The strip kept for the window's return still takes rows from Claude's
  // pane, so the statusline there stays at its bound.
  expect(locating.splitRows).toBe(23);
  expect(reservedRows).toBe(2);
  observations.set(clientKey(a), {
    kind: "availability",
    ...a,
    state: "remeasuring",
  });
  expect((await locate()).layout.placement).toBe("hidden");
  expect(reservedRows).toBe(2);
  observations.set(clientKey(a), {
    kind: "availability",
    ...a,
    state: "visible",
    reason: "No measured grid",
  });
  expect((await locate()).issue).toBe("No measured grid");
  expect(reservedRows).toBe(0);
  visible(b);
  expect((await locate()).selected).toEqual(b);
  expect(reservedRows).toBe(2);
  attached = [];
  expect((await locate(b)).selected).toBeUndefined();
  expect(reservedRows).toBe(0);
  attached = [b];
  // A bar taller than the statusline Claude Code shows beside the strip
  // stands no taller than that statusline.
  const tall = await locate(b, 50);
  expect(tall.layout).toMatchObject({
    placement: "inset",
    height: TALL,
  });
  expect(tall.splitRows).toBe(23);
  const before = writes;
  textColumns = 79; // A modal scrollbar occupies a text column inside the same tile.
  expect((await locate(b, 50)).layout.height).toBe(TALL);
  expect(writes).toBe(before);
  textColumns = 80;
  observations.set(clientKey(b), {
    kind: "availability",
    ...b,
    state: "visible",
    columns: 79,
    rows: 24,
  });
  expect((await locate(b, 50)).layout.placement).toBe("hidden");
  hidden(b);
  expect((await locate(b, 50)).layout.placement).toBe("hidden");
  visible(b);
  expect(reservedRows).toBe(0);
  expect((await locate(b)).selected).toEqual(b);
  // With 24 source rows, the divider and Claude each need one row.
  // A resize clamped by the server releases its old reservation.
  clamp = true;
  expect((await locate(b, 23)).issue).toMatch(/could not reserve/);
  expect(reservedRows).toBe(0);
  expect((await locate(b)).selected).toEqual(b);
  // A resize tmux refuses removes the strip, and the pass reports that none
  // stands, so the split reaching the host is the one tmux holds.
  refuseResize = true;
  const refused = await locate(b, 50);
  expect(refused.issue).toMatch(/could not reserve.*can't find pane/);
  expect(refused.layout.placement).toBe("hidden");
  expect(refused.splitRows).toBeNull();
  expect(reservedRows).toBe(0);
  refuseResize = false;
  expect((await locate(b)).selected).toEqual(b);
  source = "dead";
  expect((await locate(b)).closed).toBe(true);
  source = "gone";
  expect((await locate(b)).closed).toBe(true);
});

test("closing the last source retires the follower when the tmux server exits", async () => {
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
  expect(await layout.locate(2, undefined, new Map())).toEqual({
    clients: [],
    layout: { kind: "layout", placement: "hidden" },
    splitRows: null,
    closed: true,
    issue: "Claude's tmux pane closed",
  });
});
