import {
  captureTick,
  type Local,
  type Reference,
  type Tick,
  type TimedEdit,
} from "@promptctl/candymotion";

export type CoilCurrent = -2 | 0 | 1 | 2;

export function appointCoil<W extends symbol>(
  draft: Pick<TimedEdit<W>, "queue">,
  current: Reference<W, CoilCurrent> | Local<Reference<W, CoilCurrent>>,
  start: Tick,
) {
  const { unit, value } = captureTick(start);
  const change = (offset: number, cause: string, amps: CoilCurrent) =>
    draft.queue({ unit, value: value + offset }, cause, current, () => amps);
  return [
    change(0, "Energize", 1),
    change(1, "Full current", 2),
    change(4, "Reverse", -2),
    change(5, "Switch off", 0),
  ] as const;
}
