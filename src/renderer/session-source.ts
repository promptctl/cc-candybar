import type { DaemonLogger } from "../utils/logger.js";
// [LAW:single-enforcer] The one builder of what a session's view draws
// from: its payload, composed from the session's world state, the hook's fields, the client's hints, the session's
// picks and the depths of its histories — and the globals those picks resolve
// to. Every view builds its sources here, so a view
// is drawn from one derivation wherever it is drawn.
//
// [LAW:one-source-of-truth] The world state is the host's, stamped by its
// collector (src/daemon/collector.ts) and handed in; a view reads its
// session's document from the renderer's store and stamps nothing. A request
// and the document read at its keys are taken in one action
// (src/renderer/draw-bar.ts), so the payload, the globals and the document a
// draw reads are of one request.
//
// [LAW:effects-at-boundaries] No instant is read here: what moves with the
// clock (`today`, `feeds`, `drawing`) is a projection each draw hands its
// binding (DRAW_PROJECTIONS, src/config/payload-inputs.ts), so a key policy
// over the payload re-runs in the turn a fact it reads moves — a request's
// arrival, a world state's landing, a click — and never inside a draw.

import type { SessionId } from "../daemon/foundations/session-id.js";
import {
  type EffectiveGlobals,
  declaredLane,
  resolveEffectiveGlobals,
} from "../config/effective-globals.js";
import {
  declaredRenderer,
  LANELESS,
  PAGE_HOST,
  type DeclaredLane,
} from "../config/lanes.js";
import type { ValidatedConfig } from "../config/dsl-types.js";
import type { ViewSource } from "../dsl/view-source.js";
import {
  type WorldState,
  UNREAD_ENV,
  UNREAD_RUN,
} from "../facts/world-state.js";
import { ownValue } from "../utils/plain.js";
import type { WorldStates } from "./world-states.js";
import {
  presetSaveIssue,
  writableRoles,
  type SourceOf,
} from "./render-cache.js";
import {
  composePayload,
  statuslineShown,
  type ComposeInputs,
  type DrawInputs,
  type ViewPayload,
} from "./render-payload.js";
import type { SessionStateReader } from "../renderer-interface/session-state.js";
import type { HistoryDepth } from "./settings-history.js";
import {
  DEAL_TRANSITION_KEY,
  SETTINGS_TRANSITION_KEY,
} from "../config/reserved-names.js";
import {
  readTransition,
  readDealTransition,
  heldRecord,
  type RecordRead,
  type SettingsTransitions,
} from "../renderer-interface/settings-transition.js";
import { settingCounts, sessionSettings } from "./setting-drafts.js";
import { layerFlags } from "../config/layer-role.js";

// What a session's view draws from: the selections its slots settle and the
// payload its inputs read, as ViewSource names them, the globals the session's
// picks resolve to (what the draw's options are built from, beside the
// payload's `.effective` fields).
export interface SessionSource extends ViewSource {
  readonly payload: () => ViewPayload;
  readonly effective: () => EffectiveGlobals;
  // The same globals resolved over the whole bar: what decides the lane a
  // bar is drawn on, and what a reset of it leaves, whatever level a view
  // draws. A view changes what is drawn, never which engine draws it.
  readonly wholeEffective: () => EffectiveGlobals;
  readonly transition: () => SettingsTransitions;
  readonly settingValues: () => ReadonlyMap<string, string | null>;
  // The session's world state (src/facts/world-state.ts), as the host last
  // handed it in.
  readonly facts: () => WorldState;
  // The client's hints the payload is composed from: what a draw takes of the
  // client beside the payload, so it never pairs a payload with a request it
  // was not composed from.
  readonly hints: () => ComposeInputs["hints"];
  readonly sighting: () => ComposeInputs["sighting"];
  // The lane these globals declare for the session, by whether its agent
  // shows its statusline: a fact of the session's agent, which changes only
  // when another agent resumes the session, so what declares the lane by it
  // is not woken by every request.
  readonly declaredLaneOf: (
    effective: Parameters<typeof declaredLane>[0],
  ) => DeclaredLane;
  // [LAW:one-source-of-truth] The lane the session's bar is drawn on, by the
  // whole bar's renderer and its agent's statusline: what its draw selects
  // its renderer by, the host runs, and its payload names as
  // `displays.declaredRenderer`, whatever level the view draws.
  readonly declaredLane: () => DeclaredLane;
  // Why the host's last stamp of the session failed, or null when it held:
  // while it is set the bar is drawn from the last document that stamped,
  // and says so.
  readonly failure: () => string | null;
}

export interface SessionSourceDeps {
  readonly nativeWindowSupported?: true;
  readonly sessionState: SessionStateReader;
  // The world states the host handed in, which every view reads its
  // session's from.
  readonly worldStates: Pick<WorldStates, "of">;
  // The user's home, which the payload's `home` reads.
  readonly home: string;
  // The daemon's log, which hears of a stored transition it cannot read.
  readonly log: DaemonLogger;
  // The session's undo/redo depth — SettingsHistory.depth in the daemon.
  readonly history: (sessionId: SessionId) => HistoryDepth;
  // The session's back depth, measured against the gate of the config its
  // view draws with — NavigationHistory.depth in the daemon.
  readonly navigation: (
    sessionId: SessionId,
    config: ValidatedConfig,
  ) => number;
}

export function sessionSource(
  deps: SessionSourceDeps,
): SourceOf<SessionSource> {
  // The engine belongs to the whole conversation. Each terminal can poll
  // independently, so only the host decides whether WebKit can start.
  const windowAvailable =
    PAGE_HOST !== undefined || deps.nativeWindowSupported === true;
  return ({ sessionId, state, store, requested, configAccess, whole }) => {
    const pick = (key: string): string | null =>
      deps.sessionState.get(sessionId, key);
    // [LAW:one-source-of-truth] Every globals field resolved once per change
    // of the session's picks, and read by both the payload's `.effective`
    // fields and the draw's options, so a label cannot disagree with the bar.
    // Kept in the view's store, so its subscription to the session-state atom
    // is released with the view (`VariableStore.dispose`).
    const settings = store.derive("session.effective", "computed", () =>
      sessionSettings(state.config, pick, (preset) =>
        state.authoredRoots.has(preset),
      ),
    );
    const wholeEffective = store.derive(
      "session.wholeEffective",
      "computed",
      () => {
        const { config, authoredRoots } = whole();
        return resolveEffectiveGlobals(config, pick, (preset) =>
          authoredRoots.has(preset),
        );
      },
    );
    // [LAW:one-source-of-truth] A speed checkpoint changes just the session
    // record. Keep each parsed record (and its cached strips) for the lifetime
    // of its own serialized value, including across unrelated store writes.
    const record = <T>(
      key: string,
      parse: (raw: string | null) => RecordRead<T>,
    ) => {
      const raw = store.derive(key, "computed", () => pick(key));
      return store.derive(key + ".parsed", "computed", () =>
        heldRecord(parse(raw.read()), deps.log),
      );
    };
    const sessionReels = record(SETTINGS_TRANSITION_KEY, readTransition);
    const dealReels = record(DEAL_TRANSITION_KEY, readDealTransition);
    const settingValues = store.derive(
      "session.settingValues",
      "computed",
      () => settings.read().values(),
    );
    // Derivations, so each keeps its identity until an input of it moves.
    const compose = store.derive(
      "session.compose",
      "computed",
      (): ComposeInputs => {
        const { sighting, sections, location, hints } = requested();
        return {
          sighting,
          sections,
          ...(location !== undefined && { location }),
          hints,
          home: deps.home,
        };
      },
    );
    const statusline = store.derive("session.statuslineShown", "computed", () =>
      statuslineShown(compose.read().sighting),
    );
    const declaredLaneOf = (effective: Parameters<typeof declaredLane>[0]) =>
      declaredLane(
        effective.renderer === "web" && !windowAvailable
          ? { ...effective, renderer: LANELESS }
          : effective,
        statusline.read(),
      );
    const declared = store.derive("session.declaredLane", "computed", () =>
      declaredLaneOf(wholeEffective.read()),
    );
    const draw = store.derive(
      "session.draw",
      "computed",
      (): DrawInputs => ({
        sources: [...state.sources.keys()],
        effective: settings.read().globals,
        declaredRenderer: declaredRenderer(declared.read()),
        configFacts: {
          ...settingCounts(
            whole().config,
            state.config,
            state.fileHeldSettings,
            pick,
          ),
          picked: deps.sessionState.picked(sessionId).size,
          configPath: state.configPath,
          layers: layerFlags(writableRoles(configAccess())),
          presetSave: presetSaveIssue(configAccess()),
        },
        history: deps.history(sessionId),
        back: deps.navigation(sessionId, state.config),
      }),
    );
    const document = (): WorldState => deps.worldStates.of(sessionId);
    // [LAW:dataflow-not-control-flow] The payload is derived on every read:
    // composition is pure, so a throw reaches the draw.
    const payload = store.derive("session.payload", "computed", () =>
      composePayload(document(), compose.read(), draw.read()),
    );
    return {
      session: sessionId,
      transition: () => ({
        session: sessionReels.read(),
        deal: dealReels.read(),
      }),
      settingValues: () => settingValues.read(),
      payload: () => payload.read(),
      effective: () => draw.read().effective,
      wholeEffective: () => wholeEffective.read(),
      facts: document,
      // [LAW:types-are-the-program] A digest the document does not carry is a
      // run the host has not read for this session yet.
      run: (digest) => document().runs[digest] ?? UNREAD_RUN,
      // A variable the document does not carry is one the host has not
      // handed in for this session yet.
      env: (name) => ownValue(document().env, name) ?? UNREAD_ENV,
      hints: () => compose.read().hints,
      sighting: () => compose.read().sighting,
      declaredLaneOf,
      declaredLane: () => declared.read(),
      failure: () => document().stampFailure,
      selections: () => draw.read().effective,
    };
  };
}
