import { entries, exits, isRandomEffect, type Choice, type Effect, type EffectCatalog,
  type EntryChoice, type EntrySettings, type ExitChoice, type ExitSettings } from "./effects";

type Selector<C> = { select: HTMLSelectElement; readonly value: C };
type Inputs = [params: URLSearchParams, seed: () => number, changed: () => void];

// [LAW:locality-or-seam] Pool and draw belong to the effect choice,
// sharing its reset, lock, and saved state.
function effectControl<E extends Effect>(catalog: EffectCatalog<E>, choice: Selector<Choice<E>>,
  ...[params, seed, changed]: Inputs) {
  const { phase, effects } = catalog;
  const group = document.getElementById(phase + "Pool")!;
  const hint = document.getElementById(choice.select.id + "Hint")!;
  const die = document.querySelector<HTMLButtonElement>("#" + choice.select.id + "Roll")!;
  let { pool, roll } = catalog.settings(params.get(group.id)?.split(","), Number(params.get(phase + "Roll")));
  const options = catalog.menu.map((effect) => {
    const button = document.createElement("button");
    button.type = "button";
    const label = effects[effect].label;
    button.setAttribute("aria-label", label);
    const count = document.createElement("span");
    button.append(label, count);
    button.onclick = () => {
      const enabled = pool.includes(effect);
      if (pool.length === 1 && enabled) return;
      ({ pool, roll } = catalog.settings(enabled ? pool.filter((key) => key !== effect) : [...pool, effect]));
      changed();
    };
    group.append(button);
    return { button, count, effect, label };
  });
  die.onclick = () => {
    const next = catalog.reroll(choice.value, pool, roll, seed());
    choice.select.value = next.choice;
    roll = next.roll;
    changed();
  };
  return {
    get pool() { return pool; },
    get roll() { return roll; },
    restore(enabled = catalog.all, draw = 0) { pool = enabled; roll = draw; },
    show(picks: readonly E[]) {
      const mode = choice.value;
      group.hidden = !isRandomEffect(mode);
      die.hidden = !group.hidden && pool.length === 1;
      if (!isRandomEffect(mode)) {
        hint.textContent = effects[mode].hint;
        return;
      }
      for (const { button, effect, count, label } of options) {
        const selected = pool.includes(effect);
        const last = selected && pool.length === 1;
        const n = picks.filter((e) => e === effect).length;
        count.textContent = selected && mode === "random" ? String(n) : "";
        button.setAttribute("aria-description", count.textContent ? n + " segments this pass" : "");
        button.ariaPressed = String(selected);
        button.ariaDisabled = String(last);
        button.title = last ? "Keep at least one effect" : (selected ? "Exclude " : "Include ") + label;
      }
      hint.textContent = mode === "auto" ? "This pass uses " + effects[picks[0]!].label + "."
        : "Each segment gets a random enabled effect.";
    },
  };
}

export function exitControl(choice: Selector<ExitChoice>, ...inputs: Inputs) {
  const control = effectControl(exits, choice, ...inputs);
  return {
    get settings(): ExitSettings { return { exitPool: control.pool, exitRoll: control.roll }; },
    restore(saved?: ExitSettings) { control.restore(saved?.exitPool, saved?.exitRoll); },
    show: control.show,
  };
}
export function entryControl(choice: Selector<EntryChoice>, ...inputs: Inputs) {
  const control = effectControl(entries, choice, ...inputs);
  return {
    get settings(): EntrySettings { return { entryPool: control.pool, entryRoll: control.roll }; },
    restore(saved?: EntrySettings) { control.restore(saved?.entryPool, saved?.entryRoll); },
    show: control.show,
  };
}
