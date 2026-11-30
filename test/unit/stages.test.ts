// The stages of a slot as an event states them: nested turns under the name of
// why they ran, a stage that ran more than once as one field, and a clock that
// cannot be read as a stage of unknown time that stops nothing.

import {
  isStageField,
  stageFields,
  stagerOver,
} from "../../src/daemon/foundations/stages";
import type { Monotonic } from "../../src/time";

const taken = <Value>(_what: string, operation: () => Value): Value | null => {
  try {
    return operation();
  } catch {
    return null;
  }
};

describe("a slot's stager", () => {
  test("a nested turn's stages carry the name of why it ran, in the order the slot passed them", () => {
    let reading = 0;
    const { stager, stages } = stagerOver(
      { monotonic: () => ++reading as Monotonic },
      taken,
    );
    stager.add("turn", 4);
    stager.time("land", () => undefined);
    stager
      .under("done")
      .under("config")
      .time("stored", () => undefined);
    expect(stages()).toEqual([
      ["turn", 4],
      ["land", 1],
      ["done.config.stored", 1],
    ]);
  });

  test("a stage's work still runs, and its result returns, when the clock cannot be read", () => {
    const { stager, stages } = stagerOver(
      {
        monotonic: () => {
          throw new Error("no clock");
        },
      },
      taken,
    );
    expect(stager.time("discovery", () => "moved")).toBe("moved");
    expect(stages()).toEqual([["discovery", null]]);
  });

  test("a stage whose work throws is timed, and the throw goes on", () => {
    let reading = 0;
    const { stager, stages } = stagerOver(
      { monotonic: () => ++reading as Monotonic },
      taken,
    );
    expect(() =>
      stager.time("land", () => {
        throw new Error("the write failed");
      }),
    ).toThrow("the write failed");
    expect(stages()).toEqual([["land", 1]]);
  });
});

describe("stages as event fields", () => {
  test("a stage that ran more than once is one field, its times added and its runs counted", () => {
    expect(
      stageFields([
        ["turn", 3],
        ["done.turn", 0.04],
        ["done.turn", 0.04],
        ["done.turn", 0.04],
      ]),
    ).toEqual([
      ["turn", "3ms"],
      ["done.turn", "0.1ms"],
      ["done.turn.runs", "3"],
    ]);
  });

  test("a stage whose time is unknown is `-`, so is a total that includes one", () => {
    expect(
      stageFields([
        ["hop", null],
        ["done.hop", 2],
        ["done.hop", null],
      ]),
    ).toEqual([
      ["hop", "-"],
      ["done.hop", "-"],
      ["done.hop.runs", "2"],
    ]);
  });

  test("only a stage's own field names are stage fields", () => {
    expect(
      ["turn", "done.land", "subscribed.config.stored", "config.discovery"].map(
        isStageField,
      ),
    ).toEqual([true, true, true, true]);
    expect(
      ["took", "done.turn.runs", "mailbox", "queued", "stage.turn"].map(
        isStageField,
      ),
    ).toEqual([false, false, false, false, false]);
  });
});
