// [LAW:one-source-of-truth] The tests' one writer of the records Claude Code
// writes to a transcript. It writes every field the parse reads, and each only
// in a shape Claude Code writes it in: what the parse classifies a record by
// (its type, the chain it is on, why a response stopped) is a required
// argument, never a default, so a fixture states what it is and cannot drift
// from the format. Fields the parse never reads (a record's uuid, its cwd) are
// not written. Two kinds of line are written raw beside these, where each
// reads as the exception it is: a line a test means the parse to refuse, and a
// record of Claude Code's own (an attachment, a title), of which the parse
// reads nothing.

export type ContentBlock =
  | { readonly type: "text"; readonly text: string }
  | {
      readonly type: "tool_use";
      readonly id: string;
      readonly name: string;
      readonly input: unknown;
    }
  | {
      readonly type: "tool_result";
      readonly tool_use_id: string;
      readonly content: string;
    };

export interface UsageCounts {
  readonly input_tokens?: number;
  readonly output_tokens?: number;
  readonly cache_creation_input_tokens?: number;
  readonly cache_read_input_tokens?: number;
}

// Which chain a transcript file holds: the session's main chain, or a
// subagent's sidechain, whose session the parse reads off its first record.
export type Chain =
  | { readonly isSidechain: false }
  | { readonly isSidechain: true; readonly sessionId: string };

// One content block of an API response, as Claude Code writes it: each block
// of a response is its own record, repeating the response's id and usage.
export interface AssistantRecord {
  readonly at: Date;
  readonly id: string;
  readonly requestId: string;
  readonly model: string;
  readonly usage: UsageCounts;
  // Why the response stopped; null on a block still streaming.
  readonly stopReason: string | null;
  readonly content: readonly ContentBlock[];
  // Written by the Claude Code versions that priced their own responses.
  readonly costUSD?: number;
}

// A user record. The marks are what Claude Code writes on one it did not take
// from a person; a record a person typed carries none of them.
export interface UserRecord {
  readonly at: Date;
  readonly content: string | readonly ContentBlock[];
  readonly isMeta?: true;
  readonly isCompactSummary?: true;
  readonly origin?: { readonly kind: string; readonly producer?: string };
  readonly promptSource?: string;
}

// One JSONL line per record, newline included.
export function transcriptRecords(chain: Chain): {
  readonly assistant: (record: AssistantRecord) => string;
  readonly user: (record: UserRecord) => string;
} {
  const line = (fields: Record<string, unknown>): string =>
    JSON.stringify({ ...fields, ...chain }) + "\n";
  return {
    assistant: ({ at, id, model, usage, stopReason, content, ...rest }) =>
      line({
        type: "assistant",
        timestamp: at.toISOString(),
        ...rest,
        message: {
          id,
          role: "assistant",
          model,
          usage,
          stop_reason: stopReason,
          content,
        },
      }),
    user: ({ at, content, ...marks }) =>
      line({
        type: "user",
        timestamp: at.toISOString(),
        ...marks,
        message: { role: "user", content },
      }),
  };
}

export const mainChain = transcriptRecords({ isSidechain: false });
