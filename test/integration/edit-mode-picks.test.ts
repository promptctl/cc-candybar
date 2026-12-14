// [LAW:verifiable-goals] A setting clicked in edit mode takes effect like any
// other session pick: no mode ranks a layer above the user's own click.
//
//   1. A click inside edit mode decides its setting in the next draw.
//   2. Cancelling the edit drops every pick made inside it.
//   3. A pick made before edit mode still decides inside it.
//   4. `editGlobals` is no key of the config: a config naming it is refused.
//
// [LAW:single-enforcer] Drives the real seams: resolveEffectiveGlobals (the one
// resolution the daemon uses), the real click wire for the session writes and
// the edit's rewind, and registerDslConfig + drawDsl for the frame.

import { textOf, type Frame } from "../../src/render/frame";
import { buildRig, type Rig } from "../helpers/rig";
import type { SessionState } from "../../src/renderer/session-state";
import { effectsUrl, VERB_REWIND, VERB_SET_STATE } from "../../src/click/wire";
import { resolveEffectiveGlobals } from "../../src/config/effective-globals";
import { parseAndValidate } from "../../scripts/lib/draw-fixtures/parse-and-validate";
import { ConfigError } from "../../src/config/dsl-loader";
import { EDIT_MODE_KEY, EDIT_MODE_ARRANGE } from "../../src/config/loader/edit-mode";
import { sessionIdOf } from "../../src/daemon/foundations/session-id";

const SID = sessionIdOf("s-edit-picks");
const BASE_THEME = "textual-dark";
const ALLOWED = new Set([BASE_THEME]);

// Two cells in one row, so a joiner runs BETWEEN them and the endcaps show.
function src(extra = ""): string {
  return `{
  globals: { palette: '${BASE_THEME}', endcaps: 'powerline' },
  actions: {
    applyEndcaps: { set: 'endcaps', from: 'endcaps' },
  },
  segments: {
    // The edit.toggle reference is what DEMANDS edit mode (loader/edit-mode.ts),
    // so this config gets the real toggle action, the real state key, and the
    // real edit chrome, exactly as a user config does.
    a: { template: 'A{{ action "edit.toggle" "e" "d" }}', bg: 'surface', fg: 'foreground' },
    b: { template: 'B', bg: 'panel', fg: 'foreground' },
  },
  root: { h: ['a', 'b'] },
  ${extra}
}`;
}

function editBar(source: string) {
  const rig = buildRig({ source, label: "<edit-picks>", palettes: ALLOWED, sessionId: SID });
  const { config, sessionState } = rig;
  rigOf.set(sessionState, rig);

  // [LAW:one-source-of-truth] The daemon's own resolution, called the way the
  // daemon calls it: a session-key reader through the open edit, if any.
  const effectiveNow = () =>
    resolveEffectiveGlobals(
      config,
      (key) => rig.ctx.edits.view.get(SID, key),
      () => false,
    );

  const render = (): Frame => {
    const effective = effectiveNow();
    return rig.draw({
      payload: { session_id: SID },
      opts: {
        endcaps: effective.endcaps,
        separator: effective.separator,
        wrap: effective.autoWrap,
        padding: effective.padding,
      },
      selection: effective,
    }).frame;
  };

  return { rig, sessionState, render, effectiveNow };
}

async function setState(
  sessionState: SessionState,
  key: string,
  value: string,
): Promise<void> {
  await rigOf
    .get(sessionState)!
    .click(effectsUrl([{ verb: VERB_SET_STATE, args: [SID, key, value] }]));
}

// The rig each session renders with, whose config gates its clicks.
const rigOf = new WeakMap<SessionState, Rig>();

const enterEditMode = async (s: SessionState) =>
  await setState(s, EDIT_MODE_KEY, EDIT_MODE_ARRANGE);

describe("a setting clicked in edit mode", () => {
  test("decides the next draw", async () => {
    const { sessionState, render, effectiveNow } = editBar(src());
    await enterEditMode(sessionState);
    const before = textOf(render());
    await setState(sessionState, "endcaps", "capsule");
    expect(effectiveNow().endcaps).toBe("capsule");
    expect(textOf(render())).not.toBe(before);
  });

  test("is dropped when the edit is cancelled", async () => {
    const { rig, sessionState, effectiveNow } = editBar(src());
    await enterEditMode(sessionState);
    await setState(sessionState, "endcaps", "capsule");
    // ↩ cancel's action is a rewind; the rig publishes no draft count, so it
    // draws ✓ done in its place, and the rewind is sent as the control sends it.
    await rig.click(effectsUrl([{ verb: VERB_REWIND, args: [SID] }]));
    expect(rig.ctx.edits.view.get(SID, EDIT_MODE_KEY)).not.toBe(EDIT_MODE_ARRANGE);
    expect(effectiveNow().endcaps).toBe("powerline");
  });

  test("a pick made before edit mode still decides inside it", async () => {
    const { sessionState, effectiveNow } = editBar(src());
    await setState(sessionState, "endcaps", "capsule");
    await enterEditMode(sessionState);
    expect(effectiveNow().endcaps).toBe("capsule");
  });
});

describe("editGlobals", () => {
  test("is refused at load as an unknown top-level key", () => {
    let error: unknown;
    try {
      parseAndValidate("<edit-globals>", src("editGlobals: { endcaps: 'plain' },"), ALLOWED);
    } catch (thrown) {
      error = thrown;
    }
    expect(error).toBeInstanceOf(ConfigError);
    expect((error as ConfigError).message).toContain('Unknown top-level key "editGlobals"');
  });
});
