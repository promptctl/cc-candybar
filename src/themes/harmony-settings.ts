// The fan's authored values, used by config, session migration and rendering.
export const FAN_SETTINGS = {
  harmonySpread: { min: 5, max: 90, step: 5, floor: 40 },
  harmonyCount: { min: 2, max: 7, step: 1, floor: 3 },
  harmonyRun: { min: 2, max: 8, step: 1, floor: 3 },
} as const;
export type FanSettings = Readonly<Record<keyof typeof FAN_SETTINGS, number>>;
