import { History } from "xterm-readline/lib/history";
import { InputType as Key, parseInput } from "xterm-readline/lib/keymap";
import { LineBuffer } from "xterm-readline/lib/line";
import type { Tty } from "xterm-readline/lib/tty";

// [LAW:no-shared-mutable-globals] Readline's default "history" key
// would share drafts with every other site on the Pages origin.
class SessionHistory extends History {
  override saveToLocalStorage() {}
}

// [LAW:one-source-of-truth] Use readline's editor independently of its
// screen driver. A log line, a new bar and a resize are all repaints of
// the same buffer, including the caret and any unsent line breaks.
export class Prompt {
  private line = new LineBuffer();
  private history = new SessionHistory(50);
  private draft = "";

  input(data: string) {
    const keys = parseInput(data);
    const line = this.line;
    for (const { inputType, data } of keys) {
      switch (inputType) {
        case Key.Text:
          line.insert(data.join("").replace(/\p{Cc}/gu, ""));
          break;
        case Key.Enter:
          // [LAW:single-enforcer] Enter offers the draft. Whoever runs it
          // accepts the text it runs, and a draft nobody can run yet stays
          // as typed.
          if (keys.length === 1) return line.buffer();
          line.insert("\n");
          break;
        case Key.ShiftEnter:
        case Key.AltEnter:
          line.insert("\n");
          break;
        case Key.Backspace:
          line.backspace(1);
          break;
        case Key.Delete:
        case Key.CtrlD:
          line.delete(1);
          break;
        case Key.ArrowLeft:
          line.moveBack(1);
          break;
        case Key.ArrowRight:
          line.moveForward(1);
          break;
        case Key.Home:
        case Key.CtrlA:
          line.moveHome();
          break;
        case Key.End:
        case Key.CtrlE:
          line.moveEnd();
          break;
        case Key.CtrlK:
          line.deleteEndOfLine();
          break;
        case Key.CtrlU:
          this.clear();
          break;
        case Key.ArrowUp:
          if (!line.moveLineUp(1, 2)) {
            if (this.history.cursor === -1) this.draft = line.buffer();
            const previous = this.history.prev();
            if (previous !== undefined) line.update(previous, previous.length);
          }
          break;
        case Key.ArrowDown:
          if (!line.moveLineDown(1, 2) && this.history.cursor >= 0) {
            const next = this.history.next() ?? this.draft;
            line.update(next, next.length);
          }
          break;
      }
    }
    return undefined;
  }

  /** Offers text as the draft, ready to edit or send. */
  propose(text: string) {
    this.line.update(text, text.length);
  }

  accept(text: string) {
    if (text.trim()) this.history.append(text);
    this.clear();
  }

  clear() {
    this.history.resetCursor();
    this.line.update("", 0);
  }

  // Keep the cursor visible even when a paste is taller than the terminal.
  layout(tty: Tty, height: number) {
    const lines = tty.splitIntoVisualRows("❯ " + this.line.buf);
    const cursor = tty.calculatePosition("❯ " + this.line.pos_buffer(), { row: 0, col: 0 });
    const first = Math.max(0, cursor.row + 1 - height);
    return { lines: lines.slice(first, first + height), row: cursor.row - first, col: cursor.col };
  }
}
