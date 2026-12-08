// [LAW:single-enforcer] The daemon's one owner of node:worker_threads: the
// parse worker, which takes the transcript parse off the host's event loop.
// The host hands a renderer one input at a time, so every loop turn spent
// parsing is a turn no renderer round trip can take, and a restart's folds
// would hold every bar's tick behind them.

import { Worker } from "node:worker_threads";
import { failed, ok, type Failed, type Ok } from "../utils/outcome";
import type { DaemonLogger } from "../utils/logger";
import {
  parseFailure,
  type TranscriptParser,
  type TranscriptParserPort,
} from "../utils/transcript-parser";
import type {
  ParsedLines,
  ParseReply,
  ParseRequest,
} from "../utils/transcript-window";

export interface ParseWorkerOptions {
  // The code the worker evaluates (src/daemon/parse-worker-script.ts).
  readonly script: string;
  // The cap on the worker's old generation: a line too big to parse under it
  // ends the worker, which fails the parses in flight, instead of growing the
  // daemon's process past its memory limit.
  readonly heapMb: number;
}

type Parsed = Ok<ParsedLines> | Failed;

// One worker, the parses posted to it that it has not answered, and its end,
// which happens once however many of its events report it.
interface Live {
  readonly worker: Worker;
  readonly pending: Map<number, (parsed: Parsed) => void>;
  readonly end: (reason: string) => void;
}

export function workerParserPort(
  options: ParseWorkerOptions,
): TranscriptParserPort {
  return ({ log }) => new WorkerParser(options, log);
}

const CLOSED = "transcript parse: the daemon has closed";

class WorkerParser implements TranscriptParser {
  // [LAW:no-shared-mutable-globals] This parser is the one owner of its
  // worker: started by the first parse after none is live, let go when it
  // ends or the daemon closes.
  private live: Live | null = null;
  private closed = false;
  private nextId = 0;

  constructor(
    private readonly options: ParseWorkerOptions,
    private readonly log: DaemonLogger,
  ) {}

  parse(bytes: Uint8Array): Promise<Parsed> {
    // [LAW:no-ambient-temporal-coupling] After the daemon's close nothing
    // starts, a worker included.
    if (this.closed) return Promise.resolve(failed(CLOSED, "parse"));
    const live = (this.live ??= this.start());
    const id = this.nextId++;
    return new Promise((settle) => {
      live.pending.set(id, settle);
      const request: ParseRequest = { id, bytes };
      live.worker.postMessage(request, [bytes.buffer as ArrayBuffer]);
    });
  }

  async close(): Promise<void> {
    this.closed = true;
    const live = this.live;
    if (live === null) return;
    live.end(CLOSED);
    await live.worker.terminate();
  }

  private start(): Live {
    const { script, heapMb } = this.options;
    const worker = new Worker(script, {
      eval: true,
      name: "transcript-parse",
      resourceLimits: { maxOldGenerationSizeMb: heapMb },
    });
    let over = false;
    const live: Live = {
      worker,
      pending: new Map(),
      end: (reason) => {
        if (over) return;
        over = true;
        this.ended(live, reason);
      },
    };
    worker.on("message", (reply: ParseReply) => {
      // A reply can trail the worker's end, which already failed its parse.
      const settle = live.pending.get(reply.id);
      live.pending.delete(reply.id);
      settle?.(
        reply.kind === "parsed" ? ok(reply.parsed) : parseFailure(reply.reason),
      );
    });
    // [LAW:no-silent-failure] An error with no listener would end the daemon;
    // here it ends the worker (an uncaught one already has), failing what it
    // held, and the next parse starts another.
    worker.on("error", (error) => {
      live.end(`transcript parse worker failed: ${error.message}`);
    });
    worker.on("messageerror", (error) => {
      live.end(
        `transcript parse worker sent what cannot be read: ${error.message}`,
      );
      worker.terminate().catch((thrown: unknown) => {
        this.log(
          "warn",
          `transcript parse worker terminate failed: ${String(thrown)}`,
        );
      });
    });
    worker.on("exit", (code) => {
      live.end(`transcript parse worker exited with code ${code}`);
    });
    // The daemon's socket holds its loop open; the worker never does.
    worker.unref();
    this.log("info", `transcript parse worker started heapMb=${heapMb}`);
    return live;
  }

  // [LAW:single-enforcer] The one end of a worker: it stops being the live
  // one, and every parse it had not answered fails with why.
  private ended(live: Live, reason: string): void {
    if (this.live === live) this.live = null;
    const unanswered = [...live.pending.values()];
    live.pending.clear();
    for (const settle of unanswered) settle(failed(reason, "parse"));
    this.log(
      reason === CLOSED ? "info" : "warn",
      `${reason}; parses failed=${unanswered.length}`,
    );
  }
}
