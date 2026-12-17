// Draw a sample through the same view binding and draw as a session.
import type { ValidatedConfig } from "../../../src/config/dsl-types";
import {
  drawDsl,
  type CompiledConfig,
  type DrawnFrame,
  type RenderWarning,
} from "../../../src/dsl/render";
import { bindView } from "../../../src/dsl/parts";
import { inForceInputs } from "../../../src/config/effective-globals";
import { valuedInputs } from "../../../src/renderer/render-payload";
import type { BuildLineOptions } from "../../../src/render/strip";
import type { Instant } from "../../../src/utils/instant";
import type { SourceRegistry } from "../../../src/var-system/sources";
import type { VariableStore } from "../../../src/var-system/store";
import { drawnSelection, globalsFor, type RenderSelection } from "./selection";
import { sessionOfPayload } from "./payload-session";
import {
  fixedSource,
  NOTHING_READ,
  type HostReadings,
} from "../../../src/dsl/view-source";

// The view drawing from `store` bound to a fixed `payload` and `selection`.
// [LAW:one-source-of-truth] A sample's `opts` are its source: the payload is
// made to agree with them, at the width it is drawn at, `term.cols`, and the
// depth they name, so the writer and every contrast floor read one depth. A
// sample is drawn at its payload's width, so it never takes the daemon's
// resize path. [LAW:no-ambient-temporal-coupling] A source keyed on an input
// starts its run inside this bind, so a caller that waits on that run before
// drawing draws the payload its key read.
export function bindSample(
  config: ValidatedConfig,
  compiled: CompiledConfig,
  store: VariableStore,
  registry: SourceRegistry,
  payload: unknown,
  opts: BuildLineOptions,
  selection: RenderSelection,
  readings: HostReadings,
): (at: Instant) => DrawnFrame {
  // [LAW:one-source-of-truth] The valued `.effective` fields are the
  // selection's, as the daemon publishes them, so a hand-made payload cannot
  // draw a state no session reaches by leaving one out.
  const drawn = drawnSelection(selection);
  const projected = {
    ...(payload as object),
    ...inForceInputs(drawn),
    ...valuedInputs(selection),
    term: { cols: opts.width },
    colorCompatibility: { effective: opts.colorCompatibility },
  };
  const source = fixedSource(
    projected,
    selection,
    sessionOfPayload(payload),
    readings,
  );
  bindView(compiled, store, registry, source);
  return (at) => {
    const frame = drawDsl(
      config,
      compiled,
      store,
      registry,
      projected,
      at,
      opts,
      {
        ...drawn,
        record: selection.record ?? records.get(store),
      },
    );
    records.set(store, frame.memory.record);
    selection.effects?.keep(frame.memory.motion);
    return frame;
  };
}

export function drawPayload(
  config: ValidatedConfig,
  compiled: CompiledConfig,
  store: VariableStore,
  registry: SourceRegistry,
  payload: unknown,
  at: Instant,
  opts: BuildLineOptions,
  // [LAW:one-source-of-truth] With no picks, fixtures use the defaults the
  // daemon resolves for a new session.
  selection: RenderSelection = globalsFor(config),
  readings: HostReadings = NOTHING_READ,
): DrawnFrame {
  const draw = bindSample(
    config,
    compiled,
    store,
    registry,
    payload,
    opts,
    selection,
    readings,
  );
  return draw(at);
}

// The record of the last frame drawn over each store, as a view keeps its
// surface's.
const records = new WeakMap<VariableStore, DrawnFrame["memory"]["record"]>();

// Each placement that drew its ⚠ cell, by the message that names it.
export const segmentErrorsOf = (
  warnings: readonly RenderWarning[],
): string[] =>
  warnings.flatMap((w) =>
    w.kind === "segment" ? [w.message] : [],
  );
