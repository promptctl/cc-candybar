import { NO_DISPLAY_ISSUES } from "../../scripts/lib/draw-fixtures/displays";
import { textOf, type Frame } from "../../src/render/frame";
import { linksOf } from "../../src/click/read";
import { linkUrls } from "../helpers/frame";
import { durableConfig } from "../helpers/durable-config";
import { POLLED } from "../../src/config/settings-menu";
import { SETTINGS } from "../../src/config/setting-projections";
import { effectsOf } from "../helpers/click";
import { instantOf } from "../../src/utils/instant";
import {
  RENDERERS,
  RENDERER_NAMES,
  RENDERER_SETTING,
  MOVING_FPS,
  type Renderer,
  UNFOLLOWED_FEEDS,
  type LaneFeeds,
} from "../../src/config/lanes";
import { RENDERER_HELP } from "../../src/help-text";
import { DOOR_GLYPH } from "../../src/config/glyph-library";
import {
  SID,
  TWO_SEGMENT_ROOT,
  settingsMenuRig as rig,
  showSetting,
  type RigDisplays,
  writesTo,
} from "../helpers/settings-menu-rig";

// 🎨 look's renderer: one setting, four ways to draw the bar.
describe("the renderer", () => {
  const openRenderer = async (
    facts: {
      tmuxPane?: string;
      displays?: RigDisplays;
      statusline?: boolean;
      renderer?: Renderer;
    } = {},
  ) => {
    const r = rig(TWO_SEGMENT_ROOT);
    if (facts.renderer) r.sessionState.set(SID, "renderer", facts.renderer);
    r.tmuxPane = facts.tmuxPane ?? "";
    r.displays = facts.displays ?? { ...NO_DISPLAY_ISSUES, attached: false };
    r.statusline = facts.statusline ?? true;
    await r.click(writesTo(r.config, r.render(), "candybar.menu")[0]!);
    await showSetting(r, RENDERER_SETTING);
    const opener = linksOf(r.render()).find((l) =>
      l.text.includes("📺 renderer"),
    );
    if (opener === undefined) throw new Error("no link opens 📺 renderer");
    await r.click(opener.url);
    return { r };
  };

  // The text the frame draws bold: the renderer in force, among the rows.
  const boldText = (frame: Frame): string =>
    frame.rows
      .flatMap(({ runs }) => runs)
      .filter((run) => run.attrs?.includes("bold") === true)
      .map((run) => run.text)
      .join("");
  // A row of the list: the renderer's name, then what it is or what it needs.
  const rowOf = (frame: Frame, renderer: Renderer): string =>
    textOf(frame)
      .split("\n")
      .find((l) => l.includes(`${RENDERERS[renderer].label}  `))!;
  // A renderer's option in the open list: its label, then what it is.
  const linkOf = (frame: Frame, renderer: Renderer) =>
    linksOf(frame).find((l) =>
      l.text.startsWith(`${RENDERERS[renderer].label}  `),
    );
  const EVERYWHERE = {
    tmuxPane: "%1",
    displays: { ...NO_DISPLAY_ISSUES, attached: true },
  } as const;

  test("the default renderer picker selects WebKit without a saved choice", async () => {
    const { r } = await openRenderer(EVERYWHERE);
    try {
      expect(boldText(r.render())).toContain(RENDERERS.web.label);
      expect(r.sessionState.get(SID, "renderer")).toBeNull();
    } finally {
      r.dispose();
    }
  });

  test("choosing a renderer is its setting's write, and marks it", async () => {
    const { r } = await openRenderer(EVERYWHERE);
    try {
      for (const name of RENDERER_NAMES) {
        await r.click(linkOf(r.render(), name)!.url);
        expect(r.sessionState.get(SID, "renderer")).toBe(name);
        expect(
          RENDERER_NAMES.filter((n) =>
            boldText(r.render()).includes(RENDERERS[n].label),
          ),
        ).toEqual([name]);
      }
    } finally {
      r.dispose();
    }
  });

  test("reset all clears padding and leaves the saved renderer to its own reset", async () => {
    const durable = durableConfig("cc-candybar-reset-all-");
    const r = rig("{ globals: { renderer: 'web', padding: 4 } }", durable);
    const link = (label: string) =>
      linksOf(r.render()).find(({ text }) => text === label);
    try {
      r.tmuxPane = EVERYWHERE.tmuxPane;
      r.displays = EVERYWHERE.displays;
      await r.click(writesTo(r.config, r.render(), "candybar.menu")[0]!);
      await r.click(link("⟲")!.url);
      await r.click(link("⟲ reset all?")!.url);
      expect(durable.parsed().globals).toEqual({ renderer: "web" });
      expect(link("⟲")).toBeUndefined();

      await showSetting(r, "renderer");
      const reset = linksOf(r.render()).find(
        ({ text, url }) =>
          text === "↺" &&
          effectsOf(url).some(
            (e) => e.verb === "reset-config" && e.args[2] === "renderer",
          ),
      );
      await r.click(reset!.url);
      expect(durable.parsed()).not.toHaveProperty("globals.renderer");
    } finally {
      r.dispose();
      durable.dispose();
    }
  });

  test("a local Claude outside tmux offers a process-bound restart only on the juiced row", async () => {
    const { r } = await openRenderer({
      displays: { ...NO_DISPLAY_ISSUES, attached: false, relaunchPid: 314 },
    });
    try {
      const frame = r.render();
      const [effect] = effectsOf(linkOf(frame, "juiced")!.url);
      expect(effect?.verb).toEqual("attach-renderer");
      expect(effect?.args.slice(0, 2)).toEqual([SID, "314"]);
      expect(
        effectsOf(linkOf(frame, "native")!.url).map((e) => e.verb),
      ).not.toContain("attach-renderer");
    } finally {
      r.dispose();
    }
  });

  test("a renderer the session cannot use stays listed, says what it needs, and takes no click", async () => {
    const { r } = await openRenderer();
    try {
      const frame = r.render();
      expect(rowOf(frame, "juiced")).toContain(
        "needs an attached Claude session or a local Claude session on macOS",
      );
      expect(rowOf(frame, "tmux")).toContain(
        "needs Claude Code running in a tmux pane",
      );
      expect(rowOf(frame, "web")).toContain(
        "needs Claude Code running in a tmux pane",
      );
      for (const name of ["juiced", "tmux", "web"] as const)
        expect(linkOf(frame, name)).toBeUndefined();
      expect(linkOf(frame, "native")).toBeDefined();
    } finally {
      r.dispose();
    }
  });

  // The renderer's session key, which every pick and the ↺ write.
  const RENDERER_KEY = SETTINGS[RENDERER_SETTING].sessionKey;

  test("for an agent that shows no statusline, no click chooses a renderer, the control says why, and the readout follows the pane", async () => {
    // Everything a renderer can ask of a session is there but the statusline.
    const { r } = await openRenderer({ ...EVERYWHERE, statusline: false });
    try {
      const frame = r.render();
      // The setting is shared with every other agent's sessions and decides
      // nothing here, so nothing on the menu, open or closed, writes it.
      expect(writesTo(r.config, frame, RENDERER_KEY)).toEqual([]);
      for (const name of RENDERER_NAMES)
        expect(linkOf(frame, name)).toBeUndefined();
      expect(textOf(frame)).toContain(
        "this session's agent shows no statusline, so it draws on the tmux pane",
      );
      // The setting still prefers the WebKit window, and the bar's lane
      // is the tmux pane's, which no subscriber follows yet.
      expect(textOf(frame)).toContain("no subscriber");
    } finally {
      r.dispose();
    }
  });

  test("for an agent that shows its statusline, the renderer is chosen by a click and the control gives no reason", async () => {
    const { r } = await openRenderer(EVERYWHERE);
    try {
      const frame = r.render();
      expect(writesTo(r.config, frame, RENDERER_KEY)).not.toEqual([]);
      expect(textOf(frame)).not.toContain("shows no statusline");
    } finally {
      r.dispose();
    }
  });

  test("for an agent that shows its statusline, the native statusline has no lane to read out", async () => {
    const { r } = await openRenderer({ ...EVERYWHERE, renderer: "native" });
    try {
      expect(textOf(r.render())).not.toContain("no subscriber");
    } finally {
      r.dispose();
    }
  });

  test("the WebKit window says why the window helper cannot place it", async () => {
    const issue = "the window helper needs Accessibility access";
    const { r } = await openRenderer({
      tmuxPane: "%1",
      displays: { attached: false, windowIssue: issue, tmuxIssue: "" },
    });
    try {
      const frame = r.render();
      expect(rowOf(frame, "web")).toContain(issue);
      expect(linkOf(frame, "web")).toBeUndefined();
      expect(linkOf(frame, "tmux")).toBeDefined();
    } finally {
      r.dispose();
    }
  });

  test("a tmux server the host cannot observe is the reason beside the tmux pane and the WebKit window, before the window's own", async () => {
    const lost =
      "The host cannot observe this tmux server: tmux listed no clients: candybar needs tmux 3.4 or later";
    const { r } = await openRenderer({
      tmuxPane: "%1",
      displays: {
        attached: false,
        windowIssue: "the window helper needs Accessibility access",
        tmuxIssue: lost,
      },
    });
    try {
      const frame = r.render();
      for (const renderer of ["tmux", "web"] as const) {
        expect(rowOf(frame, renderer)).toContain(lost);
        expect(linkOf(frame, renderer)).toBeUndefined();
      }
      expect(rowOf(frame, "web")).not.toContain("Accessibility");
      expect(linkOf(frame, "native")).toBeDefined();
    } finally {
      r.dispose();
    }
  });

  // The renderer carousel's ◀ ▶: the step links of its own apply action.
  const rendererSteps = (frame: Frame) =>
    linksOf(frame).filter(
      (l) =>
        (l.text === "◀" || l.text === "▶") &&
        effectsOf(l.url).some(
          (e) => e.verb === "ring-state" && e.args[1]!.includes("renderer"),
        ),
    );
  test("the renderer's ▶ steps over a renderer the session cannot use", async () => {
    const { r } = await openRenderer({
      tmuxPane: "%1",
      renderer: "native",
      displays: { ...NO_DISPLAY_ISSUES, attached: false },
    });
    try {
      const next = rendererSteps(r.render()).find((l) => l.text === "▶");
      if (next === undefined) throw new Error("the renderer has no ▶");
      await r.click(next.url);
      expect(r.sessionState.get(SID, "renderer")).toBe("tmux");
    } finally {
      r.dispose();
    }
  });
  test("a persist carousel over the renderers steps the file over a renderer the session cannot use", async () => {
    const durable = durableConfig("cc-candybar-renderer-pin-");
    const r = rig(
      `{
        globals: { renderer: "native" },
        actions: {
          pinRenderer: { persist: 'renderer', from: 'renderers' },
          pinList: { set: 'pinlist', to: 'open' },
        },
        segments: { pin: { template: '{{ carousel "pinRenderer" "pinList" "pin" }}' } },
        root: { h: ['pin'] },
      }`,
      durable,
    );
    try {
      r.tmuxPane = "%1";
      r.displays = { ...NO_DISPLAY_ISSUES, attached: false };
      const next = linksOf(r.render()).find(
        (l) =>
          l.text === "▶" &&
          effectsOf(l.url).some((e) => e.verb === "ring-config"),
      );
      if (next === undefined) throw new Error("the pin carousel has no ▶");
      await r.click(next.url);
      expect(durable.text()).toMatch(/renderer: ['"]tmux['"]/);
    } finally {
      r.dispose();
      durable.dispose();
    }
  });
  test("with nowhere else to go, the renderer's arrows are drawn and take no click", async () => {
    const { r } = await openRenderer({ renderer: "native" });
    try {
      const frame = r.render();
      expect(textOf(frame)).toContain("◀ 📺 renderer ▶");
      expect(rendererSteps(frame)).toEqual([]);
    } finally {
      r.dispose();
    }
  });

  test("its (?) says what each renderer is and how to start a juiced session", async () => {
    const { r } = await openRenderer(EVERYWHERE);
    try {
      for (const line of RENDERER_HELP)
        expect(textOf(r.render())).not.toContain(line);
      const key = "candybar.help.renderer";
      const url = linkUrls(r.render()).find((u) => {
        const effects = effectsOf(u);
        return effects.length === 1 && effects[0]!.args[1] === key;
      });
      if (url === undefined) throw new Error(`no (?) writes ${key}`);
      await r.click(url);
      for (const line of RENDERER_HELP)
        expect(textOf(r.render())).toContain(line);
    } finally {
      r.dispose();
    }
  });

});

// [LAW:verifiable-goals] candybar-animation-wbxz.a4h: a lane toggle says what
// its frames are doing, so whether a lane works can be seen from the bar.

describe("the renderer's readout", () => {
  const SPINNER = /[⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏]/u;
  const showToggles = async (): Promise<ReturnType<typeof rig>> => {
    const r = rig(TWO_SEGMENT_ROOT);
    await r.click(writesTo(r.config, r.render(), "candybar.menu")[0]!);
    await showSetting(r, RENDERER_SETTING);
    r.sessionState.set(SID, "renderer", "juiced");
    return r;
  };
  const lineOf = (rendered: Frame): string =>
    textOf(rendered)
      .split("\n")
      .find((l) => l.includes("📺 renderer"))!;
  const following = (feed: Partial<LaneFeeds["statusline"]>): LaneFeeds => ({
    ...UNFOLLOWED_FEEDS,
    statusline: { subscribers: 1, fps: MOVING_FPS, shown: true, ...feed },
  });

  test("under the native statusline, the renderer says nothing more", async () => {
    const r = await showToggles();
    try {
      r.sessionState.set(SID, "renderer", "native");
      const line = lineOf(r.render(following({})));
      expect(line).not.toMatch(/fps|no subscriber/u);
      expect(line).not.toMatch(SPINNER);
    } finally {
      r.dispose();
    }
  });

  test("chosen with nobody following, it says so, and nothing turns", async () => {
    const r = await showToggles();
    try {
      const line = lineOf(r.render());
      expect(line).toContain("no subscriber");
      expect(line).not.toMatch(SPINNER);
    } finally {
      r.dispose();
    }
  });

  test("followed, it counts the frames pushed and its spinner turns every frame", async () => {
    const r = await showToggles();
    try {
      const t0 = 1_792_573_980;
      const glyphs = [0, 1, 2].map(
        (n) =>
          lineOf(
            r.render(
              following({}),
              instantOf(new Date((t0 + n / MOVING_FPS + 0.001) * 1000)),
            ),
          ).match(SPINNER)![0],
      );
      expect(new Set(glyphs).size).toBe(3);
      expect(lineOf(r.render(following({ fps: 29 })))).toMatch(
        new RegExp(`${SPINNER.source} 29 fps`, "u"),
      );
      expect(lineOf(r.render(following({}))).includes("off screen")).toBe(
        false,
      );
    } finally {
      r.dispose();
    }
  });

  test("followed from a pane judged off screen, it says so", async () => {
    const r = await showToggles();
    try {
      expect(lineOf(r.render(following({ fps: 1, shown: false })))).toMatch(
        / 1 fps · off screen/u,
      );
    } finally {
      r.dispose();
    }
  });
});

// [LAW:verifiable-goals] Every bar says how it is redrawn, in its own cell
// right after the door: a bar the feed draws shows the pace the feed draws it
// at (not a count of pushes, which is the lane toggle's); a bar answering
// Claude Code's request shows that it is polled. Every form is one width.
describe("the frame rate beside the door", () => {
  const doorLine = (rendered: Frame): string =>
    textOf(rendered).split("\n")[0]!;
  // The readout is the next text after the door: only padding and chrome
  // between them.
  const afterDoor = (readout: string): RegExp =>
    new RegExp(`${DOOR_GLYPH}[^\\p{L}\\p{N}]*${readout}`, "u");

  test("a frame the feed drew shows the rate the feed draws at, after the door", () => {
    const r = rig(TWO_SEGMENT_ROOT);
    try {
      const line = doorLine(
        r.render(undefined, undefined, { by: "feed", fps: MOVING_FPS }),
      );
      expect(line).toMatch(afterDoor(`${MOVING_FPS} fps`));
    } finally {
      r.dispose();
    }
  });

  test("a request's answer shows that Claude Code polls the bar", () => {
    const r = rig(TWO_SEGMENT_ROOT);
    try {
      const line = doorLine(r.render());
      expect(line).toMatch(afterDoor(POLLED));
      expect(line).not.toMatch(/fps/u);
    } finally {
      r.dispose();
    }
  });

  test("the still pace and polled take the moving pace's width, so nothing after the door moves", () => {
    const r = rig(TWO_SEGMENT_ROOT);
    try {
      const still = doorLine(
        r.render(undefined, undefined, { by: "feed", fps: 1 }),
      );
      const moving = doorLine(
        r.render(undefined, undefined, { by: "feed", fps: MOVING_FPS }),
      );
      const polled = doorLine(r.render());
      // The equal lengths are the padding: an unpadded form would be shorter.
      expect(still).toMatch(afterDoor("1 fps"));
      expect(still.length).toBe(moving.length);
      expect(polled.length).toBe(moving.length);
    } finally {
      r.dispose();
    }
  });
});
