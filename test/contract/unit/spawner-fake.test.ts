import {
  fakeSpawner,
  program,
} from "../../../src/proc/spawner-fake";
import { heldClock } from "../../helpers/held-clock";
import { spawnerContract, type Program } from "../spawner.contract";

import { turns } from "../../../scripts/lib/draw-fixtures/fake-launcher";

spawnerContract("the fake spawner", () => {
  const clock = heldClock(new Date(1_000_000));
  const spawner = fakeSpawner(clock);
  let made = 0;
  return {
    spawner,
    monotonic: clock.monotonic,
    realise: (behaviour): Program => {
      const bin = `fake-program-${made++}`;
      spawner.program(program(bin), behaviour);
      return { bin, args: [] };
    },
    missing: { bin: "fake-program-never-registered", args: [] },
    advance: async (ms) => {
      // Stream writes and EOF can arm a zero-delay exit on their next tick.
      await turns();
      clock.advance(ms);
      await turns();
      while (clock.advanceNext(clock.monotonic())) await turns();
    },
  };
});
