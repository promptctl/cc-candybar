import { useContext, useEffectEvent, useLayoutEffect, useRef, useState } from "react";
import { embedPanel } from "./panel";
import { terminalLink } from "./terminal-link";
import { pointerFeedback } from "../../src/render/pointer-facts";
import type { MouseEvent } from "react";
import type { Cell, Fragment } from "../guide-api";
import { useKeys } from "../../src/window-app/rows";
import { binding, type BarSurface } from "./controls";
import { Picker } from "./inspect";
import type { HitMap } from "./grid";
import type { Player } from "./player";

type Part = Cell & Fragment;

function identity(part: Part) {
  return (
    part.reading?.key ?? part.runs[0]?.action ?? part.link?.url ?? part.runs.map((run) => run.text).join("")
  );
}

interface Props {
  surface: HitMap & { renderer: "juiced" };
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
}: Props & {
  line: readonly Part[];
  clipped: boolean;
  highlight: string;
  mark: (key: string) => void;
}) {
  const pick = useContext(Picker);
  const boxes = surface.cells.boxes;
  const leaveControl = (event: React.PointerEvent) => player.leaveControl(event.pointerId);
  // A held click cannot cross from one action to the next (Stop → Undo).
  // Reuse a positional slot only while it still represents the same action.
  const keys = useKeys(line.map(identity));
  return (
    <div className="line" data-row="" inert={clipped}>
      {line.map((part, x) => {
        const { link, reading, runs } = part;
        const style = boxes?.get(part);
        const enabled = !clipped;
        if (!style?.width) return null;
        if (pick && reading) {
          const { key, name, id } = reading;
          return (
            <button
              key={JSON.stringify(["inspect", keys[x], key, enabled])}
              onPointerLeave={leaveControl}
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
            />
          );
        }
        if (!pick && link) {
          const action = runs[0]?.action ?? null;
          function follow(event: MouseEvent<HTMLButtonElement>) {
            if (!link) return;
            const target = terminalLink(link, { button: event.button, ctrl: event.ctrlKey, alt: event.altKey, shift: event.shiftKey });
            if (!target) return;
            event.preventDefault();
            player.activate(surface, target, event);
          }
          // [LAW:locality-or-seam] The binding in the key gives a changed
          // action a new element, which is how the player refuses a press
          // that went down on the action it replaced.
          return (
            <button
              key={JSON.stringify(["action", keys[x], binding(part), enabled])}
              onPointerLeave={leaveControl}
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
            />
          );
        }
        return null;
      })}
    </div>
  );
}

// Only the terminal needs an overlay. xterm already painted its ANSI cells.
function TerminalControls({ surface, player }: Props) {
  const { display, visible } = surface;
  const pick = useContext(Picker);
  const [highlight, mark] = useState("");
  const bar = useRef<HTMLDivElement>(null);

  // [LAW:single-enforcer] Resolve pointer and keyboard focus together.
  // A menu can move under a stationary pointer without a leave event.
  const enabled = "button:enabled:not([inert],[inert] *)";
  function hover(button = bar.current?.querySelector<HTMLButtonElement>(enabled + ":hover")) {
    const target = button ?? bar.current?.querySelector<HTMLElement>(enabled + "[data-action]:focus-visible");
    const pointer = {
      hover: target?.dataset.action ?? null,
      mouseDown: !!button && player.holding(button),
    };
    const prior = bar.current?.querySelector<HTMLElement>("[data-pointer-feedback]");
    if (prior && prior !== button) delete prior.dataset.pointerFeedback;
    const feedback = pointerFeedback(pointer);
    if (button && button.dataset.pointerFeedback !== feedback) button.dataset.pointerFeedback = feedback;
    player.hover(surface, pointer);
  }
  useLayoutEffect(hover, [surface, pick]);
  const picking = !!pick;
  // A reading can change without ending the hover. Release the last one.
  const leave = useEffectEvent(() => {
    bar.current?.querySelector("[data-pointer-feedback]")?.removeAttribute("data-pointer-feedback");
    player.hover(surface, { hover: null });
  });
  useLayoutEffect(() => {
    window.addEventListener("blur", leave);
    return () => {
      window.removeEventListener("blur", leave);
      leave();
    };
  }, [player, display.lifetime, picking]);
  const lines: readonly (readonly Part[])[] = pick ? display.fragments : display.lines;
  const keys = useKeys(
    lines.map((line) => {
      const anchor = line.find((cell) => cell.link || cell.reading);
      return anchor ? identity(anchor) : "";
    }),
  );
  return (
    <div
      ref={bar}
      onPointerDown={(event) => hover((event.target as Element).closest<HTMLButtonElement>(enabled))}
      onPointerUp={(event) => hover(event.pointerType === "touch" ? null : undefined)}
      onPointerCancel={() => hover(null)}
      onPointerOver={() => hover()}
      onPointerMove={() => hover()}
      onPointerLeave={() => hover(null)}
      onFocus={() => hover()}
      onBlur={() => hover()}
      className={pick ? "bar picking" : "bar"}
      aria-label={pick ? "Choose a segment" : "Interactive statusline"}
      role="group"
    >
      {lines.map((line, y) => (
        <Line clipped={y >= visible} key={keys[y]} {...{ surface, line, player, highlight, mark }} />
      ))}
    </div>
  );
}

export function Bar({ surface, player, speed = 1 }: {
  surface: BarSurface | null;
  player: Player;
  speed?: number;
}) {
  const picker = useContext(Picker);
  const frame = useRef<HTMLIFrameElement>(null);
  const host = useRef<ReturnType<typeof embedPanel> | null>(null);
  useLayoutEffect(() => {
    const panel = embedPanel(frame.current!, player);
    host.current = panel;
    return () => panel.dispose();
  }, [player]);
  useLayoutEffect(() => host.current!.present(surface, picker, speed));
  return <>
    <iframe ref={frame} className="candybar" title="Interactive statusline" />
    {surface?.cells && surface.visible > 0 && <TerminalControls surface={surface} player={player} />}
  </>;
}
