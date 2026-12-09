import { sampleFeedScene, type FeedScene } from "../../src/renderer/feed-scene";
import type { DrawnFrame } from "../../src/dsl/render";
import { instantOf } from "../../src/utils/instant";

const at = (seconds: number) => instantOf(new Date(seconds * 1000));

function scene(sampleUntil: number): FeedScene {
  const drawn = {
    at: at(0),
    cellBreaks: 3,
    frame: { rows: [], nextChange: at(50) },
    memory: { record: {}, motion: { kind: "none" } },
    sample: (when: number) =>
      when < at(sampleUntil)
        ? { rows: [], nextChange: at(50) }
        : undefined,
  } as unknown as DrawnFrame;
  return {
    inputs: Symbol("inputs"),
    viewInputs: [],
    at: at(0),
    renderer: "terminal",
    idle: null,
    fitsProjection: () => true,
    drawn,
  } as unknown as FeedScene;
}

describe("sampleFeedScene", () => {
  it("stops reusing the fitted rows when the sample's own window ends", () => {
    // The paint does not change until 50s, but the layout hold ends at 10s.
    expect(sampleFeedScene(scene(10), at(5), null, 30)).toBeDefined();
    expect(sampleFeedScene(scene(10), at(20), null, 30)).toBeUndefined();
  });

  it("carries the fitted layout's broken cells on a retained tick", () => {
    expect(sampleFeedScene(scene(10), at(5), null, 30)?.cellBreaks).toBe(3);
  });
});
