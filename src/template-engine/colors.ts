// [LAW:single-enforcer] All per-segment bg/fg resolution flows through
// resolveSegmentColors. No second path; a second path would silently drift
// from the ordered pipeline this function owns.
//
// [LAW:no-ambient-temporal-coupling] That ordering — publish the segment's
// palette, resolve bg, publish bg, resolve fg, then hand the body its turn —
// is not incidental execution order that happens to work. It is the phase
// structure of a segment's color resolution, and this function is its one
// owner. Each phase's output is *published* into the active-segment record
// before the next phase runs, so a later template can read an earlier
// phase's result (`fg: '{{ contrastOn (bgOf) }}'`) and an earlier one
// cannot read a later one — it gets a message naming the phase instead.
//
// [LAW:dataflow-not-control-flow] Steps execute unconditionally; the option
// values (undefined template = no spec) are what decides the output, not
// whether steps run. An absent bg spec resolves to the region's tint; an
// absent fg resolves to the text the decoration pairs with that tint wherever
// the cell wears it, and to `textOn` of any other background the cell resolved
// to, in every region — so a Style always carries both colours.

import {
  Style,
  ColorSpec,
  resolveColorRef,
  ColorRefError,
} from "@promptctl/rich-js";
import type { ColorDepth, ColorRgba, Palette } from "@promptctl/rich-js";
import type { RichText } from "@promptctl/rich-js";
import type { Template } from "@promptctl/go-template-js";
import { evaluateTemplate } from "./engine.js";
import type { ActiveSegment } from "../render/active-segment.js";
import { textOn } from "../themes/decor.js";

// [LAW:one-source-of-truth] The one spelling of "this cell has no fill": a
// segment's `bg:` set to this word draws its text on the terminal's own
// ground, with no background of the cell's own. Every other `bg:` value is a
// colour reference, so this is the only word the resolver treats as the
// ABSENCE of a colour rather than a colour.
export const NO_FILL = "none";

// [LAW:one-source-of-truth] The stand-in for the terminal's own ground, which
// the detached daemon cannot see: the theme's `background`. A `NO_FILL` cell's
// `{{ bgOf }}` answers with it, and a placement fading in rises from it
// (brandon-effects-2gka.631).
export function groundOf(palette: Palette): ColorRgba {
  return resolveColorRef(palette, "background");
}

export class ColorSpecError extends Error {
  constructor(spec: string, role: "bg" | "fg", detail: string) {
    super(`Invalid ${role} color ${JSON.stringify(spec)}: ${detail}`);
    this.name = "ColorSpecError";
  }
}

/**
 * Resolve a segment's `bg:` and `fg:` templates into the Style that becomes
 * its baseStyle, publishing each phase's result into `active` — the segment's
 * published record — as it goes.
 *
 * A `bg:`/`fg:` field is a template evaluated to a **color reference** — a
 * palette variable name (`"surface-active"`) or a `#RRGGBB` literal. Since
 * rich-js's `resolveColorRef` accepts both and is idempotent, the plain
 * authoring form and a computed one take the identical path:
 *
 * ```json5
 * bg: "surface-active"                             // a name, evaluated as itself
 * bg: '{{ darken (color "surface-active") 1 }}'    // a computed literal
 * ```
 *
 * There is no "is this a name or a color" branch anywhere — one total
 * function over both. [LAW:dataflow-not-control-flow]
 *
 * A segment has a background unless its `bg:` is `NO_FILL`. `tint` is the
 * decorative one its region dealt it — a vocabulary entry on the bar, a band item under a trigger — the
 * floor every segment wears; an authored `bg:` states MEANING (a threshold's
 * `error`, a host's `warning`) and paints over it.
 * [LAW:dataflow-not-control-flow] The `bg?:` optionality already in the
 * segment type is the discriminator: no segment is asked whether it "looks
 * decorative", the absence of an authored spec IS the decorated case. The
 * foreground has the same kind of floor: an unauthored `fg:` on a cell that
 * wears its tint is the text its decoration pairs with it (the muted shade's
 * own role text, the pole on any other), and on any other background (an
 * authored threshold colour) the theme pole that reads better on it — floored
 * at TEXT_MIN_CONTRAST either way.
 * A filled cell paints its own background, so the terminal's own text cannot
 * be assumed to read on it: it measured 1.05:1 on the dark themes under a
 * light terminal and on the light themes under a dark one
 * (brandon-theme-picker-bgw.b2g). A `NO_FILL` cell is the converse: its text
 * lands on the terminal's ground, which the detached daemon cannot see, so an
 * unauthored `fg:` there is no colour at all — the terminal's own text on its
 * own ground is the one pair known to read. `bgOf` still answers with the
 * theme's `background`, the stand-in an authored `fg:` floors against.
 *
 * Styles are not this function's concern: they live upstream as WHICH palette
 * it is handed, so bg, fg, and the body all resolve from one palette and their
 * theme-designed relationships are preserved.
 */
export function resolveSegmentColors(
  active: ActiveSegment,
  drawnAt: ColorDepth,
  bgTemplate: Template<RichText> | undefined,
  fgTemplate: Template<RichText> | undefined,
  scope: object,
): Style {
  // Phase 0 — the record is already published (`openSegment`), so
  // `{{ color … }}` in the bg template, the fg template, and the body all read
  // its one palette. `bg` is still undefined: it is what phase 1 computes.
  const { palette, tint, text } = active;

  // Phase 1 — background: the authored spec, else the region's tint.
  const bgSpec = evalToPlainText(bgTemplate, scope);
  const filled = bgSpec !== NO_FILL;
  // [LAW:dataflow-not-control-flow] A fill-less cell still has a GROUND for
  // `bgOf`: the theme's own background, the stand-in for the terminal's that
  // an authored `fg:` floors against. The Style carries no `bgcolor`.
  const bgColor = !filled
    ? groundOf(palette)
    : bgSpec !== undefined
      ? resolveRef(palette, bgSpec, "bg")
      : tint;

  // Phase 2 — publish it, then foreground, which may now ask about it.
  active.bg = bgColor;
  const fgSpec = evalToPlainText(fgTemplate, scope);
  // An unauthored fg is chosen for the ground the cell paints: the text the
  // decoration pairs with its tint wherever the cell wears that tint — a
  // threshold resting on its calm arm included — and text chosen for any other
  // ground; on no fill the ground is the terminal's, and its own text is what
  // reads there.
  const chosen = (ground: ColorRgba): ColorRgba =>
    ground.hex === tint.hex ? text : textOn(palette, ground, drawnAt);
  const fgColor: ColorRgba | undefined =
    fgSpec !== undefined
      ? resolveRef(palette, fgSpec, "fg")
      : filled
        ? chosen(bgColor)
        : undefined;

  return new Style({
    ...(filled && { bgcolor: ColorSpec.fromRgba(bgColor) }),
    ...(fgColor !== undefined && { color: ColorSpec.fromRgba(fgColor) }),
  });
}

// Evaluate a template against scope and flatten all fragments to plain text.
// Returns undefined when no template is configured (no bg/fg override).
function evalToPlainText(
  template: Template<RichText> | undefined,
  scope: object,
): string | undefined {
  if (template === undefined) return undefined;
  return evaluateTemplate(template, scope)
    .map((f) => f.plain)
    .join("");
}

// [LAW:one-source-of-truth] The same rich-js checkpoint the `{{ color }}`
// template function crosses, so a reference that works in a body works in a
// `bg:` field and vice versa. Re-thrown with the field's role attached —
// rich-js knows the reference failed, only cc-candybar knows it came from a
// `fg:`. [LAW:no-silent-failure] never a substituted default: a broken color
// reference is a config bug, and the fix is the config.
function resolveRef(
  palette: Palette,
  ref: string,
  role: "bg" | "fg",
): ColorRgba {
  try {
    return resolveColorRef(palette, ref);
  } catch (e) {
    if (e instanceof ColorRefError)
      throw new ColorSpecError(ref, role, e.message);
    throw e;
  }
}
