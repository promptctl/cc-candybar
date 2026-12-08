import type { WindowEngineFactory } from "../bar-window/page-engine.js";
import { sessionIdOf } from "../daemon/foundations/session-id.js";
import { rendererPeer } from "../renderer-interface/line-peer.js";
import { panelRows } from "../bar-window/panel-rows.js";
import type { Readings } from "../utils/instant.js";
import { mainRendererOf, type WindowReader } from "./main.js";

export const windowEngineOf: WindowEngineFactory = (ports) => {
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
            ports.changed();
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
