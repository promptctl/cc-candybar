// What one Claude Code instance says of itself, decided from what its hooks
// see. Every decision about focus and conversation lives here, as pure
// transitions, so the wiring in register.tsx only forwards events.

import type { Focus, Observation, Said } from "./observation";

// [LAW:types-are-the-program] What the hooks can see happen.
export type Sight =
  // The observer's Client posted `surface.isWindowFocused` (on mount, and on
  // every change while the band is drawn).
  | { readonly kind: "window"; readonly focused: boolean }
  // The AbovePrompt band was drawn, with the observer's Client in it or not:
  // collapsed by the person, or yielded to a survey, the Client is unmounted
  // and focus changes go unseen.
  | { readonly kind: "band"; readonly shown: boolean }
  // `$.session.id()`, read as the StatusLine is drawn.
  | { readonly kind: "conversation"; readonly id: string }
  // `session.end`: Claude Code's reason, and the conversation it ends.
  | { readonly kind: "end"; readonly reason: string; readonly id: string };

interface Seen {
  // The last focus the Client posted, or null before its first post.
  readonly window: boolean | null;
  // This copy has seen `false`, so the terminal reports focus and a `true` is
  // one: Claude Code says `true` where the terminal says nothing.
  readonly reporting: boolean;
  readonly shown: boolean;
  readonly conversation: string | null;
  // The conversation the last `/clear` or resume ended. Claude Code's next
  // StatusLine read can still name it, so it is refused until another id
  // has been read; a later resume back to it reads another id first.
  readonly retired: string | null;
  readonly ended: boolean;
}

const UNSEEN: Seen = {
  window: null,
  reporting: false,
  shown: true,
  conversation: null,
  retired: null,
  ended: false,
};

// `/clear` and resume end a conversation while the process goes on.
const CONTINUES = new Set(["clear", "resume"]);

function seeing(seen: Seen, sight: Sight): Seen {
  switch (sight.kind) {
    case "window":
      return {
        ...seen,
        window: sight.focused,
        reporting: seen.reporting || !sight.focused,
      };
    case "band":
      return { ...seen, shown: sight.shown };
    case "conversation":
      return sight.id === seen.retired
        ? seen
        : { ...seen, conversation: sight.id, retired: null };
    case "end":
      return CONTINUES.has(sight.reason)
        ? { ...seen, conversation: null, retired: sight.id }
        : { ...seen, ended: true };
  }
}

function focusOf(seen: Seen): Focus {
  if (!seen.shown || seen.window === null) return "unknown";
  if (!seen.window) return "blurred";
  return seen.reporting ? "focused" : "unknown";
}

function sayingOf(seen: Seen): Said {
  return seen.ended
    ? { kind: "ended" }
    : {
        kind: "present",
        focus: focusOf(seen),
        conversation: seen.conversation,
      };
}

const sameSaid = (a: Said, b: Said): boolean =>
  a.kind === "ended"
    ? b.kind === "ended"
    : b.kind === "present" &&
      a.focus === b.focus &&
      a.conversation === b.conversation;

// One instance's observer: each sight moves what it has seen, and a change
// in what the instance says is the next observation to send.
export class Observer {
  private seen: Seen = UNSEEN;
  private said: Said = sayingOf(UNSEEN);
  private seq = 0;

  constructor(
    private readonly pid: number,
    private readonly copy: string,
  ) {}

  // The observation to send, or null when the instance says what it said.
  see(sight: Sight): Observation | null {
    this.seen = seeing(this.seen, sight);
    const said = sayingOf(this.seen);
    if (this.seq > 0 && sameSaid(said, this.said)) return null;
    this.said = said;
    this.seq += 1;
    return { pid: this.pid, copy: this.copy, seq: this.seq, said };
  }
}
