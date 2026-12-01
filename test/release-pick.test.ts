// [LAW:verifiable-goals] The reset a stale ⚠ offers, clicked through the real
// admission and dispatch: it releases the pick it was drawn over, a link whose
// pick has since moved releases nothing, and a key that is no setting's is
// refused.

import { effectsUrl, VERB_RELEASE_PICK } from "../src/click/wire";
import { resolveEffectiveGlobals } from "../src/config/effective-globals";
import { repairSpan, stalePicks } from "../src/config/stale-picks";
import { sessionIdOf } from "../src/daemon/foundations/session-id";
import { hrefOfDrawnLink } from "../src/render/drawn-link";
import { buildRig } from "./helpers/rig";

const SID = sessionIdOf("release-pick");

// A session holding a padding its setting cannot hold, over a config that
// sets it to 1.
function staleSession() {
  const rig = buildRig({
    source: "{ globals: { padding: 1 } }",
    sessionId: SID,
  });
  rig.sessionState.set(SID, "padding", "99");
  const pick = (key: string) => rig.sessionState.get(SID, key);
  const stale = () =>
    stalePicks(
      rig.config,
      resolveEffectiveGlobals(rig.config, pick, () => false),
      pick,
    );
  // The reset's link, as the viewer draws it for the session's one stale ⚠.
  const reset = (): string => {
    const [only, ...others] = stale();
    if (only === undefined || others.length > 0)
      throw new Error(`expected one stale pick, got ${stale().length}`);
    const { text, link } = repairSpan(SID, only);
    if (text !== "[Reset to 1]" || link === null)
      throw new Error(`expected a reset to 1, got ${text}`);
    return hrefOfDrawnLink(link);
  };
  return { rig, pick, stale, reset };
}

test("releases the pick it was drawn over, so the setting has none and no stale ⚠", async () => {
  const { rig, pick, stale, reset } = staleSession();
  try {
    await rig.click(reset());
    expect(pick("padding")).toBeNull();
    expect(stale()).toEqual([]);
  } finally {
    rig.dispose();
  }
});

test("a link drawn before its pick moved releases nothing, clicked once or again", async () => {
  const { rig, pick, reset } = staleSession();
  try {
    const link = reset();
    rig.sessionState.set(SID, "padding", "4");
    await rig.click(link);
    expect(pick("padding")).toBe("4");
    rig.sessionState.clear(SID, "padding");
    await rig.click(link);
    expect(pick("padding")).toBeNull();
  } finally {
    rig.dispose();
  }
});

test("a key that is no setting's is refused, and nothing is cleared", async () => {
  const { rig, pick } = staleSession();
  try {
    rig.sessionState.set(SID, "candybar.tab", "look");
    await expect(
      rig.click(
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
