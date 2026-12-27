import { ready, Tank } from "./tank";
import { trace } from "./continuation";

self.onmessage = async ({ data }) => {
  try {
    await ready();
    const t = Tank.open(data.state);
    try {
      self.postMessage(trace(t, data.scenario));
    } finally {
      t.dispose();
    }
  } catch (error) {
    self.postMessage({ error: String(error) });
  }
};
