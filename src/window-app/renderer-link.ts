import {
  WINDOW_GESTURES,
  type PanelPaint,
  type PanelView,
  type WindowEngine,
} from "../bar-window/page-engine.js";
import type { SwitchAnimation } from "../config/animation-settings.js";
import { frameDeadline } from "../render/frame-deadline.js";
import type { PaintWarning } from "../render/paint-failure.js";
import { WINDOW_FPS } from "../render/encodings.js";
import { partKey, partOf, type Part } from "../render/part.js";
import type { Hover } from "../click/gesture.js";

type Press = Parameters<PanelView["target"]>[0];
type Query =
  | { kind: "paint-failed"; session: string; warning: PaintWarning }
  | { kind: "height"; session: string }
  | { kind: "view"; session: string; pointer: Hover }
  | { kind: "sample"; id: number; atMs: number }
  | { kind: "commit"; id: number }
  | { kind: "release"; id: number }
  | { kind: "press"; id: number; press: Press }
  | { kind: "watch"; sessions: readonly string[] };
interface Change {
  session: string;
  leaving?: SwitchAnimation;
}
type Link = (text: string) => Promise<string>;

// [LAW:locality-or-seam] Private to the renderer and its panel bundle.
// A symbol is lost over JSON, and an indefinite hold crosses as null.
type Run = PanelPaint["rows"][number]["runs"][number];
interface Picture {
  rows: Array<{
    role: PanelPaint["rows"][number]["role"];
    runs: Array<Run & { part?: Part }>;
  }>;
  nextChangeMs: number | null;
}
// These facts belong to the fitted view. Samples can repaint it without
// replaying a transition or changing which destination a press belongs to.
const presentationOf = (view: PanelView) => ({
  sampledAt: view.sampledAt,
  menu: view.menu,
  preview: view.preview,
  transitions: view.transitions,
  switchAnimation: view.switchAnimation,
  startupSeed: view.startupSeed,
});
interface View extends Picture {
  id: number;
  presentation: ReturnType<typeof presentationOf>;
  sampled: boolean;
}
const picture = (frame: PanelPaint): Picture => ({
  rows: frame.rows.map(({ role, runs }) => ({
    role,
    runs: runs.map((run) => ({ ...run, part: partOf(run) })),
  })),
  nextChangeMs:
    frame.nextChangeMs === Infinity ? null : frameDeadline(frame.nextChangeMs),
});
function paint({ rows, nextChangeMs }: Picture): PanelPaint {
  for (const row of rows)
    for (const run of row.runs)
      if (run.part) Object.assign(run, { [partKey]: run.part });
  return { rows, nextChangeMs: nextChangeMs ?? Infinity };
}

// A quarter second spans the observed 100 ms GC pause, with half the
// buffer still available when the next refill is requested.
const LEAD_MS = 250;
const FRAME_MS = 1000 / WINDOW_FPS;
// Zero means continuous motion. A positive hold, however short, can
// end with a different template and different action targets.
const paintHold = (ms: number) => (ms === 0 ? FRAME_MS : ms);
interface TimedPaint {
  atMs: number;
  picture: Picture;
}

// [LAW:one-source-of-truth] Only the fitted scene knows how long its text
// and targets are valid. Stop at its first refusal, even mid-batch.
function upcoming(view: PanelView, atMs: number) {
  const frames: TimedPaint[] = [];
  if (view.canvas.kind !== "sampled") return frames;
  const end = atMs + LEAD_MS;
  while (atMs < end && frames.length < Math.ceil(LEAD_MS / FRAME_MS)) {
    const next = view.canvas.sample(atMs);
    if (!next) break;
    frames.push({ atMs, picture: picture(next) });
    atMs += paintHold(next.nextChangeMs);
  }
  return frames;
}

// [LAW:types-are-the-program] Each operation fixes the shape returned from
// the paired owner. Neither page negotiates with any other bundle version.
interface Replies {
  "paint-failed": null;
  height: number;
  view: View;
  commit: null;
  release: boolean;
  press: string | null;
  sample: TimedPaint[];
  watch: null;
}

export function serveViews(
  engine: WindowEngine,
  watch: (sessions: readonly string[]) => void,
) {
  const views = new Map<number, PanelView>();
  let sequence = 0;
  function answer(query: Query): Replies[Query["kind"]] {
    if (query.kind === "paint-failed") {
      engine.paintFailed(query.session, query.warning);
      return null;
    }
    if (query.kind === "height")
      return engine.height(query.session, {
        gestures: WINDOW_GESTURES,
        hover: null,
      });
    if (query.kind === "view") {
      const view = engine.view(query.session, {
        gestures: WINDOW_GESTURES,
        ...query.pointer,
      });
      const id = ++sequence;
      const reply: View = {
        ...picture(view),
        id,
        presentation: presentationOf(view),
        sampled: view.canvas.kind === "sampled",
      };
      views.set(id, view);
      return reply;
    }
    if (query.kind === "release") return views.delete(query.id);
    if (query.kind === "watch") {
      watch(query.sessions);
      return null;
    }
    const view = views.get(query.id);
    if (!view) throw new Error(`No live panel view ${query.id}`);
    switch (query.kind) {
      case "press":
        view.commit("press");
        return view.target(query.press) ?? null;
      case "commit":
        view.commit("presentation");
        return null;
      case "sample":
        return upcoming(view, query.atMs);
    }
  }
  return (text: string) => JSON.stringify(answer(JSON.parse(text)));
}

// Keep only the newest debt per session while the opener is busy, including
// a cancellation when a newer selection has retired the departure.
// [LAW:no-ambient-temporal-coupling] A change crosses to the opener only for
// a session the opener listens to (`listeners`). A listener's first read must
// be posted after its declaration, which the helper's in-order relay then
// delivers first, so a change dropped before the declaration arrives is one
// that read already holds.
export function changesTo(send: Link, warn: (reason: string) => void) {
  const pending = new Map<string, Change>();
  let watched: ReadonlySet<string> = new Set();
  let busy = false;
  async function drain() {
    busy = true;
    while (pending.size) {
      const text = JSON.stringify([...pending.values()]);
      pending.clear();
      try {
        await send(text);
      } catch (error) {
        warn(`Panel changes failed: ${String(error)}`);
      }
    }
    busy = false;
  }
  return {
    changed(session: string, leaving?: SwitchAnimation) {
      if (!watched.has(session)) return;
      pending.set(session, { session, leaving });
      if (!busy) drain().catch((error) => warn(String(error)));
    },
    watch(sessions: readonly string[]) {
      watched = new Set(sessions);
      for (const session of pending.keys())
        if (!watched.has(session)) pending.delete(session);
    },
  };
}
type Listener = (leaving?: SwitchAnimation) => void;

// [LAW:one-source-of-truth] Who on the opener page listens to each session.
// Every change of the set is declared whole. The helper relays one page's
// messages in order, so a listener's declaration reaches the renderer thread
// before its first read does.
export function listeners(declare: (sessions: string[]) => void) {
  const table = new Map<string, Set<{ change: Listener }>>();
  return {
    listen(session: string, change: Listener) {
      const reading = table.get(session) ?? new Set();
      // A stop removes only its own registration, and a repeated stop finds
      // nothing, so it cannot end a later listener's watch.
      const entry = { change };
      reading.add(entry);
      if (!table.has(session)) {
        table.set(session, reading);
        declare([...table.keys()]);
      }
      return () => {
        if (!reading.delete(entry) || reading.size) return;
        table.delete(session);
        declare([...table.keys()]);
      };
    },
    changed(session: string, leaving?: SwitchAnimation) {
      for (const { change } of table.get(session) ?? []) change(leaving);
    },
  };
}

export function receiveChanges(
  changed: (session: string, leaving?: SwitchAnimation) => void,
) {
  return (text: string) => {
    for (const { session, leaving } of JSON.parse(text) as Change[])
      changed(session, leaving);
    return "";
  };
}

export type DescribeControl = (
  at: Press["at"],
) =>
  | { kind: "action"; label: string; title: string }
  | { kind: "inspect"; name: string; label: string; select(): void }
  | null;

export interface DisplayView extends Omit<PanelView, "target" | "commit"> {
  readonly describe?: DescribeControl;
  commit(presentation?: "presentation" | "covered"): void;
  activate(press: Press): Promise<string | undefined>;
  release(): void;
}

export function remoteViews(
  send: Link,
  now: () => number,
  warn: (reason: string) => void,
) {
  const ask = async <Q extends Query>(query: Q): Promise<Replies[Q["kind"]]> =>
    JSON.parse(await send(JSON.stringify(query)));
  const report = (error: unknown) =>
    warn(`Panel view failed: ${String(error)}`);
  return {
    watch: (sessions: readonly string[]) => ask({ kind: "watch", sessions }),
    paintFailed: (session: string, warning: PaintWarning) =>
      ask({ kind: "paint-failed", session, warning }),
    height: (session: string) => ask({ kind: "height", session }),
    async view(session: string, pointer: Hover): Promise<DisplayView> {
      const reply = await ask({ kind: "view", session, pointer });
      const { id, presentation } = reply;
      const first = paint(reply);
      const nextChangeMs = paintHold(first.nextChangeMs);
      let released = false;
      let committed = false;
      let busy = false;
      let until = presentation.sampledAt + nextChangeMs;
      let ended = false;
      const queue: Array<{ at: number; frame: PanelPaint }> = [];
      // [LAW:no-ambient-temporal-coupling] The two performance clocks have
      // different origins. Query and display each sample at the same absolute
      // instant, regardless of how long delivery took in either direction.
      async function fill() {
        busy = true;
        try {
          const batch = await ask({ kind: "sample", id, atMs: until });
          if (released) return;
          for (const item of batch) {
            const frame = paint(item.picture);
            queue.push({ at: item.atMs, frame });
            // Cadence can skip intermediate paints, never extend the last
            // picture past the scene's own deadline.
            until = item.atMs + paintHold(frame.nextChangeMs);
          }
          ended = !batch.length;
        } finally {
          busy = false;
        }
      }
      function refill() {
        if (busy || ended || released || !Number.isFinite(until)) return;
        // Prefetch the next picture even across a long first hold.
        if (queue.length > 1 && until - now() > LEAD_MS / 2) return;
        fill().catch(report);
      }
      return {
        ...first,
        ...presentation,
        nextChangeMs,
        canvas: reply.sampled
          ? {
              kind: "sampled",
              sample() {
                const at = now();
                while (queue.length > 1 && queue[1]!.at <= at) queue.shift();
                if (released || at >= until) return undefined;
                refill();
                const head = queue[0];
                if (!head || head.at > at)
                  return {
                    rows: first.rows,
                    nextChangeMs: (head?.at ?? until) - at,
                  };
                return {
                  rows: head.frame.rows,
                  nextChangeMs: Math.max(0, (queue[1]?.at ?? until) - at),
                };
              },
            }
          : { kind: "still" },
        commit(presentation) {
          // Acceptance consumes the view's shown events once. If a full
          // transition owns the bar, its frames need no sampled pictures.
          if (!committed) {
            committed = true;
            ask({ kind: "commit", id }).catch(report);
          }
          if (presentation !== "covered" && reply.sampled) refill();
        },
        async activate(press) {
          return (await ask({ kind: "press", id, press })) ?? undefined;
        },
        release() {
          released = true;
          queue.length = 0;
          void ask({ kind: "release", id }).catch(report);
        },
      };
    },
  };
}
