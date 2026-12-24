import type { PanelHandoff } from "../../src/bar-window/panel-protocol";
import type { JuicedFrame } from "../../src/daemon/frame-feed";
import {
  DEFAULT_RENDERER_NAME,
  engineInstance,
  parsedRendererName,
} from "../../src/daemon/foundations/renderer-name";
import { sessionIdOf } from "../../src/daemon/foundations/session-id";
import { PanelHandoffs } from "../../src/daemon/panel-handoff";
import type { PrintedRows } from "../../src/render/printed-statusline";
import { heldClock } from "../helpers/held-clock";

const session = sessionIdOf("demo");
const web = engineInstance(DEFAULT_RENDERER_NAME, "webkit");
const footer: PrintedRows = { top: 28, rows: 1, via: "juiced" };
const pressAt = (revision: number) => ({
  at: { row: 0, run: 0 },
  revision,
  button: 0,
  ctrl: false,
  shift: false,
  alt: false,
});
function reading(
  text = "14",
  link = "signed",
  transitions = true,
): JuicedFrame {
  return {
    cells: {
      depth: "none",
      motion: "still",
      pending: [],
      nextChange: Infinity,
      rows: [
        {
          kind: "bar",
          runs: [{ text, link }, { text: " | " }, { text: "other" }],
        },
      ],
    },
    fit: {
      transitions,
      parts: [
        [
          { kind: "body", key: "meter" },
          { kind: "join", left: "meter", right: "other" },
          null,
        ],
      ],
    },
  };
}
function rig() {
  const clock = heldClock(new Date(0));
  const commands: PanelHandoff[] = [];
  const ended: string[] = [];
  let seed = 17;
  const view: {
    visible: boolean;
    printed: PrintedRows | null;
    terminal?: JuicedFrame;
  } = { visible: true, printed: null };
  const host = new PanelHandoffs({
    clock,
    seed: () => ++seed,
    visible: () => view.visible,
    printed: () => view.printed,
    terminal: () => view.terminal,
    send: (_session, _owner, command) => commands.push(command),
    released: (_session, _owner, why) => ended.push(why),
  });
  // The display shows this session.
  host.bind(session);
  const select = () => host.selected(session, web, "window", "statusline");
  const back = () => host.selected(session, web, "statusline", "window");
  return { clock, commands, ended, host, view, select, back };
}

test("a resume holds the drawing through pane replacement and starts on the first visible confirmed pair", () => {
  const { clock, commands, host, view, select, ended } = rig();
  host.resume(session, web);
  view.visible = false;
  host.lost(session, web);
  clock.advance(19000);
  select();
  const hold = commands.at(-1)!;
  expect(hold.direction).toBe("hold");
  expect(host.using(web)).toBe(true);
  view.terminal = reading("12");
  view.printed = footer;
  host.arrive(session);
  view.visible = true;
  view.printed = { ...footer, via: "poll" };
  host.arrive(session);
  view.printed = { ...footer, rows: 2 };
  host.arrive(session);
  clock.advance(5000);
  expect(commands.every((c) => c.direction === "hold")).toBe(true);
  view.terminal = reading("17");
  view.printed = footer;
  host.arrive(session);
  const first = commands.at(-1)!;
  expect(first).toMatchObject({
    direction: "juiced",
    seed: hold.seed,
    frame: {
      rows: [
        {
          runs: [
            { text: "17", body: "meter", clickable: true },
            { text: " | ", left: "meter", right: "other" },
            { text: "other" },
          ],
        },
      ],
    },
  });
  expect(JSON.stringify(first)).not.toContain("signed");
  host.end(session, "complete", commands[0]!.seed);
  expect(ended).toEqual([]);
  host.end(session, "complete", first.seed);
  expect(host.using(web)).toBe(false);
  expect(clock.pending()).toBe(0);
  expect(ended).toEqual(["complete"]);
});

test("a slow panel takes only the newest reading and presses must still name the displayed action", () => {
  const { commands, host, view, select } = rig();
  view.printed = footer;
  select();
  for (const text of ["1", "2", "3"]) {
    view.terminal = reading(text);
    host.arrive(session);
  }
  const pictures = () => commands.flatMap((c) => (c.frame ? [c.frame] : []));
  expect(pictures()).toHaveLength(1);
  const revision = pictures()[0]!.revision;
  const press = pressAt(revision);
  expect(host.href(session, press)).toBeUndefined();
  host.presented(session, revision);
  expect(pictures().map((p) => p.rows[0]!.runs[0]!.text)).toEqual(["1", "3"]);
  expect(host.href(session, press)).toBe("signed");
  expect(host.href(session, { ...press, alt: true })).toBeUndefined();
  view.terminal = reading("3", "new action");
  host.arrive(session);
  expect(host.href(session, press)).toBeUndefined();
  host.presented(session, pictures()[1]!.revision);
  host.presented(session, pictures()[2]!.revision);
  expect(host.href(session, press)).toBeUndefined();
  expect(
    host.href(session, { ...press, revision: pictures()[2]!.revision }),
  ).toBe("new action");
  delete view.terminal;
  host.arrive(session);
  expect(commands.at(-1)?.direction).toBe("cancel");
  expect(host.owner(session)).toBeUndefined();
});

test("a cold WebKit panel receives the last visible source once, even if Juiced has retired", () => {
  const { clock, commands, host, view, back } = rig();
  view.terminal = reading();
  view.visible = false;
  back();
  expect(host.owner(session)).toBeUndefined();
  view.printed = footer;
  back();
  delete view.terminal;
  host.lost(session, web);
  host.arrive(session);
  clock.advance(7000);
  expect(commands).toHaveLength(0);
  host.arrive(session, "layout");
  host.arrive(session, "layout");
  expect(commands).toHaveLength(1);
  expect(commands[0]?.direction).toBe("web");
  expect(commands[0]?.frame?.rows[0]!.runs[0]!.text).toBe("14");
  host.lost(session, web);
  expect(commands.at(-1)?.direction).toBe("cancel");
  expect(clock.pending()).toBe(0);
});

test("a session the display does not show opens no switch, and one it leaves ends its own", () => {
  const { commands, ended, host, view, select, back } = rig();
  host.bind(null);
  select();
  view.terminal = reading("12");
  view.printed = footer;
  back();
  expect(commands).toEqual([]);
  expect(host.using(web)).toBe(false);
  host.bind(session);
  select();
  expect(host.using(web)).toBe(true);
  host.bind(sessionIdOf("other"));
  expect(host.using(web)).toBe(false);
  expect(ended).toEqual(["superseded"]);
  expect(commands.at(-1)).toMatchObject({ direction: "cancel" });
});

test("a presentation, completion or press from the conversation focus left changes nothing of the one it moved to", () => {
  const { commands, ended, host, view, select } = rig();
  view.printed = footer;
  view.terminal = reading();
  const b = sessionIdOf("b");
  const drawn = () => commands.flatMap((c) => (c.frame ? [c] : []));
  // This session's switch into the terminal draws, and its panel is slow to
  // present.
  select();
  const left = drawn()[0]!;
  // Focus moves to B, whose own switch opens and is presented.
  host.bind(b);
  expect(ended).toEqual(["superseded"]);
  host.selected(b, web, "window", "statusline");
  const toB = drawn()[1]!;
  host.presented(b, toB.frame!.revision);
  const said = commands.length;
  // The late presentation, completion and press find no switch of the session
  // focus left, and send B nothing.
  host.presented(session, left.frame!.revision);
  host.end(session, "complete", left.seed);
  expect(host.href(session, pressAt(left.frame!.revision))).toBeUndefined();
  expect(commands).toHaveLength(said);
  expect(ended).toEqual(["superseded"]);
  expect(host.owner(b)).toBe(web);
  expect(host.href(b, pressAt(toB.frame!.revision))).toBe("signed");
  host.close();
});

test("only the owner's lost panel ends a switch: another renderer's panel for the session is one the display already left", () => {
  const { ended, host, view, select } = rig();
  view.printed = footer;
  view.terminal = reading();
  select();
  host.lost(session, engineInstance(parsedRendererName("juiced")!, "webkit"));
  expect(host.owner(session)).toBe(web);
  expect(ended).toEqual([]);
  host.lost(session, web);
  expect(host.owner(session)).toBeUndefined();
  expect(ended).toEqual(["panel unavailable"]);
});

test("invisible windows, disabled motion, reversal, missing destinations and shutdown leave no presentation", () => {
  const { host, view, commands, clock, select, back } = rig();
  view.visible = false;
  select();
  expect(commands).toEqual([]);
  view.visible = true;
  view.printed = footer;
  view.terminal = reading("0", "does nothing", false);
  back();
  select();
  expect(host.owner(session)).toBeUndefined();
  delete view.terminal;
  select();
  host.arrive(session, "terminal");
  expect(host.owner(session)).toBeUndefined();
  select();
  back();
  expect(host.owner(session)).toBeUndefined();
  select();
  clock.advance(60000);
  view.terminal = reading();
  host.arrive(session);
  expect(commands.some((c) => c.frame)).toBe(false);
  select();
  expect(commands.at(-1)?.direction).toBe("juiced");
  host.close();
  expect([...host.sessions()]).toEqual([]);
  expect(clock.pending()).toBe(0);
});
