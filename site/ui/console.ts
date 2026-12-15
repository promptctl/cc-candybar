import { Terminal } from "@xterm/xterm";
import { Unicode11Addon } from "@xterm/addon-unicode11";
import { FitAddon } from "@xterm/addon-fit";
import { hitMap, type HitMap } from "./grid";
import type { Screen } from "./player";
import { attachShell } from "./shell";

export function openConsole(
  host: HTMLElement,
  run: (command: string) => Promise<void>,
  interrupt: () => void,
  resize: (cols: number) => void,
  present: (map: HitMap | null) => void,
) {
  // [LAW:one-source-of-truth] CSS resolves both the responsive default and the visitor’s preference.
  const fontSize = () => parseFloat(getComputedStyle(host).fontSize);
  const terminal = new Terminal({
    allowProposedApi: true,
    theme: {
      background: "#191923",
      foreground: "#f1ebff",
      cursor: "#c9afff",
      selectionBackground: "#544576",
    },
    fontFamily: 'Powerline, Menlo, Consolas, "Liberation Mono", monospace',
    fontSize: fontSize(),
    lineHeight: 1.36,
    cursorBlink: true,
    cursorStyle: "bar",
    scrollback: 1500,
  });
  const fit = new FitAddon();
  terminal.loadAddon(new Unicode11Addon());
  terminal.unicode.activeVersion = "11";
  terminal.loadAddon(fit);
  terminal.open(host);
  fit.fit();
  resize(terminal.cols);
  if (document.activeElement === host.closest("#demo") && matchMedia("(pointer: fine)").matches)
    terminal.focus();

  terminal.attachCustomKeyEventHandler((event) => {
    // Tab belongs to page navigation, including the statusline.
    if (event.key === "Tab") return false;
    if (event.key !== "Enter" || !event.shiftKey) return true;
    if (event.type === "keydown") terminal.input("\x1b\r");
    return false;
  });

  const grid = terminal.element!.querySelector<HTMLElement>(".xterm-screen")!;
  let columns = 0;
  function measure(screen: Screen | null, openingRows: number) {
    const font = fontSize();
    if (terminal.options.fontSize !== font) terminal.options.fontSize = font;
    const dims = fit.proposeDimensions();
    const cols = columns || dims?.cols || terminal.cols;
    const minimum = openingRows + (screen?.width === cols ? screen.display.lines.length : 0);
    const rowHeight = grid.getBoundingClientRect().height / terminal.rows;
    host.style.minHeight = Math.ceil(rowHeight * minimum) + "px";
    return { cols, rows: Math.max(dims?.rows ?? terminal.rows, minimum) };
  }

  const shell = attachShell(terminal, run, interrupt, measure, resize, (display, first) => {
    present(display ? hitMap(terminal, grid, display, first) : null);
  });
  const observer = new ResizeObserver(shell.paint);
  observer.observe(host);
  return {
    get columns() {
      return terminal.cols;
    },
    showPrompt() {
      host.closest<HTMLElement>(".agent-shell")!.scrollLeft = 0;
      terminal.scrollToBottom();
    },
    begin: shell.begin,
    write: shell.write,
    draw(next: Screen | null, light: boolean, width: number) {
      columns = width;
      const background = light ? "#fbf9f3" : "#191923";
      if (terminal.options.theme?.background !== background)
        terminal.options.theme = {
          background,
          foreground: light ? "#1e192a" : "#f1ebff",
          cursor: light ? "#6031c0" : "#c9afff",
        };
      shell.draw(next);
    },
    close() {
      observer.disconnect();
      shell.close();
    },
  };
}
