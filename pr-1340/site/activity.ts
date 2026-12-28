import type { ParsedEntry, UsageCounts } from "../src/utils/transcript-types";
import type { ToolCall } from "../src/utils/transcript-activity";

// [LAW:one-source-of-truth] The picker, worker and transcript identify the
// same WebLLM variant. Download estimates include the tokenizer and WASM.
function qwen<S extends string>(size: S, download: string) {
  return { size, download, name: `Qwen3.5 ${size}`, id: `Qwen3.5-${size}-q4f16_1-MLC` } as const;
}
export const qwenModels = [
  qwen("9B", "5.1 GB"),
  qwen("4B", "2.4 GB"),
  qwen("2B", "1.1 GB"),
  qwen("0.8B", "440 MB"),
] as const;
export type QwenModel = (typeof qwenModels)[number];
export const qwenContext = 16384;
export type LiveSource = "claude" | "qwen";

// [LAW:types-are-the-program] Both producers supply observations. No producer
// decides how long a tool stays visible or whether a turn is still running.
export type Observation = { at: number } & (
  | { kind: "prompt" | "interrupt" }
  | { kind: "result"; ids: readonly string[]; failed?: boolean }
  | {
      kind: "response";
      model?: string;
      usage?: UsageCounts;
      /** Short internal classifier call that omits workspace context. */
      auxiliary?: boolean;
      message?: string;
      request?: string;
      stop?: string;
      calls: readonly ToolCall[];
    }
);
export type Packet =
  | { type: "events"; reset: boolean; events: Observation[]; skipped: number }
  | { type: "error"; message: string };

// [LAW:single-enforcer] Project on the local side of the socket. The parser
// also sees task text, slash commands and arguments. None belongs in the feed.
export function project(entries: readonly ParsedEntry[]): Observation[] {
  const events: Observation[] = [];
  for (const { isSidechain, timestampMs: at, kind, message, requestId, activity } of entries) {
    if (isSidechain) continue;
    if (kind === "prompt" || kind === "interrupt") events.push({ at, kind });
    if (kind === "response") {
      // The feed carries a model only where the message names one, and a
      // usage only where it states one, as its four counts.
      const { stated, ...counts } = message.usage;
      events.push({
        at,
        kind,
        ...(message.model !== null && { model: message.model }),
        ...(stated && { usage: counts }),
        message: message.id,
        request: requestId,
        stop: message.stopReason,
        calls: (activity?.started ?? []).map(({ id, name }) => ({ id, name })),
      });
    }
    if (activity?.finished?.length) events.push({ at, kind: "result", ids: activity.finished });
  }
  return events;
}
