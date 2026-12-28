import {
  elements,
  displayClock,
  debris,
  pixelsPerMetre,
  instant,
  motion,
  three,
  shatter,
  assemble,
  scramble,
  backspace,
  point,
  impulse,
  lamp,
  signal,
  type Device,
  type Stop,
  type Ink,
} from "@promptctl/motion";
import { cellLen } from "@promptctl/rich-js";
import { CLAUDE_STATUSLINE_INSET } from "../render/statusline-geometry.js";
import type { PanelRow } from "../render/picture.js";
import { motionOf } from "../render/part.js";
import { revealSignal, type FittedWebMotion } from "../bar-window/motion.js";
import { menuStyle, type ShatterStyle } from "./shatter-style.js";
import { hashUtf16 } from "../utils/seed.js";
import { shatterDisplay } from "./shatter.js";
import type { PanelArtwork } from "./shatter-art.js";
import { styleOf } from "./rows.js";

let shared: Promise<Device> | undefined;
export function device() {
  if (!shared) {
    shared = three((event) => {
      if (event.kind === "fault") console.warn(event.error);
    }).catch((error) => {
      shared = undefined;
      throw error;
    });
    window.addEventListener(
      "pagehide",
      () => {
        shared?.then((d) => d.dispose()).catch(console.warn);
        shared = undefined;
      },
      { once: true },
    );
  }
  return shared;
}

export interface Control {
  at: { row: number; run: number };
  action: string | null;
  clickable: boolean;
}
export interface Effect {
  id: string;
  seed: number;
  rate?: number;
  barRows?: readonly number[];
  layout?: "startup" | "menu";
  style?: ShatterStyle;
}

export function layoutShatter(
  layout: "startup" | "menu",
  seed: number,
  style: ShatterStyle = { exit: "auto", entry: "auto" },
): Effect {
  return { id: "shatter", layout, seed, style };
}

export function menuShatter(session: string, turn: number) {
  return layoutShatter(
    "menu",
    hashUtf16(session + "/menu/" + (turn + 1)),
    menuStyle(hashUtf16(session), turn),
  );
}

export function controls(
  bar: HTMLElement,
  gpu: Device,
  accepted: () => void,
  failed: (error: Error) => void,
) {
  const doc = bar.ownerDocument;
  const source = doc.createElement("div");
  source.className = "controls";
  bar.append(source);
  const win = doc.defaultView!;
  const reduced = win.matchMedia("(prefers-reduced-motion: reduce)");
  const clock = displayClock(win);
  // Rebase before changing preview rate so the solver never sees time jump.
  let origin = clock.performance.now(),
    date = origin,
    rate = 1;
  const now = () => date + (clock.performance.now() - origin) * rate;
  function playback(speed: number) {
    if (rate === speed) return;
    const at = clock.performance.now();
    date += (at - origin) * rate;
    origin = at;
    rate = speed;
  }
  const layout = elements<string>(bar, { ...clock, performance: { now } });
  const world = motion(layout, gpu, () => {});
  const bottom = signal(0);
  world.use(debris({ bottom }));
  const nodes = new Map<
    string,
    { button: HTMLButtonElement; stop: Stop; target: Control }
  >();
  let selection = 0;
  let end: Stop | undefined;
  let ink: Map<string, Ink> | undefined;
  const lights = new Map<
    string,
    {
      stop: Stop;
      power: ReturnType<typeof signal<number>>;
      fraction: number;
      timer?: number;
    }
  >();
  let readings = new Map<string, FittedWebMotion>();
  const flowing = new Map<
    string,
    {
      position: ReturnType<typeof signal<number>>;
      start: number;
      speed: number;
      stop: Stop;
      beat: number;
    }
  >();
  let flowFrame: Stop | undefined;
  function move() {
    flowFrame = undefined;
    if (!flowing.size) return;
    const at = now();
    for (const flow of flowing.values()) {
      flow.position.set((((at - flow.start) * flow.speed) / 8250) % 1);
    }
    flowFrame = world.beforeFrame(move);
  }
  function clearFlow(key: string) {
    flowing.get(key)?.stop();
    flowing.delete(key);
  }
  function flow(key: string, beat: number, clock: FittedWebMotion["clock"]) {
    const old = flowing.get(key);
    if (old?.beat === beat && old.speed === (clock?.speed ?? 1)) return;
    clearFlow(key);
    const position = signal(0.5);
    const stop = world.select(position, (x) => [
      lamp({ key, at: point(x, 0.5) }, { height: 0.018, candela: 0.00035 }),
    ]);
    const speed = clock?.speed ?? 1;
    flowing.set(key, {
      position,
      stop,
      beat,
      speed,
      start: now() - ((clock?.at ?? 0) * 1000) / (speed || 1),
    });
  }
  let currentEffect: Effect | undefined;
  let letters: Ink | undefined;

  function removeLight(key: string) {
    const light = lights.get(key);
    if (!light) return;
    win.clearTimeout(light.timer);
    light.stop();
    lights.delete(key);
  }
  function illuminate(
    key: string,
    fraction: number,
    power: number,
    flash: boolean,
  ) {
    let light = lights.get(key);
    if (light && fraction !== light.fraction) {
      removeLight(key);
      light = undefined;
    }
    if (!light) {
      const value = signal(0);
      const stop = world.use(
        lamp(
          { key, at: point(Math.min(0.999, Math.max(0, fraction)), 0.5) },
          { height: 0.018, candela: value },
        ),
      );
      light = { fraction, stop, power: value };
      lights.set(key, light);
    }
    if (flash) {
      win.clearTimeout(light.timer);
      light.power.set(0.001);
      light.timer = win.setTimeout(() => {
        light.timer = undefined;
        if (power) light.power.set(power);
        else removeLight(key);
      }, 180 / rate);
    } else if (!light.timer) light.power.set(power);
  }
  let artwork: PanelArtwork = { rows: [] };
  let display: ReturnType<typeof shatterDisplay> | undefined;
  function prepareShatter() {
    return (display ??= shatterDisplay(bar));
  }
  let transitionView:
    | ReturnType<ReturnType<typeof shatterDisplay>["play"]>
    | undefined;
  function cancelShatter() {
    transitionView?.dispose();
    transitionView = undefined;
  }
  let waiting = false;
  let recoilPending = false;
  function publish() {
    const state = world.presentation.get();
    if (state.state === "failed" || state.state === "stale")
      failed(state.error);
    if (state.state === "current") {
      if (waiting && transitionView) {
        if (transitionView.holding || !transitionView.present(artwork))
          cancelShatter();
      }
      waiting = false;
      accepted();
    }
  }
  const stop = world.presentation.subscribe(publish);
  const blinking = new Map<HTMLButtonElement, number>();
  let blinkTimer: number | undefined;
  function blink() {
    win.clearTimeout(blinkTimer);
    if (!blinking.size) return;
    const elapsed = win.performance.now();
    let delay = Infinity;
    for (const [button, period] of blinking) {
      button.classList.toggle("blank", Math.floor(elapsed / period) % 2 === 1);
      delay = Math.min(delay, period - (elapsed % period));
    }
    blinkTimer = win.setTimeout(() => {
      blink();
      commit();
    }, delay);
  }
  function commit() {
    // During a full transition the buttons supply metrics only. Retire
    // their drawing until the assembled frame is ready for the handoff.
    if (currentEffect?.layout && transitionView && !transitionView.holding) {
      if (transitionView.present(artwork)) {
        waiting = false;
        layout.commit(null);
        accepted();
        return;
      }
      cancelShatter();
    }
    // [LAW:one-source-of-truth] The whole bar can scroll into view. Only
    // material below its last row has finished falling through the scene.
    bottom.set(bar.getBoundingClientRect().height / pixelsPerMetre);
    waiting = true;
    layout.commit(String(selection), ink);
    if (waiting && world.presentation.get().state === "current") publish();
  }
  function transition(id: string) {
    if (id === "backspaceOut") return assemble();
    if (id !== "scrambleIn") return;
    // A grain spans a row. Padding and joiners get proportionally
    // fewer fragments than the labels they surround.
    const rowHeight = parseFloat(win.getComputedStyle(bar).lineHeight);
    return shatter({ grainSize: rowHeight / pixelsPerMetre });
  }
  return {
    prepareShatter,
    startPrepared: () => transitionView?.begin(),
    covers(effect: Effect, rows: readonly PanelRow[]) {
      return (
        currentEffect === effect &&
        rows.length === artwork.rows.length &&
        rows.length > 0 &&
        rows.every(
          (row, i) =>
            row.role === artwork.rows[i]?.role && transitionView?.covers(i),
        )
      );
    },
    show(
      rows: readonly PanelRow[],
      original = rows,
      terminalWidth?: number,
      effect?: Effect,
      playbackMode: "prepare" | "play" = "play",
    ) {
      const keep = new Set<string>();
      blinking.clear();
      const start = effect !== currentEffect;
      if (start || !rows.length) cancelShatter();
      if (start) {
        playback(effect?.rate ?? 1);
        currentEffect = effect;
        if (
          effect?.id === "shatter" &&
          rows.length &&
          (effect.layout === "startup" || artwork.rows.length) &&
          !reduced.matches
        ) {
          transitionView = prepareShatter().play(
            artwork,
            effect,
            now,
            () => {
              if (effect.layout) return commit();
              transitionView = undefined;
              publish();
            },
            failed,
            playbackMode,
          );
        }
        if (end) {
          end();
          selection++;
        }
        end = undefined;
        letters =
          effect?.id === "erase"
            ? backspace({ seconds: 0.36 })
            : effect?.id === "scrambleIn"
              ? scramble({ seed: effect.seed, seconds: 0.55 })
              : undefined;
      }
      artwork = { rows, terminalWidth };
      ink = undefined;
      const excluded: string[] = [];
      const moving = new Set<string>();
      const active = new Set<string>();
      const next = new Map<string, FittedWebMotion>();
      const pushes: string[] = [];
      const traces = new Set<string>();
      for (const row of original)
        for (const run of row.runs) {
          const reading = motionOf(run);
          if (!reading) continue;
          const prior = readings.get(reading.key);
          next.set(reading.key, reading);
          if (
            reading.transitions &&
            reading.trace &&
            prior &&
            reading.trace.id !== prior.trace?.id
          )
            traces.add(reading.trace.target);
        }
      // A menu is inserted above the status rows. Keep their bindings and
      // cached ink when they move, but address presses by the current row.
      const ordinals = new Map<PanelRow["role"], number>();
      rows.forEach(({ role, runs }, y) => {
        const ordinal = ordinals.get(role) ?? 0;
        ordinals.set(role, ordinal + 1);
        const line = (role ?? "unmarked") + "/" + ordinal;
        let row = source.children.item(y) as HTMLElement | null;
        if (!row) {
          row = doc.createElement("div");
          row.className = "row";
          row.dataset.row = String(y);
          source.append(row);
        }
        row.style.paddingLeft = terminalWidth
          ? CLAUDE_STATUSLINE_INSET * terminalWidth + "px"
          : "";
        const base = original[y]?.runs;
        let index = 0,
          offset = 0;
        runs.forEach((run, x) => {
          // Samples may split one control into several differently styled runs.
          if (rows === original) index = x;
          else {
            while (base && index < base.length) {
              const width = cellLen(base[index]!.text);
              if (offset < width) break;
              offset -= width;
              index++;
            }
            offset += cellLen(run.text);
          }
          const owner = base?.[index];
          if (!run.text) return;
          const key = line + "/" + x;
          const reading = owner && motionOf(owner);
          const prior = reading && readings.get(reading.key);
          const changed =
            reading && prior?.signal && revealSignal(prior.signal, reading);
          const preview =
            effect && (!effect.barRows || effect.barRows.includes(y));
          if (effect?.barRows && !preview) excluded.push(key);
          const response = changed && reading.signal?.on;
          const effects =
            response &&
            response.from === prior?.signal?.value &&
            response.to === reading?.signal?.value
              ? response.effects
              : undefined;
          const flash =
            !reduced.matches &&
            !!(
              (start && preview && effect.id === "flash") ||
              (changed &&
                (!effects ||
                  effects.includes("flash") ||
                  effects.includes("reflection"))) ||
              (reading?.signal && traces.has(reading.signal.name))
            );
          const light = reading?.light;
          if (light?.kind === "flow" && !reduced.matches && !effect) {
            moving.add(key);
            flow(key, light.beat, reading?.clock);
          } else if (flash || light) {
            active.add(key);
            illuminate(
              key,
              light?.kind === "fill" ? light.fraction : 0.5,
              light?.kind === "fill"
                ? 0.0003 * light.fraction
                : light?.kind === "flow"
                  ? 0.00025
                  : 0,
              flash,
            );
          }
          if (
            !reduced.matches &&
            ((start && preview && effect.id === "recoil") ||
              effects?.includes("recoil"))
          )
            pushes.push(key);
          const target = {
            at: { row: y, run: index },
            action: owner?.action ?? null,
            clickable: !!owner?.clickable,
          };
          let bound = nodes.get(key);
          if (!bound) {
            const button = doc.createElement("button");
            row.append(button);
            bound = { button, stop: layout.bind(key, button), target };
            nodes.set(key, bound);
          } else if (bound.button.parentElement !== row)
            row.append(bound.button);
          keep.add(key);
          bound.target = target;
          const { button } = bound;
          if (button.textContent !== run.text) button.textContent = run.text;
          if (button.disabled === target.clickable)
            button.disabled = !target.clickable;
          if (button.dataset.run !== String(index))
            button.dataset.run = String(index);
          if (button.dataset.action !== target.action) {
            if (target.action) button.dataset.action = target.action;
            else if (button.dataset.action) delete button.dataset.action;
          }
          const attrs = run.attrs.join(" ");
          if (button.className !== attrs) button.className = attrs;
          if (
            !reduced.matches &&
            (run.attrs.includes("blink") || run.attrs.includes("rapidBlink"))
          )
            blinking.set(button, run.attrs.includes("rapidBlink") ? 300 : 600);
          const style = styleOf(run);
          Object.assign(button.style, style, {
            backgroundColor:
              style.backgroundColor === "transparent"
                ? "Canvas"
                : style.backgroundColor,
            color: run.attrs.includes("dim")
              ? "color-mix(in srgb, " + style.color + " 65%, Canvas)"
              : style.color,
            width: terminalWidth
              ? cellLen(run.text) * terminalWidth + "px"
              : "",
          });
          if (letters && preview) (ink ??= new Map()).set(key, letters);
        });
      });
      for (const [key, item] of nodes)
        if (!keep.has(key)) {
          item.stop();
          item.button.remove();
          nodes.delete(key);
        }
      while (source.children.length > rows.length) source.lastChild!.remove();
      for (const key of lights.keys())
        if (!active.has(key) && !lights.get(key)?.timer) removeLight(key);
      for (const key of flowing.keys()) if (!moving.has(key)) clearFlow(key);
      if (!moving.size) {
        flowFrame?.();
        flowFrame = undefined;
      }
      readings = next;
      const change = start && effect && transition(effect.id);
      if (change) {
        end = world.use(change, ...excluded.map(instant));
        selection++;
      }
      blink();
      if (rows.length) {
        recoilPending = pushes.length > 0;
        commit();
        if (flowing.size && !flowFrame) flowFrame = world.beforeFrame(move);
        if (pushes.length && !(effect?.layout && transitionView))
          world.beforeFrame(() => {
            recoilPending = false;
            for (const key of pushes)
              if (nodes.has(key))
                world.impulse(key, point(0.5, 0.5), impulse(0, -0.00003));
          });
      } else layout.commit(null);
    },
    sample: world.beforeFrame,
    refit() {
      if (nodes.size) commit();
    },
    hit(x: number, y: number) {
      if (world.presentation.get().state !== "current") return;
      const hit = world.hit(x, y);
      const target = hit?.interactive ? nodes.get(hit.key)?.target : undefined;
      // [LAW:one-source-of-truth] A press on departing paint cannot
      // invoke a destination hidden beneath it. The menu stays live.
      if (target && transitionView?.covers(target.at.row)) return;
      return target;
    },
    idle: () => {
      const p = world.presentation.get();
      if (currentEffect?.id === "shatter")
        return !transitionView && p.state === "current";
      return !recoilPending && p.state === "current" && p.activity === "idle";
    },
    dispose() {
      cancelShatter();
      display?.dispose();
      stop();
      win.clearTimeout(blinkTimer);
      end?.();
      flowFrame?.();
      for (const key of flowing.keys()) clearFlow(key);
      for (const key of lights.keys()) removeLight(key);
      world.dispose();
      source.remove();
    },
  };
}
