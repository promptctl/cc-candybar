import { Timeline } from "@promptctl/rich-js";
import {
  bindClock,
  drawTimeVariable,
  hearClockReads,
  timedAnswer,
} from "../../src/template-engine/engine";
import { instantOf } from "../../src/utils/instant";
import { disposeSymbol } from "../../src/utils/dispose-symbol";
import { SAMPLE_REGION } from "../../scripts/lib/draw-fixtures/sample-region.js";

const at = instantOf(new Date(0));

describe("the clock context", () => {
  // A kept globals rule settles outside any draw: a branch that reads no
  // clock answers, and one that reads it fails by name.
  test("a timed answer outside a draw answers when it reads no clock", () => {
    expect(timedAnswer(() => 1).value).toBe(1);
  });

  test("a clock read in a timed answer outside a draw throws", () => {
    expect(() =>
      timedAnswer(() => drawTimeVariable("15:04", SAMPLE_REGION)),
    ).toThrow(/outside a draw/);
  });

  test("replaying cached clock reads where nothing collects has no reader", () => {
    expect(() => hearClockReads({ validFrom: 0, validUntil: 5 })).not.toThrow();
    using draw = bindClock(at, Timeline.play(0));
    expect(draw.heard()).toBe(Infinity);
  });

  test("a timed answer inside a draw collects its own reads", () => {
    using draw = bindClock(at, Timeline.play(0));
    const { value, reads } = timedAnswer(() => {
      hearClockReads({ validFrom: 0, validUntil: 5 });
      return "x";
    });
    expect(value).toBe("x");
    expect(reads.validUntil).toBe(5);
    expect(draw.heard()).toBe(Infinity);
  });

  test("ending a draw inside an open timed answer throws", () => {
    const draw = bindClock(at, Timeline.play(0));
    expect(() => timedAnswer(() => draw[disposeSymbol]())).toThrow(
      /ended inside a timed answer/,
    );
    draw[disposeSymbol]();
    expect(() => drawTimeVariable("15:04", SAMPLE_REGION)).toThrow(
      /outside a draw/,
    );
  });
});
