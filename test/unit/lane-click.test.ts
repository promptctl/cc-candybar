import { SessionState } from "../../src/renderer/session-state";
import { DEFAULT_DSL_CONFIG } from "../../src/config/default-dsl-config";
import { listResolvablePaletteNames } from "../../src/themes/policy";
import { parseAndValidate } from "../../scripts/lib/draw-fixtures/parse-and-validate";
import { effectsUrl, VERB_SET_STATE } from "../../src/click/wire";
import { RENDERER_NAMES } from "../../src/config/lanes";
import {
  clickUrl,
  hearRender,
  heardRequest,
  recordRender,
  testVerbContext,
} from "../helpers/click";
import { sessionIdOf } from "../../src/daemon/foundations/session-id";

const SID = sessionIdOf("lane-click");
const CONFIG = parseAndValidate(
  "<test>",
  "{}",
  new Set(listResolvablePaletteNames()),
  DEFAULT_DSL_CONFIG,
);

test.each([true, false])(
  "choosing a renderer records the setting without sending commands (live=%s)",
  async (live) => {
    const state = new SessionState();
    if (live) hearRender(state, heardRequest(SID));
    else recordRender(state, SID);
    const ctx = testVerbContext(state, undefined, CONFIG);
    for (const renderer of RENDERER_NAMES) {
      await clickUrl(
        effectsUrl([{ verb: VERB_SET_STATE, args: [SID, "renderer", renderer] }]),
        ctx,
      );
      expect(state.get(SID, "renderer")).toBe(renderer);
    }
    expect(ctx.effects).toEqual([]);
  },
);
