// The bundled bar drawn in process under one session's picks: the real loader,
// `resolveEffectiveGlobals` and `drawDsl`, on the sample payload, exactly as a
// click on the bar would leave it.
//
// [LAW:one-source-of-truth] The settings-menu tests that drive the bar by its
// session picks and the accent-looks harness (proto-looks/) draw through this
// one rig, so a field the render path comes to need reaches them all.

import { SAMPLE_REGION } from "./sample-region.js";
import { drawPayload } from "./draw-payload";
import { unscriptedRuns } from "./fake-launcher";
import type { RichText } from "@promptctl/rich-js";
import { DEFAULT_DSL_CONFIG } from "../../../src/config/default-dsl-config";
import { resolveEffectiveGlobals } from "../../../src/config/effective-globals";
import { resettableSettings } from "../../../src/config/setting-projections";
import { samplePayload } from "./sample-payload";
import { renderOptionsOf } from "../../../src/renderer/render-payload";
import type { Frame } from "../../../src/render/frame";
import { SessionState } from "../../../src/renderer/session-state";
import { registerDslConfig, type RenderWarning } from "../../../src/dsl/render";
import { listResolvablePaletteNames } from "../../../src/themes/policy";
import type { Instant } from "../../../src/utils/instant";
import { SourceRegistry } from "../../../src/var-system/sources";
import { VariableStore } from "../../../src/var-system/store";
import { parseAndValidate } from "./parse-and-validate";
import { systemTimekeeper } from "../system-clock";
import { sessionIdOf } from "../../../src/daemon/foundations/session-id";
import type { RenderSelection } from "./selection";

const SID = sessionIdOf("bar00a1b-2c3d-4e5f-8a7b-8c9d0e1f2a3b");

/** A payload's values: what a render's templates read. */
export type Payload = Record<string, unknown>;

export interface SessionRender {
  readonly frame: Frame;
  readonly warnings: readonly RenderWarning[];
  /** Each segment the frame drew, by placement id: its cells before they are joined. */
  readonly segments: ReadonlyMap<string, readonly RichText[]>;
}

export interface SessionBar {
  /** Set one of the session's picks, as a click on the bar would. */
  pick(key: string, value: string): void;
  /** Drop one of the session's picks, so the config's own value holds. */
  unpick(key: string): void;
  /**
   * The bar at `at`, on the sample payload as `shown` reshapes it. A segment
   * error throws, because a ⚠ cell is never the bar under test.
   */
  render(at: Instant, shown?: (payload: Payload) => Payload): SessionRender;
  dispose(): void;
}

/** The bundled default under `configSource` (JSON5 over it), drawn `cols` wide. */
export function sessionBar(
  configSource: string,
  cols: number,
  drawing: Pick<RenderSelection, "effects" | "drawingRenderer"> = {},
): SessionBar {
  const config = parseAndValidate(
    "<user>",
    configSource,
    new Set(listResolvablePaletteNames()),
    DEFAULT_DSL_CONFIG,
  );
  const session = new SessionState();
  // The bar's one session is served, so its renderer was handed it.
  session.take(SID, null, null);
  const store = new VariableStore(systemTimekeeper);
  const registry = new SourceRegistry({ store, region: SAMPLE_REGION, defaultEmptyValue: "", sessionState: session });
  const compiled = registerDslConfig(config, registry, {
    cwd: "/home/tester/code/project",
    checkout: { root: "/home/tester/code/project", git: true },
  });
  return {
    pick: (key, value) => session.set(SID, key, value),
    unpick: (key) => session.clear(SID, key),
    render: (at, shown = (payload) => payload) => {
      const effective = resolveEffectiveGlobals(
        config,
        (key) => session.get(SID, key),
        () => false,
      );
      const payload = {
        ...shown(samplePayload(config, effective, null, at)),
        resettable: resettableSettings(() => false),
        unsaved: 0,
        history: { undo: 0, redo: 0 },
        session_id: SID,
        term: { cols },
      };
      const { frame, warnings, segments } = drawPayload(
        config,
        compiled,
        store,
        registry,
        payload,
        at,
        renderOptionsOf(effective, cols),
        { ...effective, ...drawing },
      );
      // [LAW:no-silent-failure] A ⚠ cell would be read as the bar it replaced.
      for (const w of warnings)
        if (w.kind === "segment")
          throw new Error(`${w.placement}: ${w.message}`);
      return { frame, warnings, segments };
    },
    dispose: () => registry.dispose(),
  };
}
