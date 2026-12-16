// The decor a test renders the closed bar under, by name — the values the
// render itself resolves a selection's names to (render.ts `drawDsl`'s decor).
import { floorOf } from "../../src/config/globals-fields";
import {
  FAN_SETTINGS,
  type FanSettings,
} from "../../src/themes/harmony-settings";
import {
  SHADES,
  variationFor,
  type Decor,
  type ShadeName,
  type VariationName,
} from "../../src/themes/decor";

const RESTING = Object.fromEntries(
  Object.entries(FAN_SETTINGS).map(([knob, { floor }]) => [knob, floor]),
) as FanSettings;
/** The harmony knobs at their floors: what a bar draws when nothing turns them. */
export const atRest = (): FanSettings => RESTING;

export const decorOf = (
  variation: VariationName = floorOf("variation"),
  shade: ShadeName = floorOf("shade"),
): Decor => ({
  variation: variationFor(variation, atRest),
  shade: SHADES[shade],
});

/** The decor a bar wears when nothing picks one: the defaults of both settings. */
export const DEFAULT_DECOR: Decor = decorOf();
