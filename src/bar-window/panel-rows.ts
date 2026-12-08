import { ColorSpec } from "@promptctl/rich-js";
import type { WireFrame } from "../render/frame.js";
import type { PanelFrame } from "./panel-protocol.js";

function color(
  value: string | undefined,
  background: boolean,
): string | undefined {
  return value === undefined
    ? undefined
    : ColorSpec.parse(value).getTruecolor(undefined, !background).hex;
}

export function panelRows<Link>(
  frame: Pick<WireFrame<Link>, "rows">,
  actionOf?: (link: Link) => string | undefined,
): PanelFrame["rows"] {
  return frame.rows.map((row) => ({
    role: row.kind,
    runs: row.runs.map((run) => ({
      text: run.text,
      fg: color(run.fg, false),
      bg: color(run.bg, true),
      attrs: run.attrs,
      underline: run.underline,
      underlineColor: color(run.underlineColor, false),
      clickable: run.link !== undefined,
      action:
        run.region?.name ??
        (run.link === undefined ? undefined : actionOf?.(run.link)),
    })),
  }));
}
