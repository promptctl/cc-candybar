import { btn, $, el, button, icon, fill } from "./ui";
import { controls, roll } from "./settings";
import type { Instrument } from "./instrument";
import type { Curve } from "./easing";
import { row, toggleLock, type Binding } from "./controls";
import { curveName } from "./curve-library";
import type { timeline } from "./transport";

// [LAW:composability] The gallery mounts the real controls against the same edit binding as the instrument.
export function toolbox(
  scene: Instrument,
  store: Binding,
  source: (key: string) => void,
  clock: ReturnType<typeof timeline>,
  compare: (curve: Curve) => void,
) {
  const root = $("#toolshelf");
  root.innerHTML =
    '<div class="section-title"><h2>Control gallery</h2><span>These are live controls. Edits here change the take above.</span></div>';
  const dock = el("div", "dock"),
    monitor = el("div", "watch"),
    grid = el("div", "specimens");
  root.append(dock);
  dock.append(monitor, grid);
  // [LAW:one-source-of-truth] Mirror the stage without a second simulation or rendering loop.
  const view = el("canvas");
  view.width = 750;
  view.height = 480;
  const ctx = view.getContext("2d")!,
    master = $<HTMLCanvasElement>("#scene");
  let visible = false;
  const play = button("Toggle playback", clock.toggle, "bare", "play");
  const time = el("input");
  time.type = "range";
  time.min = "0";
  time.max = String(scene.duration);
  time.step = "any";
  time.setAttribute("aria-label", "Gallery playhead");
  time.oninput = () => clock.seek(time.valueAsNumber);
  const output = el("output"),
    bar = el("div", "transport");
  bar.append(play, time, output);
  function mirror() {
    ctx.drawImage(master, 0, 0, view.width, view.height);
    time.value = String(clock.time);
    fill(time);
    output.textContent = clock.time.toFixed(2) + " s";
    const state = clock.playing ? "Pause" : "Play";
    if (state !== play.title) {
      play.title = play.ariaLabel = state;
      play.replaceChildren(icon(state === "Play" ? "play" : "pause"));
    }
  }
  new MutationObserver(() => {
    if (visible) mirror();
  }).observe(btn("play"), { attributes: true, attributeFilter: ["aria-label"] });
  new IntersectionObserver(([entry]) => {
    visible = entry!.isIntersecting;
    if (visible) mirror();
  }).observe(view);
  monitor.append(view, bar);
  function card(n: string, name: string, description: string, tab: string) {
    const c = el("article"),
      head = el("div", "spec-head");
    const code = button("Source for " + name, () => source(tab), "bare", "code");
    head.append(el("span", "kind", n), el("h3", "", name), code);
    const sample = el("div", "sample");
    c.append(head, el("p", "", description), sample);
    grid.append(c);
    return sample;
  }
  const all = controls(scene);
  const target = all.find((c) => c.key === scene.motion.key)!;
  const field = card(
    "01",
    "Value & curve",
    "Type a value, drag the slider or draw its path. Use the curve button to set a destination.",
    "Inspector",
  );
  const control = row(target, store, field);
  const chance = card(
    "02",
    "Lock & roll",
    "Protect your favorite setting, then roll the others. Each control gets a separate draw from the seed.",
    "Settings",
  );
  const rollable = all.filter((c) => c.roll !== false).slice(0, 3);
  const chips = el("div", "chipset");
  const pins = rollable.map(({ key, label }) => {
    const chip = button(label, () => toggleLock(store, key));
    chip.title = "Lock " + label;
    chips.append(chip);
    return chip;
  });
  const dice = button(
    "Roll these controls",
    () => store.commit(roll(store.read(), rollable)),
    "bare",
    "dice",
  );
  chips.append(dice);
  chance.append(chips);
  const cue = card(
    "03",
    "Action marks",
    "Add a timed action. Choose a mark to see its effect a quarter second later.",
    "Host",
  );
  const marks = el("div", "chipset");
  cue.append(marks);
  const choice = card(
    "04",
    "Discrete choices",
    "Use a named option for a distinct mode. Each choice can be locked or reset independently.",
    "Controls",
  );
  const picker = all.find((c) => c.kind === "choice");
  const choices = picker ? row(picker, store, choice) : undefined;
  if (!picker) choice.parentElement!.remove();
  const history = card(
    "05",
    "Take management",
    "Keep a named copy, move it as JSON or inspect exactly what will be saved.",
    "Take",
  );
  history.append(
    button("Save copy", () => btn("save").click(), "outline", "save"),
    button("View JSON", () => source("Take"), "outline", "code"),
  );
  const blend = card(
    "06",
    "Reuse easing",
    "Send any animated setting to the comparison below. Only the shape travels between instruments.",
    "Easing",
  );
  const list = el("div", "chipset");
  blend.append(list);
  return {
    sync() {
      control.sync();
      choices?.sync();
      const t = store.read();
      pins.forEach((pin, i) => {
        const c = rollable[i]!,
          active = t.locked.includes(c.key),
          n = t.values[c.key]!;
        pin.ariaPressed = String(active);
        pin.replaceChildren(
          icon(active ? "lock" : "unlock"),
          c.label +
            " " +
            (c.kind === "choice"
              ? c.labels[n]
              : c.kind === "toggle"
                ? n
                  ? "on"
                  : "off"
                : String(n)),
        );
      });
      dice.disabled = rollable.every((c) => t.locked.includes(c.key));
      marks.replaceChildren(
        button(scene.action, clock.fire, "outline", "add"),
        ...t.actions.map((a) =>
          button(a.toFixed(2) + "s", () => {
            clock.seek(Math.min(scene.duration, a + 0.25));
            $(".bench").scrollIntoView();
          }),
        ),
      );
      const ramps = Object.entries(t.ramps).flatMap(([key, r]) =>
        "curve" in r ? [[key, r] as const] : [],
      );
      list.replaceChildren(
        ...ramps.map(([key, r]) =>
          button(
            all.find((c) => c.key === key)!.label + " · " + curveName(r.curve),
            () => {
              compare(r.curve);
              $("#relay").scrollIntoView();
            },
            "outline",
            "curve",
          ),
        ),
      );
      if (!ramps.length)
        list.append(
          button(
            "Animate " + target.label,
            () => field.querySelector<HTMLButtonElement>(".ease")!.click(),
            "outline",
            "curve",
          ),
        );
    },
    tick(f: import("./instrument").Frame) {
      control.meter(f);
      if (visible) mirror();
    },
  };
}
