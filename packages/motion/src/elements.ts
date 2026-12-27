import { inscribeButton, type ButtonInk, type ButtonPaint } from "./button.js";
import { displayClock } from "./scheduler.js";
import {
  MotionError,
  failure,
  runAll,
  signal,
  type Clock,
  type Reading,
  type Stop,
} from "./contract.js";
import { rectangle } from "./geometry.js";
import {
  fitted,
  type Layout,
  type LayoutCommit,
  type Placement,
  type Member,
} from "./layout.js";
import { box } from "./measure.js";

type ActionIdentity = "stable" | Reading<number>;

export interface Elements<K> extends Layout<K> {
  /** Return this stop from a React 19 callback ref. */
  bind(key: K, button: HTMLButtonElement, action?: ActionIdentity): Stop;
  /** Publish after all refs and the host layout have committed. */
  commit(selection: string | null, ink?: ReadonlyMap<K, ButtonPaint>): void;
}

interface Button {
  readonly source: symbol;
  node: HTMLButtonElement;
  action: Reading<number>;
  stop?: Stop;
  drawing?: ButtonInk;
}

const stable: Reading<number> = {
  get: () => 0,
  subscribe: () => () => undefined,
};

function drawButton(
  host: NonNullable<ReturnType<typeof box>>,
  view: Window,
  record: Button,
  isBound: () => boolean,
  paint?: ButtonPaint,
): Placement | null {
  const { node, action } = record;
  const style = view.getComputedStyle(node);
  const rect = node.getBoundingClientRect();
  if (!rect.width || !rect.height || style.visibility !== "visible")
    return null;
  const { sizePx, originPx } = host.measure(rect);
  const [w, h] = sizePx;
  record.drawing = inscribeButton(
    node,
    style,
    host,
    originPx,
    sizePx,
    record.drawing,
    paint,
  );
  const { ink, lettering } = record.drawing;
  const generation = node.matches(":disabled") ? null : action.get();
  return {
    originPx,
    sizePx,
    ink,
    lettering,
    triangles: rectangle(0, 0, w, h),
    source: record.source,
    generation,
    actionAt: () =>
      generation === null || !isBound() || node.matches(":disabled")
        ? null
        : {
            row: 0,
            cell: 0,
            activate() {
              node.focus({ preventScroll: true });
              // A focus handler can unmount the node or change the action.
              if (isBound() && action.get() === generation) node.click();
            },
          },
  };
}

export function elements<K extends string>(
  root: HTMLElement,
  clock?: Clock,
): Elements<K> {
  const view = root.ownerDocument.defaultView;
  if (!view) throw new MotionError("The motion root needs a browser window");
  const feed = signal<LayoutCommit<K>>({ state: "pending" });
  const buttons = new Map<K, Button>();
  let selection: string | null | undefined;
  let ink: ReadonlyMap<K, ButtonPaint> | undefined;
  let revision = 0;
  let attempt = 0;
  let previous: ReturnType<typeof prepare> | undefined;
  let mount:
    | { state: "unmounted" }
    | { state: "mounted"; resize: ResizeObserver }
    | { state: "disposed" } = { state: "unmounted" };
  let queued = false;
  function ensureOpen() {
    if (mount.state === "disposed")
      throw new MotionError("Button layout is disposed");
  }

  function prepare(name: string) {
    const host = box(root);
    const placements = new Map<K, Member<Placement>>();
    // A keyed reorder keeps its callback refs. Paint in committed DOM
    // order even when none of those refs has changed.
    const ordered = [...buttons].sort(([, a], [, b]) =>
      a.node.compareDocumentPosition(b.node) &
      view!.Node.DOCUMENT_POSITION_FOLLOWING
        ? -1
        : 1,
    );
    for (const [key, button] of ordered) {
      if (!root.contains(button.node))
        throw new MotionError("A bound button left its layout");
      const bound = () =>
        buttons.get(key) === button && root.contains(button.node);
      const sheet = host
        ? drawButton(host, view!, button, bound, ink?.get(key))
        : null;
      placements.set(
        key,
        sheet ? { status: "fitted", sheet } : { status: "clipped" },
      );
    }
    return {
      selection: name,
      placements,
      width: host?.width,
      height: host?.height,
      scale: host?.scale,
    };
  }

  // Equal sizes alone cannot establish continuity. A reorder, a replacement
  // node, new ink or a new action all need a fresh accepted image.
  function unchanged(next: ReturnType<typeof prepare>) {
    const prior = previous;
    if (
      !prior ||
      prior.selection !== next.selection ||
      prior.width !== next.width ||
      prior.height !== next.height ||
      prior.scale !== next.scale ||
      prior.placements.size !== next.placements.size
    )
      return false;
    const before = prior.placements.entries();
    for (const [key, member] of next.placements) {
      const old = before.next().value!;
      if (old[0] !== key || old[1].status !== member.status) return false;
      if (member.status === "clipped" || old[1].status === "clipped") continue;
      const a = old[1].sheet,
        b = member.sheet;
      if (
        a.ink !== b.ink ||
        a.source !== b.source ||
        a.generation !== b.generation ||
        a.originPx.some((n, i) => n !== b.originPx[i])
      )
        return false;
    }
    return true;
  }

  function refresh() {
    queued = false;
    if (mount.state === "disposed" || selection === undefined) return;
    const turn = ++attempt;
    if (selection === null) {
      previous = undefined;
      if (feed.get().state !== "retired")
        feed.set({ state: "retired", revision: ++revision });
      return;
    }
    let next: ReturnType<typeof prepare>;
    try {
      next = prepare(selection);
    } catch (cause) {
      if (turn !== attempt) return;
      previous = undefined;
      feed.set({
        state: "failed",
        revision: ++revision,
        error: failure("Cannot measure buttons", cause),
      });
      return;
    }
    if (turn !== attempt || unchanged(next)) return;
    previous = next;
    feed.set({
      state: "ready",
      selection: next.selection,
      revision: ++revision,
      prepare: () => next.placements,
    });
  }

  // [LAW:no-ambient-temporal-coupling] A synchronous host commit consumes
  // any pending ref changes. An independent unmount still retires its key.
  function scheduleFit() {
    if (queued || selection === undefined || mount.state !== "mounted") return;
    queued = true;
    queueMicrotask(() => {
      if (queued) refresh();
    });
  }

  function observe(button: Button, resize: ResizeObserver) {
    resize.observe(button.node);
    button.stop = button.action.subscribe(refresh);
  }

  function unbind(key: K, button: Button) {
    if (buttons.get(key) !== button) return;
    buttons.delete(key);
    if (mount.state === "mounted") mount.resize.unobserve(button.node);
    scheduleFit();
    button.stop?.();
  }

  return {
    root,
    clock: clock ?? displayClock(view),
    bind(key, node, action = "stable") {
      ensureOpen();
      if (
        buttons.has(key) ||
        [...buttons.values()].some((b) => b.node === node)
      )
        throw new MotionError(`Duplicate button binding for ${key}`);
      if (node.tagName !== "BUTTON" || !root.contains(node))
        throw new MotionError("Bind a button inside this layout");
      const button: Button = {
        source: Symbol(key),
        node,
        action: action === "stable" ? stable : action,
      };
      buttons.set(key, button);
      try {
        if (mount.state === "mounted") observe(button, mount.resize);
        scheduleFit();
      } catch (error) {
        unbind(key, button);
        throw error;
      }
      return () => unbind(key, button);
    },
    commit(next, runs) {
      ensureOpen();
      selection = next;
      ink = runs;
      refresh();
    },
    [fitted]: {
      get: feed.get,
      remeasure: refresh,
      subscribe(notify) {
        ensureOpen();
        if (mount.state !== "unmounted")
          throw new MotionError("Button layout is already mounted");
        const resize = new view.ResizeObserver(refresh);
        mount = { state: "mounted", resize };
        const stop = feed.subscribe(notify);
        const focus = (event: FocusEvent) => {
          if (
            event.type === "focusout" &&
            event.relatedTarget instanceof view.Node &&
            root.contains(event.relatedTarget)
          )
            return;
          scheduleFit();
        };
        const fonts = () => {
          for (const button of buttons.values()) button.drawing = undefined;
          refresh();
        };
        const release = () => {
          mount = { state: "disposed" };
          ++attempt;
          stop();
          previous = undefined;
          feed.set({ state: "pending" });
          resize.disconnect();
          root.removeEventListener("focusin", focus);
          root.removeEventListener("focusout", focus);
          view.removeEventListener("resize", refresh);
          root.ownerDocument.fonts.removeEventListener("loadingdone", fonts);
          runAll(
            Array.from(
              buttons,
              ([key, b]) =>
                () =>
                  unbind(key, b),
            ),
          );
        };
        try {
          resize.observe(root);
          for (const b of buttons.values()) observe(b, resize);
          root.addEventListener("focusin", focus);
          root.addEventListener("focusout", focus);
          view.addEventListener("resize", refresh);
          root.ownerDocument.fonts.addEventListener("loadingdone", fonts);
        } catch (error) {
          release();
          throw error;
        }
        return release;
      },
    },
  };
}
