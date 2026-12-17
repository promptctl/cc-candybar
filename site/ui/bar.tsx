import { useMemo, useContext, useLayoutEffect, useRef, useState } from "react";
import { mountPrismWake } from "../../src/window-app/prism-wake";
import { motionOf } from "../../src/render/part";
import { MotionLayer } from "../../src/window-app/motion";
import { BUTTONS, MODIFIERS, gestureName, PLAIN_CLICK } from "../../src/click/gesture";
import type { MouseEvent } from "react";
import type { Cell, Display, Fragment } from "../guide-api";
import { styleOf, useKeys } from "../../src/window-app/rows";
import type { HitMap } from "./grid";
import { Picker } from "./inspect";
import { presentWindow } from "./presentation";
import type { Player } from "./player";

type Part = Cell & Fragment;
function identity(part: Part) {
  return (
    part.reading?.key ?? part.runs[0]?.action ?? part.link?.url ?? part.runs.map((run) => run.text).join("")
  );
}

interface Props {
  display: Display;
  player: Player;
  boxes?: NonNullable<HitMap["cells"]>["boxes"];
}

// [LAW:one-source-of-truth] The same controls handle touch, keyboard and
// inspection in every workflow. With xterm the glyphs are already painted.
function Line({
  display,
  line,
  player,
  boxes,
  clipped,
  highlight,
  mark,
}: Props & {
  line: readonly Part[];
  clipped: boolean;
  highlight: string;
  mark: (key: string) => void;
}) {
  const pick = useContext(Picker);
  // A held click cannot cross from one action to the next (Stop → Undo).
  // Reuse a positional slot only while it still represents the same action.
  const keys = useKeys(line.map(identity));
  return (
    <div className="line" data-row="" inert={clipped}>
      {line.map((part, x) => {
        const { link, reading, runs } = part;
        const style = boxes?.get(part);
        if (boxes && !style?.width) return null;
        const content = boxes
          ? null
          : runs.map((run, i) => (
              <span
                data-ink=""
                data-motion={motionOf(run)?.key}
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
              key={"inspect/" + keys[x] + "/" + key}
              type="button"
              style={style}
              data-pick={name}
              aria-label={"Inspect " + name + " · " + id + " · " + reading.value.trim()}
              className={highlight === key ? "highlight" : ""}
              onMouseEnter={() => mark(key)}
              onMouseLeave={() => mark("")}
              onFocus={() => mark(key)}
              onBlur={() => mark("")}
              onClick={() => display.current() && pick({ key, name, id })}
            >
              {content}
            </button>
          );
        }
        if (!pick && link) {
          const action = runs[0]?.action ?? null;
          function follow(event: MouseEvent) {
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
              player.follow(display, { ...link, url, internal: true });
            } else if (key === PLAIN_CLICK) player.follow(display, link);
          }
          return (
            <button
              key={JSON.stringify(["action", keys[x], identity(part), link.url, link.gestures])}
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

export function Bar({ display, player, boxes, visible = Infinity }: Props & { visible?: number }) {
  const pick = useContext(Picker);
  const [highlight, mark] = useState("");
  const bar = useRef<HTMLDivElement>(null);
  const wake = useRef<HTMLCanvasElement>(null);
  // [LAW:single-enforcer] Resolve pointer and keyboard focus together.
  // A menu can move under a stationary pointer without a leave event.
  function hover() {
    const button =
      bar.current?.querySelector<HTMLElement>("button[data-action]:hover:not([inert] *)") ??
      bar.current?.querySelector<HTMLElement>("button[data-action]:focus-visible");
    player.hover(button?.dataset.action ?? null);
  }
  useLayoutEffect(hover, [display, visible, pick]);
  const picking = !!pick;
  const trail = !!display.window && !picking;
  useLayoutEffect(() => {
    if (!trail) return;
    return mountPrismWake(window, wake.current!, bar.current!);
  }, [trail]);
  useLayoutEffect(() => {
    if (!boxes && display.current()) display.commit();
  }, [display, boxes]);
  useLayoutEffect(() => () => player.hover(null), [player, picking]);
  useLayoutEffect(() => {
    const view = display.window;
    if (!view) return;
    return presentWindow(bar.current!, view, player);
  }, [display, player, picking]);
  const lines: readonly (readonly Part[])[] = pick ? display.fragments : display.lines;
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
        <Line clipped={y >= visible} key={keys[y]} {...{ display, line, player, boxes, highlight, mark }} />
      ))}
      {trail && <canvas ref={wake} className="prism-wake" aria-hidden="true" />}
      {display.window && <MotionLayer surface="page" runs={runs} />}
    </div>
  );
}
