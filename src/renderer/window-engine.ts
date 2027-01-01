import type { WindowEngineFactory } from "../bar-window/page-engine.js";
import { sessionIdOf } from "../daemon/foundations/session-id.js";
import { rendererPeer } from "../renderer-interface/line-peer.js";
import type { Pointer } from "../click/gesture.js";
import type { Tick, Readings } from "../utils/instant.js";
import { panelInstant, panelViewOf } from "./panel-view.js";
import { originKey } from "../config-hint.js";
import {
  sessionOfEvent,
  type Diagnostic,
} from "../renderer-interface/interface.js";
import {
  mainRendererOf,
  type WindowReader,
  type SwitchChoice,
} from "./main.js";

export const windowEngineOf: WindowEngineFactory = (ports) => {
  // [LAW:effects-at-boundaries] The panel paints between renderer turns.
  // The next answer carries one example per session and cause, even if
  // panels reattach while the renderer is idle.
  const pending = new Map<string, Diagnostic>();
  const origins = new Map<string, string>();
  let read: WindowReader | undefined;
  let choice: SwitchChoice;
  let last: (Readings & { local: number }) | undefined;
  const receive = rendererPeer({
    ...ports,
    build: (boot) => {
      const built = mainRendererOf(boot, {
        attach(view, animation) {
          read = view;
          choice = animation;
        },
      });
      if (built.kind === "refused") return built;
      return {
        kind: "built",
        renderer: {
          answer: async (input) => {
            const local = ports.monotonic();
            const result = await built.renderer.answer(input);
            last = { at: input.at, tick: input.tick, local };
            const { event } = input;
            const affected = new Set<string>(
              result.stored.map((write) => write.key),
            );
            for (const frame of result.frames) affected.add(frame.session);
            switch (event.kind) {
              case "start":
                origins.clear();
                for (const { context } of event.sessions) {
                  origins.set(
                    context.sighting.sessionId,
                    originKey(context.requested),
                  );
                  affected.add(context.sighting.sessionId);
                }
                break;
              case "context":
                origins.set(
                  event.context.sighting.sessionId,
                  originKey(event.context.requested),
                );
                affected.add(event.context.sighting.sessionId);
                break;
              case "config": {
                const key = originKey(event.origin);
                for (const [session, origin] of origins)
                  if (origin === key) affected.add(session);
                break;
              }
              case "retire":
              case "session-removed":
                origins.delete(event.session);
                affected.add(event.session);
                break;
              case "world-state":
              case "effect-done":
              case "session-config":
              case "click": {
                const session = sessionOfEvent(event);
                if (session !== null) affected.add(session);
                break;
              }
            }
            for (const session of affected) {
              try {
                // Freeze the displayed rows before a refresh can restore the
                // semantic DOM, even if the host control pipe is still busy.
                ports.changed(
                  session,
                  result.subscriptions.lanes[sessionIdOf(session)]?.lane ===
                    "statusline"
                    ? choice(sessionIdOf(session))
                    : undefined,
                );
              } catch (error) {
                ports.warn(
                  `Could not schedule panel ${session}: ${String(error)}`,
                );
              }
            }
            if (!pending.size) return result;
            const [first, ...rest] = pending.values();
            pending.clear();
            return {
              ...result,
              diagnostics: [first!, ...rest, ...(result.diagnostics ?? [])],
            };
          },
        },
      };
    },
    send: (line) => ports.send(JSON.stringify(line)),
    memory: () => null,
    heapSnapshot: async () => {
      throw new Error("WebKit does not expose JavaScriptCore heap snapshots");
    },
  });
  // [LAW:one-source-of-truth] Placement and display use the same fit.
  // A measurement needs no colors, gesture targets or presentation receipt.
  function fit(session: string, pointer: Pointer, sampledAt: number) {
    const anchor = last;
    if (!anchor || !read) return;
    const draw = read(
      sessionIdOf(session),
      {
        at: panelInstant(anchor, sampledAt),
        tick: (anchor.tick +
          Math.max(0, sampledAt - anchor.local) / 1000) as Tick,
      },
      pointer,
    );
    return draw ? { draw, anchor } : undefined;
  }
  return {
    receive,
    paintFailed(session, warning) {
      const key = JSON.stringify([session, warning.why]);
      if (!pending.has(key))
        pending.set(key, {
          level: "warn",
          line: `${warning.line} (session=${JSON.stringify(session)})`,
        });
    },
    height(session, pointer) {
      return (
        fit(session, pointer, ports.monotonic())?.draw.frame.rows.length ?? 0
      );
    },
    view(session, pointer) {
      const sampledAt = ports.monotonic();
      return panelViewOf(fit(session, pointer, sampledAt), {
        sampledAt,
        now: () => ports.monotonic(),
        switchAnimation: choice(sessionIdOf(session)),
        commit(draw) {
          for (const diagnostic of draw.commit().diagnostics ?? [])
            pending.set(diagnostic.line, diagnostic);
        },
      });
    },
  };
};
