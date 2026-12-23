import { DEFAULT_TERMINAL_THEME } from "@promptctl/rich-js";
import { Terminal } from "@xterm/xterm";
import { UnicodeGraphemesAddon } from "@xterm/addon-unicode-graphemes";
import { FitAddon } from "@xterm/addon-fit";
import { hitMap, type HitMap, type Viewport } from "./grid";
import type { Screen } from "./player";
import { attachShell } from "./shell";

export function mountXterm(host: HTMLElement) {
  // [LAW:one-source-of-truth] CSS resolves both the responsive default and the visitor’s preference.
  const fontSize = () => parseFloat(getComputedStyle(host).fontSize);
  const terminal = new Terminal({
    allowProposedApi: true,
    // [LAW:one-source-of-truth] The ANSI slots and panelRows use the same
    // palette. Bold retains the authored foreground in both renderers.
    drawBoldTextInBrightColors: false,
    theme: {
      ...Object.fromEntries(
        [
          "black",
          "red",
          "green",
          "yellow",
          "blue",
          "magenta",
          "cyan",
          "white",
          "brightBlack",
          "brightRed",
          "brightGreen",
          "brightYellow",
          "brightBlue",
          "brightMagenta",
          "brightCyan",
          "brightWhite",
        ].map((name, i) => [name, DEFAULT_TERMINAL_THEME.ansiColors.get(i).hex]),
      ),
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
  // [LAW:one-source-of-truth] Keep joined emoji in a single buffer cell
  // so browser font shaping cannot move a link away from its column.
  terminal.loadAddon(new UnicodeGraphemesAddon());
  terminal.loadAddon(fit);
  terminal.open(host);
  fit.fit();
  function setLight(light: boolean) {
    const background = light ? "#fbf9f3" : "#191923";
    if (terminal.options.theme?.background !== background) {
      terminal.options.theme = {
        ...terminal.options.theme,
        background,
        foreground: light ? "#1e192a" : "#f1ebff",
        cursor: light ? "#6031c0" : "#c9afff",
      };
    }
  }
  return { terminal, fit, fontSize, setLight };
}

export function openConsole(
  host: HTMLElement,
  run: (command: string) => Promise<void>,
  interrupt: () => void,
  resize: (cols: number) => void,
  viewport: Viewport,
) {
  // [LAW:locality-or-seam] Qwen owns its simulated prompt and can reserve
  // cells for the bar. The shared terminal itself imposes no prompt policy.
  const { terminal, fit, fontSize, setLight } = mountXterm(host);
  resize(terminal.cols);

  terminal.attachCustomKeyEventHandler((event) => {
    // The page owns Tab navigation and Escape, even inside the floating prompt.
    if (event.key === "Tab" || event.key === "Escape") return false;
    if (event.key !== "Enter" || !event.shiftKey) return true;
    if (event.type === "keydown") terminal.input("\x1b\r");
    return false;
  });

  const grid = terminal.element!.querySelector<HTMLElement>(".xterm-screen")!;
  const pane = host.closest<HTMLElement>(".agent-shell")!;
  // [LAW:effects-at-boundaries] xterm scrolls its own buffer. At large
  // font sizes the pane can also scroll. Follow the caret on input and
  // reflow, never on a timer that would interrupt reading the bar.
  let follow = true;
  terminal.onData(() => {
    follow = true;
  });
  terminal.onResize(() => {
    follow = true;
  });
  function revealCursor() {
    const { cursorX, cursorY } = terminal.buffer.active;
    const box = grid.getBoundingClientRect();
    const bounds = pane.getBoundingClientRect();
    const width = box.width / terminal.cols;
    const height = box.height / terminal.rows;
    const x = box.left - bounds.left + cursorX * width;
    const y = box.top - bounds.top + cursorY * height;
    if (x < 0 || x + width > pane.clientWidth) pane.scrollLeft += x - pane.clientWidth / 2;
    if (y < 0 || y + height > pane.clientHeight) pane.scrollTop += y - pane.clientHeight * 0.6;
  }
  function showPrompt() {
    terminal.scrollToBottom();
    revealCursor();
  }
  terminal.textarea!.addEventListener("focus", showPrompt);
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

  // [LAW:no-ambient-temporal-coupling] xterm coalesces renders and can
  // suspend them offscreen. Keep only the latest committed viewport for
  // its next paint. Input, scroll and write receipts can continue meanwhile.
  let pending: HitMap | undefined;
  function publish(map: HitMap | null) {
    pending = undefined;
    viewport.show(map);
  }
  const rendered = terminal.onRender(({ start, end }) => {
    if (!shell.committed) {
      pending = undefined;
      if (viewport.get()?.cells) publish(null);
      return;
    }
    if (!pending || start > pending.top || end < pending.top + pending.visible - 1) return;
    if (pending.display.current()) publish(pending);
    else pending = undefined;
  });
  const shell = attachShell(terminal, run, interrupt, measure, resize, (display, first) => {
    if (display && follow) {
      follow = false;
      revealCursor();
    }
    if (!display) return publish(null);
    const map: HitMap = hitMap(terminal, grid, display, first, () => viewport.get() === map);
    if (!map.visible) return publish(map);
    pending = map;
    // WebKit needs a painted blank reservation too, when Juiced leaves.
    terminal.refresh(map.top, map.top + map.visible - 1);
  });
  const observer = new ResizeObserver(shell.paint);
  observer.observe(host);
  return {
    get columns() {
      return terminal.cols;
    },
    focus() {
      terminal.focus();
    },
    showPrompt,
    begin: shell.begin,
    write: shell.write,
    draw(next: Screen | null, light: boolean, width: number) {
      const reflow = columns !== width || terminal.options.fontSize !== fontSize();
      columns = width;
      setLight(light);
      shell.draw(next, reflow);
    },
    close() {
      observer.disconnect();
      rendered.dispose();
      publish(null);
      terminal.textarea!.removeEventListener("focus", showPrompt);
      shell.close();
    },
  };
}
