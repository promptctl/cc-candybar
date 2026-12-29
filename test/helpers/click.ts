import { wholeBar } from "../../src/config/view-level";
import {
  placementSeedOf,
  placementSuffixes,
} from "../../src/config/layout-ops";
import { StoredMoves } from "../../src/renderer/stored-moves";
import { configQuery } from "../../src/config/loader/chain-places.js";
import { EditTransactions } from "../../src/renderer/edit-transaction.js";
// Test helpers for the click wire. A rendered click URL is `dispatch/does=…&e=…`
// (an ordered effect list after the verb's `/`); these decode it to its behavioral
// content and drive it through the REAL daemon path, so assertions track "what
// effects does this click apply" rather than the exact wire encoding.

import { inPane } from "./session-environment";
import { renderRequestOf } from "../../scripts/lib/daemon/requests";
import type { ReportedHints } from "./session-environment";
import { HOST } from "../../scripts/lib/host";
import type { Host } from "../../src/host";
import { TEST_SIGNER } from "./link-signer";
import type { LinkSigner } from "../../src/click/link-signer";
import { authorizeRun } from "../../src/daemon/foundations/run-authorization";
import { NavigationHistory } from "../../src/renderer/navigation-history";
import { menuOfKey, menuPageKey } from "../../src/config/menu-keys";
import { clickOf } from "../../src/click/read";
import { changeDone, runClick } from "../../src/renderer/verbs";
import {
  ConfigWrites,
  type Consequence,
} from "../../src/renderer/config-writes";
import {
  configEffectOutcome,
  performChanges,
  type ApproveRepo,
  type ConfigWriteFiles,
} from "../../src/daemon/effect-interpreter";
import { readTextIfPresent } from "../../src/utils/regular-text";
import {
  discover,
  readShared,
} from "../../src/daemon/config-discovery/discover";
import type { ConfigSnapshot } from "../../src/config/config-snapshot";
import type { RenderOrigin } from "../../src/config-hint";
import type {
  Act,
  Effect,
  EffectId,
  EffectOutcome,
} from "../../src/renderer-interface/interface";
import { ActsOnTheirWay } from "../../src/renderer/acts";
import {
  Acts,
  outlives,
  type ActPrograms,
  type ActDeps,
} from "../../src/daemon/acts";
import { ACTS_ON_DAEMON } from "../../src/daemon/foundations/protocol";
import type { HostWorld } from "../../src/daemon/renderer-host";
import { holdClickError } from "../../src/daemon/foundations/click-error";
import {
  heardContextOf,
  type CheckedRenderRequest,
  type SessionContext,
} from "../../src/renderer-interface/request-context";
import { checkRenderRequest } from "../../src/daemon/render-checkpoint";
import type { ReaderRenderRequest } from "../../src/daemon/foundations/protocol";
import type { ConfigTarget } from "../../src/config-hint";
import {
  admitClick,
  VERB_NAMES,
  type ClickAdmission,
  type RunEvidence,
} from "../../src/click/wire";
import type { VerbContext } from "../../src/renderer/verbs";
import type { SessionStateRW } from "../../src/renderer-interface/session-state";
import type { SessionId } from "../../src/daemon/foundations/session-id";
import { SettingsHistory } from "../../src/renderer/settings-history";
import { SessionState } from "../../src/renderer/session-state";
import { handedIn } from "./stored-state";
import type { DslConfig } from "../../src/config/dsl-types";
import { gated } from "./gates";
import type { ActionDecl } from "../../src/config/action";
import { instantAt, tickAt } from "../../src/utils/instant";
import { locations, stateDir } from "../../src/daemon/paths";
import { NO_FINISH, writeConfigFile } from "../../src/daemon/file-rewrites";
import { NO_HOME, NO_RECOVERY, recoveryOver } from "./file-rewrites";
import { heldClock } from "./held-clock";
import { missing, NO_CONFIGS } from "./renderers";

// [LAW:one-source-of-truth] A rig's host book: each session's context, kept
// beside the rig's session state, which a click reads its own session's from
// as the host's does (src/daemon/session-book.ts).
const BOOKS = new WeakMap<SessionStateRW, Map<SessionId, SessionContext>>();
// The store under each verb context's view, so a click hands its session in
// as the host's slot does with the click's input.
const STORES = new WeakMap<SessionStateRW, SessionState>();

const bookOf = (
  sessionState: SessionStateRW,
): Map<SessionId, SessionContext> => {
  const book = BOOKS.get(sessionState) ?? new Map();
  BOOKS.set(sessionState, book);
  return book;
};

// What the host's book holds of a session that rendered from `dir` before
// the daemon started, which a click resolves its config from: a session only
// clicks links its own render drew. Its client's facts are not known until
// its next request.
export function recordRender(
  sessionState: SessionStateRW,
  sessionId: SessionId,
  dir = "/tmp/proj",
  {
    target = { source: "search" },
    claudeConfigDir,
  }: {
    readonly target?: ConfigTarget;
    readonly claudeConfigDir?: string;
  } = {},
): void {
  // The render handed the session to its renderer, as its context does.
  if (sessionState instanceof SessionState) handedIn(sessionState, sessionId);
  bookOf(sessionState).set(sessionId, {
    session: sessionId,
    durable: {
      origin: { projectDir: dir, cwd: dir, target },
      ...(claudeConfigDir !== undefined && { claudeConfigDir }),
    },
    live: null,
  });
}

// What the host's book holds of a session once it has heard `req`.
export function hearRender(
  sessionState: SessionStateRW,
  req: CheckedRenderRequest,
): void {
  if (sessionState instanceof SessionState)
    handedIn(sessionState, req.sighting.sessionId);
  bookOf(sessionState).set(req.sighting.sessionId, heardContextOf(req));
}

// A statusline request of `sessionId` from `dir`, its client reporting
// `hints`, across the host's checkpoint.
export function heardRequest(
  sessionId: string,
  dir = "/tmp/proj",
  {
    tmux,
    env,
    ...fields
  }: ReportedHints &
    Partial<Pick<ReaderRenderRequest, "hookData" | "args" | "encoding">> = {},
): CheckedRenderRequest {
  const checked = checkRenderRequest(
    renderRequestOf({
      hookData: {
        hook_event_name: "Status",
        session_id: sessionId,
        transcript_path: `${dir}/transcript.jsonl`,
        cwd: dir,
        model: { id: "claude-opus-4-7", display_name: "Opus 4.7" },
        workspace: { current_dir: dir, project_dir: dir, added_dirs: [] },
      },
      args: ["cc-candybar"],
      cwd: dir,
      env: inPane(tmux, env),
      ...fields,
    }),
    { firstSightOfUnknownHookField: () => false },
    () => {},
    nothingHeard("/nowhere/home"),
  );
  if (!checked.ok) throw new Error(checked.problems.join("; "));
  return checked.req;
}

// What the rig's book holds of `sessionId`, as a click of it finds it.
export const bookedContext = (
  sessionState: SessionStateRW,
  sessionId: SessionId,
): SessionContext | null => BOOKS.get(sessionState)?.get(sessionId) ?? null;

// [LAW:locality-or-seam] The host's config discovery for a rig with no render
// cache and no watch: each origin discovered as the disk stands when it is
// asked, which is what a host holds once its watches have all been heard. A
// test of a click over a snapshot the disk has moved past drives a render
// cache instead (test/helpers/config-host.ts).
export function discoveryNow(host: Host): ConfigWriteFiles & {
  readonly snapshotOf: (origin: RenderOrigin) => ConfigSnapshot;
} {
  const snapshotOf = (origin: RenderOrigin): ConfigSnapshot =>
    discover(
      {
        ...configQuery(origin.projectDir, origin.target),
        cwd: origin.cwd,
      },
      readShared({ locations: locations(host), stateDir: stateDir(host) }),
    ).snapshot;
  return {
    snapshotOf,
    path: (origin, role) =>
      snapshotOf(origin).chain.find((l) => l.role === role)?.path ?? null,
    repoDir: (origin) => snapshotOf(origin).repo?.dir ?? null,
    readText: readTextIfPresent,
  };
}

// [LAW:single-enforcer] The host, for a test that drives the verb table with
// none: each click's changes land as its turn hands them on, through the
// host's own interpreter, and their outcome comes back through the verbs' own
// `changeDone`, so the click's consequence applies, or is dropped, as a real
// landing's would. A rig with a renderer host (test/helpers/click-parts.ts)
// hands its clicks' changes to that host instead.
class LandingAtOnce extends ConfigWrites {
  private context: VerbContext | null = null;
  // What the host does once a landing's changes are on disk and before their
  // `effect-done`s: hand the renderer each moved origin's `config`. A test
  // with a config to re-read hands in its own (`onLanded`).
  landed: () => void = () => {};

  constructor(
    mint: () => EffectId,
    private readonly stateDir: string,
    private readonly places: ConfigWriteFiles,
  ) {
    super(mint);
  }

  of(ctx: VerbContext): VerbContext {
    this.context = ctx;
    return ctx;
  }

  // The landing leaves the click's effects; what its consequence asks joins
  // them, so a test reads every act its click asked for there.
  override seal(
    effects: Effect[],
    session: SessionId | null,
    consequence: Consequence,
  ): void {
    const from = effects.length;
    super.seal(effects, session, consequence);
    const landing = effects.splice(from);
    if (landing.length === 0) return;
    const layers = landing.flatMap((e) =>
      e.kind === "settings-commit" ? e.layers : e.kind === "change" ? [e] : [],
    );
    const landed = performChanges(
      layers,
      {
        stateDir: this.stateDir,
        answers: landing.filter(
          (e): e is ApproveRepo => e.kind === "approve-repo",
        ),
        said: () => {},
      },
      this.places,
      writeConfigFile,
      NO_FINISH,
      NO_RECOVERY,
      NO_HOME,
    );
    if ("files" in landed && landed.files.length) this.landed();
    const outcome = configEffectOutcome(landed);
    for (const { id } of landing)
      changeDone(this.context!, id, outcome, effects);
  }
}

// A test's landings re-read its config with `landed`, as the host hands the
// renderer the `config` of each origin a landing moved before its
// `effect-done`s.
export function onLanded(
  ctx: Pick<VerbContext, "configWrites">,
  landed: () => void,
): void {
  (ctx.configWrites as LandingAtOnce).landed = landed;
}

// The acts a click asked of the host, in the order it asked them.
export const actsOf = (ctx: Pick<VerbContext, "effects">): readonly Act[] =>
  ctx.effects.filter(
    (e): e is Act => e.kind !== "present" && e.kind !== "change",
  );

// A test's verb context with its own parts: its clicks land through the
// context they ran with, so a landing reloads with the test's own reload.
export function verbContextWith(
  base: VerbContext,
  over: Partial<VerbContext>,
): VerbContext {
  return (base.configWrites as LandingAtOnce).of({ ...base, ...over });
}

// [LAW:one-source-of-truth] THE VerbContext a test hands the click path: a
// silent log, and acts that land in the click's effects, where a test reads
// what its click asked of the host (`actsOf`); a failed act's `effect-done`
// holds the click error as the renderer's does.
// The history is ephemeral unless the caller hands one in: a test that is not
// isolated from the real state dir must never write the daemon's history file
// (test/helpers/durable-config.ts hands in one under its own temp root).
export function testVerbContext(
  store: SessionStateRW,
  // Built over the store, as the renderer builds it.
  historyOver: (store: SessionStateRW) => SettingsHistory = (store) =>
    new SettingsHistory(store),
  config?: DslConfig,
  host: Host = HOST,
  clock = heldClock(new Date(0)),
): VerbContext {
  // As the renderer wires it: every reader takes the session as its open
  // edit shows it.
  const edits = new EditTransactions(store, () => {});
  const sessionState = edits.view;
  // One host book, whichever face of the store a caller holds.
  BOOKS.set(sessionState, bookOf(store));
  if (store instanceof SessionState) STORES.set(sessionState, store);
  const history = historyOver(store);
  let minted = 0;
  const mint = (): EffectId => ++minted as EffectId;
  const discovered = discoveryNow(host);
  const held = config === undefined ? undefined : gated(config);
  // This rig's landing is handed the places and no snapshot, so it proves no
  // rebased landing: a rig with a renderer host does (click-parts.ts).
  const configWrites = new LandingAtOnce(mint, stateDir(host), {
    path: discovered.path,
    repoDir: discovered.repoDir,
    readText: discovered.readText,
  });
  return configWrites.of({
    configWrites,
    placementSuffix: placementSuffixes(placementSeedOf("test-clicks")),
    snapshotFor: discovered.snapshotOf,
    acts: new ActsOnTheirWay(mint, (session, reason) =>
      holdClickError(sessionState, session, reason, instantAt(clock)),
    ),
    effects: [],
    record: [],
    locations: locations(host),
    sessionState,
    history,
    edits,
    navigation: new NavigationHistory(new StoredMoves()),
    context: null,
    clickLanded: () => {},
    log: () => {},
    now: () => instantAt(clock),
    tick: () => tickAt(clock),
    // The config the session renders with: a test whose click reads it (a
    // save, a step from an unset key, any session write once the session has
    // rendered — the write closes what it closes in that config) hands it in;
    // reaching the lookup without one is a test bug.
    configFor: () => {
      if (held === undefined) {
        throw new Error("configFor: this test handed in no config");
      }
      return held;
    },
    // No view is held here, so the whole bar is the bar drawn: whatever
    // config a test hands in for the session is also what a save compares
    // against.
    wholeConfigFor(origin, session) {
      return wholeBar(this.configFor(origin, session));
    },
    // A test that drives a run click hands in its own run owner and the
    // storage keys of its config's sources.
    sourcesFor: () => {
      throw new Error("sourcesFor: this test handed in no sources");
    },
    // No draw here lists a diagnostic, so a copy-diagnostic click is refused.
    diagnosticCopy: () => undefined,
    preview: () => {},
  });
}

import type { DecodedEffect } from "../../src/click/read";
import { nothingHeard } from "./session-environment";
export { effectsOf, type DecodedEffect } from "../../src/click/read";

// The key a ring-step effect writes, and the action head it steps through, from
// the action it names: the way a test reads a link that carries a step and no
// value.
function steppedRing(
  config: DslConfig,
  e: DecodedEffect,
): { readonly key: string; readonly head: ActionDecl } | undefined {
  if (e.verb !== "ring-state" && e.verb !== "ring-config") return undefined;
  const action = config.actions[e.args[e.verb === "ring-state" ? 1 : 2]!]!;
  const head = "do" in action ? config.actions[action.do[0]]! : action;
  return "set" in head
    ? { key: head.set, head }
    : "persist" in head
      ? { key: head.persist, head }
      : undefined;
}

export function ringKeyOf(
  config: DslConfig,
  e: DecodedEffect,
): string | undefined {
  return steppedRing(config, e)?.key;
}

// Whether an effect can land `value` at `key`: a write of that pair, or a step
// through a cycle over the key that holds `value` as a member. A cycle's link
// names the action and the step, never the member it lands on, so a test finds
// a toggle by the ring it steps; where it lands is shown by clicking it.
export function landsAt(
  config: DslConfig,
  e: DecodedEffect,
  key: string | ((key: string) => boolean),
  value: string | ((member: string) => boolean),
): boolean {
  const wanted = typeof value === "string" ? (v: string) => v === value : value;
  const named = typeof key === "string" ? (k: string) => k === key : key;
  return landingsOf(config, e).some(
    ({ key: at, member }) => named(at) && wanted(member),
  );
}

// A rendered link as the daemon reads it; a test's links are always links.
export const linkClick = clickOf;

// Drive a rendered click URL through the real parse → dispatch path.
export async function clickUrl(url: string, ctx: VerbContext): Promise<void> {
  const { verb, value } = linkClick(url);
  clickVerb(verb, value, ctx);
}

export const CLICK_VERBS: ReadonlyMap<
  string,
  (value: string, ctx: VerbContext) => void
> = new Map(
  VERB_NAMES.map((verb) => [verb, (value, ctx) => clickVerb(verb, value, ctx)]),
);

// Enter through the same admission and dispatch as the daemon.
export function clickVerb(
  verb: string,
  value: string,
  ctx: VerbContext,
): ClickAdmission {
  const admission = admitClick(verb, value, TEST_SIGNER);
  const { click } = admission;
  const store = STORES.get(ctx.sessionState);
  if (click.scope === "session" && store !== undefined)
    handedIn(store, click.session);
  runClick(click, {
    ...ctx,
    context:
      click.scope === "session"
        ? bookedContext(ctx.sessionState, click.session)
        : null,
  });
  return admission;
}

type TestActDeps = Partial<ActPrograms & Omit<ActDeps, "programsFor">>;

// The host's act performer over `deps`; a part the test does not hand in
// fails by name.
export function testActs(
  log: VerbContext["log"],
  deps: TestActDeps = {},
): Acts {
  const { launch = missing("launch"), claudeInput = {
    read: missing("claude input read"), type: missing("claude input type"),
  }, ...rest } = deps;
  return new Acts({
    detach: heldClock(new Date(0)).detach,
    programsFor: () => ({ launch, claudeInput }),
    run: missing("run"),
    launchAgent: missing("launch agent"),
    closing: () => false,
    log,
    ...rest,
  });
}

// The world a rig's host turns act in: its acts performed over `deps`, and
// an act's failure no bar holds handed to `unheard`.
export function actingWorld(
  ctx: Pick<VerbContext, "log">,
  deps: TestActDeps = {},
  unheard: (text: string) => void = (text) => {
    throw new Error(`an act's failure no bar holds: ${text}`);
  },
): HostWorld {
  const acts = testActs(ctx.log, deps);
  return {
    home: HOST.home,
    authorizeRun: (request, captures) =>
      authorizeRun(TEST_SIGNER, request, captures),
    perform: (act, actsOn) => acts.perform(act, actsOn),
    stateDir: stateDir(HOST),
    writeConfigFile,
    recovery: recoveryOver(stateDir(HOST)),
    configs: { ...NO_CONFIGS, ...discoveryNow(HOST) },
    closing: () => false,
    acknowledgeDisplayed: () => {},
    reported: () => {},
    unheard,
    unclassified: (_about, text) => {
      throw new Error(`a line no level of this daemon's holds: ${text}`);
    },
  };
}

// The host's side of a test's clicks: each act they asked, performed by the
// host's own performer over `deps`, and settled back as the renderer hears an
// `effect-done`, so a failed act holds its click error as it would live. A
// part the test does not hand in fails by name. As the host does, an act that
// outlives its turn is started and settled when it ends, and the rest are
// awaited: returns their outcomes in the order they were asked, and leaves the
// context with no act to perform.
export async function performActs(
  ctx: VerbContext,
  deps: TestActDeps = {},
  signer: Pick<LinkSigner, "verify"> = TEST_SIGNER,
  captures: readonly RunEvidence[] = [],
): Promise<EffectOutcome[]> {
  const acts = testActs(ctx.log, deps);
  const asked = actsOf(ctx);
  const rest = ctx.effects.filter((e) => !asked.includes(e as Act));
  ctx.effects.splice(0, ctx.effects.length, ...rest);
  const outcomes: EffectOutcome[] = [];
  for (const act of asked) {
    if (act.kind === "approve-repo") continue;
    const read =
      act.kind === "run"
        ? authorizeRun(signer, act, captures)
        : ({ kind: "ok", value: act } as const);
    if (read.kind === "failed") {
      const outcome = {
        kind: "refused",
        reason: `run: ${read.reason}`,
      } as const;
      (ctx.acts as ActsOnTheirWay).done(act.id, act.session, outcome);
      outcomes.push(outcome);
      continue;
    }
    const settled = acts.perform(read.value, ACTS_ON_DAEMON).then((outcome) => {
      // An act performed on the daemon is never handed to the desktop.
      if (outcome.kind === "desktop")
        throw new Error(`${act.kind} was delegated to the desktop`);
      (ctx.acts as ActsOnTheirWay).done(act.id, act.session, outcome);
      return outcome;
    });
    if (!outlives(read.value)) outcomes.push(await settled);
  }
  return outcomes;
}

// A click and the acts it asked, as the host carries them out: the turn's
// own failure throws, as `clickUrl`'s does; each act's outcome is returned.
export async function clickActing(
  url: string,
  ctx: VerbContext,
  deps: TestActDeps = {},
  signer: Pick<LinkSigner, "verify"> = TEST_SIGNER,
): Promise<EffectOutcome[]> {
  const { verb, value } = linkClick(url);
  const { runEvidence } = clickVerb(verb, value, ctx);
  return performActs(ctx, deps, signer, runEvidence);
}

// The menu a link's effects trigger: a step through the menu's `[closed,
// member]` cycle together with the reset of its page cursor, which is how a
// `{{ menu }}` trigger opens and closes it. `member` is what the cycle opens
// to, the menu's apply-action name.
export function menuTriggerOf(
  config: DslConfig,
  effects: readonly DecodedEffect[],
): { readonly key: string; readonly member: string } | undefined {
  for (const e of effects) {
    const ring = steppedRing(config, e);
    if (ring === undefined || menuOfKey(ring.key)?.page !== false) continue;
    const resetsPage = effects.some(
      (p) => p.verb === "set-state" && p.args[1] === menuPageKey(ring.key),
    );
    if (resetsPage && "cycle" in ring.head)
      return { key: ring.key, member: ring.head.cycle[1]! };
  }
  return undefined;
}

// Every (key, member) an effect can land: the pairs a set-state writes, and
// each member of the cycle a ring-state steps through (it names the step, and
// the member it lands on is read when the click arrives).
export function landingsOf(
  config: DslConfig,
  e: DecodedEffect,
): { readonly key: string; readonly member: string }[] {
  const ring = steppedRing(config, e);
  if (ring !== undefined)
    return "cycle" in ring.head
      ? ring.head.cycle.map((member) => ({ key: ring.key, member }))
      : [];
  if (e.verb !== "set-state") return [];
  const pairs: { key: string; member: string }[] = [];
  for (let i = 1; i + 1 < e.args.length; i += 2)
    pairs.push({ key: e.args[i]!, member: e.args[i + 1]! });
  return pairs;
}
