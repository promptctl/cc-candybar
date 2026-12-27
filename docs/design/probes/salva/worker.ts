import { Playback } from "../../../../packages/motion/src/playback";
import { ready, Tank, hz } from "./tank";
import { trace } from "./continuation";

self.onmessage = async ({ data }) => {
  try {
    await ready();
    const playback = Playback.restore(data.state, Tank.open, hz, 1000);
    try {
      self.postMessage(trace(playback, data.scenario, 1000));
    } finally {
      playback.current.dispose();
    }
  } catch (error) {
    self.postMessage({ error: String(error) });
  }
};
