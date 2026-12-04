// brandon-menus-sjhy.9p6: when a parent menu closes, every sub-menu inside it
// closes with it. One test per case on the ticket's case list (comment
// cmt-b97df8ef), each clicking the links the bar renders through the verbs the
// daemon runs, then reopening the parent to find the child closed.

import { textOf } from "../../src/render/frame";
import type { Frame } from "../../src/render/frame";
import { linkUrls } from "../helpers/frame";
import { DEFAULT_DSL_CONFIG } from "../../src/config/default-dsl-config";
import { clickUrl, effectsOf, landsAt, CLICK_VERBS } from "../helpers/click";
import { buildRig } from "../helpers/rig";
import { type VerbContext } from "../../src/renderer/verbs";
import { SETTINGS_ANCHOR } from "../../src/config/settings-menu";
import { DISCLOSURE_CLOSED } from "../../src/config/disclosure";
import {
  EDIT_MODE_KEY,
  EDIT_MODE_ARRANGE,
} from "../../src/config/loader/edit-mode";
import { disclosureNest } from "../../src/config/disclosure-nest";
import { insertGap } from "../../src/config/edit-chrome";
import { closingView } from "../../src/renderer/closing-view";
import { sessionIdOf } from "../../src/daemon/foundations/session-id";
import { sharedMenuStateKey } from "../../src/config/menu-keys";
import { menuKeyOf } from "../helpers/menu-key";

const SID = sessionIdOf("s1");
const TAB = "candybar.tab";
const PICKERS = sharedMenuStateKey("candybar.pickers");
const GEAR_PICKERS = sharedMenuStateKey("candybar.gearPickers");
const PAYLOAD = {
  session_id: SID,
  tmux: { pane: "%0" },
  project_dir: "/tmp/proj",
  workspace: { current_dir: "/tmp/proj" },
  model: { display_name: "Opus" },
};

function nestBar(src: string) {
  const rig = buildRig({
    source: src,
    label: "<user>",
    base: DEFAULT_DSL_CONFIG,
    sessionId: SID,
  });
  const { config, sessionState } = rig;
  const render = (): Frame => rig.draw({ payload: PAYLOAD }).frame;
  const logged: string[] = [];
  const ctx: VerbContext = {
    ...rig.ctx,
    log: (_level, line) => logged.push(line),
  };
  // One click is one verb call, as the daemon runs it.
  const click = (url: string): Promise<void> => clickUrl(url, ctx);
  // Click the affordance whose URL writes `value` to a key `key` names
  // (exactly, or as a prefix ending in `*`), wherever it landed.
  const clickWriting = async (key: string, value: string): Promise<void> => {
    const matches = (k: string): boolean =>
      key.endsWith("*") ? k.startsWith(key.slice(0, -1)) : k === key;
    const url = linkUrls(render()).find((u) =>
      effectsOf(u).some((e) => landsAt(config, e, matches, value)),
    );
    if (!url) throw new Error(`no affordance writing ${key}=${value} rendered`);
    await click(url);
  };
  // What the session reads: a cleared key holds its state variable's default.
  const held = (key: string): string =>
    ctx.edits.view.get(SID, key) ?? disclosureNest(config).defaultOf(key);
  return { config, sessionState, render, clickWriting, held, logged, ctx };
}

const BUNDLED = `{ root: { h: ['directory', 'model'] } }`;
const openDoor = async (rt: ReturnType<typeof nestBar>): Promise<void> =>
  await rt.clickWriting(SETTINGS_ANCHOR, "open");

describe("case 1: a tab's lists and submenus close with the tab", () => {
  test.each([
    [
      "its trigger",
      async (rt: ReturnType<typeof nestBar>) =>
        await rt.clickWriting(TAB, DISCLOSURE_CLOSED),
    ],
    [
      "opening another tab",
      async (rt: ReturnType<typeof nestBar>) =>
        await rt.clickWriting(TAB, "config"),
    ],
  ])("the effect list, closing 🎨 look by %s", async (_how, close) => {
    const rt = nestBar(BUNDLED);
    await openDoor(rt);
    await rt.clickWriting(TAB, "look");
    await rt.clickWriting(PICKERS, "candybar.apply.effect");
    await close(rt);
    await rt.clickWriting(TAB, "look");
    expect(rt.held(PICKERS)).toBe(DISCLOSURE_CLOSED);
  });

  test("📺 renderer, closing ⚙ config by opening ⚡ session", async () => {
    const rt = nestBar(BUNDLED);
    await openDoor(rt);
    await rt.clickWriting(TAB, "config");
    await rt.clickWriting(PICKERS, "renderer");
    await rt.clickWriting(TAB, "session");
    expect(rt.held(PICKERS)).toBe(DISCLOSURE_CLOSED);
  });

  // The theme sits inside 🎨 look, so its list is a tab's list like any other.
  test("the theme list, closing 🎨 look by opening 📚 saves & presets", async () => {
    const rt = nestBar(BUNDLED);
    await openDoor(rt);
    await rt.clickWriting(TAB, "look");
    await rt.clickWriting(PICKERS, "candybar.apply.theme");
    await rt.clickWriting(TAB, "presets");
    await rt.clickWriting(TAB, "look");
    expect(rt.held(PICKERS)).toBe(DISCLOSURE_CLOSED);
  });
});

describe("case 2: the gear's lists close with the gear", () => {
  test.each([
    ["its trigger", DISCLOSURE_CLOSED],
    ["opening 🎨 theme's list", "candybar.apply.theme"],
  ])("closing ⚙ by %s closes the style list", async (_how, closeWith) => {
    const rt = nestBar(BUNDLED);
    await openDoor(rt);
    await rt.clickWriting(TAB, "look");
    await rt.clickWriting(PICKERS, "gear");
    await rt.clickWriting(GEAR_PICKERS, "candybar.apply.style");
    await rt.clickWriting(PICKERS, closeWith);
    expect(rt.held(GEAR_PICKERS)).toBe(DISCLOSURE_CLOSED);
  });
});

test("case 3: a lane's (?) closes with 📺 renderer", async () => {
  const rt = nestBar(BUNDLED);
  await openDoor(rt);
  await rt.clickWriting(TAB, "config");
  await rt.clickWriting(PICKERS, "renderer");
  await rt.clickWriting("candybar.help.experimentalStatusline", "open");
  await rt.clickWriting(PICKERS, DISCLOSURE_CLOSED);
  await rt.clickWriting(PICKERS, "renderer");
  expect(rt.held("candybar.help.experimentalStatusline")).toBe(
    DISCLOSURE_CLOSED,
  );
});

describe("cases 4 and 5: what edit mode opened closes when it is left", () => {
  const arrange = async (rt: ReturnType<typeof nestBar>): Promise<void> => {
    await openDoor(rt);
    await rt.clickWriting(EDIT_MODE_KEY, EDIT_MODE_ARRANGE);
  };

  test("case 4: a ✚'s segment library", async () => {
    const rt = nestBar(BUNDLED);
    await arrange(rt);
    const gap = insertGap("default", "directory", "before");
    await rt.clickWriting(gap.stateKey, gap.apply);
    const key = gap.stateKey;
    expect(rt.held(key)).toBe(gap.apply);
    await CLICK_VERBS.get("save")!(`${SID}/user`, rt.ctx);
    await rt.clickWriting(EDIT_MODE_KEY, EDIT_MODE_ARRANGE);
    expect(rt.held(key)).toBe(DISCLOSURE_CLOSED);
  });

  test("case 5: edit mode's (?)", async () => {
    const rt = nestBar(BUNDLED);
    await arrange(rt);
    await rt.clickWriting("edit.help", "open");
    await CLICK_VERBS.get("save")!(`${SID}/user`, rt.ctx);
    await rt.clickWriting(EDIT_MODE_KEY, EDIT_MODE_ARRANGE);
    expect(rt.held("edit.help")).toBe(DISCLOSURE_CLOSED);
  });

  test("case 6: closing the door leaves edit mode, and what edit mode opened", async () => {
    const rt = nestBar(BUNDLED);
    await arrange(rt);
    await rt.clickWriting("edit.help", "open");
    await CLICK_VERBS.get("set-state")!(`${SID}/${SETTINGS_ANCHOR}/${DISCLOSURE_CLOSED}`, rt.ctx);
    expect(rt.held(EDIT_MODE_KEY)).toBe(DISCLOSURE_CLOSED);
    expect(rt.held("edit.help")).toBe(DISCLOSURE_CLOSED);
    expect(textOf(rt.render())).not.toContain("✓ done");
  });
});

test("◁ back over a closed door restores the menu with what was open in it", async () => {
  const rt = nestBar(BUNDLED);
  await openDoor(rt);
  await rt.clickWriting(TAB, "look");
  await rt.clickWriting(PICKERS, "candybar.apply.effect");
  await rt.clickWriting(SETTINGS_ANCHOR, DISCLOSURE_CLOSED);
  expect(rt.held(PICKERS)).toBe(DISCLOSURE_CLOSED);
  await CLICK_VERBS.get("back")!(SID, rt.ctx);
  expect(rt.held(SETTINGS_ANCHOR)).toBe("open");
  expect(rt.held(TAB)).toBe("look");
  expect(rt.held(PICKERS)).toBe("candybar.apply.effect");
});

test("Back reopens the door after an edit closes without carrying old edit menus into a new draft", async () => {
  const rt = nestBar(BUNDLED);
  await openDoor(rt);
  await rt.clickWriting(EDIT_MODE_KEY, EDIT_MODE_ARRANGE);
  const gap = insertGap("default", "directory", "before");
  await rt.clickWriting(gap.stateKey, gap.apply);
  await CLICK_VERBS.get("set-state")!(`${SID}/${SETTINGS_ANCHOR}/${DISCLOSURE_CLOSED}`, rt.ctx);
  await CLICK_VERBS.get("back")!(SID, rt.ctx);
  expect(rt.held(SETTINGS_ANCHOR)).toBe("open");
  expect(rt.held(gap.stateKey)).toBe(DISCLOSURE_CLOSED);
  expect(rt.ctx.edits.draft(SID)).toBeNull();
  await rt.clickWriting(EDIT_MODE_KEY, EDIT_MODE_ARRANGE);
  expect(rt.held(gap.stateKey)).toBe(DISCLOSURE_CLOSED);
});

test("Back past a closed edit skips the views only its own state told apart", async () => {
  const rt = nestBar(BUNDLED);
  await openDoor(rt);
  await rt.clickWriting(EDIT_MODE_KEY, EDIT_MODE_ARRANGE);
  const gap = insertGap("default", "directory", "before");
  await rt.clickWriting(gap.stateKey, gap.apply);
  await CLICK_VERBS.get("set-state")!(`${SID}/${SETTINGS_ANCHOR}/${DISCLOSURE_CLOSED}`, rt.ctx);
  await CLICK_VERBS.get("back")!(SID, rt.ctx);
  expect(rt.held(SETTINGS_ANCHOR)).toBe("open");
  // The views between differ only in the closed edit's own state, which no
  // longer exists, so the next Back is the one before the door opened.
  await CLICK_VERBS.get("back")!(SID, rt.ctx);
  expect(rt.held(SETTINGS_ANCHOR)).toBe(DISCLOSURE_CLOSED);
});

test("the close is logged with what it folded", async () => {
  const rt = nestBar(BUNDLED);
  await openDoor(rt);
  await rt.clickWriting(TAB, "look");
  await rt.clickWriting(PICKERS, "candybar.apply.effect");
  rt.logged.length = 0;
  await rt.clickWriting(TAB, "config");
  expect(rt.logged).toContain(
    `close-nested: folded=${PICKERS} (session=${SID})`,
  );
});

// The auto-close (brandon-menus-sjhy.my3) closes the door from a timer, not a
// click: a write through the closing view closes what a click would.

// A config's own groups and menus (the bundled bar has none): a group
// `outer` holding a group `inner` and a `{{ menu }}`, in an accordion with a
// group `other`.
const GROUPS = `{
  actions: { applyTheme: { set: "theme", from: "themes" } },
  segments: { picky: { template: '{{ menu "applyTheme" "▸" "▾" }}' } },
  root: { v: [
    { kind: 'group', name: 'outer', label: 'outer', key: 'acc', children: [
      { kind: 'group', name: 'inner', label: 'inner', children: ['directory'] },
      'picky',
    ] },
    { kind: 'group', name: 'other', label: 'other', key: 'acc', children: ['model'] },
  ] },
}`;
const MENU_KEY = menuKeyOf("picky", "applyTheme");

describe("cases 7–9: a config's nested groups and menus", () => {
  test("case 7: a nested group closes with its parent", async () => {
    const rt = nestBar(GROUPS);
    await rt.clickWriting("acc", "outer");
    await rt.clickWriting("groups.inner", "inner");
    await rt.clickWriting("acc", DISCLOSURE_CLOSED);
    await rt.clickWriting("acc", "outer");
    expect(rt.held("groups.inner")).toBe(DISCLOSURE_CLOSED);
  });

  test("case 8: and when the parent closes because an accordion sibling opened", async () => {
    const rt = nestBar(GROUPS);
    await rt.clickWriting("acc", "outer");
    await rt.clickWriting("groups.inner", "inner");
    await rt.clickWriting("acc", "other");
    expect(rt.held("groups.inner")).toBe(DISCLOSURE_CLOSED);
  });

  test("case 9: a {{ menu }} inside a group closes with the group", async () => {
    const rt = nestBar(GROUPS);
    await rt.clickWriting("acc", "outer");
    await rt.clickWriting(MENU_KEY, "applyTheme");
    await rt.clickWriting("acc", DISCLOSURE_CLOSED);
    await rt.clickWriting("acc", "outer");
    expect(rt.held(MENU_KEY)).toBe(DISCLOSURE_CLOSED);
  });

  test("Back skips a picker from a placement the reloaded config removed", async () => {
    const rt = nestBar(GROUPS);
    await rt.clickWriting("acc", "outer");
    await rt.clickWriting(MENU_KEY, "applyTheme");
    const reloaded = nestBar(GROUPS.replace("      'picky',", ""));
    await CLICK_VERBS.get("back")!(SID, {
      ...rt.ctx,
      configFor: () => reloaded.config,
    });
    expect(rt.held("acc")).toBe(DISCLOSURE_CLOSED);
    expect(rt.logged).toContain(`back: acc=∅ discarded=1 (session=${SID})`);
  });

  test("a group two levels down closes too, under one that starts open", async () => {
    const rt = nestBar(`{ root: { v: [
      { kind: 'group', name: 'outer', label: 'outer', children: [
        { kind: 'group', name: 'middle', label: 'middle', open: true, children: [
          { kind: 'group', name: 'inner', label: 'inner', children: ['directory'] },
        ] },
      ] },
    ] } }`);
    await rt.clickWriting("groups.outer", "outer");
    await rt.clickWriting("groups.inner", "inner");
    await rt.clickWriting("groups.outer", DISCLOSURE_CLOSED);
    await rt.clickWriting("groups.outer", "outer");
    expect(rt.held("groups.inner")).toBe(DISCLOSURE_CLOSED);
    expect(rt.held("groups.middle")).toBe("middle");
  });
});
