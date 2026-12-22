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
  readonly source: symbol;
  node: HTMLButtonElement;
  action: Reading<number>;
  stop?: Stop;
}

const stable = signal(0);

function drawButton(
  host: NonNullable<ReturnType<typeof box>>,
  view: Window,
  record: Button,
  isBound: () => boolean,
): Placement | null {
  const { node, action } = record;
  const doc = node.ownerDocument;
  const style = view.getComputedStyle(node);
  const rect = node.getBoundingClientRect();
  if (!rect.width || !rect.height || style.visibility !== "visible")
    return null;
  const content = node.firstChild;
  if (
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
    style.textDecorationLine !== "none" ||
    style.writingMode !== "horizontal-tb" ||
    style.letterSpacing !== "normal" ||
    !["normal", "0px"].includes(style.wordSpacing) ||
    style.fontVariant !== "normal" ||
    !["normal", "100%"].includes(style.fontStretch) ||
    style.fontFeatureSettings !== "normal" ||
    style.fontVariationSettings !== "normal" ||
    style.opacity !== "1" ||
    style.filter !== "none" ||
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
  // Canvas serializes opaque sRGB as hex. Check the pixel only for other spaces.
  if (
    !ctx.fillStyle.startsWith("#") &&
    ctx.getImageData(0, 0, 1, 1).data[3] !== 255
  )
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
  // [LAW:one-source-of-truth] Range gives each line's measured origin and
  // width after layout. Decline ink that cannot reproduce the line.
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
      if (Math.abs(ctx.measureText(line).width - width) > 0.75)
        throw new MotionError(
          "Canvas and the button disagree about the line width",
        );
      ctx.fillText(line, x - originPx[0], y - originPx[1] + height / 2);
    }
    start += line.length + 1;
  }
  if (doc.activeElement === node) {
    ctx.strokeStyle = style.color;
    ctx.lineWidth = 2;
    ctx.strokeRect(1, 1, w - 2, h - 2);
  }
  const generation = node.matches(":disabled") ? null : action.get();
  return {
    originPx,
    sizePx,
    ink,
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
  let revision = 0;
  let mount:
    | { state: "unmounted" }
    | { state: "mounted"; resize: ResizeObserver }
    | { state: "disposed" } = { state: "unmounted" };
  let queued = false;
  function ensureOpen() {
    if (mount.state === "disposed")
      throw new MotionError("Button layout is disposed");
  }

  function prepare() {
    const host = box(root);
    const placements = new Map<K, Placement | null>();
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
      placements.set(key, host ? drawButton(host, view!, button, bound) : null);
    }
    return placements;
  }

  function refresh() {
    queued = false;
    if (mount.state === "disposed" || selection === undefined) return;
    ++revision;
    feed.set(
      selection === null
        ? { state: "retired", revision }
        : { state: "ready", selection, revision, prepare },
    );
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
    clock: clock ?? view,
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
    commit(next) {
      ensureOpen();
      selection = next;
      refresh();
    },
    [fitted]: {
      get: feed.get,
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
        const release = () => {
          mount = { state: "disposed" };
          stop();
          resize.disconnect();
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
          for (const b of buttons.values()) observe(b, resize);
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
