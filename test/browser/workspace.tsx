import { useLayoutEffect } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import type { Display, Guide } from "../../site/guide-api";
import { openConsole } from "../../site/ui/console";
import type { HitMap } from "../../site/ui/grid";
import { ConsoleBar } from "../../site/ui/handoff";
import { Player } from "../../site/ui/player";
import { Picker, type Selection } from "../../site/ui/inspect";
import { Terminal as Workspace, type WorkspaceOptions } from "../../site/ui/terminal";

export const nextFrame = () => new Promise(requestAnimationFrame);
export type Point = { x: number; y: number };
export const middle = ({ x, y, width, height }: DOMRect): Point => ({ x: x + width / 2, y: y + height / 2 });
export const center = (box: DOMRect) => {
  const { x, y } = middle(box);
  return document.elementFromPoint(x, y);
};

// The workspace controls around a stand-in for Qwen's agent pane: xterm,
// the hit map it publishes and the live bar drawn over it, with picks
// going to the phase rather than the page's Inspect panel. What the player
// told, opened, hovered and activated is kept for the phase to read.
export async function openWorkspace(guide: Guide, width: number) {
  const host = document.createElement("div");
  host.className = "lab";
  document.body.append(host);
  const root = createRoot(host);
  const state = {
    problem: "",
    opened: [] as string[],
    activated: [] as string[],
    hover: null as string | null,
    speed: 0.25,
    picking: false,
    picks: [] as Selection[],
  };
  const player = new Player({
    ...guide,
    hover(action) {
      state.hover = action;
      return guide.hover(action);
    },
    activate(url) {
      state.activated.push(url);
      return guide.activate(url);
    },
  }, () => {}, message => { state.problem = message; }, url => state.opened.push(url));
  // The phase draws the session itself, so of what listen() starts on the
  // page it takes only the pointer watch the player judges activations by.
  const unwatch = player.presses.watch(document);
  const ready = Promise.withResolvers<WorkspaceOptions["viewport"]>();
  function Console({ map, viewport }: WorkspaceOptions) {
    useLayoutEffect(() => { ready.resolve(viewport); }, [viewport]);
    return (
      <div className="agent-shell" style={{ width: 780, height: 550 }}>
        <div className="shell-host" />
        <Picker.Provider value={state.picking ? choice => state.picks.push(choice) : null}>
          <ConsoleBar map={map} player={player} speed={state.speed} />
        </Picker.Provider>
      </div>
    );
  }
  function render() {
    flushSync(() => root.render(
      <Workspace player={player} guide={guide} columns={width} screen={null} setColumns={() => {}} copy={async () => {}}>
        {options => <Console {...options} />}
      </Workspace>,
    ));
    if (state.problem) throw Error(state.problem);
  }
  render();
  const pane = host.querySelector<HTMLElement>(".agent-shell")!;
  const terminal = pane.querySelector<HTMLElement>(".shell-host")!;
  const links = pane.querySelector<HTMLElement>(".grid-links")!;
  const viewport = await ready.promise;
  const shell = openConsole(terminal, async () => {}, () => {}, () => {}, viewport);
  const rows = terminal.querySelector(".xterm-rows")!;
  // [LAW:no-ambient-temporal-coupling] Observe the visible viewport at
  // publication. Waiting another frame or flushing React here would hide
  // stale controls. The timeout only reports a missing publication.
  async function displayed(display: Display) {
    const painted = Promise.withResolvers<HitMap>();
    function check() {
      const map = viewport.get();
      if (map?.display === display && map.visible) painted.resolve(map);
    }
    const stop = viewport.subscribe(check);
    const deadline = setTimeout(() => painted.reject(Error(state.problem || "No visible terminal reading")), 3000);
    try {
      check();
      const map = await painted.promise;
      if (state.problem) throw Error(state.problem);
      return map;
    } finally {
      clearTimeout(deadline);
      stop();
    }
  }
  return {
    state,
    player,
    pane,
    links,
    rows,
    shell,
    render,
    displayed,
    stage: () => pane.querySelector<HTMLElement>(".renderer-switch"),
    native: (map: HitMap) => map.cells
      ? Array.from(rows.children).slice(-map.visible)
      : Array.from(links.querySelectorAll(".line")),
    async show(display: Display) {
      shell.draw({ display, time: null, width }, false, width);
      return displayed(display);
    },
    close() {
      unwatch();
      shell.close();
      root.unmount();
      host.remove();
    },
  };
}
