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

import { awaited, panelOf, preserveFrames, shatterOf, type Point } from "./runner";
export const middle = ({ x, y, width, height }: DOMRect): Point => ({ x: x + width / 2, y: y + height / 2 });

// The workspace controls around a stand-in for Qwen's agent pane: xterm,
// the hit map it publishes and the live bar drawn over it, with picks
// going to the phase rather than the page's Inspect panel. What the player
// told, opened, hovered and activated is kept for the phase to read.
export async function openWorkspace(guide: Guide, width: number) {
  const host = document.createElement("div");
  host.className = "lab";
  document.body.append(host);
  const release = preserveFrames(host);
  const root = createRoot(host);
  const state = {
    problem: "",
    opened: [] as string[],
    activated: [] as string[],
    hover: null as string | null,
    mouseDown: false,
    speed: 0.25,
    picking: false,
    picks: [] as Selection[],
  };
  // The waits in progress that end on what the player reports.
  const reported = new Set<() => void>();
  const player = new Player({
    ...guide,
    hover(pointer) {
      state.hover = pointer.hover;
      state.mouseDown = !!pointer.mouseDown;
      return guide.hover(pointer);
    },
    activate(url) {
      state.activated.push(url);
      return guide.activate(url);
    },
  }, () => {}, message => {
    state.problem = message;
    console.info("the player reported: " + message);
    for (const heard of reported) heard();
  }, url => state.opened.push(url));
  // The phase draws the session itself, so it starts only the player's
  // pointer watch, not listen().
  const unwatch = player.watchPointers();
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
  const shell = openConsole(terminal, { offer: () => async () => {}, interrupt: () => false }, () => {}, viewport);
  const rows = terminal.querySelector(".xterm-rows")!;
  // [LAW:no-ambient-temporal-coupling] Observe the visible viewport at
  // publication. Waiting another frame or flushing React here would hide
  // stale controls. [LAW:no-silent-failure] The wait ends at publication, or
  // fails with what the player reports, whichever comes first.
  async function displayed(display: Display) {
    const painted = Promise.withResolvers<HitMap>();
    function check() {
      const map = viewport.get();
      if (state.problem) painted.reject(Error(state.problem));
      else if (map?.display === display && map.visible) painted.resolve(map);
    }
    const stop = viewport.subscribe(check);
    reported.add(check);
    try {
      check();
      return await awaited("the viewport publishes the display", painted.promise);
    } finally {
      stop();
      reported.delete(check);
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
    stage: () => shatterOf(links),
    native: (map: HitMap) => map.cells
      ? Array.from(rows.children).slice(-map.visible)
      : Array.from(panelOf(links).querySelectorAll(".controls .row")),
    async show(display: Display) {
      shell.draw({ display, time: null, width }, false, width);
      return displayed(display);
    },
    close() {
      release();
      unwatch();
      shell.close();
      root.unmount();
      host.remove();
    },
  };
}
