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
import { TEST_SIGNER } from "../helpers/link-signer";
import {
  answered,
  handIn,
  openedSession,
  presentOf,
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

async function barOf(r: Renderer, context: CheckedRenderRequest, id: number) {
  const { frame } = presentOf(
    answered(
      await handIn(r, { kind: "request", id: id as RequestId, context }),
    ).effects,
  );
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
