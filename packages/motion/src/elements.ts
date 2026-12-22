import {
  MotionError,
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
} from "./layout.js";
import { box } from "./measure.js";

type ActionIdentity = "stable" | Reading<number>;

export interface Elements<K> extends Layout<K> {
  /** Return this stop from a React 19 callback ref. */
  bind(key: K, button: HTMLButtonElement, action?: ActionIdentity): Stop;
  /** Publish after all refs and the host layout have committed. */
  commit(selection: string | null): void;
}

interface Button {
  node: HTMLButtonElement;
  action: ActionIdentity;
  stop?: Stop;
}

function drawButton(
  host: ReturnType<typeof box>,
  record: Button,
  isBound: () => boolean,
): Placement | null {
  const { node, action } = record;
  const doc = node.ownerDocument;
  const style = doc.defaultView!.getComputedStyle(node);
  const rect = node.getBoundingClientRect();
  if (!rect.width || !rect.height || style.visibility !== "visible")
    return null;
  const content = node.firstChild;
  if (
    node.tagName !== "BUTTON" ||
    node.childNodes.length !== 1 ||
    !content ||
    content.nodeType !== 3 ||
    style.backgroundImage !== "none" ||
    style.transform !== "none" ||
    style.borderRadius !== "0px" ||
    [
      style.borderTopWidth,
      style.borderBottomWidth,
      style.borderLeftWidth,
      style.borderRightWidth,
    ].some((v) => parseFloat(v) > 0) ||
    style.textTransform !== "none" ||
    style.whiteSpace !== "pre" ||
    style.direction !== "ltr" ||
    style.boxShadow !== "none" ||
    style.textShadow !== "none"
  )
    throw new MotionError(
      "Expected an opaque rectangular text button with white-space: pre and no border, shadow or transform",
    );
  const { sizePx, originPx } = host.measure(rect);
  const [w, h] = sizePx;
  const ink = doc.createElement("canvas");
  ink.width = Math.ceil(w * 2);
  ink.height = Math.ceil(h * 2);
  const ctx = ink.getContext("2d");
  if (!ctx) throw new MotionError("Cannot draw button text");
  ctx.scale(ink.width / w, ink.height / h);
  ctx.fillStyle = style.backgroundColor;
  ctx.fillRect(0, 0, w, h);
  if (ctx.getImageData(0, 0, 1, 1).data[3] !== 255)
    throw new MotionError("The button requires an opaque background");
  ctx.font =
    style.fontStyle +
    " " +
    style.fontWeight +
    " " +
    style.fontSize +
    " " +
    style.fontFamily;
  ctx.textBaseline = "middle";
  ctx.fillStyle = style.color;
  // [LAW:one-source-of-truth] Range gives the actual advances after the
  // host has applied layout, padding and alignment, even on a second row.
  const range = doc.createRange();
  let start = 0;
  const label = content.textContent!;
  for (const line of label.split("\n")) {
    if (line) {
      range.setStart(content, start);
      range.setEnd(content, start + line.length);
      const {
        originPx: [x, y],
        sizePx: [width, height],
      } = host.measure(range.getBoundingClientRect());
      ctx.fillText(line, x - originPx[0], y - originPx[1] + height / 2, width);
    }
    start += line.length + 1;
  }
  if (doc.activeElement === node) {
    ctx.strokeStyle = style.color;
    ctx.lineWidth = 2;
    ctx.strokeRect(1, 1, w - 2, h - 2);
  }
  const generation = node.matches(":disabled")
    ? null
    : action === "stable"
      ? 0
      : action.get();
  return {
    originPx,
    sizePx,
    ink,
    triangles: rectangle(0, 0, w, h),
    source: record,
    generation,
    actionAt: () =>
      generation === null || !isBound()
        ? null
        : {
            row: 0,
            cell: 0,
            activate() {
              node.focus({ preventScroll: true });
              // A focus handler can unmount the node or change the action.
              if (
                isBound() &&
                (action === "stable" || action.get() === generation)
              )
                node.click();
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
  let revision = 0;
  let resize: ResizeObserver | undefined;
  let closed = false;
  function ensureOpen() {
    if (closed) throw new MotionError("Button layout is disposed");
  }

  function prepare() {
    const host = box(root);
    const placements = new Map<K, Placement | null>();
    for (const [key, button] of buttons) {
      if (!root.contains(button.node))
        throw new MotionError("A bound button left its layout");
      placements.set(
        key,
        drawButton(
          host,
          button,
          () => buttons.get(key) === button && root.contains(button.node),
        ),
      );
    }
    return placements;
  }

  function refresh() {
    if (closed || selection === undefined) return;
    ++revision;
    feed.set(
      selection === null
        ? { state: "retired", revision }
        : { state: "ready", selection, revision, prepare },
    );
  }

  function observe(button: Button) {
    resize!.observe(button.node);
    if (button.action !== "stable")
      button.stop = button.action.subscribe(refresh);
  }

  function unbind(key: K, button: Button) {
    if (buttons.get(key) !== button) return;
    buttons.delete(key);
    resize?.unobserve(button.node);
    button.stop?.();
  }

  return {
    root,
    clock: clock ?? view,
    bind(key, node, action = "stable") {
      ensureOpen();
      if (
        buttons.has(key) ||
        [...buttons.values()].some((b) => b.node === node)
      )
        throw new MotionError(`Duplicate button binding for ${key}`);
      const button: Button = { node, action };
      buttons.set(key, button);
      try {
        if (resize) observe(button);
      } catch (error) {
        unbind(key, button);
        throw error;
      }
      return () => unbind(key, button);
    },
    commit(next) {
      ensureOpen();
      selection = next;
      refresh();
    },
    [fitted]: {
      get: feed.get,
      subscribe(notify) {
        ensureOpen();
        if (resize) throw new MotionError("Button layout is already mounted");
        resize = new view.ResizeObserver(refresh);
        const stop = feed.subscribe(notify);
        const focus = () => queueMicrotask(refresh);
        const release = () => {
          closed = true;
          stop();
          resize?.disconnect();
          resize = undefined;
          root.removeEventListener("focusin", focus);
          root.removeEventListener("focusout", focus);
          view.removeEventListener("resize", refresh);
          root.ownerDocument.fonts.removeEventListener("loadingdone", refresh);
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
          for (const b of buttons.values()) observe(b);
          root.addEventListener("focusin", focus);
          root.addEventListener("focusout", focus);
          view.addEventListener("resize", refresh);
          root.ownerDocument.fonts.addEventListener("loadingdone", refresh);
        } catch (error) {
          release();
          throw error;
        }
        return release;
      },
    },
  };
}
