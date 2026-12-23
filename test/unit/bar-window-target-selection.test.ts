import {
  clientKey,
  type Availability,
} from "../../src/bar-window/availability";
import { placePanel } from "../../src/bar-window/layout";
import { readServer } from "../../src/daemon/pane-visibility";

test.each(["compact", "JSON"])(
  "one panel follows a visible attachment over Claude's statusline using %s layouts",
  (format) => {
    let floatingSource = false;
    let floatBorder = "";
    const a = { tty: "/dev/ttys001", pid: 1001 },
      b = { tty: "/dev/ttys002", pid: 1002 };
    const observations = new Map<string, Availability>();
    let attached = [a, b];
    let textColumns = 80;
    let zoom = false;
    const snapshot = () => {
      const tile = (I: string, i: number, y: number, h: number) => ({
        t: "p",
        I,
        i,
        x: 0,
        y,
        w: 80,
        h,
      });
      const base = tile("%0", 1, 0, 24);
      const float = { ...tile("%3", 3, 19, 2), w: 8, z: 0 };
      const layout =
        format === "compact"
          ? "1234,80x24,0,0,0"
          : JSON.stringify({
              V: 2,
              L: floatBorder ? { t: "v", c: [base, float] } : base,
            });
      const read = readServer(
        [
          "B 71",
          "C $1 no-output",
          "P %0 $0 1 0 1 1 20 /dev/ttys003",
          `W @0|${layout}|${zoom ? JSON.stringify({ V: 2, L: base }) : ""}`,
          `L %0|$0|@0|0|0|${textColumns}|24|${Number(zoom)}|1|1|${floatingSource ? "single" : ""}`,
          ...(floatBorder ? [`L %3|$0|@0|0|19|8|2|0|1|1|${floatBorder}`] : []),
          ...attached.map(
            (c, i) => `K ${c.tty}|${c.pid}|$0|@0|0|0|0|bottom|on|${10 - i}`,
          ),
          "E 71",
        ].join("\t"),
      );
      if (
        read.kind !== "read" ||
        read.geometry.kind !== "ok" ||
        read.panels.kind !== "ok"
      )
        throw new Error(JSON.stringify(read));
      return {
        view: read.panels.value,
        pane: read.geometry.value.panes.get("%0")!,
      };
    };
    const visible = (client: typeof a) =>
      observations.set(clientKey(client), {
        kind: "availability",
        ...client,
        state: "measured",
        columns: 80,
        rows: 24,
        keyboard: "unknown",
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
    const locate = (preferred = a, rows = 2, top = 23 - rows) => {
      const { view, pane } = snapshot();
      return placePanel(
        view,
        pane,
        rows ? { via: "poll", top, rows } : null,
        preferred,
        observations,
      );
    };
    // The same pane and panel size can appear at any transcript position.
    expect(locate(a, 2, 6).placement).toMatchObject({
      kind: "inset",
      layout: { row: 6, height: 2 },
    });
    expect(locate(a, 2, 23).placement.kind).toBe("hidden");
    expect(locate().selected).toEqual(a);
    hidden(a);
    expect(locate().selected).toEqual(b);
    hidden(b);
    const neither = locate(b);
    expect(neither.selected).toBeUndefined();
    expect(neither.clients).toHaveLength(2);
    visible(a);
    expect(locate(b).selected).toEqual(a);
    // Claude's 24 rows end in the hint line, and the two statusline rows stand
    // right above it.
    expect(locate().placement).toMatchObject({
      kind: "inset",
      layout: { pid: a.pid, column: 0, row: 21, width: 80, height: 2 },
    });
    if (format === "JSON") {
      // A floating pane over the statusline rows, even by its border alone,
      // hides the panel; one that only abuts them does not.
      floatBorder = "single";
      expect(locate().placement.kind).toBe("hidden");
      zoom = true;
      expect(locate().placement.kind).toBe("inset");
      zoom = false;
      floatBorder = "none";
      expect(locate().placement.kind).toBe("inset");
      floatBorder = "";
      // Claude's own pane floating carries its statusline with it.
      floatingSource = true;
      expect(locate().placement).toMatchObject({
        kind: "inset",
        layout: { row: 21 },
      });
      floatingSource = false;
    }
    observations.set(clientKey(a), {
      kind: "availability",
      ...a,
      state: "locating",
    });
    expect(locate().placement.kind).toBe("hidden");
    observations.set(clientKey(a), {
      kind: "availability",
      ...a,
      state: "remeasuring",
    });
    expect(locate().placement.kind).toBe("hidden");
    observations.set(clientKey(a), {
      kind: "availability",
      ...a,
      state: "visible",
      reason: "No measured grid",
    });
    expect(locate().placement).toEqual({
      kind: "failed",
      issue: "No measured grid",
    });
    visible(b);
    expect(locate().selected).toEqual(b);
    attached = [];
    expect(locate(b).selected).toBeUndefined();
    attached = [b];
    // Claude printed seven rows even when the graphical menu can show more.
    expect(locate(b, 7).placement).toMatchObject({
      kind: "inset",
      layout: { row: 16, height: 7 },
    });
    // A modal scrollbar occupies a text column inside the same tile, and the
    // statusline is drawn in the text columns.
    textColumns = 79;
    expect(locate(b, 7).placement).toMatchObject({
      kind: "inset",
      layout: { width: 79, height: 7 },
    });
    textColumns = 80;
    observations.set(clientKey(b), {
      kind: "availability",
      ...b,
      state: "measured",
      columns: 79,
      rows: 24,
      keyboard: "unknown",
    });
    const outside = locate(b, 7);
    expect(outside.placement).toEqual({
      kind: "failed",
      issue: "Claude's statusline is outside the terminal viewport",
    });
    visible(b);
    // Until the page reports its content's rows there is nothing to lay.
    expect(locate(b, 0).placement.kind).toBe("hidden");
    expect(locate(b).selected).toEqual(b);
  },
);
