// Distance is measured in fitted row heights. A hit sends both light
// and movement across the physical gap, even to another line.
export type Response = (
  age: number,
  distance: number,
  direct: boolean,
) => {
  readonly shift: number;
  readonly light: number;
};

export const responseMs = { shift: 100, light: 860 } as const;

export function flash(age: number) {
  return age < responseMs.light ? Math.exp(-age / 158) : 0;
}
export function reflection(distance: number) {
  return 0.45 * Math.exp(-distance / 1.7);
}

export const light: Response = (age, distance, direct) => ({
  shift: 0,
  light: flash(age) * (direct ? 1 : reflection(distance)),
});

// [LAW:composability] Apply a single displacement to a lighting response.
// The live label stays readable at the peak, less than two pixels away.
export function withRecoil(illuminate: Response): Response {
  return (age, distance, direct) => {
    const lit = illuminate(age, distance, direct);
    if (age >= responseMs.shift) return lit;
    const shift = 1.7 * Math.sin((Math.PI * age) / responseMs.shift);
    return { ...lit, shift: shift * (direct ? 1 : reflection(distance)) };
  };
}

export const recoil = withRecoil(light);

// Multiple hits share a surface. Adding them would turn many nearby
// landings into a growing displacement and bleach the label.
export function strongest<T>(
  hits: readonly T[],
  sample: (hit: T) => ReturnType<Response>,
) {
  let shift = 0,
    light = 0;
  for (const hit of hits) {
    const next = sample(hit);
    if (Math.abs(next.shift) > Math.abs(shift)) shift = next.shift;
    light = Math.max(light, next.light);
  }
  return { shift, light };
}
