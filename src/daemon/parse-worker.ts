// [LAW:single-enforcer] The daemon's one owner of node:worker_threads: the
// parse worker, which takes the transcript parse off the host's event loop.
// The host hands a renderer one input at a time, so every loop turn spent
// parsing is a turn no renderer round trip can take, and a restart's folds
// would hold every bar's tick behind them.

import type { TranscriptFormat } from "../utils/transcript-types.js";
import { Worker } from "node:worker_threads";
import { failed, ok, type Failed, type Ok } from "../utils/outcome";
import type { DaemonLogger } from "../utils/logger";
import type {
  TranscriptParser,
  TranscriptParserPort,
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
  // ends the worker, which fails that window's parse, instead of growing the
  // daemon's process past its memory limit.
  readonly heapMb: number;
}

type Parsed = Ok<ParsedLines> | Failed;

// [LAW:types-are-the-program] Why a worker ended: the daemon closed, which is
// its ordinary end, or it failed, and why.
type End =
  | { readonly kind: "closed" }
  | { readonly kind: "failed"; readonly reason: string };

const CLOSED: End = { kind: "closed" };
const CLOSED_REASON = "transcript parse: the daemon has closed";

// A parse posted to a worker: its window, kept until the parse is answered
// so a worker that ends before reaching it can be handed it again, and the
// caller's settle.
interface Posted {
  readonly bytes: ArrayBuffer;
  readonly format: TranscriptFormat;
  readonly settle: (parsed: Parsed) => void;
}

// One worker and the parses posted to it that it has not answered, in the
// order it answers them.
interface Live {
  readonly worker: Worker;
  readonly pending: Map<number, Posted>;
}

export function workerParserPort(
  options: ParseWorkerOptions,
): TranscriptParserPort {
  return ({ log }) => new WorkerParser(options, log);
}

function messageOf(thrown: unknown): string {
  return thrown instanceof Error ? thrown.message : String(thrown);
}

class WorkerParser implements TranscriptParser {
  // [LAW:no-shared-mutable-globals] This parser is the one owner of its
  // worker: started by the first parse after none is live, let go when it
  // ends or the daemon closes. A worker is live exactly while it is this
  // one, so every event after its end finds it gone and does nothing.
  private live: Live | null = null;
  private closed = false;
  private nextId = 0;

  constructor(
    private readonly options: ParseWorkerOptions,
    private readonly log: DaemonLogger,
  ) {}

  parse(bytes: ArrayBuffer, format: TranscriptFormat): Promise<Parsed> {
    return new Promise((settle) => this.post({ bytes, format, settle }));
  }

  async close(): Promise<void> {
    this.closed = true;
    const live = this.live;
    if (live === null) return;
    this.ended(live, CLOSED);
    await live.worker.terminate();
  }

  private post(posted: Posted): void {
    // [LAW:no-ambient-temporal-coupling] After the daemon's close nothing
    // starts, a worker included.
    if (this.closed) return posted.settle(failed(CLOSED_REASON, "parse"));
    // [LAW:no-silent-failure] A worker that cannot start, or a window it
    // cannot be posted, fails this parse with why, as a fold's parse.
    try {
      const live = (this.live ??= this.start());
      const id = this.nextId++;
      // Copied, not transferred: the window stays here until it is answered.
      // The dialect crosses as its id; the worker holds every dialect.
      live.worker.postMessage({
        id,
        bytes: posted.bytes,
        format: posted.format.id,
      } satisfies ParseRequest);
      // The reply comes on a later turn, so it finds its parse here.
      live.pending.set(id, posted);
    } catch (thrown) {
      posted.settle(
        failed(`transcript parse not posted: ${messageOf(thrown)}`, "parse"),
      );
    }
  }

  private start(): Live {
    const { script, heapMb } = this.options;
    const worker = new Worker(script, {
      eval: true,
      name: "transcript-parse",
      resourceLimits: { maxOldGenerationSizeMb: heapMb },
    });
    const live: Live = { worker, pending: new Map() };
    const failedWith = (reason: string) =>
      this.ended(live, { kind: "failed", reason });
    worker.on("message", (reply: ParseReply) => {
      // A reply can trail the worker's end, which already settled its parse.
      const posted = live.pending.get(reply.id);
      live.pending.delete(reply.id);
      posted?.settle(ok(reply.parsed));
    });
    // [LAW:no-silent-failure] An error with no listener would end the daemon;
    // here it ends the worker (an uncaught one already has), failing the
    // parse it was on, and the next parse starts another.
    worker.on("error", (error) => {
      failedWith(`transcript parse worker failed: ${error.message}`);
    });
    worker.on("messageerror", (error) => {
      failedWith(
        `transcript parse worker sent what cannot be read: ${error.message}`,
      );
      worker.terminate().catch((thrown: unknown) => {
        this.log(
          "warn",
          `transcript parse worker terminate failed: ${messageOf(thrown)}`,
        );
      });
    });
    worker.on("exit", (code) => {
      failedWith(`transcript parse worker exited with code ${code}`);
    });
    // The daemon's socket holds its loop open; the worker never does.
    worker.unref();
    this.log("info", `transcript parse worker started heapMb=${heapMb}`);
    return live;
  }

  // [LAW:single-enforcer] The one end of a worker: it stops being the live
  // one, and the parses it had not answered are settled. A close fails them
  // all, as the daemon's ordinary end. A failure is the window the worker was
  // on, the oldest unanswered, since it answers in order: that parse fails
  // with why, and the windows behind it go to the next worker, so a window
  // that ends a worker fails only its own fold.
  private ended(live: Live, end: End): void {
    if (this.live !== live) return;
    this.live = null;
    const [first, ...behind] = live.pending.values();
    live.pending.clear();
    switch (end.kind) {
      case "closed": {
        const unanswered = first === undefined ? [] : [first, ...behind];
        for (const { settle } of unanswered)
          settle(failed(CLOSED_REASON, "parse"));
        this.log(
          "info",
          `${CLOSED_REASON}; parses failed=${unanswered.length}`,
        );
        return;
      }
      case "failed":
        first?.settle(failed(end.reason, "parse"));
        for (const posted of behind) this.post(posted);
        this.log(
          "warn",
          `${end.reason}; parses failed=${first === undefined ? 0 : 1} reposted=${behind.length}`,
        );
        return;
    }
  }
}
