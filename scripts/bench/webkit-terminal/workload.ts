import type {
  EventInput,
  RendererBoot,
} from "../../../src/renderer-interface/interface.js";

// The bar every session draws: a moving cell, a still one and a link, in the
// globals the comparison was first measured with. The recording daemon draws
// it on the statusline; the replay asks for WebKit (`asWebKit`), so recording
// never starts a window lane.
export const RECORDED_CONFIG = {
  globals: {
    shade: "brightest",
    autoWrap: false,
    palette: "solarized-dark",
    endcaps: "prism",
    variation: "duo",
    webTransitions: false,
    menuTimeout: 120,
  },
  segments: {
    mark: { template: "REPLAY" },
    value: { template: "held-width" },
    end: { template: '{{ link "https://example.org/replay" "END" }}' },
  },
  root: { h: [{ seg: "mark", settings: { effect: "wheel" } }, "value", "end"] },
};

export const sessionId = (i: number) => `bench-${String(i).padStart(2, "0")}`;

// The terminal every recorded and host-served statusline is drawn for.
export const RECORDED_TERMINAL = { width: 62, rows: 36 } as const;

// [LAW:one-source-of-truth] What a host said to its renderer for the
// recorded sessions, read back through the recording's own format.
export interface Workload {
  readonly recordedAt: string;
  readonly revision: string;
  readonly sessions: number;
  readonly rounds: number;
  readonly boot: RendererBoot;
  readonly turns: readonly EventInput[];
}

// [LAW:one-source-of-truth] The sessions a workload holds, as its opening
// start names them: the replay and the host's share ask exactly these.
export function recordedSessions(workload: Workload): string[] {
  const start = workload.turns[0]!;
  if (start.event.kind !== "start")
    throw new Error(`the recording opens with ${start.event.kind}, not start`);
  return start.event.sessions.map((s) => s.context.sighting.sessionId);
}

// The recorded config, read by the renderer as choosing WebKit.
export function asWebKit(start: EventInput): EventInput {
  if (start.event.kind !== "start")
    throw new Error(`the recording opens with ${start.event.kind}, not start`);
  return {
    ...start,
    event: {
      ...start.event,
      configs: start.event.configs.map((held) => {
        if (held.config === null) return held;
        return {
          ...held,
          config: {
            ...held.config,
            chain: held.config.chain.map((layer) =>
              layer.content.kind !== "text"
                ? layer
                : {
                    ...layer,
                    content: {
                      ...layer.content,
                      text: JSON.stringify({
                        ...(JSON.parse(layer.content.text) as object),
                        globals: {
                          ...RECORDED_CONFIG.globals,
                          renderer: "web",
                        },
                      }),
                    },
                  },
            ),
          },
        };
      }),
    },
  };
}
