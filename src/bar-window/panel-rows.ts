import { motionKey, motionOf } from "./motion.js";
import { partKey, partOf } from "../render/part.js";
import { ColorSpec } from "@promptctl/rich-js";
import type { WireFrame } from "../render/frame.js";
import type { PanelFrame } from "./panel-protocol.js";

function color(
  value: string | undefined,
  background: boolean,
): string | undefined {
  // The renderer already emits opaque truecolor in the panel's exact format.
  // Avoid filling the parser's cache with every color of a moving gradient.
  if (value === undefined || /^#[0-9a-f]{6}$/.test(value)) return value;
  return ColorSpec.parse(value).getTruecolor(undefined, !background).hex;
}

export function panelRows<Link>(
  frame: Pick<WireFrame<Link>, "rows">,
  actionOf?: (link: Link) => string | undefined,
): PanelFrame["rows"] {
  return frame.rows.map((row) => ({
    role: row.kind,
    runs: row.runs.map((run) => ({
      [motionKey]: motionOf(run),
      [partKey]: partOf(run),
      text: run.text,
      fg: color(run.fg, false),
      bg: color(run.bg, true),
      // The frame omits an empty list; the panel always carries one.
      attrs: [...(run.attrs ?? [])],
      underline: run.underline,
      underlineColor: color(run.underlineColor, false),
      clickable: run.link !== undefined,
      action:
        run.region?.name ??
        (run.link === undefined ? undefined : actionOf?.(run.link)),
    })),
  }));
}
