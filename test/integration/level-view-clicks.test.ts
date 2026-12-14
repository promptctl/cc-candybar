// A session viewing its bar at one saved level clicks the bar it sees: every
// click is gated and nested against the config drawn at that level, and a
// save is judged against the level it writes, through the renderer the daemon
// runs (src/renderer/main.ts).

import { linksOf } from "../../scripts/lib/drive-bar";
import { DOOR_GLYPH } from "../../src/config/disclosure";
import { placementSeedOf } from "../../src/config/layout-ops";
import { parseClick } from "../../src/daemon/click-reading";
import { publishingFrames } from "../../src/daemon/foundations/frame-publication";
import { DEFAULT_RENDERER_NAME } from "../../src/daemon/foundations/renderer-name";
import { textOf } from "../../src/render/frame";
import type {
  Renderer,
  RendererOutput,
  RequestId,
} from "../../src/renderer-interface/interface";
import {
  heardContextOf,
  type CheckedRenderRequest,
} from "../../src/renderer-interface/request-context";
import type { ConfigSnapshot } from "../../src/config/config-snapshot";
import type { Instant, Tick } from "../../src/utils/instant";
import { TEST_SIGNER } from "../helpers/link-signer";
import {
  answered,
  handIn,
  openedSession,
  presentOf,
  READ,
  rendererOf,
  snapshotOf,
} from "../helpers/main-renderer";

// The user's file asks for a view of itself; the project's adds a control of
// its own beside it.
const USER = JSON.stringify({
  segments: {
    said: { template: "USER-SAYS" },
    note: { template: "VIEWING" },
  },
  root: {
    h: [
      "said",
      {
        kind: "group",
        name: "asUser",
        label: "AT-USER",
        level: "user",
        children: ["note"],
      },
    ],
  },
});
const PROJECT = JSON.stringify({
  actions: { extra: { set: "extra", to: "on" } },
  segments: {
    said: { template: 'PROJECT-SAYS {{ action "extra" "EXTRA" }}' },
  },
});

const withProject = (user: ConfigSnapshot): ConfigSnapshot => ({
  ...user,
  chain: [
    ...user.chain,
    {
      role: "project",
      path: "/nowhere/project/.cc-candybar.json5",
      content: { kind: "text", text: PROJECT },
      listed: {},
    },
  ],
});

// A request's bar, acknowledged as the host does once it is shown: what the
// menus' idle clock starts from.
async function barOf(r: Renderer, context: CheckedRenderRequest, id: number) {
  const present = presentOf(
    answered(
      await handIn(r, { kind: "request", id: id as RequestId, context }),
    ).effects,
  );
  answered(
    await handIn(r, {
      kind: "effect-done",
      of: present.id,
      session: context.sighting.sessionId,
      outcome: { kind: "ok" },
    }),
  );
  const { frame } = present;
  return publishingFrames(TEST_SIGNER)(frame, {
    renderer: DEFAULT_RENDERER_NAME,
    session: context.sighting.sessionId,
  });
}

const clickOn = (
  r: Renderer,
  context: CheckedRenderRequest,
  url: string,
): Promise<RendererOutput> => {
  const parsed = parseClick(url, TEST_SIGNER);
  if (parsed.kind !== "link") throw new Error(parsed.problem);
  return handIn(r, {
    kind: "click",
    click: parsed.click,
    placementSeed: placementSeedOf("level-view-clicks"),
    context: heardContextOf(context),
  });
};

const linkTo = (bar: Parameters<typeof linksOf>[0], text: string): string => {
  const link = linksOf(bar).find((l) => l.text.includes(text));
  if (link === undefined) throw new Error(`no ${text} link in ${textOf(bar)}`);
  return link.url;
};

test("a click the level's bar does not draw is refused, as the bar a session sees decides it", async () => {
  const r = rendererOf();
  const { context } = await openedSession(r, USER);
  answered(
    await handIn(r, {
      kind: "config",
      origin: context.requested,
      config: withProject(snapshotOf(USER)),
    }),
  );
  const whole = await barOf(r, context, 1);
  expect(textOf(whole)).toContain("PROJECT-SAYS");
  const extra = linkTo(whole, "EXTRA");

  // At every level the project's control is the bar's, and its click lands.
  answered(await clickOn(r, context, extra));

  answered(await clickOn(r, context, linkTo(whole, "AT-USER")));
  const atUser = await barOf(r, context, 2);
  expect(textOf(atUser)).toContain("USER-SAYS");
  expect(textOf(atUser)).not.toContain("EXTRA");

  // The link drawn before the view still names the project's action, which
  // the user level does not declare.
  const refused = await clickOn(r, context, extra);
  expect(refused.kind).toBe("threw");
});

// A level group renamed while its view is open leaves its member in the key,
// as any renamed disclosure does. No group of the bar holds it, so it asks
// for no view: the bar draws every level again as the config lands.
test("a level group renamed while its view is open lets the view go", async () => {
  const r = rendererOf();
  const { context } = await openedSession(r, USER);
  answered(
    await handIn(r, {
      kind: "config",
      origin: context.requested,
      config: withProject(snapshotOf(USER)),
    }),
  );
  const whole = await barOf(r, context, 1);
  answered(await clickOn(r, context, linkTo(whole, "AT-USER")));
  expect(textOf(await barOf(r, context, 2))).not.toContain("PROJECT-SAYS");

  const renamed = USER.replace('"asUser"', '"asMe"');
  answered(
    await handIn(r, {
      kind: "config",
      origin: context.requested,
      config: withProject(snapshotOf(renamed)),
    }),
  );
  expect(textOf(await barOf(r, context, 3))).toContain("PROJECT-SAYS");
});

// The user's file sets padding 1 and the project's 2. A save writes one
// level, and compares the picks against the bar at that level, which is what
// that level's view draws: whatever a more specific level sets over it.
describe("a save compares the picks against the level it writes", () => {
  const userWith = (pick: string) =>
    JSON.stringify({
      globals: { padding: 1 },
      variables: {
        unsaved: { kind: "input", path: "unsaved", type: "number", default: 0 },
      },
      actions: {
        pick: { set: "padding", to: pick },
        saveUser: { save: true, layer: "user" },
      },
      segments: {
        controls: {
          template:
            '{{ action "pick" "PICK" }} {{ action "saveUser" "SAVE" }} UNSAVED={{ .unsaved }}',
        },
        note: { template: "VIEWING" },
      },
      root: {
        h: [
          "controls",
          {
            kind: "group",
            name: "asUser",
            label: "AT-USER",
            level: "user",
            children: ["note"],
          },
        ],
      },
    });

  // The user's file with `pick`, under a project that sets padding 2 and
  // declares a preset of its own, with a control that picks it: the
  // session's bar at every level.
  async function opened(pick: string) {
    const user = userWith(pick);
    const r = rendererOf();
    const { context } = await openedSession(r, user);
    const snapshot = snapshotOf(user);
    answered(
      await handIn(r, {
        kind: "config",
        origin: context.requested,
        config: {
          ...snapshot,
          chain: [
            ...snapshot.chain,
            {
              role: "project",
              path: "/nowhere/project/.cc-candybar.json5",
              content: {
                kind: "text",
                text: JSON.stringify({
                  globals: { padding: 2 },
                  presets: { proj: {} },
                  actions: { pickProjects: { set: "preset", to: "proj" } },
                  segments: {
                    controls: {
                      template:
                        '{{ action "pick" "PICK" }} {{ action "saveUser" "SAVE" }} {{ action "pickProjects" "PROJECT-PRESET" }} UNSAVED={{ .unsaved }}',
                    },
                  },
                }),
              },
              listed: {},
            },
          ],
        },
      }),
    );
    return { r, context };
  }

  // Pick `pick` on the bar drawn at every level, click the links `before`
  // names, then save to the user's file from the bar that leaves.
  async function saving(pick: string, before: readonly string[]) {
    const { r, context } = await opened(pick);
    answered(await clickOn(r, context, linkTo(await barOf(r, context, 1), "PICK")));
    let id = 2;
    let bar = await barOf(r, context, id);
    for (const link of before) {
      answered(await clickOn(r, context, linkTo(bar, link)));
      bar = await barOf(r, context, ++id);
    }
    const saved = await clickOn(r, context, linkTo(bar, "SAVE"));
    return {
      saved,
      log: (saved.diagnostics ?? []).map(({ line }) => line),
      // The roles of the files the save changes.
      written: saved.effects.flatMap((e) =>
        e.kind === "change" ? [e.target.role] : [],
      ),
      after: async () => textOf(await barOf(r, context, ++id)),
    };
  }

  // Drawn at every level, the project's padding 2 shows over the user's file
  // whatever the save writes there, so the save would move the bar.
  test.each(["1", "3"])(
    "drawn at every level, a pick of %s the project sets over is refused and stays",
    async (pick) => {
      const { saved, written, after } = await saving(pick, []);
      expect(saved).toMatchObject({
        kind: "threw",
        failure: {
          message: expect.stringMatching(
            /the bar drawn at every level would still differ from your picks on padding/,
          ),
        },
      });
      expect(written).toEqual([]);
      expect(await after()).toContain("UNSAVED=1");
    },
  );

  test("drawn at the user level, a pick that level already holds is released unwritten", async () => {
    const { log, written, after } = await saving("1", ["AT-USER"]);
    expect(log).toContainEqual(
      expect.stringMatching(/^save: nothing unsaved at the user level, drawn at user/),
    );
    expect(written).toEqual([]);
    expect(await after()).toContain("UNSAVED=0");
  });

  test("drawn at the user level, a pick the project overrides is written there, never refused", async () => {
    const { log, written } = await saving("3", ["AT-USER"]);
    expect(log).toContainEqual(
      expect.stringMatching(/^save: padding=3 → user level, \/nowhere\/config\/.*, drawn at user/),
    );
    expect(written).toEqual(["user"]);
  });

  // The cell counts what a save at the level drawn writes, so a view at the
  // user level, which already holds padding 1, counts nothing to save.
  test.each([
    ["1", "UNSAVED=0"],
    ["3", "UNSAVED=1"],
  ])("a pick of %s counts as %s at the user level", async (pick, count) => {
    const { r, context } = await opened(pick);
    answered(await clickOn(r, context, linkTo(await barOf(r, context, 1), "PICK")));
    const whole = await barOf(r, context, 2);
    expect(textOf(whole)).toContain("UNSAVED=1");
    answered(await clickOn(r, context, linkTo(whole, "AT-USER")));
    expect(textOf(await barOf(r, context, 3))).toContain(count);
  });

  // A preset only the project declares is no value the user's file can hold
  // on its own, and every session outside the project reads that file alone.
  // From every level the save refuses to write it; at the user level it is
  // no draft, and the save keeps it for a level that can hold it.
  async function pickedProjectPreset(before: readonly string[]) {
    const { r, context } = await opened("1");
    answered(
      await clickOn(r, context, linkTo(await barOf(r, context, 1), "PROJECT-PRESET")),
    );
    let id = 2;
    let bar = await barOf(r, context, id);
    for (const link of before) {
      answered(await clickOn(r, context, linkTo(bar, link)));
      bar = await barOf(r, context, ++id);
    }
    const saved = await clickOn(r, context, linkTo(bar, "SAVE"));
    return {
      saved,
      log: (saved.diagnostics ?? []).map(({ line }) => line),
      changes: saved.effects.filter((e) => e.kind === "change"),
      whole: async () => {
        answered(await clickOn(r, context, linkTo(await barOf(r, context, ++id), "AT-USER")));
        return textOf(await barOf(r, context, ++id));
      },
    };
  }

  test("a preset only the project declares is refused from every level, never written to the user's file", async () => {
    const { saved, changes } = await pickedProjectPreset([]);
    expect(saved).toMatchObject({
      kind: "threw",
      failure: {
        message: expect.stringMatching(
          /config\.json5 would not load without the levels above it .*"proj"/s,
        ),
      },
    });
    expect(changes).toEqual([]);
  });

  test("a preset only the project declares is kept by a save at the user level", async () => {
    const { log, changes, whole } = await pickedProjectPreset(["AT-USER"]);
    expect(log).toContainEqual(
      expect.stringMatching(/^save: nothing unsaved at the user level/),
    );
    expect(log).toContainEqual(expect.stringMatching(/^kept: preset /));
    expect(changes).toEqual([]);
    // Letting the view go draws the whole bar, where the pick still differs.
    expect(await whole()).toContain("UNSAVED=1");
  });
});

// What is open is session state, so the menus' idle close ends a menu the
// project file declares even while a view at the user level leaves it out.
test("the idle close ends a menu the view leaves out, so letting the view go finds it closed", async () => {
  const user = JSON.stringify({
    globals: { menuTimeout: 15 },
    segments: { said: { template: "USER-SAYS" }, note: { template: "VIEWING" } },
    root: {
      rows: {
        main: {
          h: [
            "said",
            { kind: "group", name: "asUser", label: "AT-USER", level: "user", children: ["note"] },
          ],
        },
      },
    },
  });
  const project = JSON.stringify({
    segments: { inner: { template: "PROJECT-MENU-BODY" } },
    root: {
      rows: {
        extra: { h: [{ kind: "group", name: "pm", label: "PROJECT-MENU", children: ["inner"] }] },
      },
    },
  });
  const r = rendererOf();
  const { context } = await openedSession(r, user);
  const snapshot = snapshotOf(user);
  answered(
    await handIn(r, {
      kind: "config",
      origin: context.requested,
      config: {
        ...snapshot,
        chain: [
          ...snapshot.chain,
          {
            role: "project",
            path: "/nowhere/project/.cc-candybar.json5",
            content: { kind: "text", text: project },
            listed: {},
          },
        ],
      },
    }),
  );
  const whole = await barOf(r, context, 1);
  answered(await clickOn(r, context, linkTo(whole, "PROJECT-MENU")));
  const opened = await barOf(r, context, 2);
  expect(textOf(opened)).toContain("PROJECT-MENU-BODY");
  answered(await clickOn(r, context, linkTo(opened, "AT-USER")));
  const atUser = await barOf(r, context, 3);
  expect(textOf(atUser)).not.toContain("PROJECT-MENU");

  answered(
    await r.answer({
      kind: "event",
      at: (READ.at + 15) as Instant,
      tick: 15 as Tick,
      event: { kind: "due" },
      handed: [],
      released: [],
    }),
  );
  const after = await barOf(r, context, 4);
  expect(textOf(after)).toContain("PROJECT-MENU");
  expect(textOf(after)).not.toContain("PROJECT-MENU-BODY");
});

// The project's file pins padding and the theme in the fragment of the preset
// the session renders, which a top-level value there would not move. Viewed
// at the user level that fragment is left out, but a persisted click writes
// the project's file, which the whole bar reads: it lands where a click
// with no view held lands.
describe("a persisted click while a level is viewed lands where the whole bar reads it", () => {
  const user = JSON.stringify({
    actions: {
      setPad: { persist: "padding", to: "3", layer: "project" },
      stepPad: { persist: "padding", min: 1, max: 9, by: 1, layer: "project" },
      ringTheme: {
        persist: "palette",
        cycle: ["dracula", "nord", "gruvbox"],
        layer: "project",
      },
    },
    segments: {
      said: { template: "USER-SAYS" },
      note: { template: "VIEWING" },
      controls: {
        template:
          '{{ action "setPad" "SET-PAD" }} {{ action "stepPad" "STEP-PAD" }} {{ action "ringTheme" "RING-THEME" }}',
      },
    },
    root: {
      h: [
        "said",
        "controls",
        {
          kind: "group",
          name: "asUser",
          label: "AT-USER",
          level: "user",
          children: ["note"],
        },
      ],
    },
  });
  const project = JSON.stringify({
    presets: { default: { globals: { padding: 2, palette: "nord" } } },
  });

  async function atUser() {
    const r = rendererOf();
    const { context } = await openedSession(r, user);
    const snapshot = snapshotOf(user);
    answered(
      await handIn(r, {
        kind: "config",
        origin: context.requested,
        config: {
          ...snapshot,
          chain: [
            ...snapshot.chain,
            {
              role: "project",
              path: "/nowhere/project/.cc-candybar.json5",
              content: { kind: "text", text: project },
              listed: {},
            },
          ],
        },
      }),
    );
    const whole = await barOf(r, context, 1);
    answered(await clickOn(r, context, linkTo(whole, "AT-USER")));
    const bar = await barOf(r, context, 2);
    expect(textOf(bar)).toContain("VIEWING");
    const logOf = async (text: string) =>
      (answered(await clickOn(r, context, linkTo(bar, text))).diagnostics ?? [])
        .map(({ line }) => line)
        .join("\n");
    return logOf;
  }

  test("set-config", async () => {
    const logOf = await atUser();
    expect(await logOf("SET-PAD")).toMatch(
      /set-config: presets\.default\.globals\.padding=3 → \/nowhere\/project\//,
    );
  });

  test("step-config steps from what the file holds there", async () => {
    const logOf = await atUser();
    expect(await logOf("STEP-PAD")).toMatch(
      /step-config: presets\.default\.globals\.padding 2→3 /,
    );
  });

  test("ring-config steps from the name the file holds there", async () => {
    const logOf = await atUser();
    expect(await logOf("RING-THEME")).toMatch(
      /set-config: presets\.default\.globals\.palette=gruvbox → \/nowhere\/project\//,
    );
  });
});

// The bundled save menu over a chain of the user's file and the project's:
// its level choices are the levels the chain can write, and a save the host
// refuses keeps every pick and says why on the bar.
describe("the save menu", () => {
  const user = JSON.stringify({
    actions: { pick: { set: "padding", to: "3" } },
    segments: { controls: { template: '{{ action "pick" "PICK" }}' } },
    root: { h: ["controls"] },
  });

  async function menuOpen() {
    const r = rendererOf();
    const { context } = await openedSession(r, user);
    const snapshot = snapshotOf(user);
    answered(
      await handIn(r, {
        kind: "config",
        origin: context.requested,
        config: {
          ...snapshot,
          chain: [
            ...snapshot.chain,
            {
              role: "project",
              path: "/nowhere/project/.cc-candybar.json5",
              content: { kind: "text", text: JSON.stringify({ globals: { padding: 2 } }) },
              listed: {},
            },
          ],
        },
      }),
    );
    let id = 0;
    const bar = () => barOf(r, context, ++id);
    const press = async (text: string) =>
      answered(await clickOn(r, context, linkTo(await bar(), text)));
    await press("PICK");
    await press(DOOR_GLYPH);
    await press("💾 save 1");
    return { r, context, bar, press };
  }

  test("offers the levels the chain can write and no other", async () => {
    const { bar } = await menuOpen();
    const labels = linksOf(await bar()).map(({ text }) => text);
    expect(labels).toEqual(expect.arrayContaining(["user", "project"]));
    expect(labels).not.toContain("local");
  });

  test("a save the host refuses keeps the pick and the view, and shows why", async () => {
    const { r, context, bar, press } = await menuOpen();
    await press("project");
    const saved = await press("✓ save to project");
    const change = saved.effects.find((e) => e.kind === "change");
    if (change === undefined) throw new Error("the save changed no file");
    expect(textOf(await bar())).not.toContain("⚠");
    answered(
      await handIn(r, {
        kind: "effect-done",
        session: context.sighting.sessionId,
        of: change.id,
        outcome: { kind: "refused", reason: "padding was edited by hand since" },
      }),
    );
    const after = textOf(await bar());
    expect(after).toContain("💾 save 1");
    expect(after).toContain("✓ save to project");
    expect(after).toContain("⚠");
  });
});
