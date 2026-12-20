import type { PanelHandoff } from "../bar-window/panel-protocol.js";
import type { PanelPaint } from "../bar-window/page-engine.js";
import type { SwitchAnimation } from "../config/animation-settings.js";
import { switchMotion } from "../render/animations.js";
import type { Bounds } from "./geometry.js";
import { graphical, mountImpact, settledBodies } from "./impact.js";
import { terminalDrawing, type CellSize } from "./terminal.js";
import { scheduleAnimation } from "./animation-scheduler.js";

interface View {
  ready: boolean;
  metrics?: CellSize;
  current?: PanelPaint;
  transitions: boolean;
  switchAnimation?: SwitchAnimation;
}
interface Playing {
  readonly start: number;
  readonly width: number;
  readonly height: number;
  readonly motion: ReturnType<typeof mountImpact>;
}

// [LAW:composability] The child owns its visible area and its clock. The
// same material, launches and settlement rules run in the guide and here.
export function installedHandoff(
  bar: HTMLElement,
  read: () => View,
  ended: (seed: number, reason: string) => void,
) {
  const doc = bar.ownerDocument;
  const win = doc.defaultView!;
  const reduce = win.matchMedia("(prefers-reduced-motion: reduce)");
  const stage = doc.createElement("div");
  stage.className = "handoff";
  stage.inert = true;
  let playing: Playing | undefined;
  let command: PanelHandoff | undefined;
  let finished: number | undefined;
  let terminal: ReturnType<typeof terminalDrawing> | undefined;
  let settled = new Set<string | null>();
  let cancel = () => {};
  const now = () => win.performance.now();

  function reveal() {
    doc.body.removeAttribute("data-switching");
    stage.style.background = "transparent";
  }
  function clear() {
    cancel();
    playing = command = terminal = undefined;
    settled.clear();
    stage.remove();
    stage.replaceChildren();
    reveal();
  }
  function finish(reason: string) {
    const id = command?.seed;
    if (id !== undefined) finished = id;
    // Keep the last fitted Juiced picture until the native panel detaches.
    // Restoring the old graphical bar here would flash it over the terminal.
    if (command?.direction === "juiced" && reason === "complete") {
      cancel();
      command = playing = undefined;
    } else clear();
    if (id !== undefined) ended(id, reason);
  }
  function failed(error: unknown) {
    finish("drawing failed: " + String(error));
  }
  function draw(event: Playing, elapsed: number) {
    if (playing !== event) return;
    try {
      const frame = event.motion.at(elapsed);
      // The panel's regular view can take over under the cooling layer.
      // For Juiced, keep presenting the current terminal cells underneath
      // the sparks until the whole panel goes away.
      event.motion.draw(
        frame,
        command?.direction === "web" ? reveal : undefined,
      );
      settled = settledBodies(frame);
      if (frame.done) return finish("complete");
      const tick = () => draw(event, now() - event.start);
      cancel = scheduleAnimation(win, 0, tick);
    } catch (error) {
      failed(error);
    }
  }

  function present() {
    if (!command) return;
    const { metrics, ready, current, transitions, switchAnimation } = read();
    if (reduce.matches) return finish("motion disabled");
    if (!current?.rows.length) return;
    if (!transitions) return finish("motion disabled");
    if (command.direction === "hold" || !command.frame) return;
    // [LAW:one-source-of-truth] The stage is fixed over the viewport: the
    // rows Claude printed, where the terminal's own cells are. The bar can
    // stand taller than the viewport and scrolled under it, so the switch
    // plays in the viewport and takes the bar as it shows there. This box is
    // the one statement of that; every measure below is taken from it.
    const viewport: Bounds = {
      left: 0,
      top: 0,
      right: win.innerWidth,
      bottom: win.innerHeight,
    };
    const width = viewport.right - viewport.left,
      height = viewport.bottom - viewport.top;
    if (!metrics || !width || !height) return;
    try {
      if (playing && (width !== playing.width || height !== playing.height))
        return finish("resized");
      const intoTerminal = command.direction === "juiced";
      if (!terminal || terminal.revision !== command.frame.revision)
        terminal = terminalDrawing(bar, command.frame, metrics);
      // The native window waits for metrics delivery before ordering in.
      // Install the old drawing then. Visibility alone starts its clock.
      if (!ready) {
        if (!intoTerminal && !playing) {
          stage.style.fontSize = bar.style.fontSize;
          stage.replaceChildren(terminal.element);
          doc.body.append(stage);
          doc.body.setAttribute("data-switching", "");
        }
        return;
      }
      const web = () => {
        const shown = graphical(bar, current.rows, viewport);
        if (!shown) return;
        // The copy lays out as the bar does. Stand it where the bar shows,
        // measured from the same origin the box is measured from.
        const { left, top } = bar.getBoundingClientRect();
        shown.element.style.translate = `${left - viewport.left}px ${top - viewport.top}px`;
        return shown;
      };
      const destination = intoTerminal ? terminal : web();
      if (!destination) return finish("unmeasured destination");
      if (playing) {
        cancel();
        const ms = now() - playing.start;
        playing.motion.refit(ms, destination);
        draw(playing, ms);
        return;
      }
      const selected = switchMotion(
        intoTerminal ? "ansi" : "webkit",
        switchAnimation,
      );
      if (!selected) return finish("motion disabled");
      const before = intoTerminal ? web() : terminal;
      if (!before) return finish("unmeasured source");
      stage.style.fontSize = bar.style.fontSize;
      stage.replaceChildren();
      stage.style.background = "Canvas";
      doc.body.append(stage);
      const motion = mountImpact(
        stage,
        before,
        destination,
        {
          x: viewport.left,
          y: viewport.top,
          w: width,
          h: height,
        },
        {
          motion: selected,
          seed: command.seed,
        },
      );
      doc.body.setAttribute("data-switching", "");
      playing = { motion, width, height, start: now() };
      draw(playing, 0);
    } catch (error) {
      failed(error);
    }
  }

  const onPreference = () => {
    if (reduce.matches) finish("motion disabled");
  };
  reduce.addEventListener("change", onPreference);
  return {
    present,
    update(next: PanelHandoff) {
      if (next.seed === finished) return;
      if (next.direction === "cancel") {
        if (command?.seed === next.seed) clear();
        return;
      }
      if (command?.seed !== next.seed) clear();
      command = next;
      present();
    },
    webControl(body: string | null) {
      return (
        !command ||
        (command.direction === "web" &&
          (!doc.body.hasAttribute("data-switching") || settled.has(body)))
      );
    },
    terminalControl(x: number, y: number) {
      if (!terminal || command?.direction !== "juiced") return;
      const at = terminal.hit(x, y, settled);
      return at && { revision: terminal.revision, at };
    },
    close() {
      reduce.removeEventListener("change", onPreference);
      clear();
    },
  };
}
