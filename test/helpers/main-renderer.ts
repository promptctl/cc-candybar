// The main renderer as its host drives it, in process over in-memory storage:
// built from boot data, handed a session's context, world state and config
// snapshot, and read back from its answers. Every layer names a file that does
// not exist, so a renderer that read one would fail at that call.

import { NO_DISPLAY_ISSUES } from "../../scripts/lib/draw-fixtures/displays";
import { SAMPLE_REGION } from "../../scripts/lib/draw-fixtures/sample-region.js";
import type { ConfigSnapshot } from "../../src/config/config-snapshot";
import type { SessionId } from "../../src/daemon/foundations/session-id";
import type { WorldState } from "../../src/facts/world-state";
import type { Frame } from "../../src/render/frame";
import {
  holdingMoveOf,
  type EventInput,
  type Effect,
  type Event,
  type Renderer,
  type RendererBoot,
  type RendererOutput,
} from "../../src/renderer-interface/interface";
import type { CheckedRenderRequest } from "../../src/renderer-interface/request-context";
import type { HandedSession } from "../../src/renderer-interface/stored-state";
import { handedOf, type StatedSession } from "./stored-state";
import { byteCountOf } from "../../src/daemon/foundations/memory-limit";
import { mainRendererOf } from "../../src/renderer/main";
import type { Tick } from "../../src/utils/instant";
import { AT } from "./session-rig";
import { atTestEnd } from "./test-end";
import { heardRequest } from "./click";
import { viewerLink } from "./diagnostics-viewer";
import { ABSENT } from "../../src/utils/outcome";
import { daemonFactsOf } from "../../scripts/lib/draw-fixtures/daemon-facts";

export { AT };
export const READ = { at: AT, tick: 0 as Tick };
export const PROJECT = "/nowhere/project";
export const USER_FILE = "/nowhere/config/cc-candybar/config.json5";

export const bootOf = (): RendererBoot => ({
  locations: {
    home: "/nowhere/home",
    configHome: "/nowhere/config",
    dataHome: "/nowhere/data",
    dataDirs: [],
  },
  region: SAMPLE_REGION,
  memoryLimitBytes: byteCountOf(1024 * 1024 * 1024),
});

// What the host's slot knows of a renderer it drives: each session's files
// as the test states them (none for any other), and which sessions the
// renderer holds.
interface Ledger {
  readonly files: Readonly<Record<SessionId, StatedSession>>;
  readonly held: Set<SessionId>;
}
const ledgers = new WeakMap<Renderer, Ledger>();

// A renderer built from `boot`, closed at the end of what built it as the
// host closes one: its journal, then its views, so its cache's watchers and
// compiles do not outlive the test. `files` is each session's stored state
// as its files hold it, handed in as the host's slot would.
export function rendererOf(
  boot = bootOf(),
  files: Readonly<Record<SessionId, StatedSession>> = {},
): Renderer {
  const built = mainRendererOf(boot);
  if (built.kind === "refused") throw new Error(built.failure.detail);
  const { renderer } = built;
  ledgers.set(renderer, { files, held: new Set() });
  atTestEnd("the renderer's journal and views", async () => {
    await handIn(renderer, { kind: "close-journal" });
    await handIn(renderer, { kind: "close-views" });
  });
  return renderer;
}

// [LAW:one-source-of-truth] What an input hands the renderer, as the host's
// slot decides it (src/daemon/renderer-host.ts): a start every session it
// opens, an input that ends a session nothing, a layer heard nothing, and any
// other the session it names when the renderer does not hold it.
function movedWith(
  r: Renderer,
  event: Event,
): Pick<EventInput, "released" | "handed"> {
  const ledger = ledgers.get(r) ?? { files: {}, held: new Set<SessionId>() };
  ledgers.set(r, ledger);
  const hand = (session: SessionId): HandedSession => {
    ledger.held.add(session);
    return handedOf(session, ledger.files[session]);
  };
  const move = holdingMoveOf(event);
  switch (move.kind) {
    case "restart": {
      const released = [...ledger.held];
      ledger.held.clear();
      return { released, handed: move.sessions.map(hand) };
    }
    case "ends":
      ledger.held.delete(move.session);
      return { released: [move.session], handed: [] };
    case "heard":
      return { released: [], handed: [] };
    case "names":
      return {
        released: [],
        handed:
          move.session === null || ledger.held.has(move.session)
            ? []
            : [hand(move.session)],
      };
  }
}

// A statusline request of `session` in the project, across the host's
// checkpoint, asking for a frame.
export const contextOf = (session: string): CheckedRenderRequest =>
  heardRequest(session, PROJECT, { encoding: "frame" });

// What the host read for a session: nothing yet, of anything.
export function worldStateOf(session: SessionId): WorldState {
  const absent = { ...ABSENT, at: AT };
  return {
    session,
    builtins: {
      session: absent,
      today: absent,
      speed: absent,
      context: absent,
      metrics: absent,
      activity: absent,
      cache: absent,
      autocompact: absent,
      git: absent,
      pr: absent,
      tmux: absent,
      hostName: absent,
      hostUser: absent,
    },
    sources: {},
    runs: {},
    env: {},
    daemon: daemonFactsOf(),
    displays: NO_DISPLAY_ISSUES,
    stampFailure: null,
    unknownReads: [],
  };
}

// What discovery would hand in for the user's file holding `text`.
export const snapshotOf = (text: string): ConfigSnapshot => ({
  chain: [
    {
      role: "user",
      path: USER_FILE,
      content: { kind: "text", text },
      listed: {},
    },
  ],
  repo: null,
  plugins: [],
  strays: [],
  checkout: { root: PROJECT, git: false },
  notices: [],
  watch: null,
});

export const handIn = (r: Renderer, event: Event): Promise<RendererOutput> =>
  r.answer({ kind: "event", ...READ, event, ...movedWith(r, event) });

// A started renderer handed a session's context and its origin's config
// holding `text`, in the turns the host hands them in before the session's
// first request: what each turn answered, and the context a request names.
export async function openedSession(
  r: Renderer,
  text: string,
  {
    session = "s1",
    worldState = (clean) => clean,
    request = contextOf,
  }: {
    readonly session?: string;
    readonly worldState?: (clean: WorldState) => WorldState;
    // The request the session is heard with: a Claude Code statusline's by
    // default.
    readonly request?: (session: string) => CheckedRenderRequest;
  } = {},
) {
  const context = request(session);
  answered(
    await handIn(r, { kind: "start", viewers: {}, sessions: [], configs: [] }),
  );
  const named = answered(
    await handIn(r, {
      kind: "context",
      context,
      worldState: worldState(worldStateOf(context.sighting.sessionId)),
    }),
  );
  const opened = answered(
    await handIn(r, {
      kind: "config",
      origin: context.requested,
      config: snapshotOf(text),
    }),
  );
  return { context, named, opened };
}

export const answered = (output: RendererOutput) => {
  if (output.kind !== "answered")
    throw new Error(`the turn threw: ${output.failure.detail}`);
  return output;
};

type PresentOf<E extends Effect> = Extract<E, { readonly kind: "present" }>;
const isPresent = <E extends Effect>(effect: E): effect is PresentOf<E> =>
  effect.kind === "present";

// A turn's one effect, its present, as the turn holds it: a renderer's own
// answer, or a host's turn.
export const presentOf = <E extends Effect>(
  effects: readonly E[],
): PresentOf<E> => {
  if (effects.length !== 1)
    throw new Error(`the turn had ${effects.length} effects, not one present`);
  const [present] = effects;
  if (present === undefined || !isPresent(present))
    throw new Error("the turn presented nothing");
  return present;
};

// The bar's indicator: the link that opens the diagnostics viewer.
export const indicatorLinkOf = (frame: Pick<Frame, "rows">) =>
  viewerLink(frame, "open");
