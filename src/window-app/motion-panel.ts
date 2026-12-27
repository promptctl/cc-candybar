import { motion, sheets, signal, three, type Device } from "@promptctl/motion";
import { partOf, bodyOf } from "../render/part.js";
import type { PanelRow } from "../render/picture.js";
import type { PanelHandoff } from "../bar-window/panel-protocol.js";
import type { DisplayView } from "./renderer-link.js";
import { sizeBar, type CellSize } from "./cell.js";
import { artwork, type Material, type Artwork } from "./panel-ink.js";
import { installedHandoff } from "./handoff.js";

type Press = Parameters<DisplayView["activate"]>[0];
type Gesture = Pick<Press, "button" | "ctrl" | "shift" | "alt">;
export type Content = Pick<
  DisplayView,
  "rows" | "activate" | "transitions" | "switchAnimation" | "preview"
>;
interface Frame {
  view: Content;
  revision: Press["revision"];
  selection: string;
  cell: CellSize;
  sample?: readonly PanelRow[];
  ready?: boolean;
  frozen?: boolean;
  accepted?(): void;
}
type Submission =
  | { state: "pending" }
  | {
      state: "ready";
      revision: number;
      selection: string;
      frame: Frame;
      sheets: ReadonlyMap<string, Material>;
      terminal?: number;
      moving: boolean;
      landed?: () => boolean;
    };

// [LAW:carrying-cost] The opener owns the GPU context. A visit leases
// only a world and its surface, including across child window replacement.
export function panelDevice(owner: Window) {
  let pending: Promise<Device> | undefined;
  owner.addEventListener(
    "pagehide",
    () => {
      pending?.then(
        (device) => device.dispose(),
        () => {},
      );
      pending = undefined;
    },
    { once: true },
  );
  return () => {
    pending ??= three((event) => {
      if (event.kind === "skipped" && event.error) console.warn(event.error);
    }).catch((error) => {
      pending = undefined;
      throw error;
    });
    return pending;
  };
}

export function motionPanel(
  root: HTMLElement,
  device: Device,
  ended: (seed: number, reason: string) => void = () => {},
  failed: (e: unknown) => void = () => {},
) {
  const doc = root.ownerDocument,
    win = doc.defaultView!;
  const surface = doc.createElement("div");
  surface.style.cssText = "position:absolute;inset:0;pointer-events:none";
  root.append(surface);
  const commits = signal<Submission>({ state: "pending" });
  const world = motion(sheets(surface, commits), device, () => {});
  const ink = artwork(root);
  const handoff = installedHandoff(root, ended);
  const reduce = win.matchMedia("(prefers-reduced-motion: reduce)");
  const events = new AbortController();
  const on = { signal: events.signal };
  let serial = 0;
  let fit: Artwork | undefined;
  let last: Frame | undefined;
  let web: ReturnType<Artwork["draw"]> | undefined;
  let cancel: (() => void) | undefined;
  let accepted = 0;
  function queue() {
    if (cancel || !last || events.signal.aborted) return;
    cancel = world.beforeFrame(() => {
      cancel = undefined;
      if (last)
        try {
          present(last);
        } catch (error) {
          failed(error);
        }
    });
  }
  function present(frame: Frame) {
    if (events.signal.aborted) throw Error("Panel has been disposed");
    cancel?.();
    cancel = undefined;
    const {
      cell,
      view,
      selection,
      sample,
      ready = true,
      frozen = false,
    } = frame;
    const now = win.performance.now();
    try {
      if (!fit || last?.view.rows !== view.rows || last.cell !== cell) {
        sizeBar(root, cell);
        root.style.height = view.rows.length * cell.height + "px";
        fit = ink.fit(view.rows, cell);
        web = undefined;
      }
      last = frame;
      if (!web || !frozen)
        web = fit.draw(sample ?? view.rows, now, reduce.matches);
      const stage = view.rows.length
        ? handoff.draw(
            fit,
            web.materials,
            {
              ready,
              transitions: view.transitions,
              choice: view.switchAnimation,
              preview: frozen ? undefined : view.preview,
            },
            now,
            reduce.matches,
          )
        : undefined;
      surface.style.position = stage?.viewport ? "fixed" : "absolute";
      const revision = ++serial;
      commits.set({
        state: "ready",
        revision,
        selection,
        frame,
        sheets: stage?.materials ?? web.materials,
        terminal: stage?.revision,
        landed: stage?.accepted,
        moving: stage?.moving ?? (web.moving && ready && !frozen),
      });
      return revision;
    } catch (error) {
      commits.set({ state: "pending" });
      throw error;
    }
  }
  function refresh() {
    if (last) {
      fit = undefined;
      present(last);
    }
  }
  const stop = world.presentation.subscribe(() => {
    const state = world.presentation.get(),
      input = commits.get();
    if (state.state === "failed" || state.state === "stale") {
      failed(state.error);
      return;
    }
    if (
      state.state !== "current" ||
      input.state !== "ready" ||
      state.frame.revision !== input.revision ||
      accepted === input.revision
    )
      return;
    accepted = input.revision;
    const resume = input.landed?.();
    input.frame.accepted?.();
    if (commits.get() === input && (resume || input.moving)) queue();
  });
  function settled() {
    return new Promise<void>((resolve, reject) => {
      const check = () => {
        const p = world.presentation.get();
        if (p.state === "pending") return;
        done();
        if (p.state === "stale" || p.state === "failed") reject(p.error);
        else resolve();
      };
      const done = world.presentation.subscribe(check);
      check();
    });
  }
  function stopPreview() {
    if (handoff.stopPreview()) queue();
  }
  doc.addEventListener("pointerdown", stopPreview, on);
  doc.addEventListener("keydown", stopPreview, on);
  doc.addEventListener("visibilitychange", stopPreview, on);
  win.addEventListener("resize", stopPreview, on);
  doc.addEventListener(
    "pointermove",
    (event) => {
      if (
        !last ||
        last.frozen ||
        last.ready === false ||
        reduce.matches ||
        handoff.switching
      )
        return;
      if (ink.wake.move(event.clientX, event.clientY, win.performance.now()))
        queue();
    },
    on,
  );
  const clear = () => {
    if (ink.wake.active) queue();
    ink.wake.clear();
  };
  doc.documentElement.addEventListener("pointerenter", clear, on);
  reduce.addEventListener(
    "change",
    () => {
      clear();
      queue();
    },
    on,
  );
  return {
    presentation: world.presentation,
    present,
    settled,
    refresh,
    beforeFrame: world.beforeFrame,
    handoff(next: PanelHandoff) {
      handoff.update(next);
    },
    moved() {
      if (handoff.switching && last) present(last);
    },
    hit(x: number, y: number) {
      const submitted = commits.get(),
        current = world.presentation.get();
      if (
        current.state !== "current" ||
        submitted.state !== "ready" ||
        current.frame.revision !== submitted.revision
      )
        return;
      const point = world.hit(x, y);
      if (!point?.interactive) return;
      const control = submitted.sheets.get(point.key)?.control(point);
      if (!control || partOf(control.run)?.kind === "join") return;
      const { view, revision } = submitted.frame;
      const { at, run } = control;
      return {
        at,
        revision,
        terminal: submitted.terminal,
        action: run.action,
        body: bodyOf(run),
        activate: run.clickable
          ? async (gesture: Gesture) => {
              if (
                commits.get() !== submitted ||
                world.presentation.get() !== current
              )
                return;
              return view.activate({ kind: "press", revision, at, ...gesture });
            }
          : undefined,
      };
    },
    dispose() {
      events.abort();
      cancel?.();
      stop();
      world.dispose();
      surface.remove();
      commits.set({ state: "pending" });
      last = fit = web = undefined;
    },
  };
}
