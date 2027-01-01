// One track calculation for paused sliders and live curve readings.
export function fill(input: HTMLInputElement) {
  const min = Number(input.min), span = Number(input.max) - min;
  input.style.setProperty("--pct", (span ? 100 * (input.valueAsNumber - min) / span : 0) + "%");
}
