// Closing a disclosure also closes its descendants. Exercise the click path
// with authored groups and menus, plus the edit transaction boundaries.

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
import { menuKeyOf } from "../helpers/menu-key";

const SID = sessionIdOf("s1");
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

test("closing the door leaves edit mode and closes its help", async () => {
  const rt = nestBar(BUNDLED);
  await openDoor(rt);
  await rt.clickWriting(EDIT_MODE_KEY, EDIT_MODE_ARRANGE);
  await rt.clickWriting("edit.help", "open");
  await CLICK_VERBS.get("set-state")!(
    `${SID}/${SETTINGS_ANCHOR}/${DISCLOSURE_CLOSED}`,
    rt.ctx,
  );
  expect(rt.held(EDIT_MODE_KEY)).toBe(DISCLOSURE_CLOSED);
  expect(rt.held("edit.help")).toBe(DISCLOSURE_CLOSED);
  expect(textOf(rt.render())).not.toContain("✓ done");
});

test("Back reopens the door after an edit closes without carrying old edit menus into a new draft", async () => {
  const rt = nestBar(BUNDLED);
  await openDoor(rt);
  await rt.clickWriting(EDIT_MODE_KEY, EDIT_MODE_ARRANGE);
  const gap = insertGap("default", "directory", "before");
  await rt.clickWriting(gap.stateKey, gap.apply);
  await CLICK_VERBS.get("set-state")!(
    `${SID}/${SETTINGS_ANCHOR}/${DISCLOSURE_CLOSED}`,
    rt.ctx,
  );
  await CLICK_VERBS.get("back")!(SID, rt.ctx);
  expect(rt.held(SETTINGS_ANCHOR)).toBe("open");
  expect(rt.held(gap.stateKey)).toBe(DISCLOSURE_CLOSED);
  expect(rt.ctx.edits.draft(SID)).toBeNull();
  await rt.clickWriting(EDIT_MODE_KEY, EDIT_MODE_ARRANGE);
  expect(rt.held(gap.stateKey)).toBe(DISCLOSURE_CLOSED);
});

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

test("the close is logged with what it folded", async () => {
  const rt = nestBar(GROUPS);
  await rt.clickWriting("acc", "outer");
  await rt.clickWriting(MENU_KEY, "applyTheme");
  rt.logged.length = 0;
  await rt.clickWriting("acc", "other");
  expect(rt.logged).toContain(
    `close-nested: folded=${MENU_KEY} (session=${SID})`,
  );
});

describe("a config's nested groups and menus", () => {
  test("a nested group closes with its parent", async () => {
    const rt = nestBar(GROUPS);
    await rt.clickWriting("acc", "outer");
    await rt.clickWriting("groups.inner", "inner");
    await rt.clickWriting("acc", DISCLOSURE_CLOSED);
    await rt.clickWriting("acc", "outer");
    expect(rt.held("groups.inner")).toBe(DISCLOSURE_CLOSED);
  });

  test("a nested group closes when an accordion sibling opens", async () => {
    const rt = nestBar(GROUPS);
    await rt.clickWriting("acc", "outer");
    await rt.clickWriting("groups.inner", "inner");
    await rt.clickWriting("acc", "other");
    expect(rt.held("groups.inner")).toBe(DISCLOSURE_CLOSED);
  });

  test("a {{ menu }} inside a group closes with the group", async () => {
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

test("a synthesized within closes a non-disclosure cycle with its parent", async () => {
  const rt = nestBar(`{
    variables: { flag: { kind: 'state', key: 'flag', default: 'false' } },
    actions: { toggleFlag: { set: 'flag', cycle: ['false', 'true'] } },
    segments: { flagButton: { template: '{{ action "toggleFlag" "flag" }}' } },
    root: { v: [
      { kind: 'group', name: 'outer', label: 'outer', key: 'acc', children: ['directory'] },
      'flagButton',
    ] },
  }`);
  // The loader's edit chrome synthesizes `within` after parsing. Exercise that
  // same boundary with a cycle whose values are not disclosure members.
  const flag = rt.config.variables.flag;
  if (flag?.kind !== "state") throw new Error("missing flag state");
  const config = {
    ...rt.config,
    variables: {
      ...rt.config.variables,
      flag: {
        ...flag,
        within: [{ variable: "groups.outer", key: "acc", member: "outer" }],
      },
    },
  };
  await rt.clickWriting("acc", "outer");
  await rt.clickWriting("flag", "true");
  expect(rt.held("flag")).toBe("true");
  await CLICK_VERBS.get("set-state")!(`${SID}/acc/${DISCLOSURE_CLOSED}`, {
    ...rt.ctx,
    configFor: () => config,
  });
  expect(rt.held("flag")).toBe("false");
});
