import { DEFAULT_TERMINAL_THEME } from "@promptctl/rich-js";
import { Terminal } from "@xterm/xterm";
import { UnicodeGraphemesAddon } from "@xterm/addon-unicode-graphemes";
import { FitAddon } from "@xterm/addon-fit";
import { hitMap, rowHeight, terminalTheme, type HitMap, type Viewport } from "./grid";
import type { Screen } from "./player";
import { attachShell, statusline, type Agent } from "./shell";

function createTerminal(host: HTMLElement) {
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
      ...terminalTheme(false),
      selectionBackground: "#544576",
    },
    fontFamily: getComputedStyle(host).getPropertyValue("--mono").trim(),
    fontSize: fontSize(),
    lineHeight: 1.36,
    cursorBlink: true,
    cursorStyle: "bar",
    scrollback: 1500,
  });
  // [LAW:one-source-of-truth] Keep joined emoji in a single buffer cell
  // so browser font shaping cannot move a link away from its column.
  terminal.loadAddon(new UnicodeGraphemesAddon());
  return { terminal, fontSize };
}

function setTheme(terminal: Terminal, light: boolean) {
  const theme = terminalTheme(light);
  if (terminal.options.theme?.background !== theme.background)
    terminal.options.theme = { ...terminal.options.theme, ...theme };
}

function renderedGrid(terminal: Terminal, grid: HTMLElement, viewport: Viewport, committed: () => boolean) {
  // [LAW:no-ambient-temporal-coupling] xterm coalesces renders and can
  // suspend them offscreen. Keep only the latest committed viewport for
  // its next paint. Input, scroll and write receipts can continue meanwhile.
  let pending: HitMap | undefined;
  function publish(map: HitMap | null) {
    pending = undefined;
    viewport.show(map);
  }
  const rendered = terminal.onRender(({ start, end }) => {
    if (!committed()) {
      pending = undefined;
      if (viewport.get()?.cells) publish(null);
      return;
    }
    if (!pending || start > pending.top || end < pending.top + pending.visible - 1) return;
    if (pending.display.current()) publish(pending);
    else pending = undefined;
  });
  return {
    present(display: Screen["display"] | undefined, first: number, reservation?: Parameters<typeof hitMap>[5]) {
      if (!display) return publish(null);
      const map: HitMap = hitMap(terminal, grid, display, first, () => viewport.get() === map, reservation);
      if (!map.visible) return publish(map);
      pending = map;
      // WebKit needs a painted blank reservation too, when Juiced leaves.
      terminal.refresh(map.top, map.top + map.visible - 1);
    },
    dispose() {
      rendered.dispose();
      publish(null);
    },
  };
}

// The replay has no shell or prompt. It uses the same ANSI stream, xterm
// settings and committed cell geometry as the workspace.
export function openStatusline(host: HTMLElement, viewport: Viewport) {
  const { terminal, fontSize } = createTerminal(host);
  terminal.options.disableStdin = true;
  terminal.open(host);
  const grid = terminal.element!.querySelector<HTMLElement>(".xterm-screen")!;
  let write = 0;
  let parsed = 0;
  const output = renderedGrid(terminal, grid, viewport, () => parsed === write);
  return {
    draw(screen: Screen, light: boolean) {
      const revision = ++write;
      const { display, width } = screen;
      setTheme(terminal, light);
      const font = fontSize();
      if (terminal.options.fontSize !== font) terminal.options.fontSize = font;
      terminal.resize(width, Math.max(1, display.lines.length));
      display.beginWrite?.();
      terminal.write("\x1b[?25l\x1b[2J\x1b[H" + statusline(display), () => {
        if (revision !== write || !display.current()) return;
        parsed = revision;
        display.commit();
        output.present(display, 0);
      });
    },
    close() {
      write++;
      output.dispose();
      terminal.dispose();
    },
  };
}

export function openConsole(
  host: HTMLElement,
  agent: Agent,
  resize: (cols: number) => void,
  viewport: Viewport,
) {
  const { terminal, fontSize } = createTerminal(host);
  const fit = new FitAddon();
  terminal.loadAddon(fit);
  terminal.open(host);
  fit.fit();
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
    const height = rowHeight(grid);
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
  function measure(width: number | undefined, openingRows: number, barRows: number) {
    const font = fontSize();
    if (terminal.options.fontSize !== font) terminal.options.fontSize = font;
    const dims = fit.proposeDimensions();
    const cols = columns || dims?.cols || terminal.cols;
    const minimum = openingRows + (width === cols ? barRows : 0);
    host.style.minHeight = Math.ceil(rowHeight(grid) * minimum) + "px";
    return { cols, rows: Math.max(dims?.rows ?? terminal.rows, minimum) };
  }

  const output = renderedGrid(terminal, grid, viewport, () => !!shell.committed);
  const shell = attachShell(terminal, agent, measure, resize, (display, first, rows) => {
    if (display && follow) {
      follow = false;
      revealCursor();
    }
    output.present(display, first, display && { rows, reserve: count => shell.reserve(display, count) });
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
      setTheme(terminal, light);
      shell.draw(next, reflow);
    },
    close() {
      observer.disconnect();
      output.dispose();
      terminal.textarea!.removeEventListener("focus", showPrompt);
      shell.close();
    },
  };
}
