import { Terminal } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import { Readline } from "xterm-readline";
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

export function openConsole(
  host: HTMLElement,
  run: (command: string) => Promise<void>,
  interrupt: () => void,
) {
  const terminal = new Terminal({
    theme: {
      background: "#191923",
      foreground: "#f1ebff",
      cursor: "#c9afff",
      selectionBackground: "#544576",
    },
    fontFamily: 'Menlo, Consolas, "Liberation Mono", monospace',
    fontSize: 14,
    lineHeight: 1.36,
    cursorBlink: true,
    cursorStyle: "bar",
    scrollback: 1500,
  });
  const fit = new FitAddon();
  const reader = new Readline();
  terminal.loadAddon(fit);
  terminal.loadAddon(reader);
  terminal.open(host);
  fit.fit();
  if (document.activeElement === host.closest("#demo") && matchMedia("(pointer: fine)").matches)
    terminal.focus();
  const observer = new ResizeObserver(() => fit.fit());
  observer.observe(host);
  const lifetime = new AbortController();
  reader.setCtrlCHandler(interrupt);
  function write(text: string, tone: Tone = "normal") {
    if (reading) {
      // [LAW:one-source-of-truth] Suspend the actual readline prompt for
      // background output. Keep the draft out of history and agent input.
      resume = reader.getLine();
      reader.updateLine("");
      reading.abort(redraw);
      reading = undefined;
      reader.println("");
    }
    for (const line of text.split("\n")) {
      const ink = /^(?:FAIL|ERROR)/.test(line)
        ? "error"
        : line.startsWith("PASS")
          ? "success"
          : line.startsWith("WARN")
            ? "heading"
            : tone;
      reader.println("\x1b[" + colors[ink] + "m" + literal(line) + "\x1b[0m");
    }
  }

  // [LAW:no-ambient-temporal-coupling] One foreground command owns stdin.
  const redraw = Symbol("redraw");
  let reading: AbortController | undefined;
  let resume = "";
  async function listen() {
    while (!lifetime.signal.aborted) {
      reading = new AbortController();
      const next = reader.read("❯ ", { signal: reading.signal });
      // Readline queues input while the prompt is being painted. A direct
      // update here would write onto the previous line.
      if (resume) terminal.input(resume);
      resume = "";
      const input = await next.catch((error: unknown) => {
        if (error === redraw) return "";
        throw error;
      });
      reading = undefined;
      if (input.trim()) {
        try {
          await run(input.trim());
        } catch (error) {
          if (!lifetime.signal.aborted) write(diagnosticMessage(error), "error");
        }
      }
      if (!lifetime.signal.aborted) terminal.scrollToBottom();
    }
  }
  return {
    write,
    begin() {
      void listen().catch((error) => {
        if (!lifetime.signal.aborted) write(diagnosticMessage(error), "error");
      });
    },
    submit(command: string) {
      if (!reading) return;
      resume = reader.getLine();
      reader.updateLine(command);
      terminal.input("\r");
      terminal.focus();
    },
    close() {
      lifetime.abort();
      reading?.abort();
      observer.disconnect();
      terminal.dispose();
    },
  };
}
