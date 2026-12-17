import { clientKey, type Availability } from "../../src/bar-window/availability";
import { WindowLayout } from "../../src/bar-window/layout";
import { paneColumns, clientColumns } from "../helpers/tmux-layout-formats";
import { tmuxCall } from "../helpers/tmux-guard";

const target = { socket: "/fixture/server", server: 71, pane: "%0" };

// The follower only reads tmux: its fake answers the two reads and fails any
// other command.
test.each(["compact", "JSON"])("one panel follows a visible attachment over Claude's statusline using %s layouts", async (format) => {
  let floatingSource = false;
  let floatBorder = "";
  const a = { tty: "/dev/ttys001", pid: 1001 },
    b = { tty: "/dev/ttys002", pid: 1002 };
  const observations = new Map<string, Availability>();
  let attached = [a, b];
  let textColumns = 80;
  let source: "live" | "dead" | "gone" = "live";
  const layout = new WindowLayout(
    {
      launch: async (spec) => {
        const call = tmuxCall(spec.args);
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
              paneColumns + "|#{?#{==:#{pane_id},%0},#{window_visible_layout},}",
            ]);
            const tile = (I: string, i: number, y: number, h: number) => ({
              t: "p", I, i, x: 0, y, w: 80, h,
            });
            const float = { ...tile("%3", 3, 19, 2), w: 8, z: 0 };
            const layout =
              format === "compact"
                ? "1234,80x24,0,0,0"
                : JSON.stringify({
                    V: 2,
                    L: floatBorder
                      ? { t: "v", c: [tile("%0", 1, 0, 24), float] }
                      : tile("%0", 1, 0, 24),
                  });
            const rows = ["%8|$1|@1|0|0|80|24|0|1|1||"];
            if (source !== "gone")
              rows.push(
                `%0|$0|@0|0|0|${textColumns}|24|0|1|${Number(source === "live")}|${floatingSource ? "single" : ""}|${layout}`,
              );
            if (floatBorder) rows.push(`%3|$0|@0|0|19|8|2|0|1|1|${floatBorder}|`);
            stdout = rows.join("\n");
            break;
          }
          default:
            throw Error("unexpected window command: " + cmd!.join(" "));
        }
        return { ok: true, stdout, stderr: "", exitCode: 0 };
      },
    },
    target,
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
  const locate = (preferred = a, rows = 2, top = 23 - rows) =>
    layout.locate(rows ? {via:"poll", top,rows} : null, preferred, observations);
  // The same pane and panel size can appear at any transcript position.
  expect((await locate(a, 2, 6)).layout).toMatchObject({placement:"inset",row:6,height:2});
  expect((await locate(a, 2, 23)).layout.placement).toBe("hidden");
  expect((await locate()).selected).toEqual(a);
  hidden(a);
  expect((await locate()).selected).toEqual(b);
  hidden(b);
  const neither = await locate(b);
  expect(neither.selected).toBeUndefined();
  expect(neither.clients).toHaveLength(2);
  visible(a);
  expect((await locate(b)).selected).toEqual(a);
  // Claude's 24 rows end in the hint line, and the two statusline rows stand
  // right above it.
  expect((await locate()).layout).toMatchObject({
    placement: "inset",
    pid: a.pid,
    column: 0,
    row: 21,
    width: 80,
    height: 2,
  });
  if (format === "JSON") {
    // A floating pane over the statusline rows, even by its border alone,
    // hides the panel; one that only abuts them does not.
    floatBorder = "single";
    expect((await locate()).layout.placement).toBe("hidden");
    floatBorder = "none";
    expect((await locate()).layout.placement).toBe("inset");
    floatBorder = "";
    // Claude's own pane floating carries its statusline with it.
    floatingSource = true;
    expect((await locate()).layout).toMatchObject({ placement: "inset", row: 21 });
    floatingSource = false;
  }
  observations.set(clientKey(a), {
    kind: "availability",
    ...a,
    state: "locating",
  });
  expect((await locate()).layout.placement).toBe("hidden");
  observations.set(clientKey(a), {
    kind: "availability",
    ...a,
    state: "remeasuring",
  });
  expect((await locate()).layout.placement).toBe("hidden");
  observations.set(clientKey(a), {
    kind: "availability",
    ...a,
    state: "visible",
    reason: "No measured grid",
  });
  expect((await locate()).issue).toBe("No measured grid");
  visible(b);
  expect((await locate()).selected).toEqual(b);
  attached = [];
  expect((await locate(b)).selected).toBeUndefined();
  attached = [b];
  // Claude printed seven rows even when the graphical menu can show more.
  expect((await locate(b, 7)).layout).toMatchObject({
    placement: "inset",
    row: 16,
    height: 7,
  });
  // A modal scrollbar occupies a text column inside the same tile, and the
  // statusline is drawn in the text columns.
  textColumns = 79;
  expect((await locate(b, 7)).layout).toMatchObject({ width: 79, height: 7 });
  textColumns = 80;
  observations.set(clientKey(b), {
    kind: "availability",
    ...b,
    state: "visible",
    columns: 79,
    rows: 24,
  });
  const outside = await locate(b, 7);
  expect(outside.layout.placement).toBe("hidden");
  expect(outside.issue).toMatch(/outside the terminal viewport/);
  visible(b);
  // Until the page reports its content's rows there is nothing to lay.
  expect((await locate(b, 0)).layout.placement).toBe("hidden");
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
  );
  expect(await layout.locate(null, undefined, new Map())).toEqual({
    clients: [],
    layout: { kind: "layout", placement: "hidden" },
    closed: true,
    issue: "Claude's tmux pane closed",
  });
});
