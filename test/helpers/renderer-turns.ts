// A main renderer in a directory of the running case's own, and the turns a
// host hands it: a context, its config, a request, an effect's outcome, a due
// turn.
//
// [LAW:no-shared-mutable-globals] `dir` is the running case's directory and
// `cleanups` what ends the case, the directory's removal last. This module owns
// them: importing it registers the two hooks, and they alone assign either,
// since an importer's binding is read-only; whatever builds something a case
// must release appends to `cleanups`. Outside a running case they are unset or
// a finished case's, and `renderer` and `checked` read them, so the rig is
// called from inside a case.
//
// The main renderer answers a statusline request through `answer` alone
// (src/renderer-interface/interface.ts): the request's turn returns one `present` for
// the statusline, carrying the request it answers and the frame drawn, and the
// present's `effect-done` is what records what the frame showed. A world state
// the host hands in is what its session's view draws from, a retire closes the
// view, and every output says what the open views need read. A due feed frame
// also has a receipt whose `effect-done` records only an accepted delivery.
//
// [LAW:behavior-not-structure] The renderer is built over the daemon's own
// view composition (test/helpers/session-rig.ts) and narrow fakes for the host
// parts its side still reaches; no daemon is built.

import { QUIET_OBSERVERS } from "./quiet-observers";
import { TEST_ENV } from "./session-environment";
import { TEST_ENVIRONMENT } from "./session-environment";
import { requestedDocument } from "./collected";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  PROTOCOL_VERSION,
  type ReaderRenderRequest,
} from "../../src/daemon/foundations/protocol";
import { checkRenderRequest } from "../../src/daemon/render-checkpoint";
import type {
  Effect,
  Renderer,
  RendererOutput,
  RequestId,
} from "../../src/renderer-interface/interface";
import { mainRenderer } from "../../src/renderer/main";
import { renderFrame } from "../../src/renderer/draw-bar";
import { FEED_PERIODS, Feeds } from "../../src/renderer/feeds";
import type { Drawing } from "../../src/config/lanes";
import { rendererParts } from "./renderer-parts";
import type { CheckedRenderRequest } from "../../src/renderer-interface/request-context";
import type { Instant, Tick } from "../../src/utils/instant";
import {
  PROJECT,
  SESSION,
  rigHook,
  sessionRig,
  type SessionRig,
} from "./session-rig";
import { answered, handIn, READ } from "./main-renderer";
import { locs } from "./host";
import type { Locations } from "../../src/config/loader/chain-places";
import type {
  MainRendererParts,
  RendererVerbs,
} from "../../src/renderer/verbs/port";
import type { DaemonFacts, DisplayFacts } from "../../src/facts/world-state";
import { tmuxEnvOf } from "../../src/tmux-hint";
import { environmentKey } from "../../src/daemon/foundations/session-env";
import { NOTHING_STORED } from "./renderers";
import { keyedEnvironment } from "../../src/daemon/foundations/session-env";
import { nothingHeard } from "./session-environment";

export const LIVE_REQUEST: Drawing = { by: "request", client: "statusline" };

export let dir: string;
export let cleanups: Array<() => void>;
beforeEach(() => {
  dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "ccb-answer-")));
  cleanups = [() => fs.rmSync(dir, { recursive: true, force: true })];
});
afterEach(() => {
  for (const fn of cleanups.reverse()) fn();
});

// The renderer over the rig's render cache and owners, the copies each
// delivered frame recorded in that cache, in the order they were recorded,
// every line the daemon's log was handed, and each pipe event an answer told
// the host it carried. `daemon` is what every world state carries of the
// daemon itself.
export function renderer(
  verbs?: RendererVerbs,
  daemon?: () => DaemonFacts,
  locations?: Locations,
  displays?: () => DisplayFacts,
): {
  readonly r: Renderer;
  readonly parts: MainRendererParts;
  readonly recorded: string[][];
  // Each session whose view told the cache its data moved, in order.
  readonly changed: string[];
  readonly logged: string[];
  // The cache's log throws on each line starting with `prefix` from here,
  // or on none again for null.
  readonly refuseLog: (prefix: string | null) => void;
  readonly rig: SessionRig;
} {
  const logged: string[] = [];
  const changed: string[] = [];
  let refused: string | null = null;
  const rig = sessionRig(dir, cleanups, {
    log: (level, message) => {
      logged.push(`${level} ${message}`);
      if (refused !== null && message.startsWith(refused))
        throw new Error(`${LOG_REFUSED}: ${refused}`);
    },
    // [LAW:one-source-of-truth] The renderer's own edit drafts.
    editRevision: (origin, session) => parts.edits.revision(origin, session),
    observers: {
      ...QUIET_OBSERVERS,
      onViewChanged: (sessionId) => changed.push(sessionId),
    },
    ...(daemon === undefined ? {} : { daemon }),
    ...(locations === undefined ? {} : { locations }),
    ...(displays === undefined ? {} : { displays }),
  });
  const parts: MainRendererParts = {
    ...rendererParts({
      cache: rig.cache,
      sessionState: rig.sessionState,
      worldStates: rig.served.worldStates,
      verbs,
    }),
    feeds: new Feeds({
      draw: (
        session,
        fps,
        readings,
        following,
        lanes,
        pointer,
        prepare,
        inputs,
      ) =>
        renderFrame(
          parts,
          session,
          fps,
          readings,
          following,
          lanes,
          pointer,
          prepare,
          inputs,
        ),
      pin: (session) => rig.cache.pin(session),
      log: (level, message) => logged.push(`${level} ${message}`),
      periods: FEED_PERIODS,
    }),
  };
  cleanups.push(() => parts.feeds.closeAll(READ.tick));
  // The cache's record of a delivered frame, heard on its way in.
  const recorded: string[][] = [];
  const accept = rig.cache.acceptFrame.bind(rig.cache);
  rig.cache.acceptFrame = (id, candidate) => {
    const result = accept(id, candidate);
    if (result !== null) recorded.push([...candidate.frame.copies.values()]);
    return result;
  };
  return {
    r: mainRenderer(parts, NOTHING_STORED),
    parts,
    recorded,
    changed,
    logged,
    refuseLog: (prefix) => {
      refused = prefix;
    },
    rig,
  };
}

export const LOG_REFUSED = "the log sink refused a line";

// Where a load finds the user's home, unreadable while `unreadable` is set:
// a load that throws before any entry takes it.
export const UNREADABLE_HOME = "the user's home could not be read";
export function unreadableHome(): {
  unreadable: boolean;
  readonly locations: Locations;
} {
  const real = locs();
  const state = { unreadable: false };
  const locations: Locations = {
    ...real,
    get home() {
      if (state.unreadable) throw new Error(UNREADABLE_HOME);
      return real.home;
    },
  };
  return Object.assign(state, { locations });
}

// A statusline request for the rig's session, through the host's checkpoint.
// It passes flags the client does not know, so its bar lists one error.
// `pane` is the tmux pane its client reports, if any, and `hookData` the
// hook it sends.
export function checked(
  pane?: string,
  file = "config.json5",
  terminal: Pick<ReaderRenderRequest, "termCols" | "termRows"> = {},
  project = PROJECT,
  hookData = rigHook(),
  unknownFlags: readonly string[] = ["--bogus"],
): CheckedRenderRequest {
  const configFile = path.join(dir, file);
  fs.writeFileSync(configFile, "{}");
  const clientEnv =
    pane === undefined
      ? TEST_ENV
      : {
          ...TEST_ENV,
          ...tmuxEnvOf({
            socket: "/tmp/tmux.sock",
            pane,
            server: 1,
            truecolor: null,
          }),
        };
  const result = checkRenderRequest(
    {
      v: PROTOCOL_VERSION,
      kind: "render",
      hookData: {
        ...hookData,
        cwd: project,
        workspace: {
          ...hookData.workspace,
          current_dir: project,
          project_dir: project,
        },
      },
      args: ["cc-candybar", "--config", configFile, ...unknownFlags],
      cwd: project,
      encoding: "frame",
      ...keyedEnvironment(clientEnv),
      ...(pane === undefined ? {} : { envKey: environmentKey(clientEnv) }),
      ...terminal,
    },
    { firstSightOfUnknownHookField: () => false },
    () => {},
    nothingHeard(dir),
  );
  if (!result.ok) throw new Error(result.problems.join("; "));
  return result.req;
}

export const REQUEST = 7 as RequestId;

// The session's context as the host delivers one ahead of a request: with the
// world state its collector read at the request's keys.
export const contextTurn = (
  { r, rig }: { r: Renderer; rig: SessionRig },
  context: CheckedRenderRequest,
  startup?: true,
) =>
  r.answer({
    kind: "event",
    released: [],
    handed: [],
    ...READ,
    event: {
      kind: "context",
      context,
      ...(startup && { startup }),
      worldState: requestedDocument(
        rig.served.collector,
        context,
        TEST_ENVIRONMENT,
      ),
    },
  });

// What the host's slot does after `output`: the config of each origin it
// names that the renderer holds none of, each its own turn, and the last
// output's subscriptions handed back to the collector. Answers that output.
export const configsNamed = async (
  { r, rig }: { r: Renderer; rig: SessionRig },
  output: RendererOutput,
): Promise<RendererOutput> => {
  let last = output;
  for (const origin of output.subscriptions.configs) {
    if (rig.cache.holdsConfig(origin)) continue;
    rig.cache.configs.follow(origin);
    last = await r.answer({
      kind: "event",
      released: [],
      handed: [],
      ...READ,
      event: {
        kind: "config",
        origin,
        config: rig.cache.configs.discovery.snapshotOf(origin)!,
      },
    });
  }
  rig.served.collector.subscribed(last.subscriptions);
  return last;
};

// The session's context, and the config it waits for.
export const configure = async (
  t: { r: Renderer; rig: SessionRig },
  context: CheckedRenderRequest,
  startup?: true,
) => configsNamed(t, await contextTurn(t, context, startup));

// The request as the host delivers one: after the session's config.
export const request = async (
  t: { r: Renderer; rig: SessionRig },
  readings = READ,
  context = checked(),
) => {
  await configure(t, context);
  return t.r.answer({
    kind: "event",
    released: [],
    handed: [],
    ...readings,
    event: {
      kind: "request",
      id: REQUEST,
      context,
    },
  });
};

// The session's view as the cache holds it, released at once.
export function viewOf(rig: SessionRig) {
  const reference = rig.cache.referenceView(SESSION);
  if (reference === null) return null;
  reference[Symbol.dispose]();
  return reference.view;
}

export function presentation(rig: SessionRig, by: "request" | "feed") {
  const view = viewOf(rig);
  return view === null
    ? undefined
    : rig.cache.presentations.layout(SESSION, by, view.presentationTargets[by]);
}

export const done = (
  r: Renderer,
  { session, id: of }: Pick<Effect, "session" | "id">,
  ok: boolean,
) =>
  r.answer({
    kind: "event",
    released: [],
    handed: [],
    ...READ,
    event: {
      kind: "effect-done",
      session,
      of,
      outcome: ok ? { kind: "ok" } : { kind: "failed", reason: "left" },
    },
  });

// A turn's output, as the turn that threw.
export const threw = (output: RendererOutput) => {
  if (output.kind !== "threw") throw new Error("the turn answered");
  return output;
};

export const followFeed = (r: Renderer) =>
  handIn(r, {
    kind: "viewers",
    viewers: {
      [SESSION]: {
        lanes: { statusline: { subscribers: 1, drawing: true } },
        pointer: null,
        shown: true,
        joined: 1,
      },
    },
  });

export async function dueTurn(r: Renderer, elapsed = 0) {
  return answered(
    await r.answer({
      kind: "event",
      released: [],
      handed: [],
      at: (READ.at + elapsed) as Instant,
      tick: (READ.tick + elapsed) as Tick,
      event: { kind: "due" },
    }),
  );
}

export async function dueFrame(r: Renderer, elapsed = 0) {
  const { frames } = await dueTurn(r, elapsed);
  expect(frames).toHaveLength(1);
  const pushed = frames[0];
  if (pushed?.frame.kind !== "drawn") throw new Error("the feed drew no bar");
  expect(pushed.session).toBe(SESSION);
  return pushed.frame;
}
