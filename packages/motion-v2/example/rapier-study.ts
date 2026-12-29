import { landing, floor } from "./rapier-landing.js";
import { ring } from "./marked-cut.js";
import { pictures } from "./pictures.js";
import { pair } from "./rapier-pair.js";
import { playback } from "./host.js";
import { result } from "./result.js";
export { impacts } from "./rapier-pair.js";

export function study(
  fork: Parameters<typeof landing>[0],
  start: number,
  ink: string,
) {
  const part = ring(ink);
  const { world, state, id, base, frame, retire, strike } = landing(fork, part);
  const control = playback(world.time, start);
  const outline = {
    contours: part.region.contours.map((loop) =>
      loop.map((p) => frame.metres(p)),
    ),
    mark: frame.metres(part.mark),
    ink: part.ink,
    span: { width: 11, height: 10 },
  };
  return {
    ...pictures(world, state, pair(id, base)),
    ...control,
    shapes: [outline, floor] as const,
    strike: control.input(() => result(strike())),
    withdraw: control.input(() => result(retire())),
    dispose() {
      result(world.dispose());
    },
  };
}
