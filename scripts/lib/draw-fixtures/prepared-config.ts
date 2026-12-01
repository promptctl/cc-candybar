import { SAMPLE_REGION } from "./sample-region.js";
import {
  WatcherRegistry,
  systemWatchDirectory,
} from "../../../src/daemon/cache/watchers";
// A config fixture uses the same loader, compiler, collector and DSL renderer as the statusline.
import type { ConfigSnapshot } from "../../../src/config/config-snapshot";
import { locations } from "../../../src/daemon/paths";
import { createGates, deriveActionGates } from "../../../src/daemon/foundations/gates";
import { diskFiles } from "../../../src/daemon/config-discovery/discovery-files";
import {
  installedRoots,
  layerOf,
  readLayer,
  sessionPlugins,
  snapshotOf,
} from "../../../src/daemon/config-discovery/discover";
import {
  loadSnapshot,
  type ConfigLayer,
  type DroppedPlugin,
} from "../../../src/config/dsl-loader";
import type { ValidatedConfig } from "../../../src/config/dsl-types";
import { DEFAULT_DSL_CONFIG } from "../../../src/config/default-dsl-config";
import {
  resolveEffectiveGlobals,
  type EffectiveGlobals,
} from "../../../src/config/effective-globals";
import { plainEnvironment } from "../../../src/daemon/foundations/session-env";
import { SourceRuns } from "../../../src/daemon/source-runs";
import {
  registerDslConfig,
  type CompiledConfig,
} from "../../../src/dsl/render";
import type { World } from "../../../src/host";
import type { Frame } from "../../../src/render/frame";
import { renderOptionsOf } from "../../../src/renderer/render-payload";
import { SessionState } from "../../../src/renderer/session-state";
import { configFiles, userAuthoredRoots } from "../../../src/renderer/render-cache";
import { timeoutSignal } from "../../../src/time";
import type { Instant } from "../../../src/utils/instant";
import { partsOf } from "../../../src/dsl/parts";
import { SourceRegistry } from "../../../src/var-system/sources";
import { VariableStore } from "../../../src/var-system/store";
import { samplePayload } from "./sample-payload";
import { bindSample } from "./draw-payload";
import { collectedRuns, type CollectedRuns } from "./held-runs";
import { ok } from "../../../src/utils/outcome";

// How long a prepare waits for its sources' first runs.
const SETTLE_MS = 5000;

export interface PreparedConfig {
  readonly layers: readonly string[];
  // Plugins the config lists that did not load.
  readonly droppedPlugins: readonly DroppedPlugin[];
  readonly droppedPlacements: readonly string[];
  readonly config: ValidatedConfig;
  // [LAW:one-source-of-truth] The globals a session with these picks (none by
  // default) resolves over this load, its user file's authored preset roots
  // read as the daemon reads them.
  effective(sessionPick?: (key: string) => string | null): EffectiveGlobals;
  readonly compiled: CompiledConfig;
  readonly store: VariableStore;
  readonly registry: SourceRegistry;
  readonly runs: CollectedRuns;
  // The one teardown of what a prepare opened.
  [Symbol.dispose](): void;
}

// A chain named outright, discovered as the daemon discovers one — each file
// read, the installed plugins and the checkout of `cwd` — loaded, registered,
// bound to a fresh session's payload, and settled on its sources' first runs.
// Discovery's notices and the load's advisories land in `warnings`.
// [LAW:no-silent-failure] It draws nothing: a draw here would be a first draw
// no one reads, whose findings were dropped. The first draw is the caller's and
// reports as every draw does. The settle's stragglers are not kept either,
// because that draw settles over the same runs and names whichever are still
// pending.
export async function prepareConfig(
  world: World,
  chain: readonly ConfigLayer[],
  cwd: string,
  warnings: string[],
  at: Instant,
): Promise<PreparedConfig> {
  const locs = locations(world.host);
  const snapshot = snapshotOf(
    sessionPlugins(installedRoots(locs), diskFiles.checkout(cwd)),
    chain.map((l) => layerOf(l.role, l.path, readLayer(l.path), locs.home)),
  );
  const prepared = prepareSnapshot(world, snapshot, cwd, warnings);
  try {
    await settleSample(prepared, prepared.effective(), 200, at);
    return prepared;
  } catch (error) {
    prepared[Symbol.dispose]();
    throw error;
  }
}

export function prepareSnapshot(
  world: World,
  snapshot: ConfigSnapshot,
  cwd: string,
  warnings: string[],
): PreparedConfig {
  warnings.push(...snapshot.notices.map(({ message }) => message));
  const layers = snapshot.chain
    .filter((l) => l.content.kind === "text")
    .map((l) => l.path);
  const loaded = loadSnapshot(snapshot, world.host.home, DEFAULT_DSL_CONFIG, {
    warned: (w) => warnings.push(...w.map(({ message }) => message)),
  });
  const { config } = loaded;
  const authored = userAuthoredRoots(
    loaded.layers,
    configFiles(snapshot.chain).user,
  );
  deriveActionGates(createGates(), config);
  const store = new VariableStore(world.clock);
  const sourceRuns = new SourceRuns({
    watchers: new WatcherRegistry({
      clock: world.clock,
      watchDirectory: systemWatchDirectory,
    }),
    launcher: world.launcher,
    clock: world.clock,
  });
  const registry = new SourceRegistry(
    store, SAMPLE_REGION,
    config.globals.default_empty_value ?? "",
    new SessionState(),
    null,
  );
  const runs = collectedRuns(
    sourceRuns,
    registry,
    ok(plainEnvironment(world.host.env)),
    { cwd },
  );
  const dispose = (): void => {
    registry.dispose();
    runs.close();
    sourceRuns.close();
  };
  try {
    const compiled = registerDslConfig(config, registry, {
      cwd,
    });
    warnings.push(...compiled.loadWarnings.map(({ message }) => message));
    return {
      layers,
      droppedPlacements: loaded.dropped.map((issue) => issue.message),
      droppedPlugins: [
        ...loaded.installed.dropped,
        ...loaded.layers.flatMap((l) => l.plugins.dropped),
      ],
      config,
      effective: (sessionPick = () => null) =>
        resolveEffectiveGlobals(config, sessionPick, (preset) =>
          authored.has(preset),
        ),
      compiled,
      store,
      registry,
      runs,
      [Symbol.dispose]: dispose,
    };
  } catch (e) {
    dispose();
    throw e;
  }
}

// What a draw found: its frame, what the renderer reported of it, and the
// sources the settle before it still waited on.
export interface DrawnSample {
  readonly rendered: Frame;
  readonly failures: readonly string[];
  readonly pending: readonly string[];
}

// A sample bound and settled: a caller that times the draw holds it apart from
// the bind and the wait. `pending` is the settle's, so it is the same on every
// draw over this bind. `drawn` is the view's own answer, true once any draw has
// begun over the view this sample bound.
export interface SettledSample {
  draw(at: Instant): DrawnSample;
  drawn(): boolean;
}

// Bind a sample of `prepared` at `width` and wait for the runs the bind
// started, without drawing.
export async function settleSample(
  prepared: PreparedConfig,
  effective: EffectiveGlobals,
  width: number,
  at: Instant,
): Promise<SettledSample> {
  const { config, compiled, store, registry, runs, layers } = prepared;
  const payload = samplePayload(config, effective, layers.at(-1) ?? null, at);
  const opts = renderOptionsOf(effective, width);
  // Binding tells the collector which runs this sample needs before it waits.
  const draw = bindSample(
    config,
    compiled,
    store,
    registry,
    payload,
    opts,
    effective,
    runs.readings,
  );
  const pending = await runs.settled(timeoutSignal(store.clock, "test settle deadline", SETTLE_MS));
  const view = partsOf(compiled, store);
  return {
    drawn: () => view.hasDrawn(),
    draw: (drawAt) => {
      const { frame, warnings } = draw(drawAt);
      return {
        rendered: frame,
        failures: [...prepared.droppedPlacements, ...warnings.map((warning) => warning.message)],
        pending,
      };
    },
  };
}

// Draw after the source wait, retaining both the renderer's diagnostics and
// the names of any sources the collector is still waiting for.
export async function renderEffective(
  prepared: PreparedConfig,
  effective: EffectiveGlobals,
  width: number,
  at: Instant,
): Promise<DrawnSample> {
  return (await settleSample(prepared, effective, width, at)).draw(at);
}
