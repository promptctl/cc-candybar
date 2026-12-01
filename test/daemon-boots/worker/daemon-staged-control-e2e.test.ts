// [LAW:verifiable-goals] Edit mode's staged globals and the controls of the
// settings they decide, through the daemon's own request handling: every
// click is a link the bar drew, read in the draw that follows.
//
// - Inside an edit the control of every setting the staging decides wears the
//   mark and no other control in the menu does; outside one none does.
// - A click on a marked control leaves the bar as the staging draws it, with
//   the mark still beside the control; a click on an unmarked one changes the
//   bar.
// - A pick made under the mark is the edit's: leaving without a save drops
//   it, and a save writes it for the bar to wear once the edit is closed.

import fs from "node:fs";
import JSON5 from "json5";
import os from "node:os";
import path from "node:path";

import { DOOR_GLYPH } from "../../../src/config/disclosure";
import {
  SUBMENU_NAMES,
  SUBMENUS,
  TABS,
  within,
} from "../../../src/config/menu-places";
import { textOf, type Frame } from "../../../src/render/frame";
import { linksOf } from "../../../src/click/read";
import { click, linkTo, render } from "../../helpers/daemon-e2e";
import {
  startDaemon,
  type InWorkerDaemon,
} from "../../helpers/in-worker-daemon";
import { prepareIsolatedDaemonEnv } from "../../helpers/spawn-isolated-daemon";

jest.setTimeout(90_000);

const MARK = "✎ holds this";

// The user's own staging, over the bundled one (which stages `endcaps`): a
// theme by name, a toggle and a number. `shown` prints what the bar draws for
// each, and for a setting nothing stages.
const CONFIG = {
  editGlobals: { palette: "nord", autoWrap: false, padding: 2 },
  segments: {
    shown: {
      template:
        "ENDCAPS={{ .endcaps.effective }} THEME={{ .theme.effective }} WRAP={{ .autoWrap.effective }} PAD={{ .padding.effective }} SPEED={{ .animationSpeed.effective }}",
    },
  },
  root: { h: ["shown"] },
};
const STAGED = { ENDCAPS: "plain", THEME: "nord", WRAP: "false", PAD: "2" };

interface Rig {
  readonly daemon: InWorkerDaemon;
  readonly project: string;
  readonly userFile: string;
}

async function withDaemon(body: (rig: Rig) => Promise<void>): Promise<void> {
  const { env } = prepareIsolatedDaemonEnv("ccb-staged");
  const userFile = path.join(
    env.XDG_CONFIG_HOME!,
    "cc-candybar",
    "config.json5",
  );
  fs.mkdirSync(path.dirname(userFile), { recursive: true });
  fs.writeFileSync(userFile, JSON.stringify(CONFIG));
  const project = fs.realpathSync(
    fs.mkdtempSync(path.join(os.tmpdir(), "ccb-staged-project-")),
  );
  const daemon = startDaemon(env);
  try {
    await body({ daemon, project, userFile });
  } finally {
    await daemon.stop();
    fs.rmSync(project, { recursive: true, force: true });
  }
}

const draw = (rig: Rig, sid: string): Promise<Frame> =>
  render(rig.daemon, sid, rig.project);

const press = async (rig: Rig, sid: string, text: string): Promise<void> =>
  click(rig.daemon, linkTo(await draw(rig, sid), text));

// What the bar draws for each setting `shown` prints, by its tag.
const drawn = (frame: Frame): Record<string, string> =>
  Object.fromEntries(
    [...textOf(frame).matchAll(/([A-Z]+)=(\S+)/g)].map((m) => [m[1]!, m[2]!]),
  );

// The cells that wear the mark, as the menu draws them: edit mode's staged
// separator stands between a row's cells.
const marked = (frame: Frame): string[] =>
  textOf(frame)
    .split(/[\n|]/)
    .map((cell) => cell.trim())
    .filter((cell) => cell.includes(MARK));

// The link over `text` that follows the link over `anchor`: a control's links
// are drawn in order, so the `▶` after a control's label is that control's.
function linkAfter(frame: Frame, anchor: string, text: string): string {
  const links = linksOf(frame);
  const from = links.findIndex((l) => l.text === anchor);
  const hit =
    from < 0 ? undefined : links.slice(from).find((l) => l.text === text);
  if (hit === undefined)
    throw new Error(`no "${text}" after "${anchor}" in:\n${textOf(frame)}`);
  return hit.url;
}

// Every place of the menu, opened in turn (each tab, then the submenus inside
// it), and the cells marked anywhere in it. A submenu is closed again once
// read, so a later walk opens it too.
async function markedAnywhere(rig: Rig, sid: string): Promise<string[]> {
  const cells = new Set<string>();
  const read = async () =>
    marked(await draw(rig, sid)).forEach((cell) => cells.add(cell));
  for (const tab of TABS) {
    await press(rig, sid, tab.label);
    await read();
    for (const name of SUBMENU_NAMES.filter((s) => within(s, tab.member))) {
      await press(rig, sid, SUBMENUS[name].trigger);
      await read();
      await press(rig, sid, SUBMENUS[name].trigger);
    }
  }
  return [...cells];
}

// Into edit mode through the settings door, drawing each segment's content:
// an edit names its segments until `live` is on.
async function arrange(rig: Rig, sid: string): Promise<void> {
  await press(rig, sid, DOOR_GLYPH);
  await press(rig, sid, "✎ arrange");
  await press(rig, sid, "☐ live");
}

describe("a setting edit mode's staging decides", () => {
  test("inside an edit the controls of exactly the staged settings wear the mark, and outside one none does", async () => {
    await withDaemon(async (rig) => {
      const sid = "staged-marks";
      const outside = drawn(await draw(rig, sid));
      await press(rig, sid, DOOR_GLYPH);
      expect(await markedAnywhere(rig, sid)).toEqual([]);

      await press(rig, sid, "✎ arrange");
      await press(rig, sid, "☐ live");
      expect(drawn(await draw(rig, sid))).toEqual({ ...outside, ...STAGED });
      expect(await markedAnywhere(rig, sid)).toEqual([
        `🎨 theme ▀▀▀ ${MARK}`,
        `◀ ✦ endcaps ▶ ${MARK}`,
        `☐ wrap ${MARK}`,
        `◀ padding 2 ▶ ${MARK}`,
      ]);

      await press(rig, sid, "✎ done");
      expect(drawn(await draw(rig, sid))).toEqual(outside);
      expect(await markedAnywhere(rig, sid)).toEqual([]);
    });
  });

  test("a click on a marked control leaves the bar as the staging draws it and the mark beside the control; a click on an unmarked one changes the bar", async () => {
    await withDaemon(async (rig) => {
      const sid = "staged-clicks";
      await arrange(rig, sid);
      await press(rig, sid, "🎨 look");
      const before = drawn(await draw(rig, sid));

      // Nothing stages the speed: its step is drawn, beside no mark.
      await click(rig.daemon, linkAfter(await draw(rig, sid), "speed", "▶"));
      const stepped = await draw(rig, sid);
      const bar = drawn(stepped);
      expect(bar.SPEED).not.toBe(before.SPEED);
      expect(bar).toEqual({ ...before, SPEED: bar.SPEED });
      expect(marked(stepped).filter((c) => c.includes("speed"))).toEqual([]);

      // The cell holding `control` still wears the mark, over the same bar.
      const held = async (control: string): Promise<string> => {
        const after = await draw(rig, sid);
        expect(drawn(after)).toEqual(bar);
        const cells = marked(after).filter((cell) => cell.includes(control));
        expect(cells).toHaveLength(1);
        return cells[0]!;
      };
      // The same, after a click that picked: the control's reset shows the
      // pick landed, so the unchanged bar is the staging's doing and not a
      // click that did nothing.
      const heldOverPick = async (control: string) =>
        expect(await held(control)).toContain("↺");

      // A stepper over a list.
      await click(
        rig.daemon,
        linkAfter(await draw(rig, sid), "✦ endcaps", "▶"),
      );
      await heldOverPick("✦ endcaps");

      // A picker: its trigger opens the list, and a row picks. The theme's
      // cell is known by its swatch, since its label names the theme in force
      // once the list is open. The list's swatches follow the trigger's, the
      // one in force bracketed, so the last plain one is another theme.
      await press(rig, sid, "🎨 theme");
      await held("▀▀▀");
      const swatches = linksOf(await draw(rig, sid)).filter(
        (l) => l.text === "▀▀▀",
      );
      await click(rig.daemon, swatches[swatches.length - 1]!.url);
      await heldOverPick("▀▀▀");

      // A toggle, and a stepper over a number: its arrows follow the toggle.
      await press(rig, sid, "⚙ config");
      await press(rig, sid, "☐ wrap");
      await heldOverPick("wrap");
      await click(rig.daemon, linkAfter(await draw(rig, sid), "☐ wrap", "▶"));
      await heldOverPick("padding");
    });
  });

  test("a pick made under the mark is the edit's: leaving without a save drops it, and a save writes it for the bar to wear", async () => {
    await withDaemon(async (rig) => {
      const sid = "staged-pick";
      const file = () => fs.readFileSync(rig.userFile, "utf8");
      const unwritten = file();
      const outside = drawn(await draw(rig, sid));
      await press(rig, sid, DOOR_GLYPH);
      await press(rig, sid, "🎨 look");
      const pickInEdit = async () => {
        await press(rig, sid, "✎ arrange");
        await click(
          rig.daemon,
          linkAfter(await draw(rig, sid), "✦ endcaps", "▶"),
        );
        expect(
          marked(await draw(rig, sid)).filter((c) => c.includes("✦ endcaps")),
        ).toHaveLength(1);
      };

      await pickInEdit();
      await press(rig, sid, "↩ cancel");
      expect(drawn(await draw(rig, sid))).toEqual(outside);
      expect(file()).toBe(unwritten);

      await pickInEdit();
      await press(rig, sid, "✓ save");
      // The step moved the setting's own value, the one beneath the staging.
      const { globals } = JSON5.parse(file()) as {
        globals: { endcaps: string };
      };
      expect(globals.endcaps).not.toBe(outside.ENDCAPS);
      expect(globals.endcaps).not.toBe(STAGED.ENDCAPS);
      const closed = await draw(rig, sid);
      expect(drawn(closed)).toEqual({ ...outside, ENDCAPS: globals.endcaps });
      expect(marked(closed)).toEqual([]);
    });
  });
});
