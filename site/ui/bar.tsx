import { useMemo, useContext, useEffectEvent, useLayoutEffect, useRef, useState } from "react";
import { mountPrismWake } from "../../src/window-app/prism-wake";
import type { AnimationClock } from "../../src/window-app/animation-scheduler";
import { bodyOf } from "../../src/render/part";
import { MotionLayer } from "../../src/window-app/motion";
import { useWindowPreview } from "../../src/window-app/preview";
import { BUTTONS, MODIFIERS, gestureName, PLAIN_CLICK } from "../../src/click/gesture";
import type { MouseEvent } from "react";
import type { Cell, Fragment } from "../guide-api";
import { styleOf, useKeys } from "../../src/window-app/rows";
import { available, binding, useSettled, type BarSurface } from "./controls";
import { Picker } from "./inspect";
import { animateWindow, paintWindow, windowRows, type InkedBar } from "./presentation";
import type { Player } from "./player";

type Part = Cell & Fragment;

// [LAW:locality-or-seam] The bar renders one `data-ink` span per fitted run.
export function inkedBar(bar: HTMLElement) {
  return { spans: Array.from(bar.querySelectorAll<HTMLElement>("[data-ink]")), classList: bar.classList } satisfies InkedBar;
}

function identity(part: Part) {
  return (
    part.reading?.key ?? part.runs[0]?.action ?? part.link?.url ?? part.runs.map((run) => run.text).join("")
  );
}

interface Props {
  surface: BarSurface;
  player: Player;
}

// [LAW:one-source-of-truth] The same controls handle touch, keyboard and
// inspection in every workflow. With xterm the glyphs are already painted.
function Line({
  surface,
  line,
  player,
  clipped,
  highlight,
  mark,
  settled,
}: Props & {
  settled: ReturnType<typeof useSettled>;
  line: readonly Part[];
  clipped: boolean;
  highlight: string;
  mark: (key: string) => void;
}) {
  const pick = useContext(Picker);
  const boxes = surface.cells?.boxes;
  // A held click cannot cross from one action to the next (Stop → Undo).
  // Reuse a positional slot only while it still represents the same action.
  const keys = useKeys(line.map(identity));
  return (
    <div className="line" data-row="" inert={clipped}>
      {line.map((part, x) => {
        const { link, reading, runs } = part;
        const style = boxes?.get(part);
        const enabled = !clipped && available(settled, part);
        if (boxes && !style?.width) return null;
        const content = boxes
          ? null
          : runs.map((run, i) => (
              <span
                data-ink=""
                data-motion={bodyOf(run)}
                key={i}
                className={run.attrs.join(" ")}
                style={styleOf(run)}
              >
                {run.text}
              </span>
            ));
        if (pick && reading) {
          const { key, name, id } = reading;
          return (
            <button
              key={JSON.stringify(["inspect", keys[x], key, enabled])}
              disabled={!enabled}
              type="button"
              style={style}
              data-pick={name}
              aria-label={"Inspect " + name + " · " + id + " · " + reading.value.trim()}
              className={highlight === key ? "highlight" : ""}
              onMouseEnter={() => mark(key)}
              onMouseLeave={() => mark("")}
              onFocus={() => mark(key)}
              onBlur={() => mark("")}
              onClick={(event) => player.activate(surface, () => pick({ key, name, id }), event)}
            >
              {content}
            </button>
          );
        }
        if (!pick && link) {
          const action = runs[0]?.action ?? null;
          function follow(event: MouseEvent<HTMLButtonElement>) {
            const button = BUTTONS[event.button];
            if (!button || !link) return;
            const held = {
              ctrl: event.ctrlKey,
              alt: event.altKey,
              shift: event.shiftKey,
            };
            const key = gestureName({
              button,
              modifiers: new Set(MODIFIERS.filter((m) => held[m])),
            });
            const url = link.gestures?.[key];
            if (url) {
              event.preventDefault();
              player.activate(surface, { ...link, url, internal: true }, event);
            } else if (key === PLAIN_CLICK) player.activate(surface, link, event);
          }
          // [LAW:locality-or-seam] The binding in the key gives a changed
          // action a new element, which is how the player refuses a press
          // that went down on the action it replaced.
          return (
            <button
              key={JSON.stringify(["action", keys[x], binding(part), enabled])}
              disabled={!enabled}
              type="button"
              style={style}
              title={link.description}
              aria-label={link.label || link.description}
              data-action={action ?? undefined}
              onClick={follow}
              onAuxClick={(event) => {
                if (event.button === 1) follow(event);
              }}
              onContextMenu={follow}
            >
              {content}
            </button>
          );
        }
        return content && <span key={keys[x]}>{content}</span>;
      })}
    </div>
  );
}

// [LAW:locality-or-seam] The window's effect and the motion layer's light
// run on the page's display clock, or on one a test moves by hand.
export function Bar({ surface, player, clock }: Props & { clock?: AnimationClock }) {
  const { display, cells, visible } = surface;
  const pick = useContext(Picker);
  const settled = useSettled(player);
  const [highlight, mark] = useState("");
  const bar = useRef<HTMLDivElement>(null);
  const wake = useRef<HTMLCanvasElement>(null);
  // [LAW:single-enforcer] Resolve pointer and keyboard focus together.
  // A menu can move under a stationary pointer without a leave event.
  function hover() {
    const button =
      bar.current?.querySelector<HTMLElement>("button[data-action]:enabled:hover:not([inert] *)") ??
      bar.current?.querySelector<HTMLElement>("button[data-action]:enabled:focus-visible:not([inert] *)");
    player.hover(surface, button?.dataset.action ?? null);
  }
  useLayoutEffect(hover, [surface, pick, settled]);
  const picking = !!pick;
  const trail = !!display.window && !picking;
  useLayoutEffect(() => {
    if (!trail) return;
    return mountPrismWake(window, wake.current!, bar.current!);
  }, [trail]);
  useLayoutEffect(() => {
    if (!cells && display.current()) display.commit();
  }, [display, cells]);
  // A reading can change without ending the hover. Release the last one.
  const leave = useEffectEvent(() => player.hover(surface, null));
  useLayoutEffect(() => () => leave(), [player, display.lifetime, picking]);
  // [LAW:one-source-of-truth] Spans change only when React commits, and any
  // commit can replace some (a button's key carries its availability). So
  // every commit hands the spans it left to the painter and the clock.
  const inked = useRef<InkedBar>(null);
  useLayoutEffect(() => {
    // A surface with cells is drawn by xterm and renders no ink spans. The
    // hit map gives cells only to a windowless display, which has no motion.
    if (cells) return;
    inked.current = inkedBar(bar.current!);
    paintWindow(inked.current, display, player);
  });
  useLayoutEffect(() => animateWindow(clock ?? window, () => inked.current!, display, player), [clock, display, player]);
  const lines: readonly (readonly Part[])[] = pick ? display.fragments : display.lines;
  useWindowPreview(trail && !cells && display.current() ? display.lifetime : undefined, display.window?.preview, () => ({
    bar: bar.current!,
    rows: windowRows(display),
  }));
  const runs = useMemo(
    () => lines.slice(0, visible).flatMap((line) => line.flatMap((part) => part.runs)),
    [lines, visible],
  );
  const keys = useKeys(
    lines.map((line) => {
      const anchor = line.find((cell) => cell.link || cell.reading);
      return anchor ? identity(anchor) : "";
    }),
  );
  return (
    <div
      ref={bar}
      onPointerMove={hover}
      onPointerLeave={hover}
      onFocus={hover}
      onBlur={hover}
      className={pick ? "bar picking" : "bar"}
      aria-label={pick ? "Choose a segment" : "Interactive statusline"}
      role="group"
    >
      {lines.map((line, y) => (
        <Line clipped={y >= visible} key={keys[y]} {...{ surface, line, player, highlight, mark, settled }} />
      ))}
      {trail && <canvas ref={wake} className="prism-wake" aria-hidden="true" />}
      {display.window && <MotionLayer surface="page" runs={runs} lifetime={display.lifetime} clock={clock} />}
    </div>
  );
}
