import { Timeline } from "@promptctl/rich-js";
import { useLayoutEffect, useRef, type ReactNode } from "react";
import { fromJuiced, toJuiced } from "../../src/render/impact";
import type { SignalResponse } from "../../src/bar-window/motion";
import { inPixels } from "../../src/render/picture";
import { graphical, mountImpact, type Projection } from "../../src/window-app/impact";
import { Bar } from "./bar";
import type { HitMap } from "./grid";
import type { Player } from "./player";
import { windowRows } from "./presentation";

// [LAW:one-source-of-truth] Both the drawing and the material occupy the
// same pane coordinates. A wrap can put the two first rows at different heights.
function capture(links: HTMLElement, map: HitMap): Projection | undefined {
  const { style } = map;
  const drawing = map.cells
    ? map.cells.project()
    : graphical(links.querySelector<HTMLElement>(".bar")!, windowRows(map.display));
  if (!drawing) return;
  const element = links.cloneNode(false) as HTMLElement;
  element.append(drawing.element);
  const picture = inPixels(drawing.picture, ({ box }) => ({
    ...box, x: box.x + style.left, y: box.y + style.top,
  }));
  return { picture, element };
}

// [LAW:composability] The host knows when target rows are ready. The
// composition alone decides which pieces move and how they are painted.
type Switch = { destination: AbortSignal } & (
  | { phase: "waiting"; before: Projection }
  | { phase: "playing"; motion: ReturnType<typeof mountImpact>; start: number; map: HitMap }
);

function presentHandoff(links: HTMLElement, player: Player) {
  const pane = links.closest<HTMLElement>(".agent-shell")!;
  const doc = pane.ownerDocument;
  const win = doc.defaultView!;
  const reduce = win.matchMedia("(prefers-reduced-motion: reduce)");
  const stage = doc.createElement("div");
  stage.className = "renderer-switch";
  stage.inert = true;
  let active: Switch | undefined;
  let request = 0;
  let clock: Timeline = Timeline.play(0);
  const now = () => Timeline.at(clock, win.performance.now());

  function reveal() {
    pane.removeAttribute("data-switching");
    pane.style.removeProperty("--footer-height");
    links.inert = false;
    player.controls.show(undefined);
  }
  function stop() {
    active?.destination.removeEventListener("abort", stop);
    active = undefined;
    win.cancelAnimationFrame(request);
    stage.replaceChildren();
    stage.remove();
    reveal();
  }
  function interrupted() {
    if (!active) return;
    stop();
    // A failed destination gets a fresh direct draw. A persistent failure
    // has no switch left to retry, so it remains visible to the visitor.
    player.refresh();
  }
  function freeze(map: HitMap) {
    const {destination, transitions} = map.display;
    if (!destination) return;
    stop();
    if (doc.hidden || reduce.matches || !map.visible || !transitions) return;
    try {
      const before = capture(links, map);
      if (!before) return;
      pane.style.setProperty("--footer-height", map.style.height + "px");
      active = {phase: "waiting", before, destination};
      destination.addEventListener("abort", stop);
      stage.append(before.element);
      pane.append(stage);
      pane.setAttribute("data-switching", "");
      links.inert = true;
      player.controls.show(new Set());
    } catch (error) {
      stop();
      player.failed(error);
    }
  }

  function draw(event: Extract<Switch, {phase:"playing"}>, elapsed: number) {
    if (event !== active) return;
    try {
      const frame = event.motion.at(elapsed);
      event.motion.draw(frame, reveal);
      if (pane.hasAttribute("data-switching")) {
        const settled = new Set<string | null>();
        for (const {source, solid} of frame.faces) {
          if (source !== "after" || solid.phase !== "settled") continue;
          // A moving join can share its key with a settled body.
          if (solid.section.glyphs.some(g => g.part?.kind !== "join"))
            settled.add(solid.section.key);
        }
        links.inert = !settled.size;
        player.controls.show(settled);
      }
      if (frame.done) stop();
      else request = win.requestAnimationFrame(() => draw(event, now() - event.start));
    } catch (error) {
      stop();
      player.failed(error);
    }
  }

  function arrive(map: HitMap) {
    if (!active || !map.display.current()) return;
    if (active.destination !== map.display.lifetime || !map.visible ||
        !map.display.transitions || reduce.matches || doc.hidden) return stop();
    if (pane.hasAttribute("data-switching"))
      pane.style.setProperty("--footer-height", map.style.height + "px");
    if (active.phase === "playing") {
      const prior = active.map;
      if (prior.style.width !== map.style.width || prior.style.fontSize !== map.style.fontSize)
        return stop();
      if (prior.display === map.display && prior.style.top === map.style.top &&
          prior.style.left === map.style.left && prior.visible === map.visible) return;
      const next = capture(links, map);
      if (!next) return stop();
      win.cancelAnimationFrame(request);
      const elapsed = now() - active.start;
      active.motion.refit(elapsed, next);
      active = { ...active, map };
      draw(active, elapsed);
      return;
    }
    const after = capture(links, map);
    if (!after) return stop();
    const { before, destination } = active;
    const view = { x: pane.scrollLeft, y: pane.scrollTop, w: pane.clientWidth, h: pane.clientHeight };
    const motion = mountImpact(stage, before, after, view, {
      motion: map.renderer === "juiced" ? toJuiced : fromJuiced,
      seed: win.crypto.getRandomValues(new Uint32Array(1))[0]!,
    });
    stage.style.fontSize = map.style.fontSize + "px";
    before.element.remove();
    active = {phase:"playing", motion, start: now(), destination, map};
    draw(active, 0);
  }

  function visibility() {
    if (doc.hidden || reduce.matches) stop();
  }
  player.failures.addEventListener("error", interrupted);
  doc.addEventListener("visibilitychange", visibility);
  reduce.addEventListener("change", visibility);
  return {
    speed(rate: number) {
      clock = Timeline.withRate(clock, win.performance.now(), rate);
    },
    // Only the mounted viewport can supply a departing picture. A transient
    // gap in xterm's output retires its targets while the destination lives.
    presented(map: HitMap) {
      const { lifetime } = map.display;
      const leave = () => freeze(map);
      lifetime.addEventListener("abort", leave, { once: true });
      try {
        arrive(map);
      } catch (error) {
        stop();
        player.failed(error);
      }
      return () => lifetime.removeEventListener("abort", leave);
    },
    close() {
      player.failures.removeEventListener("error", interrupted);
      doc.removeEventListener("visibilitychange", visibility);
      reduce.removeEventListener("change", visibility);
      stop();
    },
  };
}

export function ConsoleBar({ map, player, speed, responses, children }: {
  map: HitMap | null;
  player: Player;
  speed: number;
  responses?: readonly SignalResponse[];
  children?: ReactNode;
}) {
  const links = useRef<HTMLDivElement>(null);
  const presenter = useRef<ReturnType<typeof presentHandoff> | null>(null);
  useLayoutEffect(() => {
    const mounted = presentHandoff(links.current!, player);
    presenter.current = mounted;
    return () => {
      mounted.close();
      presenter.current = null;
    };
  }, [player]);
  useLayoutEffect(() => presenter.current!.speed(speed), [speed, player]);
  useLayoutEffect(() => {
    if (!map) return;
    return presenter.current!.presented(map);
  }, [map, player]);
  return (
    <div
      ref={links}
      className={map?.display.window ? "bounds grid-links web-bar" : "bounds grid-links"}
      style={map?.style}
    >
      {children}
      {map && map.visible > 0 && (
        <Bar key={map.renderer} visible={map.visible} display={map.display} boxes={map.cells?.boxes} player={player} responses={responses} />
      )}
    </div>
  );
}
