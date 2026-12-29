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

import { awaited, type Point } from "./runner";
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
    mouseDown: false,
    speed: 0.25,
    picking: false,
    picks: [] as Selection[],
  };
  // [LAW:no-ambient-temporal-coupling] The renderer switch plays on this
  // clock. It follows the page's until a phase holds it, and then moves only
  // when the phase steps it, so a moment in the middle of a switch belongs to
  // the phase however slowly the page draws.
  const time = { held: undefined as number | undefined, lost: 0 };
  const hostTime = () => time.held ?? performance.now() - time.lost;
  const switchClock = {
    hold() {
      time.held = hostTime();
    },
    step(ms: number) {
      if (time.held === undefined) throw Error("Stepped a switch clock that was not held");
      time.held += ms;
    },
    release() {
      if (time.held === undefined) throw Error("Released a switch clock that was not held");
      time.lost = performance.now() - time.held;
      time.held = undefined;
    },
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
          <ConsoleBar map={map} player={player} speed={state.speed} hostTime={hostTime} />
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
    switchClock,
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
