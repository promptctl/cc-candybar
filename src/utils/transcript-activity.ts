// What the transcript says Claude is DOING — the one class of fact the render
// payload had no shape for (brandon-activity-ue7). Everything else the payload
// carries is a quantity: cost, tokens, percentages, counts. Nothing said which
// tool was running, what the todo list was, or which slash command opened the
// turn.
//
// [LAW:one-source-of-truth] These facts live inside `message.content[]`, which
// the line parse's entry (src/utils/transcript-line.ts) deliberately does NOT
// retain — those arrays are the multi-MB LLM
// text the pruning exists to drop. So this module is a PROJECTION run at the one
// parse site, in exactly the shape the rest of the pruned entry takes:
// project the bounded scalars, never the array. A tool call keeps its id and
// name (29 + ~8 bytes), a tool result keeps the id it answers, a TodoWrite keeps
// its list (bounded by the list), and a slash command keeps its name. The
// content arrays stay unreachable from here on, as before.

// What a message is, read from the marks Claude Code writes. An assistant
// message is Claude's `response`. A user message is one of five:
// - `prompt`: input Claude answers, a person's or an SDK caller's — the input
//   Claude Code's own `turnPosition.promptIndex` counts.
// - `turn`: Claude Code opening another turn of the same prompt (an `origin`
//   other than human: a task notification, an auto-continuation).
// - `interrupt`: the marker Claude Code leaves when a person stops a turn.
// - `tool-result`: a tool's answer echoed back.
// - `harness`: what passes between the person and the coding agent's harness
//   without reaching the model as input — what the harness writes on its own
//   (Claude Code's `isMeta`: a skill's expanded body, a command caveat; a
//   compaction summary; a command's output; an Antigravity system message) and
//   what a person addresses to the harness itself (a built-in command such as
//   `/clear` or `/model`, a `!` shell command).
export type MessageKind =
  | "response"
  | "prompt"
  | "turn"
  | "interrupt"
  | "tool-result"
  | "harness";

// One tool call, as the transcript names it. The id is retained for exactly one
// reason: it is the only thing that pairs a `tool_result` back to the call it
// answers, and a statusline that showed `Read` running while `Bash` was the one
// in flight would be worse than showing nothing.
export interface ToolCall {
  readonly id: string;
  readonly name: string;
}

// [LAW:types-are-the-program] A todo item projected to the two predicates any
// reader asks — is this the one in progress, and is it finished. The transcript
// spells a third status (`pending`), and Claude Code may spell a fourth one day;
// an unrecognised status is honestly neither active nor done, so this projection
// stays TRUE across a vocabulary change instead of guessing an arm for it.
//
// `text` selects between the transcript's two names for one task: `content`
// ("Write the gate") and `activeForm` ("Writing the gate") are the same fact in
// two grammars, and the item's own status is what decides which grammar reads
// correctly — so the selection is a property of the item, not of a display.
export interface TodoItem {
  readonly text: string;
  readonly active: boolean;
  readonly done: boolean;
}

// [LAW:types-are-the-program] A record of independently-optional contributions,
// not a union: one entry can genuinely be several of these at once — a TodoWrite
// call is BOTH a started tool and a todo list — so a union arm per kind would be
// a false theorem. Absent means "this entry contributes nothing of that kind",
// and `entryActivity` returns undefined when every field is absent, so the vast
// majority of entries (assistant text, usage-only lines) retain nothing new.
export interface EntryActivity {
  readonly started?: readonly ToolCall[];
  readonly finished?: readonly string[];
  readonly todos?: readonly TodoItem[];
  readonly command?: string;
}

// Claude Code writes a slash command into the transcript as the user turn's own
// text, wrapped in a `<command-name>` tag (verified against ~300 real
// transcripts: 255 occurrences, every one of them in a string `content`, none as
// a text block — both forms are read anyway, since one is free).
const COMMAND_NAME = /<command-name>\s*([^<\s][^<]*?)\s*<\/command-name>/;

// [LAW:parse-dont-validate] A field of a value a transcript line gives, read
// without trusting its shape: anything but an object has no fields.
export function fieldOf(value: unknown, key: string): unknown {
  return typeof value === "object" && value !== null
    ? (value as Record<string, unknown>)[key]
    : undefined;
}

function todoItems(input: unknown): readonly TodoItem[] | undefined {
  const todos = fieldOf(input, "todos");
  if (!Array.isArray(todos)) return undefined;
  const items: TodoItem[] = [];
  for (const raw of todos) {
    const [content, activeForm, status] = [
      fieldOf(raw, "content"),
      fieldOf(raw, "activeForm"),
      fieldOf(raw, "status"),
    ];
    const active = status === "in_progress";
    const text =
      active && typeof activeForm === "string" ? activeForm : content;
    if (typeof text !== "string") continue;
    items.push({ text, active, done: status === "completed" });
  }
  return items;
}

// [LAW:one-source-of-truth] The entry's own prose, whichever shape it arrived
// in — a bare string or the first text block — read the one way by the
// command projection here and by the message's classification, so the two shapes cannot end up
// under two different rules.
export function turnText(content: unknown): string {
  if (typeof content === "string") return content;
  for (const block of Array.isArray(content) ? content : []) {
    const text = fieldOf(block, "text");
    if (fieldOf(block, "type") === "text" && typeof text === "string")
      return text;
  }
  return "";
}

/**
 * Project one message's activity, or undefined when it has none.
 *
 * [LAW:parse-dont-validate] ONE total switch over the content-block
 * kind, accumulating DATA — the discrimination happens once, here, at the parse
 * site, and no consumer downstream re-asks what kind of block something was.
 */
export function entryActivity(
  msg: Record<string, unknown>,
  kind: MessageKind,
): EntryActivity | undefined {
  const content = msg.content;

  const started: ToolCall[] = [];
  const finished: string[] = [];
  let todos: readonly TodoItem[] | undefined;

  // [LAW:dataflow-not-control-flow] A block of any other type, or no block
  // at all, contributes nothing.
  for (const block of Array.isArray(content) ? content : []) {
    const [type, id, name] = [
      fieldOf(block, "type"),
      fieldOf(block, "id"),
      fieldOf(block, "name"),
    ];
    if (
      type === "tool_use" &&
      typeof id === "string" &&
      typeof name === "string"
    ) {
      started.push({ id, name });
      // The todo list rides its own tool call's input. A later block in the
      // same entry supersedes an earlier one: it is the newer state.
      if (name === "TodoWrite")
        todos = todoItems(fieldOf(block, "input")) ?? todos;
    }
    const answers = fieldOf(block, "tool_use_id");
    if (type === "tool_result" && typeof answers === "string")
      finished.push(answers);
  }

  // A `<command-name>` tag is the command only in a prompt a person wrote; an
  // assistant echoing the tag back is discussing a command, not running one.
  const command =
    kind === "prompt" ? COMMAND_NAME.exec(turnText(content))?.[1] : undefined;

  // [LAW:polishing-by-subtraction] Undefined when there is nothing to say,
  // so the whole-tree cost scan retains not one extra byte for the entries it
  // folds (assistant text and usage lines carry no activity at all), and an
  // activity holds only the keys it has something to say under.
  const said =
    started.length + finished.length > 0 ||
    todos !== undefined ||
    command !== undefined;
  return said
    ? {
        ...(started.length > 0 && { started }),
        ...(finished.length > 0 && { finished }),
        ...(todos !== undefined && { todos }),
        ...(command !== undefined && { command }),
      }
    : undefined;
}
