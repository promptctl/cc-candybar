import { landing, floor } from "./rapier-landing.js";
import { ring } from "./marked-cut.js";
import { scene } from "./pictures.js";
import { pair, outline } from "./rapier-pair.js";

export { impacts } from "./rapier-pair.js";

export function study(
  fork: Parameters<typeof landing>[0],
  start: number,
  ink: string,
) {
  const part = ring(ink);
  const { world, state, id, base, frame, retire, strike } = landing(fork, part);
  const control = scene(world, start, state, pair(id, base));
  return {
    ...control,
    get shapes() {
      return [
        outline(part.region, part.mark, frame.metres, part.ink, {
          width: 11,
          height: 10,
        }),
        floor,
      ] as const;
    },
    strike: control.input(strike),
    withdraw: control.input(retire),
  };
}
