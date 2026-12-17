import { motionOf } from "../render/part.js";
import { useLayoutEffect, useRef, type CSSProperties } from "react";
import { glyphs } from "./paint.js";
import {
  isUnderlined,
  runColors,
  type Glyph,
  type PanelRun,
} from "../render/picture.js";
import type { PanelPaint } from "../bar-window/page-engine.js";

// [LAW:effects-at-boundaries] Clear the previous background explicitly in
// both the fitted DOM and a later paint of the same span.
export function cssColors(run: Glyph["run"]) {
  const { color, backgroundColor } = runColors(run);
  return { color, backgroundColor: backgroundColor ?? "transparent" };
}

export function styleOf(run: Glyph["run"]): CSSProperties {
  const { attrs = [] } = run;
  const underlined = isUnderlined(run);
  const lines = [
    underlined && "underline",
    attrs.includes("strike") && "line-through",
    attrs.includes("overline") && "overline",
  ].filter(Boolean);
  return {
    ...cssColors(run),
    textDecorationLine: lines.join(" "),
    textDecorationStyle:
      run.underline === "single"
        ? "solid"
        : run.underline === "curly"
          ? "wavy"
          : run.underline,
    textDecorationColor: underlined ? run.underlineColor : undefined,
  };
}

interface Identity {
  signature: string;
  key: number;
}

// Match surviving siblings before allocating slots for new ones. A menu row
// inserted above the bar or an item inserted before a pressed run keeps the
// unchanged node alive. Changed labels can reuse a remaining positional slot.
export function useKeys(signatures: string[]): readonly number[] {
  const committed = useRef<readonly Identity[]>([]);
  const prior = committed.current;
  const groups = new Map<string, number[]>();
  for (const item of prior) {
    const group = groups.get(item.signature);
    if (group) group.push(item.key);
    else groups.set(item.signature, [item.key]);
  }
  const matched = signatures.map((signature) => groups.get(signature)?.shift());
  const used = new Set(matched);
  let next = prior.reduce((max, item) => Math.max(max, item.key + 1), 0);
  const current = signatures.map((signature, index) => {
    const positional = prior[index]?.key;
    const key =
      matched[index] ??
      (positional !== undefined && !used.has(positional) ? positional : next++);
    return { signature, key };
  });
  useLayoutEffect(() => {
    committed.current = current;
  });
  return current.map((item) => item.key);
}

function runIdentity(run: PanelRun): string {
  return run.action ? "action/" + run.action : "text/" + run.text;
}
function Row({
  row,
  y,
  paintable,
}: {
  row: PanelPaint["rows"][number];
  y: number;
  paintable: boolean;
}) {
  const keys = useKeys(row.runs.map(runIdentity));
  return (
    <div className="row" data-row={y}>
      {row.runs.map((run, x) => (
        <span
          key={keys[x]}
          data-run={x}
          data-motion={motionOf(run)?.key}
          data-action={run.action}
          role={run.clickable ? "button" : undefined}
          className={run.attrs.join(" ")}
          style={styleOf(run)}
        >
          {paintable ? (
            <span className="paint-ink">
              {glyphs(run.text).map(({ text, emoji, offset }) => (
                <span
                  className={emoji ? "paint-glyph paint-emoji" : "paint-glyph"}
                  key={offset}
                >
                  {text}
                </span>
              ))}
            </span>
          ) : (
            run.text
          )}
        </span>
      ))}
    </div>
  );
}

export function FrameRows({
  rows,
  paintable = false,
}: Pick<PanelPaint, "rows"> & { paintable?: boolean }) {
  const keys = useKeys(
    rows.map((row) => {
      if (row.role === "bar") return "bar";
      const anchor =
        row.runs.find((run) => /[\p{Letter}\p{Number}]/u.test(run.text)) ??
        row.runs.find((run) => run.action);
      return (row.role ?? "row") + "/" + (anchor ? runIdentity(anchor) : "");
    }),
  );
  return rows.map((row, y) => (
    <Row key={keys[y]} row={row} y={y} paintable={paintable} />
  ));
}
