import { useContext, useState } from "react";
import type { Cell, Display, Fragment } from "../guide-api";
import { styleOf, useKeys } from "../../src/window-app/rows";
import type { HitMap } from "./grid";
import { Picker } from "./inspect";
import type { Player } from "./player";

type Part = Cell & Fragment;
function identity(part: Part) {
  return (
    part.reading?.key ?? part.runs[0]?.action ?? part.link?.url ?? part.runs.map((run) => run.text).join("")
  );
}

interface Props {
  player: Player;
  boxes?: HitMap["boxes"];
}

// [LAW:one-source-of-truth] The same controls handle touch, keyboard and
// inspection in every workflow. With xterm the glyphs are already painted.
function Line({
  line,
  player,
  boxes,
  highlight,
  mark,
}: Props & {
  line: readonly Part[];
  highlight: string;
  mark: (key: string) => void;
}) {
  const pick = useContext(Picker);
  // A held click cannot cross from one action to the next (Stop → Undo).
  // Reuse a positional slot only while it still represents the same action.
  const keys = useKeys(line.map(identity));
  return (
    <div className="line">
      {line.map((part, x) => {
        const { link, reading, runs } = part;
        const style = boxes?.get(part);
        if (boxes && !style?.width) return null;
        const content = boxes
          ? null
          : runs.map((run, i) => (
              <span key={i} className={run.attrs.join(" ")} style={styleOf(run)}>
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
              title={name + " · " + id}
              aria-label={"Inspect " + name + " · " + id + " · " + reading.value.trim()}
              className={highlight === key ? "highlight" : ""}
              onMouseEnter={() => mark(key)}
              onMouseLeave={() => mark("")}
              onFocus={() => mark(key)}
              onBlur={() => mark("")}
              onClick={() => pick({ key, name, id })}
            >
              {content}
            </button>
          );
        }
        if (!pick && link)
          return (
            <button
              key={"action/" + keys[x] + "/" + identity(part)}
              type="button"
              style={style}
              title={link.description}
              aria-label={link.label || link.description}
              onClick={() => player.follow(link)}
            >
              {content}
            </button>
          );
        return content && <span key={keys[x]}>{content}</span>;
      })}
    </div>
  );
}

export function Bar({ display, player, boxes }: Props & { display: Display }) {
  const pick = useContext(Picker);
  const [highlight, mark] = useState("");
  const lines: readonly (readonly Part[])[] = pick ? display.fragments : display.lines;
  const keys = useKeys(
    lines.map((line) => {
      const anchor = line.find((cell) => cell.link || cell.reading);
      return anchor ? identity(anchor) : "";
    }),
  );
  return (
    <div
      className={pick ? "bar picking" : "bar"}
      aria-label={pick ? "Choose a segment" : "Interactive statusline"}
      role="group"
    >
      {lines.map((line, y) => (
        <Line key={keys[y]} {...{ line, player, boxes, highlight, mark }} />
      ))}
    </div>
  );
}
