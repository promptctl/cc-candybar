import type { Event, RequestId } from "../renderer-interface/interface.js";
import { roundMs, type Monotonic, type Timekeeper } from "../time.js";
import type { SessionId } from "./foundations/session-id.js";
import type { RendererName } from "./foundations/renderer-name.js";
import type { RendererMemoryPanel } from "./foundations/stats-snapshot.js";
import type { ClientDeadline } from "./foundations/request-deadline.js";
import { nothing } from "../utils/nothing.js";

export type InputKind = Event["kind"] | "recording";
export interface TurnTiming {
  queuedMs: number;
  turnMs: number | null;
  threadCpuMs?: number;
  hopMs: number | null;
}

interface Turn extends TurnTiming {
  readonly kind: InputKind;
  readonly session: SessionId | null;
  readonly start: Monotonic;
  landingMs: number | null;
  hostThreadCpuMs?: number;
  gapMs?: number;
  gapHostThreadCpuMs?: number;
}

// [LAW:nothing-unseen] Keep only numbers, kinds and session ids. A miss
// captures references to the turns in its wait, so the hop of the turn
// still blocking it becomes known even if the ring rolls over afterwards.
const HISTORY = 64;
export class MailboxHistory {
  private readonly queue: Partial<Record<InputKind, number>> = {};
  private readonly turns: Turn[] = [];
  private sequence = 0;
  private readonly stack: Array<{
    turn: Turn;
    nestedMs: number | null;
    cpu?: number | null;
  }> = [];
  private waitingSince?: { at: Monotonic; cpu?: number | null };

  constructor(
    readonly renderer: RendererName,
    private readonly hostCpuMs?: () => number | null,
  ) {}

  enqueue(kind: InputKind): () => void {
    this.queue[kind] = (this.queue[kind] ?? 0) + 1;
    return () => {
      if (--this.queue[kind]! === 0) delete this.queue[kind];
    };
  }

  // An expired command or a disconnected client can leave its slot before
  // it starts a turn. Stop the gap once that drains the mailbox.
  slotFinished(): void {
    if (this.waitingSince && this.queued === 0) this.waitingSince = undefined;
  }

  get queued(): number {
    return Object.values(this.queue).reduce((sum, count) => sum + count, 0);
  }

  begin(
    kind: InputKind,
    session: SessionId | null,
    queuedMs: number,
    start: Monotonic,
  ): Turn {
    const turn: Turn = {
      kind,
      session,
      queuedMs,
      start,
      turnMs: null,
      hopMs: null,
      landingMs: null,
    };
    const cpu = this.hostCpuMs?.();
    const waiting = this.waitingSince;
    if (waiting) {
      turn.gapMs = roundMs(start - waiting.at, 3);
      if (cpu != null && waiting.cpu != null)
        turn.gapHostThreadCpuMs = roundMs(cpu - waiting.cpu, 3);
      this.waitingSince = undefined;
    }
    this.turns[this.sequence++ % HISTORY] = turn;
    this.stack.push({ turn, nestedMs: 0, cpu });
    return turn;
  }

  // All host thread activity during the exchange, including work for other
  // sessions while the renderer was answering.
  answered(): void {
    const { turn, cpu } = this.stack.at(-1)!;
    const end = this.hostCpuMs?.();
    if (cpu != null && end != null)
      turn.hostThreadCpuMs = roundMs(end - cpu, 3);
  }

  // [LAW:one-source-of-truth] Config and effect turns can run inside a
  // landing. Charge their entire spans to them alone.
  end(at: Monotonic | null, landedFrom: Monotonic | null): void {
    const { turn, nestedMs } = this.stack.pop()!;
    if (at !== null && landedFrom !== null && nestedMs !== null)
      turn.landingMs = roundMs(at - landedFrom - nestedMs, 2);
    const parent = this.stack.at(-1);
    // Only count time between top-level turns when work was already queued.
    if (!parent && at !== null && this.queued > 0)
      this.waitingSince = { at, cpu: this.hostCpuMs?.() };
    if (parent && parent.nestedMs !== null)
      parent.nestedMs = at === null ? null : parent.nestedMs + at - turn.start;
  }

  watch() {
    const first = this.sequence;
    const active = this.stack.map(({ turn }) => turn);
    return () => {
      // A backlog causes many concurrent misses. Copy counts once per
      // kind, independent of how many clients are waiting for a turn.
      const queued = { ...this.queue };
      const since = Math.max(first, this.sequence - HISTORY);
      const turns = [...active];
      for (let i = since; i < this.sequence; i++)
        turns.push(this.turns[i % HISTORY]!);
      return { renderer: this.renderer, queued, turns, omitted: since - first };
    };
  }
}

type Snapshot = ReturnType<ReturnType<MailboxHistory["watch"]>>;

// [LAW:no-ambient-temporal-coupling] Freeze the evidence on the first
// deadline or peer loss. Only the eventual delivery says whether to write it.
// A context can change engines before the request enters its draw slot.
export class PollTrace {
  private readonly preparation: Array<{
    stage: string;
    elapsedMs: number;
    threadCpuMs: number | null;
  }> = [];

  private readonly waits: Snapshot[] = [];
  private current?: { mailbox: MailboxHistory; read: () => Snapshot };
  private loss?: { at: Monotonic; memory: RendererMemoryPanel | null };
  private readonly own: Array<
    TurnTiming & { renderer: RendererName; kind: Event["kind"] }
  > = [];
  private readonly cancel: () => void;

  constructor(
    private readonly clock: Pick<Timekeeper, "monotonic" | "after">,
    private readonly memoryOf: (name: RendererName) => RendererMemoryPanel,
    private readonly request: {
      id: RequestId;
      session: SessionId;
      arrival: number;
      deadline: ClientDeadline;
    },
    endsAt: number | null,
    private readonly threadCpuMs: () => number | null,
    private since: Monotonic,
    private cpu: number | null,
    private readonly lost?: AbortSignal,
  ) {
    lost?.addEventListener("abort", this.capture, { once: true });
    this.cancel =
      endsAt === null
        ? nothing
        : clock.after(
            "poll deadline snapshot",
            Math.max(0, endsAt - clock.monotonic()),
            this.capture,
          );
  }

  // [LAW:nothing-unseen] A late timer records when loss was noticed.
  // Keep the work leading up to dispatch even if it ended after that.
  prepared(
    stage: "checkpoint" | "checkout" | "admission" | "collector" | "reuse",
  ): void {
    const now = this.clock.monotonic();
    const cpu = this.threadCpuMs();
    this.preparation.push({
      stage,
      elapsedMs: roundMs(now - this.since, 3),
      // The thread may have served other sessions across the await.
      threadCpuMs:
        stage === "checkout" || cpu === null || this.cpu === null
          ? null
          : roundMs(cpu - this.cpu, 3),
    });
    this.since = now;
    this.cpu = cpu;
  }

  waiting(mailbox: MailboxHistory): void {
    if (this.loss || this.current?.mailbox === mailbox) return;
    if (this.current) this.waits.push(this.current.read());
    this.current = { mailbox, read: mailbox.watch() };
    if (this.lost?.aborted) this.capture();
  }

  took(
    renderer: RendererName,
    kind: Event["kind"],
    { queuedMs, turnMs, threadCpuMs, hopMs }: TurnTiming,
  ): void {
    this.own.push({ renderer, kind, queuedMs, turnMs, threadCpuMs, hopMs });
  }

  readonly capture = (): void => {
    if (this.loss) return;
    const at = this.clock.monotonic();
    const snapshot = this.current?.read();
    if (snapshot) this.waits.push(snapshot);
    this.loss = {
      at,
      memory: snapshot ? this.memoryOf(snapshot.renderer) : null,
    };
  };

  finish(
    reason: "timeout" | "hung-up" | null,
    write: (record: string) => void,
  ): void {
    this.cancel();
    this.lost?.removeEventListener("abort", this.capture);
    if (reason === null) return;
    this.capture();
    write(
      JSON.stringify({
        ...this.request,
        reason,
        ...this.loss,
        preparation: this.preparation,
        own: this.own,
        mailboxes: this.waits,
      }),
    );
  }
}
