// The host's collector and the main renderer's world-state store over a test's
// own render cache, composed as the daemon composes them (src/daemon/daemon.ts,
// src/renderer/main.ts) with no renderer built: a world state the collector
// hands in is taken into the store, a retire closes the session's view and
// drops its document, and every turn's subscriptions go back to the
// collector, as the host hands back every output's (src/daemon/renderer-host.ts).

import { NO_DISPLAY_ISSUES } from "../../scripts/lib/draw-fixtures/displays";
import { Collector, type CollectorDeps } from "../../src/daemon/collector";
import type { WorldState } from "../../src/facts/world-state";
import type { SessionEnvironment } from "../../src/daemon/foundations/session-env";
import { DEFAULT_RENDERER_NAME } from "../../src/daemon/foundations/renderer-name";
import type { RendererHost } from "../../src/daemon/renderer-host";
import { instantAt } from "../../src/utils/instant";
import { retireSession } from "../../src/renderer/draw-bar";
import type { RenderCache } from "../../src/renderer/render-cache";
import type { CheckedRenderRequest } from "../../src/renderer-interface/request-context";
import { WorldStates } from "../../src/renderer/world-states";
import { systemTimekeeper } from "../../scripts/lib/system-clock";
import { daemonFactsOf } from "../../scripts/lib/draw-fixtures/daemon-facts";
import { TEST_ENVIRONMENT } from "./session-environment";

// What the renderer's turns read of the cache: what a retire closes, and what
// every output says the open views need read.
type Served = Pick<
  RenderCache<never, never>,
  "retireSession" | "subscriptions"
>;

// A request as the host takes it at its arrival: the collector is asked for
// the request's keys, then reads the session's document, the one a context
// taken at that instant carries.
export function requestedDocument(
  collector: Collector,
  context: CheckedRenderRequest,
  environment: SessionEnvironment,
): WorldState {
  collector.requested(context, environment);
  return collector.documentOf(context.sighting.sessionId);
}

export interface Collected {
  readonly collector: Collector;
  readonly worldStates: WorldStates;
  // The cache the renderer's turns draw from, named once it is built: its
  // views read `worldStates`, so it is built after them.
  serve(cache: Served): void;
  // A session's `config` turn: its world state taken, the session's view
  // opened as `hold` opens it, and the turn's subscriptions handed back.
  config<H>(facts: CheckedRenderRequest, hold: () => H): H;
  // Every input the collector hands in goes through `host` from now on, as
  // the daemon's does, so it takes its place in the host's mailbox behind
  // the turns sent before it: a case whose requests go through `host` must
  // route the collector's inputs there too, or a world state can overtake a
  // config turn still waiting in the mailbox.
  route(host: Pick<RendererHost, "deliver">): void;
}

export function collected(
  deps: Pick<CollectorDeps, "owners" | "log"> &
    Partial<
      Pick<
        CollectorDeps,
        "clock" | "watched" | "daemon" | "destination" | "displays"
      >
    >,
  cleanups: Array<() => void>,
): Collected {
  const worldStates = new WorldStates(deps.log);
  let served: Served | null = null;
  let routed: Pick<RendererHost, "deliver"> | null = null;
  const cache = (): Served => {
    if (served === null)
      throw new Error("the collector handed in before its cache was served");
    return served;
  };
  const collector: Collector = new Collector({
    clock: systemTimekeeper,
    watched: () => false,
    daemon: () => daemonFactsOf(),
    destination: () => DEFAULT_RENDERER_NAME,
    displays: () => NO_DISPLAY_ISSUES,
    ...deps,
    // The host hands an output's subscriptions back once the renderer's
    // answer settles, a turn of the event loop after the store took the
    // world state.
    deliver: async (event) => {
      if (routed !== null)
        return routed.deliver(event.kind,
          event.kind === "world-state"
            ? () => ({
                kind: "event",
                event: {
                  kind: "world-state",
                  worldState: event.document(),
                },
              })
            : () => ({
                kind: "event",
                event: { kind: "retire", session: event.session },
              }),
          [],
        );
      if (event.kind === "world-state") worldStates.take(event.document());
      else retireSession({ renderCache: cache(), worldStates }, event.session);
      await Promise.resolve();
      collector.subscribed(cache().subscriptions());
      return { kind: "answered" };
    },
  });
  cleanups.push(() => collector.close());
  return {
    collector,
    worldStates,
    serve: (c) => {
      served = c;
    },
    route: (host) => {
      routed = host;
    },
    config: (facts, hold) => {
      worldStates.open(facts, requestedDocument(collector, facts, TEST_ENVIRONMENT));
      const held = hold();
      collector.subscribed(cache().subscriptions());
      return held;
    },
  };
}
