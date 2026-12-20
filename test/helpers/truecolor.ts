import { ColorSpec, type ColorRgba } from "@promptctl/rich-js";

/**
 * A run's colour as the terminal shows it: at 256 colours the cube or grey
 * entry, at ansi the sixteen rich-js assumes.
 * [LAW:no-silent-failure] An unset colour and `default` are the terminal's own,
 * which no theme names, and rich-js would read `default` as white.
 */
export const truecolorOf = (color: string | undefined): ColorRgba => {
  if (color === undefined || color === "default") {
    throw new Error(
      `a colour the terminal owns has no RGB to measure, got ${color}`,
    );
  }
  return ColorSpec.parse(color).getTruecolor();
};
