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
import { PER_RENDERER } from "../../src/config/globals-fields";
import { ANIMATION_SPEED_NAMES } from "../../src/themes/policy";
import { globalsFor } from "../../scripts/lib/draw-fixtures/selection";
import { DOOR_GLYPH } from "../../src/config/glyph-library";
import {
  SID,
  TWO_SEGMENT_ROOT,
  settingsMenuRig as rig,
  showTab,
  type RigDisplays,
  writesTo,
} from "../helpers/settings-menu-rig";

// 🎨 look's renderer: one setting, four ways to draw the bar.
describe("the renderer", () => {
  // The settings menu open on 🎨 look with the renderer's list open.
  const openRenderer = async (
    facts: {
      tmuxPane?: string;
      displays?: RigDisplays;
      statusline?: boolean;
    } = {},
  ) => {
    const r = rig(TWO_SEGMENT_ROOT);
    r.tmuxPane = facts.tmuxPane ?? "";
    r.displays = facts.displays ?? { ...NO_DISPLAY_ISSUES, attached: false };
    r.statusline = facts.statusline ?? true;
    await r.click(writesTo(r.config, r.render(), "candybar.menu")[0]!);
    await showTab(r, "look");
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

  test("lists the four renderers in order, each explained, the one in force marked", async () => {
    const { r } = await openRenderer(EVERYWHERE);
    try {
      const text = textOf(r.render());
      const rows = RENDERER_NAMES.map((name) => rowOf(r.render(), name));
      expect(rows.map((row) => text.indexOf(row))).toEqual(
        [...rows.map((row) => text.indexOf(row))].sort((a, b) => a - b),
      );
      RENDERER_NAMES.forEach((name, i) =>
        expect(rows[i]).toContain(RENDERERS[name].about),
      );
      const marked = RENDERER_NAMES.filter((name) =>
        boldText(r.render()).includes(RENDERERS[name].label),
      );
      expect(marked).toEqual(["native"]);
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
      // The setting still prefers the native statusline, and the bar's lane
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
    const { r } = await openRenderer(EVERYWHERE);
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

  // A setting's ◀ ▶: the step links of the apply action writing it.
  const stepsWriting = (frame: Frame, setting: string) =>
    linksOf(frame).filter(
      (l) =>
        (l.text === "◀" || l.text === "▶") &&
        effectsOf(l.url).some(
          (e) => e.verb === "ring-state" && e.args[1]!.includes(setting),
        ),
    );
  test("options show and edit only the selected renderer, even when another draws the bar", async () => {
    const { r } = await openRenderer(EVERYWHERE);
    // Each renderer's speed one step past the one the config starts it at.
    const started = globalsFor(r.config);
    const stepped = RENDERER_NAMES.map(
      (n) =>
        ANIMATION_SPEED_NAMES[
          ANIMATION_SPEED_NAMES.indexOf(started[PER_RENDERER.animationSpeed.key(n)]) + 1
        ],
    );
    try {
      for (const [i, name] of RENDERER_NAMES.entries()) {
        expect(textOf(r.render())).not.toMatch(/ speed ▶|fade in\/out/);
        await r.click(linkOf(r.render(), name)!.url);
        const options = linksOf(r.render()).find((l) => l.text.includes("⚙ options"))!;
        expect(options.text).not.toContain("•");
        await r.click(options.url);
        const frame = r.render();
        for (const renderer of RENDERER_NAMES) {
          const key = PER_RENDERER.transitions.key(renderer);
          expect(writesTo(r.config, frame, key)).toHaveLength(renderer === name ? 1 : 0);
        }
        await r.click(
          stepsWriting(frame, PER_RENDERER.animationSpeed.key(name)).find((l) => l.text === "▶")!
            .url,
        );
        // Each renderer, once in force, stepped its own speed one step: the
        // speeds of the renderers not yet chosen are untouched.
        expect({
          name,
          speeds: RENDERER_NAMES.map((n) =>
            textOf(frame).includes(`◀ ${RENDERERS[n].label} speed ▶`),
          ),
          steps: RENDERER_NAMES.map(
            (n) => stepsWriting(frame, PER_RENDERER.animationSpeed.key(n)).length,
          ),
          picked: RENDERER_NAMES.map((n) =>
            r.sessionState.get(SID, PER_RENDERER.animationSpeed.key(n)),
          ),
        }).toEqual({
          name,
          speeds: RENDERER_NAMES.map((n) => n === name),
          steps: RENDERER_NAMES.map((n) => (n === name ? 2 : 0)),
          picked: stepped.map((speed, j) => (j <= i ? speed : null)),
        });
        const fade = PER_RENDERER.transitions.key(name);
        await r.click(writesTo(r.config, r.render(), fade)[0]!);
        expect(r.sessionState.get(SID, fade)).toBe(String(!started[fade]));
        expect(textOf(r.render())).toContain("⚙ options •");
        await r.click(linksOf(r.render()).find((l) => l.text.includes("📺 renderer"))!.url);
      }
    } finally {
      r.dispose();
    }
  });

  test("the window fits its menu automatically without a placement picker", async () => {
    const { r } = await openRenderer(EVERYWHERE);
    try {
      await r.click(linkOf(r.render(), "web")!.url);
      expect(textOf(r.render())).not.toContain("window placement");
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
        globals: {},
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
    const { r } = await openRenderer();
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

  test("the ⚙ config tab holds no renderer", async () => {
    const r = rig(TWO_SEGMENT_ROOT);
    try {
      await r.click(writesTo(r.config, r.render(), "candybar.menu")[0]!);
      await showTab(r, "config");
      expect(textOf(r.render())).not.toContain("📺 renderer");
      expect(textOf(r.render())).not.toContain("🧪");
    } finally {
      r.dispose();
    }
  });
});

// [LAW:verifiable-goals] candybar-animation-wbxz.a4h: a lane toggle says what
// its frames are doing, so whether a lane works can be seen from the bar.

describe("the renderer's readout", () => {
  const SPINNER = /[⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏]/u;
  // The settings menu open on 🎨 look, the juiced statusline chosen.
  const showToggles = async (): Promise<ReturnType<typeof rig>> => {
    const r = rig(TWO_SEGMENT_ROOT);
    await r.click(writesTo(r.config, r.render(), "candybar.menu")[0]!);
    await showTab(r, "look");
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
