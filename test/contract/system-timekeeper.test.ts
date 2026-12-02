import { systemTimekeeper } from "../../scripts/lib/system-clock";
import { timekeeperContract } from "./timekeeper.contract";

timekeeperContract(
  "the system timekeeper",
  () => ({
    clock: systemTimekeeper,
    settle: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  }),
  () => {
    jest.useFakeTimers();
    return {
      clock: systemTimekeeper,
      settle: async (ms) => { jest.advanceTimersByTime(ms); },
      restore: () => { jest.useRealTimers(); },
    };
  },
);
