import { placementSeedOf } from "../../src/config/layout-ops";
import { PollFrames } from "../../src/daemon/poll-frames";
import { renderFailedFrame } from "../../src/render/frame";
import {
  sessionOfEvent,
  type EffectId,
  type Event,
  type RequestId,
} from "../../src/renderer-interface/interface";
import { pollUntil } from "../../src/renderer-interface/poll-validity";
import type { Instant, Tick } from "../../src/utils/instant";
import {
  contextOf,
  READ,
  snapshotOf,
  worldStateOf,
} from "../helpers/main-renderer";
import { NO_TROUBLE } from "../helpers/renderers";

const context = contextOf("idle");
const session = context.sighting.sessionId;
const worldState = worldStateOf(session);
const request = 1 as RequestId;
const id = 2 as EffectId;
const drew = { kind: "request", id: request, context } as const;
const taken = {
  kind: "effect-done",
  session,
  of: id,
  outcome: { kind: "ok" },
} as const;

function draw(nextChange = Infinity) {
  const polls = new PollFrames();
  const send = (event: Event, until?: number) => {
    const input = {
      kind: "event",
      event,
      ...READ,
      released: [],
      handed: [],
    } as const;
    polls.sending(input, sessionOfEvent(event));
    polls.answered(input, {
      kind: "answered",
      effects:
        event.kind === "request"
          ? [
              {
                kind: "present",
                session,
                request,
                surface: "statusline",
                id,
                frame: { ...renderFailedFrame("original"), nextChange },
                trouble: NO_TROUBLE,
                displayedEvents: [],
              },
            ]
          : [],
      wake: 10 as Tick,
      subscriptions: {
        configs: [],
        configSelections: [],
        sources: {},
        managedFolders: [],
        lanes: {},
      },
      record: until === undefined ? [] : [pollUntil(until)],
      stored: [],
      frames: [],
    });
  };
  send({ kind: "context", context, worldState });
  send(drew);
  return { send, polls };
}

function confirmed(nextChange = Infinity) {
  const drawing = draw(nextChange);
  drawing.send(taken, READ.at + 20);
  return drawing;
}

test("a new client budget can reuse a confirmed draw up to its first changing instant", () => {
  const { polls } = confirmed(READ.at + 5);
  expect(
    polls.current(
      { ...context, deadline: { kind: "stated", at: 100 } },
      worldState,
      READ,
    ),
  ).toBeDefined();
  expect(
    polls.current(context, worldState, {
      ...READ,
      at: (READ.at + 5) as Instant,
    }),
  ).toBeUndefined();
  expect(
    confirmed().polls.current(context, worldState, {
      ...READ,
      tick: 10 as Tick,
    }),
  ).toBeUndefined();
  expect(
    confirmed().polls.current(context, worldState, {
      ...READ,
      at: (READ.at + 20) as Instant,
    }),
  ).toBeUndefined();
});

test("a different terminal, hook value, or world needs a new draw", () => {
  expect(
    confirmed().polls.current(
      { ...context, hints: { ...context.hints, termCols: 51 } },
      worldState,
      READ,
    ),
  ).toBeUndefined();
  expect(
    confirmed().polls.current(
      {
        ...context,
        sighting: {
          ...context.sighting,
          fields: { ...context.sighting.fields, custom: "changed" },
        },
      },
      worldState,
      READ,
    ),
  ).toBeUndefined();
  expect(
    confirmed().polls.current(
      context,
      { ...worldState, stampFailure: "failed" },
      READ,
    ),
  ).toBeUndefined();
});

const changes: Event[] = [
  { kind: "config", origin: context.requested, config: snapshotOf("{}") },
  {
    kind: "click",
    context: null,
    placementSeed: placementSeedOf("test"),
    click: { scope: "session", verb: "dispatch", session, steps: [] },
  },
  { kind: "session-config", session, text: "{}" },
  { kind: "world-state", worldState },
  { kind: "session-removed", session },
  { kind: "retire", session },
  { kind: "viewers", viewers: {} },
  { kind: "context", context: { ...context }, worldState },
];

test.each(changes)(
  "$kind ends a confirmed frame and prevents a late receipt restoring it",
  (event) => {
    const ready = confirmed();
    ready.send(event);
    expect(ready.polls.current(context, worldState, READ)).toBeUndefined();
    const late = draw();
    late.send(event);
    late.send(taken, Infinity);
    expect(late.polls.current(context, worldState, READ)).toBeUndefined();
  },
);

test("a refused or discarded layout never becomes reusable", () => {
  const lost = draw();
  lost.send(
    { ...taken, outcome: { kind: "failed", reason: "closed" } },
    Infinity,
  );
  expect(lost.polls.current(context, worldState, READ)).toBeUndefined();
  const discarded = draw();
  discarded.send(taken);
  expect(discarded.polls.current(context, worldState, READ)).toBeUndefined();
});
