import fs from "node:fs";
import path from "node:path";
import { takenRequestOf } from "../../src/renderer/world-states";
import { drawRender, setUpRender } from "../../src/renderer/draw-bar";
import { parseFrame, plainOf, textOf } from "../../src/render/frame";
import { viewLanes } from "../../src/renderer/draw-bar";
import { LEVEL_KEY } from "../../src/config/view-level";
import { ASKER_GROUPS, askerOf } from "../helpers/level-groups";
import { DISCLOSURE_CLOSED } from "../../src/config/disclosure";
import type { Layer } from "../../src/config/config-snapshot";
import { MAX_VIEWER_ROWS } from "../../src/render/diagnostics";
import { cellWidth } from "../../src/render/picker";
import { stripRowsOf } from "../../src/render/statusline-geometry";
import { DIAGNOSTICS_VIEWING } from "../../src/config/door";
import { NO_DISPLAY_ISSUES } from "../../scripts/lib/draw-fixtures/displays";
import { viewerLink } from "../helpers/diagnostics-viewer";
import { effectsOf } from "../helpers/click";
import { UNFOLLOWED_FEEDS } from "../../src/config/lanes";
import { NO_VERBS } from "../helpers/renderer-parts";
import type { Tick } from "../../src/utils/instant";
import { AT, PROJECT, SESSION, rigHook } from "../helpers/session-rig";
import { answered, handIn, presentOf, READ } from "../helpers/main-renderer";
import type {
  MainRendererParts,
  RendererVerbs,
} from "../../src/renderer/verbs/port";

import {
  LIVE_REQUEST,
  dir,
  renderer,
  checked,
  configure,
  request,
  done,
  followFeed,
  dueFrame,
} from "../helpers/renderer-turns";

describe("a level view", () => {
  // The user's file and, handed in over it, a project file that chooses the
  // engine and says its own words: a bar a view at the user level draws
  // differently, followed by a feed. The user's words name the renderer the
  // payload says the session draws on.
  async function levelBar(verbs?: RendererVerbs) {
    const t = renderer(verbs);
    const context = checked(undefined, "level.json5");
    fs.writeFileSync(
      path.join(dir, "level.json5"),
      JSON.stringify({
        globals: { menuTimeout: 15 },
        segments: {
          said: { template: "USER-SAYS on {{ .displays.declaredRenderer }}" },
        },
        root: { h: ["said", ...ASKER_GROUPS] },
      }),
    );
    answered(await configure(t, context));
    const origin = context.requested;
    const config = t.rig.cache.snapshotFor(origin);
    const project: Layer = {
      role: "project",
      path: path.join(dir, "project.json5"),
      content: {
        kind: "text",
        text: JSON.stringify({
          globals: { renderer: "juiced" },
          segments: { said: { template: "PROJECT-SAYS" } },
        }),
      },
      listed: {},
    };
    answered(
      await handIn(t.r, {
        kind: "config",
        origin,
        config: { ...config, chain: [...config.chain, project] },
      }),
    );
    answered(await followFeed(t.r));
    const whole = await dueFrame(t.r);
    expect(textOf(parseFrame(whole.bar))).toContain("PROJECT-SAYS");
    answered(await done(t.r, { session: SESSION, id: whole.receipt }, true));
    return t;
  }

  // [LAW:effects-at-boundaries] What a level view changes is what is drawn:
  // the frame the feed pushes next draws the level, while the window, pane
  // and engine the host runs stay the whole bar's.
  test("a level held between requests reaches the next pushed frame, and the surface stays the whole bar's", async () => {
    const t = await levelBar();
    const surface = viewLanes(t.parts, SESSION, null);
    expect(surface).not.toBeNull();

    // Held and let go with no request between: the turn that wrote the key
    // ends by settling the view, and the next due frame draws it.
    t.parts.sessionState.set(SESSION, LEVEL_KEY, askerOf("user"));
    answered(await followFeed(t.r));
    const atUser = await dueFrame(t.r, 1);
    expect(textOf(parseFrame(atUser.bar))).toContain("USER-SAYS");
    expect(viewLanes(t.parts, SESSION, null)).toEqual(surface);
    answered(await done(t.r, { session: SESSION, id: atUser.receipt }, true));

    t.parts.sessionState.set(SESSION, LEVEL_KEY, DISCLOSURE_CLOSED);
    answered(await followFeed(t.r));
    const again = await dueFrame(t.r, 2);
    expect(textOf(parseFrame(again.bar))).toContain("PROJECT-SAYS");
  });

  // The project's file hands the bar to a tmux pane, and the session follows
  // that pane. A view at the user level leaves the project's file out, but the
  // pane still draws the bar, so the statusline still says where it went,
  // offers no reset the project's pin would undo, and the payload names the
  // pane's renderer.
  test("a level view hands the bar to the lane the whole bar chooses, and says what a reset leaves", async () => {
    const t = await levelBar();
    const { r } = t;
    const origin = checked(undefined, "level.json5").requested;
    const config = t.rig.cache.snapshotFor(origin);
    answered(
      await handIn(r, {
        kind: "config",
        origin,
        config: {
          ...config,
          chain: config.chain.map((layer) =>
            layer.role === "project"
              ? {
                  ...layer,
                  content: {
                    kind: "text",
                    text: JSON.stringify({
                      globals: { renderer: "tmux" },
                      segments: { said: { template: "PROJECT-SAYS" } },
                    }),
                  },
                }
              : layer,
          ),
        },
      }),
    );
    answered(
      await handIn(r, {
        kind: "viewers",
        viewers: {
          [SESSION]: {
            lanes: {
              statusline: { subscribers: 1, drawing: true },
              pane: { subscribers: 1, drawing: true },
            },
            pointer: null,
            shown: true,
            joined: 1,
          },
        },
      }),
    );
    const whole = await dueFrame(t.r, 1);
    const handoffText = (frame: typeof whole) =>
      frame.handoff === null ? null : textOf(parseFrame(frame.handoff));
    expect(handoffText(whole)).toContain("stays chosen by its config");
    answered(await done(t.r, { session: SESSION, id: whole.receipt }, true));

    t.parts.sessionState.set(SESSION, LEVEL_KEY, askerOf("user"));
    answered(await followFeed(t.r));
    answered(
      await handIn(r, {
        kind: "viewers",
        viewers: {
          [SESSION]: {
            lanes: {
              statusline: { subscribers: 1, drawing: true },
              pane: { subscribers: 1, drawing: true },
            },
            pointer: null,
            shown: true,
            joined: 1,
          },
        },
      }),
    );
    const atUser = await dueFrame(t.r, 2);
    expect(textOf(parseFrame(atUser.bar))).toContain("USER-SAYS on tmux");
    expect(handoffText(atUser)).toBe(handoffText(whole));
  });

  // [LAW:no-ambient-temporal-coupling] A view held is open state, so its
  // draw starts the menus' idle period; the close that ends it lets the
  // view go before the same due turn draws the feed's frame.
  test("the idle close lets a view go, and the frame of its own due turn draws every level", async () => {
    let parts: MainRendererParts | undefined;
    const t = await levelBar({
      ...NO_VERBS,
      closeIdle: () =>
        parts!.sessionState.set(SESSION, LEVEL_KEY, DISCLOSURE_CLOSED),
    });
    parts = t.parts;
    t.parts.sessionState.set(SESSION, LEVEL_KEY, askerOf("user"));
    answered(await followFeed(t.r));
    const atUser = await dueFrame(t.r, 1);
    expect(textOf(parseFrame(atUser.bar))).toContain("USER-SAYS");
    answered(await done(t.r, { session: SESSION, id: atUser.receipt }, true));

    const closed = await dueFrame(t.r, 1 + 15);
    expect(textOf(parseFrame(closed.bar))).toContain("PROJECT-SAYS");
  });

  test.each(["user", "project", "local"] as const)(
    "a view held at %s draws a menu shown",
    async (level) => {
      const { r, parts, rig } = renderer();
      const context = checked(undefined, "levels.json5");
      fs.writeFileSync(
        path.join(dir, "levels.json5"),
        JSON.stringify({ root: { h: ASKER_GROUPS } }),
      );
      await request({ r, rig }, READ, context);
      rig.sessionState.set(SESSION, LEVEL_KEY, askerOf(level));
      using setup = setUpRender(parts, takenRequestOf(context), READ, []);
      const { candidate } = drawRender(
        parts,
        setup,
        LIVE_REQUEST,
        new Set(),
        UNFOLLOWED_FEEDS,
        null,
      );
      expect(candidate.frame.menu.shown).toBe(true);
    },
  );
});

// [LAW:verifiable-goals] Someone who opens the viewer sees all of it, on the
// statusline the agent draws and on a feed's frame alike: every row the
// session's agent shows of a statusline and no more, the toolbar on the last,
// and no row past the columns the agent keeps, so the scrollbar's column
// stands.
describe("the diagnostics viewer stands whole in what the session's agent shows of a statusline", () => {
  // Flags enough that their one message needs more rows than any bound.
  const flags = Array.from({ length: 100 }, (_, i) => `--unknown-${i}`);
  // The open viewer as the statusline draws it and as a feed's frame does.
  async function viewers(
    termRows: number,
    strips: number | undefined,
    hook = rigHook(),
  ) {
    const terminal = { termCols: 60, termRows };
    const t = renderer(undefined, undefined, undefined, () => ({
      ...NO_DISPLAY_ISSUES,
      ...(strips !== undefined && { stripRows: stripRowsOf(strips) }),
    }));
    const current = checked(
      undefined,
      "config.json5",
      terminal,
      PROJECT,
      hook,
      flags,
    );
    const statusline = async () =>
      parseFrame(
        presentOf(answered(await request(t, READ, current)).effects).frame,
      );
    const open = viewerLink(await statusline(), "open");
    const [opens] = effectsOf(open!.url);
    t.parts.sessionState.set(SESSION, DIAGNOSTICS_VIEWING, opens!.args[2]!);
    answered(await followFeed(t.r));
    const feed = parseFrame((await dueFrame(t.r)).bar);
    return [await statusline(), feed];
  }
  test.each([
    ["in the client's terminal", 24, undefined, 7],
    ["at the viewer's own ceiling", 80, undefined, MAX_VIEWER_ROWS],
    // The strips' rows bound the bar whatever the client's terminal measures,
    // which shrinks as a strip trading rows with it grows.
    ["in the rows the session's strips leave it", 34, 9, 9],
    ["in strips taller than the client's statusline", 20, 9, 9],
    ["in a held strip shorter than the client's statusline", 40, 3, 3],
  ])("%s", async (_, termRows, strips, rows) => {
    for (const viewer of await viewers(termRows, strips)) {
      expect(viewer.rows).toHaveLength(rows);
      expect(plainOf(viewer.rows.at(-1)!.runs)).toContain("[1/1]");
      // 60 columns less Claude Code's two margins on each side.
      for (const row of viewer.rows)
        expect(cellWidth(plainOf(row.runs))).toBe(56);
      // The scrollbar's column, last in every row, from ▲ to ▼.
      const scrollbar = viewer.rows.map((row) => plainOf(row.runs).at(-1));
      expect([scrollbar[0], scrollbar.at(-1)]).toEqual(["▲", "▼"]);
    }
  });
  // Claude Code shows no statusline in a terminal 10 rows tall, so the
  // viewer takes the one row any bar takes: its toolbar.
  test("in a terminal too short for a statusline", async () => {
    for (const viewer of await viewers(10, undefined)) {
      expect(viewer.rows).toHaveLength(1);
      expect(plainOf(viewer.rows[0]!.runs)).toContain("[1/1]");
    }
  });
  // [LAW:one-source-of-truth] The session's agent's own footer bounds it:
  // Antigravity CLI shows every row under its 3-row prompt box, and keeps no
  // columns, where Claude Code would show 3 rows of these 16.
  test("in what Antigravity CLI shows, for a session it draws", async () => {
    const agy = { ...rigHook(), product: "antigravity" };
    for (const viewer of await viewers(16, undefined, agy)) {
      expect(viewer.rows).toHaveLength(13);
      expect(plainOf(viewer.rows.at(-1)!.runs)).toMatch(/\[1\/\d+\]/);
      for (const row of viewer.rows)
        expect(cellWidth(plainOf(row.runs))).toBe(60);
    }
  });
});

describe("the idle close", () => {
  test("closes, in a due turn, the menus of each session idle past its timeout, with no effect", async () => {
    const closed: Array<[string, number]> = [];
    const t = renderer({
      ...NO_VERBS,
      closeIdle: (sessionId, _latest, { idleS }) => {
        closed.push([sessionId, idleS]);
      },
    });
    t.parts.menuIdle.drew(SESSION, 0 as Tick, true, 30);
    const due = (tick: number) =>
      t.r.answer({
        kind: "event",
        released: [],
        handed: [],
        at: AT,
        tick: tick as Tick,
        event: { kind: "due" },
      });
    expect(answered(await due(29)).effects).toEqual([]);
    expect(closed).toEqual([]);
    const { effects, wake } = answered(await due(30));
    expect(effects).toEqual([]);
    expect(closed).toEqual([[SESSION, 30]]);
    // Taken as closed: no close is due until a draw shows a menu again.
    expect(wake).toBeNull();
    expect(answered(await due(1000)).effects).toEqual([]);
    expect(closed).toHaveLength(1);
  });
});
