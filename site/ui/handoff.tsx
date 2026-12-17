import { Timeline } from "@promptctl/rich-js";
import { useLayoutEffect, useRef, type ReactNode } from "react";
import { fromJuiced, toJuiced, type Composition } from "../../src/render/impact";
import { inPixels } from "../../src/render/picture";
import { graphical, mountImpact, type Projection } from "../../src/window-app/impact";
import { Bar } from "./bar";
import type { HitMap } from "./grid";
import type { Player } from "./player";

// [LAW:one-source-of-truth] Both the drawing and the material occupy the
// same pane coordinates. A wrap can put the two first rows at different heights.
function capture(links: HTMLElement, map: HitMap): Projection {
  const { display, cells, style } = map;
  const drawing = cells ? cells.project() : graphical(
    links.querySelector<HTMLElement>(".bar")!,
    display.window!.painted ?? display.lines.map(line => ({ runs: line.flatMap(cell => cell.runs) })),
  );
  if (!drawing) throw Error("The displayed bar changed during capture.");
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
  motions: { web: Composition; juiced: Composition } = { web: fromJuiced, juiced: toJuiced },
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
    if (!map.visible || !!before.map.cells === !!map.cells ||
        !before.map.display.transitions || !map.display.transitions || reduce.matches || doc.hidden)
      return stop();
    const after = capture(links, map);
    const view = { x: pane.scrollLeft, y: pane.scrollTop, w: pane.clientWidth, h: pane.clientHeight };
    const change = mountImpact(stage, before.drawing, after, view, {
      motion: map.cells ? motions.juiced : motions.web,
      seed: win.crypto.getRandomValues(new Uint32Array(1))[0]!,
    });
    stage.style.fontSize = map.style.fontSize + "px";
    const start = Timeline.at(clock, win.performance.now());
    let released = false;
    function draw(elapsed: number) {
      try {
        const frame = change.at(elapsed);
        if (!released && frame.whole === "after") {
          // [LAW:single-enforcer] The live bar owns the latest readings
          // and controls. Leave only the sparks above it until they cool.
          change.release();
          reveal();
          released = true;
        }
        change.draw(frame);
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
  useLayoutEffect(() => presenter.current?.speed(speed), [speed, player]);
  useLayoutEffect(() => {
    if (!map) return;
    return presenter.current?.presented(map);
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
