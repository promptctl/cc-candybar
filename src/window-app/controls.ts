import {
  elements,
  motion,
  three,
  chain,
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
  const layout = elements<string>(bar);
  const world = motion(layout, gpu, () => {});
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
  const win = doc.defaultView!;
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
      }, 180);
    } else if (!light.timer) light.power.set(power);
  }
  let waiting = false;
  function publish() {
    const state = world.presentation.get();
    if (state.state === "failed" || state.state === "stale")
      failed(state.error);
    if (state.state === "current") {
      waiting = false;
      accepted();
    }
  }
  const stop = world.presentation.subscribe(publish);
  function commit() {
    waiting = true;
    layout.commit(String(selection), ink);
    if (waiting && world.presentation.get().state === "current") publish();
  }
  return {
    erase(effect: Effect) {
      const blank = backspace({ seconds: 0.36, speed: effect.rate });
      ink = new Map([...nodes.keys()].map((key) => [key, blank]));
      commit();
    },
    show(
      rows: readonly PanelRow[],
      original = rows,
      terminalWidth?: number,
      effect?: Effect,
    ) {
      const keep = new Set<string>();
      end?.();
      end = undefined;
      ink = undefined;
      if (
        effect?.id === "shatter" ||
        effect?.id === "scrambleIn" ||
        effect?.id === "backspaceOut"
      ) {
        end = world.use(
          effect.id === "shatter"
            ? chain(shatter(), "firstOpening", assemble())
            : effect.id === "scrambleIn"
              ? shatter()
              : assemble(),
        );
        selection++;
      }
      const lettering =
        effect?.id === "scrambleIn"
          ? scramble({ seed: effect.seed, speed: effect.rate, seconds: 0.55 })
          : undefined;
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
      rows.forEach(({ runs }, y) => {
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
          while (
            base &&
            index < base.length &&
            offset >= base[index]!.text.length
          )
            offset -= base[index++]!.text.length;
          const owner = base?.[index];
          offset += run.text.length;
          if (!run.text) return;
          const key = y + "/" + x;
          const reading = owner && motionOf(owner);
          const prior = reading && readings.get(reading.key);
          const changed =
            reading && prior?.signal && revealSignal(prior.signal, reading);
          const preview =
            effect && (!effect.barRows || effect.barRows.includes(y));
          const response = changed && reading.signal?.on;
          const effects =
            response &&
            response.from === prior?.signal?.value &&
            response.to === reading?.signal?.value
              ? response.effects
              : undefined;
          const flash = !!(
            (preview && effect.id === "flash") ||
            (changed &&
              (!effects ||
                effects.includes("flash") ||
                effects.includes("reflection"))) ||
            (reading?.signal && traces.has(reading.signal.name))
          );
          const light = reading?.light;
          if (flash || light) {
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
            (preview && effect.id === "recoil") ||
            effects?.includes("recoil")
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
          }
          keep.add(key);
          bound.target = target;
          const { button } = bound;
          if (button.textContent !== run.text) button.textContent = run.text;
          button.disabled = !target.clickable;
          button.dataset.run = String(index);
          if (target.action) button.dataset.action = target.action;
          else delete button.dataset.action;
          button.className = run.attrs.join(" ");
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
          if (lettering && (!effect?.barRows || effect.barRows.includes(y)))
            (ink ??= new Map()).set(key, lettering);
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
      readings = next;
      if (rows.length) {
        commit();
        if (pushes.length)
          world.beforeFrame(() => {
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
      return hit?.interactive ? nodes.get(hit.key)?.target : undefined;
    },
    idle: () => {
      const p = world.presentation.get();
      return p.state === "current" && p.activity === "idle";
    },
    dispose() {
      stop();
      end?.();
      for (const key of lights.keys()) removeLight(key);
      world.dispose();
      source.remove();
    },
  };
}
