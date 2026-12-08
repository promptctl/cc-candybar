import type { CSSProperties } from "react";
import type { PanelFrame } from "../bar-window/panel-protocol.js";

type Run = PanelFrame["rows"][number]["runs"][number];

function styleOf(run: Run): CSSProperties {
  const attrs = run.attrs ?? [];
  const reverse = attrs.includes("reverse");
  const lines = [
    run.underline && "underline",
    attrs.includes("strike") && "line-through",
    attrs.includes("overline") && "overline",
  ].filter(Boolean);
  return {
    color: reverse ? run.bg || "Canvas" : run.fg || "CanvasText",
    backgroundColor: reverse ? run.fg || "CanvasText" : run.bg || "transparent",
    textDecorationLine: lines.join(" "),
    textDecorationStyle:
      run.underline === "single"
        ? "solid"
        : run.underline === "curly"
          ? "wavy"
          : run.underline,
    textDecorationColor: run.underline ? run.underlineColor : undefined,
  };
}

export function FrameRows({ rows }: Pick<PanelFrame, "rows">) {
  return rows.map((row, y) => (
    <div className="row" data-row={y} key={y}>
      {row.runs.map((run, x) => (
        <span
          key={x}
          data-run={x}
          data-action={run.action}
          role={run.clickable ? "button" : undefined}
          className={run.attrs?.join(" ")}
          style={styleOf(run)}
        >
          {run.text}
        </span>
      ))}
    </div>
  ));
}
