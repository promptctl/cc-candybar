import type { WorldState } from "../facts/world-state.js";
import type {
  EventInput,
  RendererOutput,
} from "../renderer-interface/interface.js";
import {
  confirmedUntil,
  pollsRetired,
} from "../renderer-interface/poll-validity.js";
import type { CheckedRenderRequest } from "../renderer-interface/request-context.js";
import type { Readings, Tick } from "../utils/instant.js";
import type { SessionId } from "./foundations/session-id.js";
import type { Heard, HeardPresent } from "./heard-frames.js";

type Context = Extract<EventInput["event"], { kind: "context" }>;
export type PollFrame = Pick<
  HeardPresent,
  "frame" | "displayedEvents" | "trouble"
>;
type Entry =
  | Context
  | { kind: "drawn"; source: Context; present: HeardPresent; at: number }
  | {
      kind: "confirmed";
      key: string;
      world: WorldState;
      frame: PollFrame;
      at: number;
      until: number;
    };

// The checked request is wire data. The client budget belongs to this
// connection alone. All hook fields, including user-defined ones, can draw.
function keyOf({
  deadline: _deadline,
  ...drawn
}: CheckedRenderRequest): string {
  return JSON.stringify(drawn);
}

// [LAW:no-ambient-temporal-coupling] One slot per session per renderer.
// Context, draw and receipt can interleave with any other input. Each stage
// may advance only its own predecessor. Forgetting it cancels late fills.
export class PollFrames {
  private readonly entries = new Map<SessionId, Entry>();
  private wake: Tick | null = null;

  forget(session: SessionId | null): void {
    if (session === null) this.entries.clear();
    else this.entries.delete(session);
  }

  current(
    req: CheckedRenderRequest,
    world: WorldState,
    now: Readings,
  ): PollFrame | undefined {
    const entry = this.entries.get(world.session);
    if (
      entry?.kind === "confirmed" &&
      entry.world === world &&
      now.at >= entry.at &&
      now.at < entry.until &&
      (this.wake === null || now.tick < this.wake) &&
      entry.key === keyOf(req)
    )
      return entry.frame;
    this.forget(world.session);
    return undefined;
  }

  sending(input: EventInput, session: SessionId | null): void {
    for (const id of input.released) this.forget(id);
    for (const { session: id } of input.handed) this.forget(id);
    if (this.wake !== null && input.tick >= this.wake) this.forget(null);
    const { event } = input;
    switch (event.kind) {
      case "context":
        this.entries.set(event.context.sighting.sessionId, event);
        return;
      case "stats":
      case "debug":
      case "request":
      case "effect-done":
        return;
      default:
        this.forget(session);
    }
  }

  answered({ event, at }: EventInput, output: Heard<RendererOutput>): void {
    this.wake = output.wake;
    if (output.kind === "threw" || pollsRetired(output.record)) {
      this.forget(null);
      return;
    }
    for (const { key } of output.stored) this.forget(key);
    for (const { session } of output.frames) this.forget(session);
    if (event.kind === "request") {
      const session = event.context.sighting.sessionId;
      const source = this.entries.get(session);
      this.forget(session);
      if (source?.kind !== "context" || source.context !== event.context)
        return;
      const present = output.effects.find(
        (e): e is HeardPresent =>
          e.kind === "present" &&
          e.session === session &&
          e.request === event.id,
      );
      if (present)
        this.entries.set(session, { kind: "drawn", source, present, at });
    } else if (event.kind === "effect-done" && event.session !== null) {
      const prior = this.entries.get(event.session);
      this.forget(event.session);
      if (
        prior?.kind !== "drawn" ||
        prior.present.id !== event.of ||
        event.outcome.kind !== "ok"
      )
        return;
      const until = confirmedUntil(output.record);
      if (until === undefined) return;
      const { frame, trouble, displayedEvents } = prior.present;
      this.entries.set(event.session, {
        kind: "confirmed",
        key: keyOf(prior.source.context),
        world: prior.source.worldState,
        frame: { frame, trouble, displayedEvents },
        at: prior.at,
        until: Math.min(frame.nextChange ?? Infinity, until),
      });
    }
  }
}
