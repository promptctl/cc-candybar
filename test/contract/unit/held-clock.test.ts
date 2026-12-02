import { timekeeperContract } from "../timekeeper.contract";
import { heldClock } from "../../helpers/held-clock";

// Letting the promises a fired timer resolved run their continuations.
const turns = async (): Promise<void> => {
  for (let i = 0; i < 5; i++) {
    await Promise.resolve();
  }
};

timekeeperContract("the held clock", () => {
  const clock = heldClock(new Date(1_000_000));
  return {
    clock,
    advance: clock.advance,
    settle: async (ms) => {
      clock.advance(ms);
      await turns();
    },
  };
});
