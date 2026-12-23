// [LAW:one-source-of-truth] The plugin's sends and the host's reading of them
// agree: every observation the hooks module can build, sent as its courier
// sends it, reads back as itself, and what the host cannot read it says.

import { parseObservation } from "../../../src/daemon/claude-observation";
import { Observer, type Sight } from "../../../plugin/hooks/observer";
import type { Observation } from "../../../plugin/hooks/observation";

// Every kind of sight, in an order that makes every kind of saying.
const SIGHTS: readonly Sight[] = [
  { kind: "window", focused: true },
  { kind: "conversation", id: "3f1c0a52-0000-4000-8000-000000000001" },
  { kind: "window", focused: false },
  { kind: "window", focused: true },
  { kind: "band", shown: false },
  { kind: "band", shown: true },
  { kind: "end", reason: "clear", id: "3f1c0a52-0000-4000-8000-000000000001" },
  { kind: "conversation", id: "3f1c0a52-0000-4000-8000-000000000002" },
  { kind: "end", reason: "prompt_input_exit", id: "x" },
];

describe("an observation on the wire", () => {
  it("reads back as what the plugin built, for every kind it builds", () => {
    const observer = new Observer(4242, "6c2b8a3e-copy");
    const sent = SIGHTS.map((s) => observer.see(s)).filter(
      (o): o is Observation => o !== null,
    );
    expect(new Set(sent.map((o) => o.said.kind))).toEqual(
      new Set(["present", "ended"]),
    );
    for (const observation of sent)
      expect(parseObservation(JSON.stringify(observation))).toEqual({
        ok: true,
        observation,
        unread: [],
      });
  });

  it("is taken from a newer plugin, naming the fields this build lacks", () => {
    const body = JSON.stringify({
      pid: 1,
      copy: "c",
      seq: 1,
      said: { kind: "present", focus: "blurred", conversation: null, rows: 3 },
      window: 7,
    });
    expect(parseObservation(body)).toMatchObject({
      ok: true,
      unread: ["window", "said.rows"],
    });
  });

  it.each([
    ["not JSON", "{", "not JSON"],
    ["a pid that is no process", '{"pid":0,"copy":"c","seq":1,"said":{"kind":"ended"}}', "pid"],
    ["a seq below one", '{"pid":1,"copy":"c","seq":0,"said":{"kind":"ended"}}', "seq"],
    [
      "a focus this build does not know",
      '{"pid":1,"copy":"c","seq":1,"said":{"kind":"present","focus":"half","conversation":null}}',
      "said.focus",
    ],
    ["a saying of another kind", '{"pid":1,"copy":"c","seq":1,"said":{"kind":"gone"}}', "said.kind"],
    [
      "a conversation that is no session id",
      '{"pid":1,"copy":"c","seq":1,"said":{"kind":"present","focus":"blurred","conversation":"a/b"}}',
      "said.conversation",
    ],
  ])("refuses %s, saying where", (_name, body, where) => {
    expect(parseObservation(body)).toEqual({
      ok: false,
      problem: expect.stringContaining(where),
    });
  });
});
