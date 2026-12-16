import { Timeline } from "@promptctl/rich-js";
import {
  bindClock,
  createCcCandybarEngine,
  drawTimeVariable,
  hearClockReads,
  timedAnswer,
} from "../../src/template-engine/engine";
import { instantOf } from "../../src/utils/instant";
import { disposeSymbol } from "../../src/utils/dispose-symbol";
import { SAMPLE_REGION } from "../../scripts/lib/draw-fixtures/sample-region.js";
import { TEST_ENGINE } from "../helpers/test-engine";

const at = instantOf(new Date(0));

describe("the clock context", () => {
  test("a parsed template uses each draw's frame only in the animated branch", () => {
    const template = createCcCandybarEngine(TEST_ENGINE).parse(
      '{{ define "status" }}{{ frames 1 "a" 1 "b" }}{{ realtimeFrames 1 "x" 1 "y" }}{{ end }}' +
        '{{ if .active }}{{ include "status" . }}{{ else }}quiet{{ end }}',
    );
    const render = (active: boolean) =>
      template.evaluate({ active })
        .map((part) => part.plain)
        .join("");
    expect(render(false)).toBe("quiet");
    expect(() => render(true)).toThrow(
      /the clock was read outside a draw \(frame\)/,
    );
    const observe = (seconds: number) => {
      using draw = bindClock(
        instantOf(new Date(seconds * 1000)),
        Timeline.play(0, 2),
      );
      return render(true);
    };
    expect(observe(0)).toBe("ax");
    expect(observe(0.5)).toBe("bx");
    expect(observe(1)).toBe("ay");
    expect(() => render(true)).toThrow(/outside a draw \(frame\)/);
  });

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
