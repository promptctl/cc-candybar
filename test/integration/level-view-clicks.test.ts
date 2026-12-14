// A session viewing its bar at one saved level clicks the bar it sees: every
// click is gated, nested and saved against the config drawn at that level,
// through the renderer the daemon runs (src/renderer/main.ts).

import { linksOf } from "../../scripts/lib/drive-bar";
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

// The user's file sets padding 1 and the project's 2; the session picks 1, so
// the whole bar draws 1. Viewed at the user level the pick matches the file,
// but a save writes files the view leaves out, so it compares against the
// whole bar, where the pick is still unsaved.
test("a save while a level is viewed compares the picks against the whole bar, never the view", async () => {
  const user = JSON.stringify({
    globals: { padding: 1 },
    actions: {
      pickOne: { set: "padding", to: "1" },
      saveUser: { save: true, layer: "user" },
    },
    segments: {
      said: { template: "USER-SAYS" },
      note: { template: "VIEWING" },
      controls: {
        template: '{{ action "pickOne" "PICK" }} {{ action "saveUser" "SAVE" }}',
      },
    },
    root: {
      h: [
        "said",
        "controls",
        { kind: "group", name: "asUser", label: "AT-USER", level: "user", children: ["note"] },
      ],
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
            content: { kind: "text", text: JSON.stringify({ globals: { padding: 2 } }) },
            listed: {},
          },
        ],
      },
    }),
  );
  const whole = await barOf(r, context, 1);
  answered(await clickOn(r, context, linkTo(whole, "PICK")));
  answered(await clickOn(r, context, linkTo(whole, "AT-USER")));
  const atUser = await barOf(r, context, 2);
  const saved = answered(await clickOn(r, context, linkTo(atUser, "SAVE")));
  expect((saved.diagnostics ?? []).map(({ line }) => line)).toContainEqual(
    expect.stringMatching(/^save: padding=1 → /),
  );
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
