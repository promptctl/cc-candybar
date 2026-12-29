import { bodyOf, partKey, partOf } from "../render/part.js";
import { hashUtf16 } from "../utils/seed.js";
import { ColorSpec } from "@promptctl/rich-js";
import type { Frame } from "../render/frame.js";
import type { PanelPaint } from "./page-engine.js";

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
  frame: Pick<Frame<Link>, "rows">,
  {
    actionOf,
    controls,
  }: {
    actionOf?: (link: Link) => string | undefined;
    controls?: boolean;
  } = {},
): PanelPaint["rows"] {
  return frame.rows.map((row) => ({
    role: row.kind,
    runs: row.runs.map((run) => ({
      [partKey]: partOf(run),
      text: run.text,
      fg: color(run.fg, false),
      bg: color(run.bg, true),
      // The frame omits an empty list; the panel always carries one.
      attrs: [...(run.attrs ?? [])],
      underline: run.underline,
      underlineColor: color(run.underlineColor, false),
      clickable: run.link !== undefined,
      // [LAW:one-source-of-truth] Carry a compact paint key for the actual
      // binding. Labels can change during a press, as can a command's
      // arguments without a change of label. Only the original frame owns
      // controls. Animation samples may split or combine their runs.
      binding:
        !controls || run.link === undefined
          ? undefined
          : hashUtf16(JSON.stringify([bodyOf(run), run.link, run.region])),
      action:
        run.region?.name ??
        (run.link === undefined ? undefined : actionOf?.(run.link)),
    })),
  }));
}
