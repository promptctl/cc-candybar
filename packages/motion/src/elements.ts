import { inscribeButton, type ColorRange } from "./button.js";
import { displayClock } from "./scheduler.js";
import {
  MotionError,
  failure,
  runAll,
  signal,
  type Clock,
  type Vec,
  type Reading,
  type Stop,
} from "./contract.js";
import { composeButtons, type Patch } from "./button-sheet.js";
import type { Ink } from "./ink.js";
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
  bind(
    key: K,
    button: HTMLButtonElement | readonly HTMLButtonElement[],
    action?: ActionIdentity,
  ): Stop;
  /** Resolve the winning material point within the contributing button. */
  locate(point: {
    key: K;
    uv: Vec;
  }): { node: HTMLButtonElement; index: number; u: number } | undefined;
  /** Publish after all refs and the host layout have committed. */
  commit(
    selection: string | null,
    ink?: ReadonlyMap<K, Ink>,
    colors?: Colors,
  ): void;
}

type Colors = ReadonlyMap<HTMLButtonElement, readonly ColorRange[]>;
interface Button {
  readonly source: symbol;
  nodes: readonly HTMLButtonElement[];
  action: Reading<number>;
  stop?: Stop;
  drawing?: ReturnType<typeof composeButtons>;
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
  ink?: Ink,
  colors?: Colors,
): Placement | null {
  const { nodes, action, drawing } = record;
  const patches: Patch[] = [];
  for (const [index, node] of nodes.entries()) {
    const style = view.getComputedStyle(node);
    const rect = node.getBoundingClientRect();
    if (!rect.width || !rect.height || style.visibility !== "visible") continue;
    const { sizePx, originPx } = host.measure(rect);
    const prior = drawing?.patches[patches.length];
    const local = inscribeButton(
      node,
      style,
      host,
      originPx,
      sizePx,
      prior?.node === node ? prior.drawing : undefined,
      ink,
      colors?.get(node),
    );
    patches.push({ node, index, sizePx, originPx, drawing: local });
  }
  if (!patches.length) return null;
  if (
    !drawing ||
    drawing.patches.length !== patches.length ||
    patches.some((p, i) => {
      const old = drawing.patches[i]!;
      return (
        p.drawing !== old.drawing ||
        p.originPx[0] !== old.originPx[0] ||
        p.originPx[1] !== old.originPx[1]
      );
    })
  )
    record.drawing = composeButtons(patches);
  const { sheet, locate } = record.drawing!;
  const generation = patches.some(({ node }) => !node.matches(":disabled"))
    ? action.get()
    : null;
  return {
    ...sheet,
    source: record.source,
    generation,
    actionAt({ uv }) {
      const hit = locate(uv);
      if (
        !hit ||
        generation === null ||
        !isBound() ||
        hit.node.matches(":disabled")
      )
        return null;
      return {
        row: 0,
        cell: hit.index,
        activate() {
          hit.node.focus({ preventScroll: true });
          if (isBound() && action.get() === generation) hit.node.click();
        },
      };
    },
  };
}

export function elements<K extends string>(
  root: HTMLElement,
  clock?: Clock,
  canFit: () => boolean = () => true,
  scheduleObservation: (measure: () => void) => void = (measure) => measure(),
): Elements<K> {
  const view = root.ownerDocument.defaultView;
  if (!view) throw new MotionError("The motion root needs a browser window");
  const feed = signal<LayoutCommit<K>>({ state: "pending" });
  const buttons = new Map<K, Button>();
  let selection: string | null | undefined;
  let ink: ReadonlyMap<K, Ink> | undefined;
  let colors: Colors | undefined;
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
      a.nodes[0]!.compareDocumentPosition(b.nodes[0]!) &
      view!.Node.DOCUMENT_POSITION_FOLLOWING
        ? -1
        : 1,
    );
    for (const [key, button] of ordered) {
      if (button.nodes.some((node) => !root.contains(node)))
        throw new MotionError("A bound button left its layout");
      const bound = () =>
        buttons.get(key) === button &&
        button.nodes.every((node) => root.contains(node));
      const sheet = host
        ? drawButton(host, view!, button, bound, ink?.get(key), colors)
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
    if (mount.state === "disposed" || selection === undefined || !canFit())
      return;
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
  const refreshObserved = () => scheduleObservation(refresh);
  function scheduleBindingFit() {
    if (queued || selection === undefined || mount.state !== "mounted") return;
    queued = true;
    queueMicrotask(() => {
      if (queued) refreshObserved();
    });
  }

  function observe(button: Button, resize: ResizeObserver) {
    for (const node of button.nodes) resize.observe(node);
    button.stop = button.action.subscribe(refreshObserved);
  }

  function unbind(key: K, button: Button) {
    if (buttons.get(key) !== button) return;
    buttons.delete(key);
    if (mount.state === "mounted")
      for (const node of button.nodes) mount.resize.unobserve(node);
    scheduleBindingFit();
    button.stop?.();
  }

  return {
    root,
    clock: clock ?? displayClock(view),
    locate({ key, uv }) {
      return buttons.get(key)?.drawing?.locate(uv);
    },
    bind(key, input, action = "stable") {
      ensureOpen();
      const nodes: readonly HTMLButtonElement[] = Array.isArray(input)
        ? [...input]
        : [input];
      const members = new Set(nodes);
      if (
        buttons.has(key) ||
        members.size !== nodes.length ||
        [...buttons.values()].some((b) => b.nodes.some((n) => members.has(n)))
      )
        throw new MotionError(`Duplicate button binding for ${key}`);
      if (
        !nodes.length ||
        nodes.some((node) => node.tagName !== "BUTTON" || !root.contains(node))
      )
        throw new MotionError("Bind a button inside this layout");
      const button: Button = {
        source: Symbol(key),
        nodes,
        action: action === "stable" ? stable : action,
      };
      buttons.set(key, button);
      try {
        if (mount.state === "mounted") observe(button, mount.resize);
        scheduleBindingFit();
      } catch (error) {
        unbind(key, button);
        throw error;
      }
      return () => unbind(key, button);
    },
    commit(next, runs, palette) {
      ensureOpen();
      colors = palette;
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
        const resize = new view.ResizeObserver(refreshObserved);
        mount = { state: "mounted", resize };
        const stop = feed.subscribe(notify);
        const focus = (event: FocusEvent) => {
          if (
            event.type === "focusout" &&
            event.relatedTarget instanceof view.Node &&
            root.contains(event.relatedTarget)
          )
            return;
          scheduleBindingFit();
        };
        function refreshFonts() {
          for (const button of buttons.values()) button.drawing = undefined;
          refresh();
        }
        const fonts = () => scheduleObservation(refreshFonts);
        const release = () => {
          mount = { state: "disposed" };
          ++attempt;
          stop();
          previous = undefined;
          feed.set({ state: "pending" });
          resize.disconnect();
          root.removeEventListener("focusin", focus);
          root.removeEventListener("focusout", focus);
          view.removeEventListener("resize", refreshObserved);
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
          view.addEventListener("resize", refreshObserved);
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
