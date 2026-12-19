import { useMemo, useContext, useLayoutEffect, useRef, useState } from "react";
import { mountPrismWake } from "../../src/window-app/prism-wake";
import { bodyOf } from "../../src/render/part";
import { MotionLayer } from "../../src/window-app/motion";
import { useWindowPreview } from "../../src/window-app/preview";
import { BUTTONS, MODIFIERS, gestureName, PLAIN_CLICK } from "../../src/click/gesture";
import type { MouseEvent } from "react";
import type { Cell, Display, Fragment } from "../guide-api";
import { styleOf, useKeys } from "../../src/window-app/rows";
import type { HitMap } from "./grid";
import { available, binding, useSettled } from "./controls";
import { Picker } from "./inspect";
import { presentWindow, windowRows } from "./presentation";
import type { Player } from "./player";

type Part = Cell & Fragment;
function identity(part: Part) {
  return (
    part.reading?.key ?? part.runs[0]?.action ?? part.link?.url ?? part.runs.map((run) => run.text).join("")
  );
}

interface Props {
  owner: Pick<Display, "current">;
  player: Player;
  boxes?: NonNullable<HitMap["cells"]>["boxes"];
}

// [LAW:one-source-of-truth] The same controls handle touch, keyboard and
// inspection in every workflow. With xterm the glyphs are already painted.
function Line({
  owner,
  line,
  player,
  boxes,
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
              onClick={() => owner.current() && pick({ key, name, id })}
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
              player.follow(owner, { ...link, url, internal: true });
            } else if (key === PLAIN_CLICK) player.follow(owner, link);
          }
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

// [LAW:types-are-the-program] A terminal bar gets both its geometry and
// its input authority from one map. A standalone bar owns its own ink.
export function Bar(props: { player: Player } & ({ map: HitMap } | { display: Display })) {
  const { player } = props;
  const { owner, display, boxes, visible } = "map" in props
    ? { owner: props.map, display: props.map.display, boxes: props.map.cells?.boxes, visible: props.map.visible }
    : { owner: props.display, display: props.display, boxes: undefined, visible: Infinity };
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
    player.hover(owner, button?.dataset.action ?? null);
  }
  useLayoutEffect(hover, [owner, pick, settled]);
  const picking = !!pick;
  const trail = !!display.window && !picking;
  useLayoutEffect(() => {
    if (!trail) return;
    return mountPrismWake(window, wake.current!, bar.current!);
  }, [trail]);
  useLayoutEffect(() => {
    if (!boxes && display.current()) display.commit();
  }, [display, boxes]);
  useLayoutEffect(() => () => player.hover(display, null), [player, display.lifetime, picking]);
  useLayoutEffect(() => presentWindow(bar.current!, display, player), [display, player, picking]);
  const lines: readonly (readonly Part[])[] = pick ? display.fragments : display.lines;
  useWindowPreview(trail && !boxes && display.current() ? display.lifetime : undefined, display.window?.preview, () => ({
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
        <Line clipped={y >= visible} key={keys[y]} {...{ owner, line, player, boxes, highlight, mark, settled }} />
      ))}
      {trail && <canvas ref={wake} className="prism-wake" aria-hidden="true" />}
      {display.window && <MotionLayer surface="page" runs={runs} lifetime={display.lifetime} />}
    </div>
  );
}
