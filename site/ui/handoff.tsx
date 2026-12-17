import { Timeline } from "@promptctl/rich-js";
import { useLayoutEffect, useRef, type ReactNode } from "react";
import { fromJuiced, toJuiced } from "../../src/render/impact";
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
function presentHandoff(
  links: HTMLElement,
  failed: (cause: unknown) => void,
) {
  const pane = links.closest<HTMLElement>(".agent-shell")!;
  const doc = pane.ownerDocument;
  const win = doc.defaultView!;
  const reduce = win.matchMedia("(prefers-reduced-motion: reduce)");
  const stage = doc.createElement("div");
  stage.className = "renderer-switch";
  stage.inert = true;
  let pending: { drawing: Projection; map: HitMap } | undefined;
  let request = 0;
  let clock: Timeline = Timeline.play(0);

  function reveal() {
    pane.removeAttribute("data-switching");
    pane.style.removeProperty("--footer-height");
    links.inert = false;
  }
  function stop() {
    pending = undefined;
    win.cancelAnimationFrame(request);
    stage.replaceChildren();
    stage.remove();
    reveal();
  }
  function fail(error: unknown) {
    stop();
    failed(error);
  }
  function freeze(map: HitMap) {
    stop();
    if (doc.hidden || !map.visible) return;
    try {
      const drawing = capture(links, map);
      if (!drawing) return;
      pane.style.setProperty("--footer-height", map.style.height + "px");
      pending = { drawing, map };
      stage.append(drawing.element);
      pane.append(stage);
      pane.setAttribute("data-switching", "");
      links.inert = true;
    } catch (error) {
      fail(error);
    }
  }

  function arrive(map: HitMap) {
    if (!pending || !map.display.current()) return;
    const before = pending;
    pending = undefined;
    if (!map.visible || before.map.renderer === map.renderer ||
        !before.map.display.transitions || !map.display.transitions || reduce.matches || doc.hidden)
      return stop();
    const after = capture(links, map);
    if (!after) return stop();
    const view = { x: pane.scrollLeft, y: pane.scrollTop, w: pane.clientWidth, h: pane.clientHeight };
    const change = mountImpact(stage, before.drawing, after, view, {
      motion: map.renderer === "juiced" ? toJuiced : fromJuiced,
      seed: win.crypto.getRandomValues(new Uint32Array(1))[0]!,
    });
    stage.style.fontSize = map.style.fontSize + "px";
    const start = Timeline.at(clock, win.performance.now());
    function draw(elapsed: number) {
      try {
        const frame = change.at(elapsed);
        change.draw(frame, reveal);
        if (frame.done) stop();
        else request = win.requestAnimationFrame(() => draw(Timeline.at(clock, win.performance.now()) - start));
      } catch (error) {
        fail(error);
      }
    }
    before.drawing.element.remove();
    draw(0);
  }

  function visibility() {
    if (doc.hidden || reduce.matches) stop();
  }
  doc.addEventListener("visibilitychange", visibility);
  reduce.addEventListener("change", visibility);
  return {
    // [LAW:one-source-of-truth] Rebase the entire handoff at this instant.
    // Neither the feed nor the worker borrows the preview clock.
    speed(rate: number) {
      clock = Timeline.withRate(clock, win.performance.now(), rate);
    },
    // [LAW:no-ambient-temporal-coupling] Listen on the layout that has
    // actually mounted. A newer render request may never reach this pane.
    presented(map: HitMap) {
      if (links.inert) pane.style.setProperty("--footer-height", map.style.height + "px");
      const { switching } = map.display;
      const leave = () => freeze(map);
      switching.addEventListener("abort", leave, { once: true });
      try {
        arrive(map);
      } catch (error) {
        fail(error);
      }
      return () => switching.removeEventListener("abort", leave);
    },
    close() {
      doc.removeEventListener("visibilitychange", visibility);
      reduce.removeEventListener("change", visibility);
      stop();
    },
  };
}

export function ConsoleBar({ map, player, speed, children }: {
  map: HitMap | null;
  player: Player;
  speed: number;
  children?: ReactNode;
}) {
  const links = useRef<HTMLDivElement>(null);
  const presenter = useRef<ReturnType<typeof presentHandoff> | null>(null);
  useLayoutEffect(() => {
    const mounted = presentHandoff(links.current!, error => player.failed(error));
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
  }, [map]);
  return (
    <div
      ref={links}
      className={map?.display.window ? "bounds grid-links web-bar" : "bounds grid-links"}
      style={map?.style}
    >
      {children}
      {map && map.visible > 0 && (
        <Bar visible={map.visible} display={map.display} boxes={map.cells?.boxes} player={player} />
      )}
    </div>
  );
}
