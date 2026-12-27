import {
  frameSamples,
  type FrameReading,
} from "../../packages/motion/example/frame-samples";

test("one slow frame contributes its full latency and elapsed time to FPS", () => {
  const readings: FrameReading[] = [];
  const graph = frameSamples((reading) => readings.push(reading));
  graph.frame(0);
  graph.frame(16);
  graph.frame(32);
  graph.frame(532);
  expect(readings).toEqual([{ fps: 3000 / 532, peakMs: 500 }]);
  graph.frame(552);
  graph.pause();
  expect(readings[1]).toEqual({ fps: 50, peakMs: 20 });
});

test("finishing short runs keeps their samples and excludes time at rest", () => {
  const readings: FrameReading[] = [];
  const graph = frameSamples((reading) => readings.push(reading));
  graph.frame(100, 1);
  graph.frame(112, 1);
  graph.frame(125, 2);
  graph.pause();
  graph.frame(800, 2);
  graph.frame(5000, 3);
  graph.frame(5050, 4);
  graph.pause();
  expect(readings).toEqual([
    { fps: 40, peakMs: 25 },
    { fps: 20, peakMs: 50 },
  ]);
});
