// The knobs of the fan laid over every harmony scheme's points: their
// domains for the config and the bar's steppers, and their values for the
// render. A count of 1 is the plain scheme.
export const FAN_SETTINGS = {
  harmonySpread: { min: 5, max: 90, step: 5, floor: 40 },
  harmonyCount: { min: 1, max: 7, step: 1, floor: 3 },
  harmonyRun: { min: 2, max: 8, step: 1, floor: 3 },
} as const;
export type FanSettings = Readonly<Record<keyof typeof FAN_SETTINGS, number>>;
