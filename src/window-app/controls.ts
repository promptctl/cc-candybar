import {
  elements,
  elevation,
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
  follow,
  events,
  kick,
  type Impulse,
  lamp,
  signal,
  type Device,
  type Frame,
  type DisplayClock,
  type Stop,
  type Ink,
  type ColorRange,
} from "@promptctl/motion";
import { cellLen } from "@promptctl/rich-js";
import { CLAUDE_STATUSLINE_INSET } from "../render/statusline-geometry.js";
import type { PanelRow, PanelRun } from "../render/picture.js";
import { motionOf, partOf, placementIdentity } from "../render/part.js";
import { revealSignal, type FittedWebMotion } from "../bar-window/motion.js";
import { menuStyle, type ShatterStyle } from "./shatter-style.js";
import { hashUtf16 } from "../utils/seed.js";
import { shatterDisplay } from "./shatter.js";
import type { PanelArtwork } from "./shatter-art.js";
import { labels, measureHitRun, wholeLabel, colors, ranges } from "./labels.js";
import { readingLamp } from "./reading-light.js";
import { styleOf } from "./rows.js";
import type { DescribeControl } from "./renderer-link.js";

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

// A row can start with a join. Only its bodies carry the fitted row name.
function menuName(runs: readonly PanelRun[]) {
  for (const run of runs) {
    const part = partOf(run);
    if (part?.kind === "body") return part.menuRow ?? "";
  }
  return "";
}

// [LAW:one-source-of-truth] A colour boundary can vanish during a press.
// Count earlier, separate copies of this command, independent of how many
// runs each link uses. Without a binding only the addressed run is known.
function occurrence(runs: readonly PanelRun[], run: number) {
  const binding = runs[run]?.binding;
  if (binding === undefined) return run;
  let count = 0;
  for (let i = 0; i < run; i++)
    if (runs[i]!.binding === binding && runs[i + 1]!.binding !== binding)
      count++;
  return count;
}

export interface Control {
  at: { row: number; run: number };
  inspect?: { name: string; select(): void };
  action: string | null;
  clickable: boolean;
  binding?: number;
  occurrence: number;
  box: DOMRectReadOnly;
  color: string;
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
  accepted: (frame?: Frame<string>) => void,
  failed: (error: Error) => void,
  display: DisplayClock = bar.ownerDocument.defaultView!,
  terminalInset = CLAUDE_STATUSLINE_INSET,
) {
  const doc = bar.ownerDocument;
  const live = doc.createElement("div");
  live.className = "live";
  const source = doc.createElement("div");
  source.className = "controls";
  live.append(source);
  bar.append(live);
  const win = doc.defaultView!;
  const reduced = win.matchMedia("(prefers-reduced-motion: reduce)");
  const clock = displayClock(display);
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
  let suspended = false;
  let disposed = false;
  // [LAW:single-enforcer] Even the layout's own resize and font observers
  // must wait while the native display cannot consume their raster work.
  const layout = elements<string>(
    live,
    { ...clock, performance: { now } },
    () => !suspended,
    observeFit,
  );
  const world = motion(layout, gpu, () => {});
  const bottom = signal(0);
  world.use(debris({ bottom }));
  interface Segment {
    owner: string;
    row: number;
    role: PanelRow["role"];
    labels: Array<{
      button: HTMLButtonElement;
      runs: readonly PanelRun[];
      measure(): void;
      target(u: number): Control;
    }>;
    lettering?: Ink;
  }
  const nodes = new Map<string, Segment & { stop: Stop }>();
  let recoil: { fit: readonly PanelRow[]; stop: Stop } | undefined;
  let selection = 0;
  let end: Stop | undefined;
  const exclusions = signal<ReadonlySet<string>>(new Set());
  // The old bar can still be flying through a newly opened menu. Put
  // controls one pixel above it for both rendering and hit testing.
  world.select(exclusions, (keys) =>
    [...keys].flatMap((key) => [
      instant(key),
      elevation(key, 1 / pixelsPerMetre),
    ]),
  );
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
      lamp(
        { key, at: point(x, 0.5) },
        { height: readingLamp.height, candela: readingLamp.flow },
      ),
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
          { height: readingLamp.height, candela: value },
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
  let shatterView: ReturnType<typeof shatterDisplay> | undefined;
  function prepareShatter() {
    return (shatterView ??= shatterDisplay(bar, display, now));
  }
  let transitionView:
    | ReturnType<ReturnType<typeof shatterDisplay>["play"]>
    | undefined;
  const reservedRows = () => transitionView?.reservedRows ?? 0;
  function cancelShatter() {
    transitionView?.dispose();
    transitionView = undefined;
  }
  let waiting = false;
  let recoilPending = false;
  function publish() {
    if (suspended) return;
    const state = world.presentation.get();
    if (state.state === "failed" || state.state === "stale") {
      cancelFit();
      failed(state.error);
    }
    if (state.state === "current") {
      if (waiting && transitionView) {
        if (transitionView.holding || !transitionView.present(artwork))
          cancelShatter();
      }
      waiting = false;
      accepted(state.frame);
    }
  }
  const stop = world.presentation.subscribe(publish);
  const blinking = new Map<HTMLButtonElement, number>();
  let blinkTimer: number | undefined;
  interface FitTurn {
    observations: Set<() => void>;
    resize?: { prepare?: () => void; receipt?: PromiseWithResolvers<void> };
    redraw?: () => boolean;
    replacement?: { draw(): boolean; discard(): void };
    stop?: Stop;
  }
  let fitTurn: FitTurn | undefined;
  let applyingFit = false;
  function withdrawFit() {
    const turn = fitTurn;
    fitTurn = undefined;
    turn?.stop?.();
    turn?.replacement?.discard();
    return turn;
  }
  function cancelFit() {
    withdrawFit()?.resize?.receipt?.resolve();
  }
  function prepareFit(turn: FitTurn) {
    turn.resize?.prepare?.();
    for (const refresh of turn.observations) refresh();
  }
  // A synchronous handoff can replace the world's selection and discard
  // its queued input. Keep the geometry and release the superseded view
  // before admitting that fit.
  function takeFit() {
    const turn = withdrawFit();
    if (!turn) return;
    applyingFit = true;
    try {
      prepareFit(turn);
    } finally {
      turn.resize?.receipt?.resolve();
      applyingFit = false;
    }
  }
  function nextFit() {
    if (
      applyingFit ||
      suspended ||
      disposed ||
      !nodes.size ||
      (transitionView && currentEffect?.layout === "startup") ||
      world.presentation.get().state !== "current"
    )
      return;
    if (fitTurn) return fitTurn;
    const turn: FitTurn = { observations: new Set() };
    fitTurn = turn;
    // A rejected request can synchronously publish a device fault and
    // withdraw this turn before beforeFrame returns its stop function.
    const stop = world.beforeFrame(() => {
      fitTurn = undefined;
      applyingFit = true;
      const replacement = turn.replacement;
      let drawing = false;
      try {
        prepareFit(turn);
        // A replacement may be obsolete by the time its turn arrives.
        // The pending geometry still belongs to the retained view.
        drawing = true;
        if (
          !replacement?.draw() &&
          !turn.redraw?.() &&
          (turn.resize || turn.observations.size)
        )
          commit();
      } finally {
        if (!drawing) replacement?.discard();
        turn.resize?.receipt?.resolve();
        applyingFit = false;
      }
    }, "if-needed");
    if (fitTurn !== turn) {
      stop();
      return;
    }
    turn.stop = stop;
    return turn;
  }
  function refit(): void;
  function refit(prepare: () => void): Promise<void> | undefined;
  function refit(prepare?: () => void) {
    const turn = nextFit();
    if (turn) {
      const resize = (turn.resize ??= {});
      if (!prepare) return;
      resize.prepare = prepare;
      resize.receipt ??= Promise.withResolvers<void>();
      return resize.receipt.promise;
    }
    if (disposed) return;
    prepare?.();
    if (nodes.size) commit();
    return undefined;
  }
  function observeFit(refresh: () => void) {
    const turn = nextFit();
    if (turn) turn.observations.add(refresh);
    else refresh();
  }
  function blink() {
    win.clearTimeout(blinkTimer);
    if (suspended || !blinking.size) return;
    const elapsed = win.performance.now();
    let delay = Infinity;
    for (const [button, period] of blinking) {
      button.classList.toggle("blank", Math.floor(elapsed / period) % 2 === 1);
      delay = Math.min(delay, period - (elapsed % period));
    }
    blinkTimer = win.setTimeout(() => {
      const turn = nextFit();
      if (turn) turn.observations.add(blink);
      else {
        blink();
        commit();
      }
    }, delay);
  }
  function commit() {
    if (suspended || disposed) return;
    takeFit();
    if (currentEffect?.layout && transitionView && !transitionView.holding) {
      if (transitionView.present(artwork)) {
        waiting = false;
        // A menu reuses live buttons. Binding changes can remeasure them
        // before reveal, so their colors must follow their text in this fit.
        if (currentEffect.layout === "startup") layout.commit(null);
        else fitControls();
        accepted();
        return;
      }
      cancelShatter();
    }
    waiting = true;
    fitControls();
    if (waiting && world.presentation.get().state === "current") publish();
  }
  function fitControls() {
    // [LAW:one-source-of-truth] The whole bar can scroll into view. Only
    // material below its last row has finished falling through the scene.
    bottom.set(live.getBoundingClientRect().height / pixelsPerMetre);
    // Resolve system colors again on an appearance change, including
    // when there is no new renderer frame to supply another sample.
    const { color, backgroundColor } = win.getComputedStyle(bar);
    const defaults = { color, backgroundColor };
    const paint = new Map<HTMLButtonElement, readonly ColorRange[]>();
    const ink = new Map<string, Ink>();
    for (const [key, segment] of nodes) {
      if (segment.lettering) ink.set(key, segment.lettering);
      for (const { button, runs, measure } of segment.labels) {
        measure();
        if (runs.length > 1 && !button.classList.contains("blank"))
          paint.set(button, ranges(runs, defaults));
      }
    }
    layout.commit(String(selection), ink, paint);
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
    playback,
    reservedRows,
    startPrepared: () => transitionView?.begin(),
    finishMenu() {
      if (currentEffect?.layout !== "menu" || !transitionView) return false;
      transitionView.finish();
      return true;
    },
    covers(effect: Effect, rows: readonly PanelRow[]) {
      const shown = transitionView;
      return (
        shown !== undefined &&
        !shown.holding &&
        currentEffect === effect &&
        rows.length === artwork.rows.length &&
        rows.length > 0 &&
        rows.every(
          (row, i) => row.role === artwork.rows[i]?.role && shown.covers(i),
        )
      );
    },
    show(
      rows: readonly PanelRow[],
      original = rows,
      terminalWidth?: number,
      effect?: Effect,
      playbackMode: "prepare" | "play" = "play",
      describe?: DescribeControl,
    ) {
      takeFit();
      const segments = new Map<string, Segment>();
      blinking.clear();
      const start = effect !== currentEffect;
      const previousSelection = selection;
      // A kick belongs to one fit. Keep it through sampled ink, then
      // re-seat the controls on the next fit. Releasing a drive alone
      // would send the moving material into free fall.
      if (recoil && (recoil.fit !== original || start)) {
        recoil.stop();
        recoil = undefined;
        recoilPending = false;
        selection++;
      }
      // A second menu can replace the first before its departure ends.
      // Carry the space through the replacement with one bottom baseline.
      const footprint =
        start && effect?.layout === "menu"
          ? Math.max(artwork.rows.length, rows.length, reservedRows())
          : 0;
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
            () => {
              if (effect.layout) return commit();
              transitionView = undefined;
              publish();
            },
            failed,
            playbackMode,
            footprint,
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
      const terminal =
        terminalWidth === undefined
          ? undefined
          : { width: terminalWidth, left: terminalInset * terminalWidth };
      artwork = { rows, terminal };
      const excluded = new Set<string>();
      const participates = (role: PanelRow["role"], row: number) =>
        !effect?.barRows ||
        (role ? role === "bar" : effect.barRows.includes(row));
      // Departures belong to the previous fit. A menu may close or move
      // in the very update that starts a bar-only transition.
      if (start && effect?.barRows)
        for (const [key, node] of nodes)
          if (!participates(node.role, node.row)) excluded.add(key);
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
      rows.forEach(({ runs, role }, y) => {
        let row = source.children.item(y) as HTMLElement | null;
        if (!row) {
          row = doc.createElement("div");
          row.className = "row";
          row.dataset.row = String(y);
          source.append(row);
        }
        row.style.paddingLeft = terminal ? terminal.left + "px" : "";
        const base = original[y]?.runs ?? [];
        const menuRow = role === "menu" ? menuName(base) : undefined;
        const preview = participates(role, y);
        const line = labels(y, runs, base, !!terminalWidth);
        line.forEach((label, x) => {
          const { index, text } = label;
          const [run] = label.runs;
          const owner = base[index];
          const key = placementIdentity(label.owner, menuRow);
          let segment = segments.get(key);
          if (!segment) {
            segment = {
              owner: label.owner,
              row: y,
              role,
              labels: [],
              lettering: preview ? letters : undefined,
            };
            segments.set(key, segment);
            if (!preview) excluded.add(key);
          }
          // Keep each label bound to its original placement when a menu
          // moves it to another row or changes its position in the strip.
          const prior = nodes.get(key)?.labels[segment.labels.length];
          const button = prior?.button ?? doc.createElement("button");
          const slot = row.children.item(x);
          if (button !== slot) row.insertBefore(button, slot);
          const action = owner?.action;
          let hitRun: ReturnType<typeof measureHitRun> = wholeLabel(
            button,
            index,
          );
          segment.labels.push({
            button,
            runs: label.runs,
            measure: () => {
              hitRun = measureHitRun(button, label, base);
            },
            target: (u) => {
              const { run, box } = hitRun(u);
              const target = base[run];
              const info = describe?.({ row: y, run });
              return {
                at: { row: y, run },
                action:
                  info === null || info?.kind === "inspect"
                    ? null
                    : (target?.action ?? null),
                clickable: info === undefined ? !!target?.clickable : !!info,
                inspect: info?.kind === "inspect" ? info : undefined,
                binding: target?.binding,
                occurrence: occurrence(base, run),
                box,
                color: target ? colors(target).foreground : button.style.color,
              };
            },
          });
          if (button.textContent !== text) button.textContent = text;
          const info = describe?.({ row: y, run: index });
          const enabled = info === undefined ? !!owner?.clickable : !!info;
          if (button.disabled === enabled) button.disabled = !enabled;
          if (info?.kind === "inspect") button.dataset.pick = info.name;
          else if (button.dataset.pick) delete button.dataset.pick;
          if (button.ariaLabel !== (info?.label ?? null))
            button.ariaLabel = info?.label ?? null;
          const title = info?.kind === "action" ? info.title : "";
          if (button.title !== title) button.title = title;
          if (button.dataset.run !== String(index))
            button.dataset.run = String(index);
          if (button.dataset.action !== action) {
            if (action) button.dataset.action = action;
            else if (button.dataset.action) delete button.dataset.action;
          }
          const attrs = run.attrs.join(" ");
          if (button.className !== attrs) button.className = attrs;
          if (
            !reduced.matches &&
            (run.attrs.includes("blink") || run.attrs.includes("rapidBlink"))
          )
            blinking.set(button, run.attrs.includes("rapidBlink") ? 300 : 600);
          const first = colors(run);
          const style = styleOf(run);
          Object.assign(button.style, style, {
            backgroundColor: first.background,
            color: first.foreground,
            textDecorationStyle: style.textDecorationStyle ?? "",
            textDecorationColor: style.textDecorationColor ?? "",
            width: terminalWidth ? cellLen(text) * terminalWidth + "px" : "",
          });
        });
        while (row.children.length > line.length) row.lastChild!.remove();
      });
      while (source.children.length > rows.length) source.lastChild!.remove();
      // Release all changed bindings before a reflow can transfer a button
      // to another placement. The physical key survives a new set of labels.
      for (const [key, prior] of nodes) {
        const current = segments.get(key);
        if (
          !current ||
          current.labels.length !== prior.labels.length ||
          prior.labels.some(
            ({ button }, i) => button !== current.labels[i]!.button,
          )
        ) {
          prior.stop();
          nodes.delete(key);
        }
      }
      for (const [key, segment] of segments) {
        const stop =
          nodes.get(key)?.stop ??
          layout.bind(
            key,
            segment.labels.map((l) => l.button),
          );
        const preview = participates(segment.role, segment.row);
        const reading = next.get(segment.owner);
        const prior = reading && readings.get(reading.key);
        const changed =
          reading && prior?.signal && revealSignal(prior.signal, reading);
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
            (start && preview && effect?.id === "flash") ||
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
              ? readingLamp.fill * light.fraction
              : light?.kind === "flow"
                ? readingLamp.parked
                : 0,
            flash,
          );
        }
        if (
          !reduced.matches &&
          ((start && preview && effect?.id === "recoil") ||
            effects?.includes("recoil"))
        ) {
          pushes.push(key);
        }
        nodes.set(key, { ...segment, stop });
      }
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
        end = world.use(change);
        selection++;
      }
      // [LAW:single-enforcer] The active roster governs every admission,
      // including new controls fitted after the preview began.
      const before = exclusions.get();
      if (
        before.size !== excluded.size ||
        [...excluded].some((key) => !before.has(key))
      )
        exclusions.set(excluded);
      blink();
      if (previousSelection !== selection) {
        flowFrame?.();
        flowFrame = undefined;
      }
      if (rows.length) {
        if (pushes.length && !transitionView && !end) {
          const pulses = events<Impulse>();
          const release = world.use(
            ...pushes.flatMap((key) => [follow(key), kick(key, pulses)]),
          );
          recoilPending = true;
          const cancel = world.beforeFrame(() => {
            recoilPending = false;
            pulses.emit(impulse(0, -0.00003));
          });
          recoil = {
            fit: original,
            stop() {
              cancel();
              release();
            },
          };
        }
        commit();
        if (flowing.size && !flowFrame) flowFrame = world.beforeFrame(move);
      } else layout.commit(null);
    },
    sample: world.beforeFrame,
    beforeRefit(draw: () => boolean, discard: () => void) {
      const turn = nextFit();
      if (!turn) return;
      const replacement = { draw, discard };
      turn.replacement = replacement;
      return () => {
        if (turn.replacement === replacement) turn.replacement = undefined;
      };
    },
    deferShow(draw: () => boolean) {
      const turn = nextFit();
      if (!turn) return false;
      turn.redraw = draw;
      return true;
    },
    suspend() {
      suspended = true;
      cancelFit();
      win.clearTimeout(blinkTimer);
      const resume = world.suspend();
      // The current transition can leave its last image in place. The
      // next accepted fit replaces it when the panel can draw again.
      transitionView?.suspend();
      return () => {
        suspended = false;
        resume();
      };
    },
    refit,
    // A keyboard action belongs to its focused binding. Looking up a point
    // on the canvas could select a different label moving across that box.
    control(button: Element) {
      for (const segment of nodes.values()) {
        const label = segment.labels.find((item) => item.button === button);
        if (label && !transitionView?.covers(segment.row))
          return label.target(0);
      }
      return undefined;
    },
    hit(x: number, y: number) {
      if (world.presentation.get().state !== "current") return;
      const hit = world.hit(x, y);
      if (!hit?.interactive) return;
      const point = layout.locate(hit);
      const target =
        point && nodes.get(hit.key)?.labels[point.index]?.target(point.u);
      // A click through departing paint would reach the destination
      // underneath. Menu controls outside a preview stay interactive.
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
      disposed = true;
      cancelFit();
      cancelShatter();
      shatterView?.dispose();
      stop();
      win.clearTimeout(blinkTimer);
      end?.();
      flowFrame?.();
      for (const key of flowing.keys()) clearFlow(key);
      for (const key of lights.keys()) removeLight(key);
      world.dispose();
      live.remove();
    },
  };
}
