// Renderers a test builds around its own answer to an input.

import type {
  EventInput,
  Renderer,
  RendererOutput,
  TimedRenderer,
} from "../../src/renderer-interface/interface";
import { timed } from "../../src/renderer-interface/interface";
import type { Trouble } from "../../src/renderer-interface/trouble";
import { spelledFaults } from "../../src/renderer-interface/noted-faults";
import { inProcessRenderer } from "../../src/in-process-renderer";
import type { RendererPort } from "../../src/daemon/renderer-process";
import type { HostWorld, SlotStores } from "../../src/daemon/renderer-host";
import type { Collector } from "../../src/daemon/collector";
import { systemTimekeeper } from "../../scripts/lib/system-clock";
import { authorizeRun } from "../../src/daemon/foundations/run-authorization";
import { TEST_SIGNER } from "./link-signer";
import {
  RewriteRecovery,
  writeConfigFile,
} from "../../src/daemon/file-rewrites";
import { NO_BAR, NO_HOME } from "./file-rewrites";

// A host part a test does not provide: using it fails the test by name, as
// a rejection, the shape of the async parts it stands in for.
const noPart = (part: string) => new Error(`${part}: no host part in this test`);
export const missing = (part: string) => async (): Promise<never> => {
  throw noPart(part);
};

// What a present says of a frame that met nothing wrong.
export const NO_TROUBLE: Trouble = {
  faults: spelledFaults([]),
  failedSources: [],
};

export function unexpectedTimingProblem(message: string): never {
  throw new Error(message);
}

// `renderer` as the host holds it in process: each turn timed around its
// answer, on `monotonic` — a unit test's own clock, which reads no time.
export const hostHeld = (
  renderer: Renderer,
  monotonic: () => number = () => systemTimekeeper.monotonic(),
): TimedRenderer => timed(renderer, monotonic, unexpectedTimingProblem);

// A collector as a host's turns reach it, in a rig no feed follows a session
// in: the frames a turn drew go nowhere.
export const unfollowedCollector = (
  collector: Pick<Collector, "subscribed" | "referenceSession">,
) => ({
  subscribed: collector.subscribed.bind(collector),
  referenceSession: collector.referenceSession.bind(collector),
  frames: () => {},
  stores: NO_STORES,
  recorded: () => {},
});

export function eventRenderer(
  answer: (input: EventInput) => Promise<RendererOutput>,
): Renderer {
  return { answer };
}

// The stores of a rig whose host holds none: its renderer's turns tell it
// nothing.
const noneStored = { heard: (): void => {}, drain: (): readonly [] => [] };
export const NOTHING_STORED = {
  "session-state": noneStored,
  "session-config": noneStored,
  "settings-history": noneStored,
  navigation: noneStored,
  edit: noneStored,
};

// The host's stores of a rig that keeps nothing: no input hands a session
// (the rig's renderer reads none), and its writes go nowhere.
export const NO_STORES: SlotStores = {
  take: () => {},
  moved: () => ({ released: [], handed: [] }),
  released: () => {},
  prepareSettings: () => {
    throw noPart("session settings");
  },
};

// The config discovery of a rig whose renderer names no origin: one it
// names would be the rig's bug, said.
export const NO_CONFIGS: HostWorld["configs"] = {
  follow: (origins) => {
    if (origins.length > 0)
      throw new Error(
        `this rig discovers no config, and its renderer named ${origins.length}`,
      );
  },
  snapshotOf: () => null,
  selected: () => {},
  retainedOf: () => undefined,
  landed: () => [],
  path: () => undefined,
  repoDir: () => undefined,
  readText: (file) => {
    throw new Error(`this rig reads no config (${file})`);
  },
};

// The world of a rig whose renderer asks no act: one it is handed fails by
// name, its renderer names no origin, the daemon is not closing, and an act's
// failure no bar holds would be the rig's bug.
const NO_STATE_DIR = "/nonexistent/this-rig-has-no-state-dir";
export const NO_ACTS: HostWorld = {
  home: NO_HOME,
  authorizeRun: (request, captures) =>
    authorizeRun(TEST_SIGNER, request, captures),
  perform: async (act) => ({
    kind: "failed",
    reason: `${act.kind}: this rig performs no act`,
  }),
  stateDir: NO_STATE_DIR,
  writeConfigFile,
  // Each rig that spreads this world, and each click of one that holds it,
  // gets a recovery of its own: no restoration leaks between tests.
  get recovery() {
    return new RewriteRecovery(NO_STATE_DIR, writeConfigFile, NO_BAR);
  },
  configs: NO_CONFIGS,
  closing: () => false,
  acknowledgeDisplayed: () => {},
  reported: () => {},
  unheard: (text) => {
    throw new Error(`an act's failure no bar holds: ${text}`);
  },
  unclassified: (_about, text) => {
    throw new Error(`a line no level of this daemon's holds: ${text}`);
  },
};

// `renderer`, with `heard` told each event before it answers.
export function hearingEvents(
  renderer: Renderer,
  heard: (input: EventInput) => void,
): Renderer {
  return {
    answer: (input) => {
      heard(input);
      return renderer.answer(input);
    },
  };
}

// [LAW:behavior-not-structure] A daemon's in-process renderer, keeping the
// record of each request turn it answers, by session: the draw's half of each
// render's event, whether or not the host writes the event. A render that
// went plainly writes none (src/daemon/stated-troubles.ts), so a case that
// reads what a later draw did reads it here.
export function drawRecords(): {
  readonly renderer: RendererPort;
  readonly of: (session: string) => ReadonlyArray<ReadonlyMap<string, string>>;
} {
  const kept = new Map<string, ReadonlyMap<string, string>[]>();
  return {
    renderer: inProcessRenderer((real) => ({
      answer: async (input) => {
        const output = await real.answer(input);
        const { event } = input;
        if (event.kind === "request") {
          const session = event.context.sighting.sessionId;
          kept.set(session, [
            ...(kept.get(session) ?? []),
            new Map(output.record),
          ]);
        }
        return output;
      },
    })),
    // [LAW:no-silent-failure] A session no request turn drew has no
    // records, which a case reading them never means.
    of: (session) => {
      const records = kept.get(session);
      if (records === undefined)
        throw new Error(`no request turn drew session ${session}`);
      return records;
    },
  };
}

// `renderer`, with a turn a test holds: `hold` keeps the next input's turn
// from reaching it until `open`, so every input sent after that one waits
// behind it in the host's mailbox, in flight.
export function holdable(renderer: Renderer): {
  readonly renderer: Renderer;
  readonly hold: () => () => void;
} {
  let held: Promise<void> = Promise.resolve();
  const turn = <T>(answer: () => Promise<T>): Promise<T> => {
    const waiting = held;
    held = Promise.resolve();
    return waiting.then(answer);
  };
  return {
    renderer: {
      answer: (input) => turn(() => renderer.answer(input)),
    },
    hold: () => {
      let open = (): void => {};
      held = new Promise<void>((resolve) => (open = resolve));
      return open;
    },
  };
}
