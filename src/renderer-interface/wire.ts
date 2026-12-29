// The renderer interface as lines: what the host and a renderer in another
// process say to each other, one JSON value per line over the renderer's
// stdio. Both ends are pure over a `send` and the lines heard, so the same
// code runs over a pipe in a test as over a process's stdio.
//
// [LAW:one-type-per-behavior] One transport over the one interface: the host
// holds a `TimedRenderer` on either side of a process. A turn is timed in
// the renderer's process,
// around its answer, and its time crosses with its output.

import type { Failure } from "../daemon/foundations/verb-error.js";
import { compareStructural } from "mobx";
import type { MemorySizes } from "../daemon/foundations/memory-limit.js";
import {
  CrossedFailure,
  rendererFailureOf,
} from "../daemon/foundations/verb-error.js";
import {
  type RendererBoot,
  type RendererOutput,
  type Subscriptions,
  type EventInput,
  type Timed,
  type TimedRenderer,
} from "./interface.js";
import { readHostLine, readRendererLine } from "./wire-parse.generated.js";
import { lineOf, WireUnread } from "./wire-read.js";

// [LAW:parse-dont-validate] The one read of a line each side hears: the
// parse generated from these types (./wire-parse.generated.ts). No version
// stands in for it: a peer from another build is read for what it sends, and
// a line that is not what its type says is refused with where and why.
export const hostLineOf = lineOf(readHostLine);
export const rendererLineOf = lineOf(readRendererLine);

// [LAW:single-enforcer] The number of a line its receiver could not read,
// where it has one: an ask is answered by its number even when the rest of
// it is not this build's, so whoever asked hears why.
function numberOf(text: string): number | null {
  try {
    const n: unknown = (JSON.parse(text) as { n?: unknown } | null)?.n;
    return Number.isSafeInteger(n) ? (n as number) : null;
  } catch {
    return null;
  }
}

type Answer = Timed<RendererOutput>;
type WireAnswer<T extends Answer = Answer> = T extends Answer
  ? Omit<T, "subscriptions"> & { readonly subscriptions?: Subscriptions }
  : never;

export type HostLine =
  | { readonly kind: "boot"; readonly boot: RendererBoot }
  | {
      readonly kind: "input";
      readonly n: number;
      readonly input: EventInput;
    }
  // [LAW:single-enforcer] The supervisor's one check that the renderer's loop turns:
  // answered outside any turn, with what the process holds of memory.
  | { readonly kind: "ping"; readonly n: number }
  // A breach's heap snapshot, streamed back for the host to write.
  | { readonly kind: "heap-snapshot"; readonly n: number };

export type RendererLine =
  // The boot answered: the renderer is built, or why it is not.
  | {
      readonly kind: "started";
      readonly settingsTransactions?: true;
      readonly settingsReels?: true;
      readonly juicedStartup?: true;
    }
  | { readonly kind: "refused"; readonly failure: Failure }
  | {
      readonly kind: "output";
      readonly n: number;
      readonly output: WireAnswer;
    }
  // An input whose answer rejected: nothing of its turn is taken, so the
  // host's caller hears it as the turn's failure.
  | { readonly kind: "rejected"; readonly n: number; readonly failure: Failure }
  | {
      readonly kind: "ping";
      readonly n: number;
      readonly usage: MemorySizes | null;
    }
  // [LAW:effects-at-boundaries] A heap snapshot's next piece of text, which
  // the host writes: the renderer process opens no file.
  | { readonly kind: "heap-chunk"; readonly n: number; readonly chunk: string }
  // The snapshot's end: every chunk sent, or why the rest was not.
  | {
      readonly kind: "heap-snapshot";
      readonly n: number;
      readonly taken:
        | { readonly kind: "ok" }
        | { readonly kind: "failed"; readonly failure: Failure };
    };

// [LAW:single-enforcer] One splitter for a stream of lines: each chunk is
// scanned once, and a last line with no newline is heard at the end.
export function lineSplitter(heard: (line: string) => void): {
  readonly push: (chunk: string) => void;
  readonly end: () => void;
} {
  let rest = "";
  return {
    push: (chunk) => {
      let from = 0;
      let at = chunk.indexOf("\n");
      while (at !== -1) {
        const line = rest + chunk.slice(from, at);
        rest = "";
        heard(line);
        from = at + 1;
        at = chunk.indexOf("\n", from);
      }
      rest += chunk.slice(from);
    },
    end: () => {
      if (rest === "") return;
      const line = rest;
      rest = "";
      heard(line);
    },
  };
}

// The renderer as the host holds it over lines: `renderer` sends each input
// and resolves with its output; `heard` takes every line the renderer says;
// `ended` rejects whatever is still owed, with why.
export interface RendererOverLines {
  readonly renderer: TimedRenderer;
  readonly ping: () => Promise<MemorySizes | null>;
  // Settles once the snapshot has ended, each chunk handed to `write` as it
  // came.
  readonly heapSnapshot: (write: (chunk: string) => void) => Promise<void>;
  readonly heard: (line: RendererLine) => void;
  readonly ended: (why: Error) => ReadonlyArray<{
    readonly n: number;
    readonly input: EventInput;
  }>;
}

export function rendererOverLines(deps: {
  readonly send: (line: HostLine) => void;
  // A line the host could not take.
  readonly fault: (message: string) => void;
}): RendererOverLines {
  const { send } = deps;
  // What each line sent is owed, by its number: what was asked, and how its
  // answer settles it.
  const owed = new Map<
    number,
    {
      readonly what: string;
      readonly input?: EventInput;
      readonly settle: (line: RendererLine) => boolean;
      readonly fail: (why: Error) => void;
    }
  >();
  // Where each snapshot being streamed writes its chunks, until it settles.
  const chunks = new Map<number, (chunk: string) => void>();
  // [LAW:single-enforcer] One declaration per pipe. A replacement process
  // starts with none, even when it needs the same facts as its predecessor.
  let subscriptions: Subscriptions | undefined;
  const hold = (next: Subscriptions): Subscriptions => {
    if (subscriptions === undefined) return (subscriptions = next);
    const sources = compareStructural(subscriptions.sources, next.sources)
      ? subscriptions.sources
      : next.sources;
    const lanes = compareStructural(subscriptions.lanes, next.lanes)
      ? subscriptions.lanes
      : next.lanes;
    const configs = compareStructural(subscriptions.configs, next.configs)
      ? subscriptions.configs
      : next.configs;
    const managedFolders = compareStructural(
      subscriptions.managedFolders,
      next.managedFolders,
    )
      ? subscriptions.managedFolders
      : next.managedFolders;
    const configSelections = compareStructural(
      subscriptions.configSelections,
      next.configSelections,
    )
      ? subscriptions.configSelections
      : next.configSelections;
    if (
      configSelections !== subscriptions.configSelections ||
      sources !== subscriptions.sources ||
      lanes !== subscriptions.lanes ||
      configs !== subscriptions.configs ||
      managedFolders !== subscriptions.managedFolders
    )
      subscriptions = {
        sources,
        lanes,
        configs,
        managedFolders,
        configSelections,
      };
    return subscriptions;
  };
  const received = (output: WireAnswer): Answer | null => {
    const declared =
      output.subscriptions === undefined
        ? subscriptions
        : hold(output.subscriptions);
    return declared === undefined
      ? null
      : { ...output, subscriptions: declared };
  };
  let next = 0;
  let gone: Error | null = null;
  const owe = <T>(
    what: string,
    line: (n: number) => HostLine,
    // Whether the line answers what was asked.
    settle: (
      line: RendererLine,
      resolve: (value: T) => void,
      reject: (why: Error) => void,
    ) => boolean,
    input?: EventInput,
  ): Promise<T> =>
    new Promise<T>((resolve, reject) => {
      if (gone !== null) {
        reject(gone);
        return;
      }
      const n = ++next;
      owed.set(n, {
        what,
        ...(input === undefined ? {} : { input }),
        settle: (heard) => settle(heard, resolve, reject),
        fail: reject,
      });
      send(line(n));
    });
  const answer = (input: EventInput) =>
    owe<Answer>(
      `${input.event.kind} input`,
      (n) => ({ kind: "input", n, input }),
      (heard, resolve, reject) => {
        if (heard.kind === "output") {
          const output = received(heard.output);
          if (output === null)
            reject(
              new Error("renderer reused subscriptions before declaring them"),
            );
          else resolve(output);
        } else if (heard.kind === "rejected")
          reject(new CrossedFailure(heard.failure));
        else return false;
        return true;
      },
      input,
    );

  const heard = (line: RendererLine): void => {
    // [LAW:no-silent-failure] A line a renderer said as it ended (its pipes
    // can close after its end) reaches nothing: what it would hold has no
    // owner left to release it, and what it answers was failed already.
    if (gone !== null) {
      deps.fault(
        `renderer sent ${line.kind} after termination (${gone.message})`,
      );
      return;
    }
    switch (line.kind) {
      case "heap-chunk": {
        const write = chunks.get(line.n);
        if (write === undefined) {
          deps.fault(`renderer sent a heap chunk ${line.n}, owed none`);
          return;
        }
        write(line.chunk);
        return;
      }
      case "output":
      case "rejected":
      case "ping":
      case "heap-snapshot": {
        const waiting = owed.get(line.n);
        if (waiting === undefined) {
          deps.fault(`renderer answered ${line.kind} ${line.n}, owed nothing`);
          return;
        }
        owed.delete(line.n);
        // [LAW:no-silent-failure] An answer of another kind than was asked
        // settles nothing: the ask fails, saying so, and a rejection with the
        // renderer's own reason, which names where it could not read the ask.
        if (!waiting.settle(line))
          waiting.fail(
            new Error(
              `renderer answered ${waiting.what} with ${line.kind}${line.kind === "rejected" ? `: ${line.failure.message}` : ""}`,
            ),
          );
        return;
      }
      case "started":
      case "refused":
        // [LAW:single-enforcer] A boot's answer is the supervisor's, which
        // hears it before it hands lines here.
        deps.fault(`renderer sent ${line.kind} after startup`);
        return;
    }
  };
  return {
    renderer: { answer },
    ping: () =>
      owe<MemorySizes | null>(
        "a ping",
        (n) => ({ kind: "ping", n }),
        (heard, resolve) => {
          if (heard.kind !== "ping") return false;
          resolve(heard.usage);
          return true;
        },
      ),
    heapSnapshot: (write) =>
      owe<void>(
        "a heap snapshot",
        (n) => {
          chunks.set(n, write);
          return { kind: "heap-snapshot", n };
        },
        (heard, resolve, reject) => {
          if (heard.kind !== "heap-snapshot") return false;
          chunks.delete(heard.n);
          if (heard.taken.kind === "ok") resolve();
          else reject(new CrossedFailure(heard.taken.failure));
          return true;
        },
      ),
    heard,
    ended: (why) => {
      gone ??= why;
      const waiting = [...owed];
      owed.clear();
      chunks.clear();
      const interrupted: Array<{ n: number; input: EventInput }> = [];
      for (const [n, each] of waiting) {
        each.fail(why);
        // The same pending table that settles the reply tells the host
        // which actual inputs had no answer. Pings and snapshots are neither.
        if (each.input !== undefined)
          interrupted.push({ n, input: each.input });
      }
      return interrupted;
    },
  };
}

// The renderer's side of the lines past its boot: each input answered by
// its output, and the host's reads of the process answered here, outside any
// turn.
export function serveRenderer(deps: {
  readonly renderer: TimedRenderer;
  readonly send: (line: RendererLine) => void;
  readonly memory: () => MemorySizes | null;
  // The process's heap as text, each piece handed to `chunk` in order.
  readonly heapSnapshot: (chunk: (text: string) => void) => Promise<void>;
  // A line this renderer cannot read that names no number to answer by:
  // nothing the host sends after it can be trusted to be what it says.
  readonly unreadable: (failure: Failure) => void;
}): (text: string) => void {
  const { renderer, send } = deps;
  let sent: Subscriptions | undefined;
  const answer = (
    n: number,
    { subscriptions, wake, ...rest }: Answer,
  ): void => {
    const updates = subscriptions === sent ? {} : { subscriptions };
    send({ kind: "output", n, output: { ...rest, wake, ...updates } });
    sent = subscriptions;
  };
  const served = (line: HostLine): void => {
    switch (line.kind) {
      case "input":
        // [LAW:no-silent-failure] An input whose answer rejected is answered
        // as that input's failure, never left to end the process.
        void renderer.answer(line.input).then(
          (output) => answer(line.n, output),
          (thrown: unknown) =>
            send({
              kind: "rejected",
              n: line.n,
              failure: rendererFailureOf(thrown),
            }),
        );
        return;
      case "ping":
        send({ kind: "ping", n: line.n, usage: deps.memory() });
        return;
      case "heap-snapshot": {
        const { n } = line;
        void deps
          .heapSnapshot((chunk) => send({ kind: "heap-chunk", n, chunk }))
          .then(
            () => send({ kind: "heap-snapshot", n, taken: { kind: "ok" } }),
            (thrown: unknown) =>
              send({
                kind: "heap-snapshot",
                n,
                taken: { kind: "failed", failure: rendererFailureOf(thrown) },
              }),
          );
        return;
      }
      case "boot":
        throw new Error("a second boot");
    }
  };
  // [LAW:parse-dont-validate] Each line is read where it lands. One this
  // build cannot read is answered by its number with the reason, so whoever
  // asked hears why, and the next line is served.
  return (text) => {
    let line: HostLine;
    try {
      line = hostLineOf(text);
    } catch (thrown) {
      if (!(thrown instanceof WireUnread)) throw thrown;
      const failure = rendererFailureOf(
        new Error(
          `this renderer cannot read what the daemon sent: ${thrown.message}`,
        ),
      );
      const n = numberOf(text);
      if (n === null) deps.unreadable(failure);
      else send({ kind: "rejected", n, failure });
      return;
    }
    served(line);
  };
}
