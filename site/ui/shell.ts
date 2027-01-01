import type { Terminal } from "@xterm/xterm";
import { Tty } from "xterm-readline/lib/tty";
import { Prompt } from "./prompt";
import type { Screen } from "./player";
import { diagnosticMessage } from "../../src/utils/describe-value";

const colors = {
  note: "38;2;186;178;210",
  heading: "38;2;250;193;130",
  tool: "38;2;197;170;255",
  error: "38;2;255;149;143",
  success: "38;2;125;224;173",
  normal: "0",
};
export type Tone = keyof typeof colors;

// [LAW:effects-at-boundaries] Text from the project and the model is literal.
// Only this terminal writes control sequences.
function literal(text: string) {
  return text.replace(/[\p{Cc}]/gu, (c) => (c === "\n" ? c : " "));
}

// [LAW:one-source-of-truth] The agent alone knows whether Qwen is working,
// whether loading a model or running a turn, and which messages need it.
export interface Agent {
  /** A run of the message, or none while it has to wait for Qwen. */
  offer(message: string): (() => Promise<void>) | undefined;
  /** Stops a load or a turn, and says whether there was one to stop. */
  interrupt(): boolean;
}

export function statusline(bar: Screen["display"]) {
  return "\x1b[?7l" + bar.ansi().slice(0, -1).replaceAll("\n", "\r\n") + "\x1b[?7h";
}

export function attachShell(
  terminal: Terminal,
  agent: Agent,
  measure: (width: number | undefined, openingRows: number, barRows: number) => { cols: number; rows: number },
  resize: (cols: number) => void,
  present: (display: Screen["display"] | undefined, first: number, rows: number) => void,
) {
  const prompt = new Prompt();
  const tty = new Tty(terminal.cols, terminal.rows, 8, {
    write: (text) => terminal.write(text),
    print: (text) => terminal.write(text),
    println: (text) => terminal.writeln(text),
  });
  // [LAW:one-source-of-truth] The initial transcript ends with a newline,
  // so its last visual row is the prompt. Rewrap it only when the width changes.
  function wrapOpening(text: string) {
    tty.col = terminal.cols;
    return { text, rows: tty.splitIntoVisualRows(text).length };
  }
  let opening: ReturnType<typeof wrapOpening> | undefined;
  let closed = false;
  let queue = "";
  let screen: Screen | null = null;
  let painted: Screen["display"] | undefined;
  let reservation: { lifetime: AbortSignal; rows: number } | undefined;
  const height = (display: Screen["display"]) =>
    reservation?.lifetime === display.lifetime ? reservation.rows : display.lines.length;
  let painting = false;
  let dirty = false;
  let cursorRow = 0;
  let rowsAfterCursor = 0;
  const up = (n: number) => (n ? "\x1b[" + n + "A" : "");
  function position() {
    if (painting || closed) return;
    const buffer = terminal.buffer.active;
    const first = buffer.cursorY + rowsAfterCursor + 1;
    present(painted?.current() ? painted : undefined, first, painted ? height(painted) : 0);
  }

  // [LAW:no-ambient-temporal-coupling] xterm parses asynchronously. Erase
  // the old footer at its original width before reflowing the scrollback.
  // Publish targets only after output, prompt and Candybar settle.
  function paint() {
    if (closed || !opening) return;
    if (painting) {
      dirty = true;
      return;
    }
    painting = true;
    const erase = "\r" + up(cursorRow) + "\x1b[J";
    if (tty.col !== terminal.cols) opening = wrapOpening(opening.text);
    const { cols, rows } = measure(screen?.width, opening.rows, screen ? height(screen.display) : 0);
    const bar = screen?.width === cols && screen.display.current() ? screen.display : undefined;
    if (cols !== terminal.cols || rows !== terminal.rows) {
      terminal.write(erase, () => {
        if (closed) return;
        painted = undefined;
        const changed = cols !== terminal.cols;
        terminal.resize(cols, rows);
        if (changed) resize(cols);
        cursorRow = 0;
        painting = false;
        paint();
      });
      return;
    }
    dirty = false;
    tty.row = rows;
    // [LAW:no-ambient-temporal-coupling] Qwen can print while the renderer
    // is changing. Reserve the old rows under its frozen drawing until
    // the new bar can supply its own height.
    const destination = screen?.display.destination;
    const reserved = screen?.width === cols && destination && !destination.aborted ? screen.display : undefined;
    const footer = bar ?? reserved;
    const status = footer ? height(footer) : 0;
    const edit = prompt.layout(tty, rows - status);
    cursorRow = edit.row;
    rowsAfterCursor = edit.lines.length - cursorRow - 1;
    // [LAW:one-source-of-truth] xterm owns scrolling in both displays.
    // The browser draws into reserved rows, the terminal into its own cells.
    const ansi = !bar || bar.window
      ? "\r\n".repeat(status)
      : status
        ? "\r\n" + statusline(bar)
        : "";
    const caret = "\r" + up(rowsAfterCursor + status) + (edit.col ? "\x1b[" + edit.col + "C" : "");
    const frame = erase + queue + edit.lines.join("\r\n") + ansi;
    queue = "";
    function commit() {
      if (closed) return;
      if (bar?.current() && !bar.window) bar.commit();
      painted = bar;
      painting = false;
      position();
      if (dirty) paint();
    }
    bar?.beginWrite?.();
    terminal.write(frame, () => {
      if (closed) return;
      // [LAW:no-ambient-temporal-coupling] xterm may paint between this
      // chunk and the caret write. The old footer no longer owns the cells.
      painted = undefined;
      // [LAW:one-source-of-truth] Keep the cursor at the end of the
      // footer until xterm has pulled history into the spare rows. Resizing
      // from the prompt instead removes the very DOM rows still on screen.
      const { cursorY, baseY } = terminal.buffer.active;
      if (bar && baseY && cursorY + 1 < rows) {
        terminal.resize(cols, cursorY + 1);
        terminal.resize(cols, rows);
      }
      const gap = rows - terminal.buffer.active.cursorY - 1;
      const pad = bar && gap > 0 ? `\x1b[${gap}T\x1b[${gap}B` : "";
      terminal.write(pad + caret, commit);
    });
  }
  terminal.onScroll(position);

  function write(text: string, tone: Tone = "normal") {
    for (const line of text.split("\n")) {
      const ink = /^(?:FAIL|ERROR)/.test(line)
        ? "error"
        : line.startsWith("PASS")
          ? "success"
          : line.startsWith("WARN")
            ? "heading"
            : tone;
      queue += "\x1b[" + colors[ink] + "m" + literal(line) + "\x1b[0m\r\n";
    }
    if (opening && !closed) terminal.scrollToBottom();
    paint();
  }

  terminal.onData((data) => {
    terminal.scrollToBottom();
    if (data === "\x03") {
      // Ctrl+C stops Qwen and keeps the next message being drafted. With
      // nothing to stop, it clears the draft.
      if (!agent.interrupt()) prompt.clear();
      write("^C", "note");
    } else if (data === "\x0c") {
      queue += "\x1b[H\x1b[2J";
      paint();
    } else {
      // The prompt stays live while Qwen works. A draft that has to wait
      // stays as typed, with the reason it did not run.
      const command = prompt.input(data);
      if (command === undefined) return paint();
      const message = command.trim();
      const run = message ? agent.offer(message) : () => Promise.resolve();
      if (!run) return write("Qwen is busy. Press Enter when it’s ready, or Ctrl+C to stop it.", "note");
      prompt.accept(command);
      write("❯ " + command);
      void run().catch((error) => {
        if (!closed) write(diagnosticMessage(error), "error");
      });
    }
  });

  return {
    get committed() {
      return painted;
    },
    write,
    /** Shows the opening transcript with a first request drafted at the prompt. */
    begin(draft: string) {
      opening = wrapOpening(queue);
      prompt.propose(draft);
      paint();
    },
    draw(next: Screen | null, reflow = false) {
      if (next && !next.display.current()) return;
      screen = next;
      if (
        !reflow &&
        next?.display.window &&
        painted?.window &&
        !painting &&
        next.width === terminal.cols &&
        height(painted) === height(next.display)
      ) {
        painted = next.display;
        position();
      } else paint();
    },
    paint,
    reserve(display: Screen["display"], rows: number) {
      if (!display.current()) return;
      const before = height(display);
      reservation = { lifetime: display.lifetime, rows };
      if (before !== height(display)) paint();
    },
    close() {
      closed = true;
      terminal.dispose();
    },
  };
}
