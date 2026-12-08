import type { WindowEngineFactory } from "../bar-window/page-engine.js";
import { sessionIdOf } from "../daemon/foundations/session-id.js";
import { rendererPeer } from "../renderer-interface/line-peer.js";
import { panelRows } from "../bar-window/panel-rows.js";
import type { Readings } from "../utils/instant.js";
import { originKey } from "../config-hint.js";
import { sessionOfEvent } from "../renderer-interface/interface.js";
import { mainRendererOf, type WindowReader } from "./main.js";

export const windowEngineOf: WindowEngineFactory = (ports) => {
  const origins = new Map<string, string>();
  let read: WindowReader | undefined;
  let last: Readings | undefined;
  const receive = rendererPeer({
    ...ports,
    build: (boot) => {
      const built = mainRendererOf(boot, (view) => {
        read = view;
      });
      if (built.kind === "refused") return built;
      return {
        kind: "built",
        renderer: {
          answer: async (input) => {
            const result = await built.renderer.answer(input);
            last = { at: input.at, tick: input.tick };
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
                    context.hookData.session_id,
                    originKey(context.requested),
                  );
                  affected.add(context.hookData.session_id);
                }
                break;
              case "context":
                origins.set(
                  event.context.hookData.session_id,
                  originKey(event.context.requested),
                );
                affected.add(event.context.hookData.session_id);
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
              case "session-config":
              case "click": {
                const session = sessionOfEvent(event);
                if (session !== null) affected.add(session);
                break;
              }
            }
            for (const session of affected) {
              try {
                ports.changed(session);
              } catch (error) {
                ports.warn(
                  `Could not schedule panel ${session}: ${String(error)}`,
                );
              }
            }
            return result;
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
  return {
    receive,
    rows(session) {
      const frame = last && read?.(sessionIdOf(session), last);
      return frame ? panelRows(frame) : [];
    },
  };
};
