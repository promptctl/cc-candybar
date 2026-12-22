// Wires Claude Code's hooks to the observer: each hook forwards what it saw
// and passes the event on unchanged. A hook never awaits a send, so a host
// that is down or slow is invisible to the session.
import type { EngineInterface, Register } from "claude-code";

import { Courier } from "./courier";
import { OBSERVATION_PATH, socketOf } from "./observation";
import { Observer, type Sight } from "./observer";

type Dollar = EngineInterface;
type Started = { readonly observer: Observer; readonly courier: Courier };

// [LAW:no-shared-mutable-globals] The one owner of this copy's observer: a
// loaded copy of this module is one copy of the observer, and a reload loads
// a new module with its own.
let started: Promise<Started | null> | undefined;

// This copy's observer, made once from the session's own environment.
async function start($: Dollar): Promise<Started | null> {
  const pid = Number((await $.process.hookEnv()).CLAUDE_PID);
  const socket = socketOf({
    socket: await $.env.get("CC_CANDYBAR_SOCKET"),
    home: await $.env.get("HOME"),
  });
  // [LAW:no-silent-failure] Said in Claude Code's debug log: a row on screen
  // is what this observer must never add.
  if (socket === null || !Number.isSafeInteger(pid)) {
    $.ui.log(
      `cc-candybar: no focus observer (pid ${pid}, no CC_CANDYBAR_SOCKET or HOME)`,
      { to: "debug" },
    );
    return null;
  }
  const courier = new Courier({
    post: (observation) =>
      $.http
        .fetch(`http://cc-candybar${OBSERVATION_PATH}`, {
          method: "POST",
          socketPath: socket,
          headers: { "content-type": "application/json" },
          body: JSON.stringify(observation),
        })
        .then(() => undefined),
    sleep: (ms) => $.clock.sleep(ms),
    failed: (error) =>
      $.ui.log(`cc-candybar: focus observer: ${String(error)}`, {
        to: "debug",
      }),
  });
  return { observer: new Observer(pid, crypto.randomUUID()), courier };
}

function see($: Dollar, sight: Sight): void {
  started ??= start($);
  void started
    .then((s) => {
      if (s === null) return;
      const observation = s.observer.see(sight);
      if (observation) s.courier.send(observation);
      else s.courier.again();
    })
    .catch((e: unknown) =>
      $.ui.log(`cc-candybar: focus observer failed: ${String(e)}`, {
        to: "debug",
      }),
    );
}

function conversation($: Dollar): void {
  void $.session
    .id()
    .then((id) => see($, { kind: "conversation", id }))
    .catch((e: unknown) =>
      $.ui.log(`cc-candybar: conversation not read: ${String(e)}`, {
        to: "debug",
      }),
    );
}

export const register: Register = (on) => {
  // The band is asked for this plugin's row alone (the matcher's default
  // `plugin` key). A survey holding it is yielded to, as Claude Code asks.
  // Focus is observed by a Client, which only the terminal surface draws.
  on("ui.render", { component: "AbovePrompt" }, ($, e, next) => {
    if (e.surface !== "terminal") return next(e);
    see($, {
      kind: "band",
      shown: !e.props.isCollapsed && !e.props.hasSurvey,
    });
    if (e.props.hasSurvey) return next(e);
    const { Client } = $.ui.resolve(e);
    return <Client key="cc-candybar-focus" module="./focus.tsx" />;
  });
  on("ui.message", ($, e, next) => {
    const data = e.data as { focused?: unknown };
    if (typeof data?.focused === "boolean")
      see($, { kind: "window", focused: data.focused });
    return next(e);
  });
  on("ui.render", { component: "StatusLine" }, ($, e, next) => {
    conversation($);
    return next(e);
  });
  on("session.end", ($, e, next) => {
    see($, { kind: "end", reason: e.reason, id: e.sessionId });
    return next(e);
  });
};
