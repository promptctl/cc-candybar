// [LAW:verifiable-goals] The reset a stale ⚠ offers, clicked through the real
// admission and dispatch: it releases the pick it was drawn over; a link whose
// pick has since moved, or whose setting has come to hold it, releases nothing
// and the log says so; and a link naming no pick, or a key that is no
// setting's, is refused.

import { effectsUrl, VERB_RELEASE_PICK } from "../src/click/wire";
import { resolveEffectiveGlobals } from "../src/config/effective-globals";
import { stalePicks } from "../src/config/stale-picks";
import { sessionIdOf } from "../src/daemon/foundations/session-id";
import { hrefOfDrawnLink } from "../src/render/drawn-link";
import { SessionState } from "../src/renderer/session-state";
import { staleOffer } from "../src/renderer/stale-repair";
import type { VerbContext } from "../src/renderer/verbs/index";
import { clickUrl } from "./helpers/click";
import { buildRig } from "./helpers/rig";

const SID = sessionIdOf("release-pick");

// One session over the config at `source`, with what its releases logged. A
// test that reloads the config under a session hands the session's state in.
function session(source: string, sessionState = new SessionState()) {
  const rig = buildRig({ source, sessionId: SID, sessionState });
  const pick = (key: string) => sessionState.get(SID, key);
  const stale = () =>
    stalePicks(
      rig.config,
      resolveEffectiveGlobals(rig.config, pick, () => false),
      pick,
    );
  const logged: string[] = [];
  const ctx: VerbContext = {
    ...rig.ctx,
    log: (_level, line) => logged.push(line),
  };
  // The repair's link, as the viewer draws it for the session's one stale ⚠.
  const repair = (label: string): string => {
    const [only, ...others] = stale();
    if (only === undefined || others.length > 0)
      throw new Error(`expected one stale pick, got ${stale().length}`);
    const { text, link } = staleOffer(SID, only).repair;
    if (text !== label || link === null)
      throw new Error(`expected ${label}, got ${text}`);
    return hrefOfDrawnLink(link);
  };
  return {
    rig,
    sessionState,
    pick,
    stale,
    repair,
    click: (url: string) => clickUrl(url, ctx),
    said: () => logged.filter((line) => line.startsWith("release-pick:")),
  };
}

// A session holding a padding its setting cannot hold, over a config that
// sets it to 1.
function stalePadding() {
  const held = session("{ globals: { padding: 1 } }");
  held.sessionState.set(SID, "padding", "99");
  return held;
}

const releasedNothing = (key: string, held: string): string =>
  `release-pick: ${key} no longer holds the stale "${held}"; nothing released (session=${SID})`;

test("releases the pick it was drawn over, so the setting has none and no stale ⚠", async () => {
  const { rig, pick, stale, repair, click, said } = stalePadding();
  try {
    await click(repair("[Reset to 1]"));
    expect(pick("padding")).toBeNull();
    expect(stale()).toEqual([]);
    expect(said()).toEqual([
      `release-pick: padding released "99" (session=${SID})`,
    ]);
  } finally {
    rig.dispose();
  }
});

test("a link drawn before its pick moved releases nothing and says so, clicked once or again", async () => {
  const { rig, sessionState, pick, repair, click, said } = stalePadding();
  try {
    const link = repair("[Reset to 1]");
    sessionState.set(SID, "padding", "4");
    await click(link);
    expect(pick("padding")).toBe("4");
    sessionState.clear(SID, "padding");
    await click(link);
    expect(pick("padding")).toBeNull();
    expect(said()).toEqual([
      releasedNothing("padding", "99"),
      releasedNothing("padding", "99"),
    ]);
  } finally {
    rig.dispose();
  }
});

// The session's style names nothing its config declares; a reload then
// declares it, and the link drawn before the reload is clicked.
test("a link drawn over a spelling its setting has since come to hold releases nothing and says so", async () => {
  const before = session("{}");
  before.sessionState.set(SID, "style", "vapor");
  const after = session(
    "{ styles: { vapor: { hueShift: 90 } } }",
    before.sessionState,
  );
  try {
    await after.click(before.repair("[Reset to none]"));
    expect(after.pick("style")).toBe("vapor");
    expect(after.stale()).toEqual([]);
    expect(after.said()).toEqual([releasedNothing("style", "vapor")]);
  } finally {
    before.rig.dispose();
    after.rig.dispose();
  }
});

test("a link naming no pick is refused, and nothing is cleared: a segment missing, an empty key, a segment too many", async () => {
  const { rig, pick, click } = stalePadding();
  try {
    for (const args of [
      [SID, "padding"],
      [SID, "", "99"],
      [SID, "padding", "99", "more"],
    ]) {
      await expect(
        click(effectsUrl([{ verb: VERB_RELEASE_PICK, args }])),
      ).rejects.toThrow(
        /release-pick names a setting's key and the spelling held there/,
      );
    }
    expect(pick("padding")).toBe("99");
  } finally {
    rig.dispose();
  }
});

test("a key that is no setting's is refused, and nothing is cleared", async () => {
  const { rig, sessionState, pick, click } = stalePadding();
  try {
    sessionState.set(SID, "candybar.tab", "look");
    await expect(
      click(
        effectsUrl([
          { verb: VERB_RELEASE_PICK, args: [SID, "candybar.tab", "look"] },
        ]),
      ),
    ).rejects.toThrow(/no setting holds a pick at "candybar\.tab"/);
    expect(pick("candybar.tab")).toBe("look");
  } finally {
    rig.dispose();
  }
});
