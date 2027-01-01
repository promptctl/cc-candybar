import { formatUnit } from "./controls";
import { $, btn, el, input, icon, fill, tell, download } from "./ui";
import type { Instrument } from "./instrument";
import type { Binding } from "./controls";

export function timeline(scene: Instrument, store: Binding, render: (time: number) => void) {
  const { duration } = scene;
  const slider = input("time"),
    speed = $<HTMLSelectElement>("#speed"),
    play = btn("play"),
    loop = btn("loop");
  const canvas = $<HTMLCanvasElement>("#scene"),
    expand = btn("expand");
  let playing = false,
    last = 0,
    at = 0;
  slider.max = String(duration);
  function draw(t: number) {
    at = t;
    slider.value = String(t);
    fill(slider);
    $("#elapsed").textContent = t.toFixed(2) + " / " + duration.toFixed(0) + " s";
    render(t);
  }
  let request: number | undefined;
  function schedule() {
    if (request !== undefined) cancelAnimationFrame(request);
    last = performance.now();
    request = playing && !document.hidden && !document.querySelector("dialog[open]")
      ? requestAnimationFrame(frame) : undefined;
  }
  function run(on: boolean) {
    playing = on;
    schedule();
    play.replaceChildren(icon(on ? "pause" : "play"));
    play.title = on ? "Pause (P)" : "Play (P)";
    play.setAttribute("aria-label", on ? "Pause" : "Play");
    $("#state").textContent = on ? "Playing" : "Paused";
    $(".live").classList.toggle("paused", !on);
  }
  function seek(t: number) {
    run(false);
    draw(t);
  }
  function restart() {
    draw(0);
    run(true);
  }
  function fire() {
    if (duration - at < 0.08) draw(0);
    const t = store.read(),
      actions = [...t.actions, at].sort((a, b) => a - b);
    store.commit({ ...t, actions });
    run(true);
  }
  function mark() {
    const { actions } = store.read();
    $("#marks").replaceChildren(
      ...actions.map((time) => {
        const n = el("i");
        n.style.left = (100 * time) / duration + "%";
        return n;
      }),
    );
    $(".cue").hidden = !actions.length;
    $("#count").textContent =
      scene.action + " · " + actions.length + " timed " + (actions.length === 1 ? "mark" : "marks");
  }
  btn("clear").onclick = () => store.commit({ ...store.read(), actions: [] });
  btn("go").onclick = fire;
  btn("step").onclick = () => seek(Math.min(duration, at + 1 / 60));
  btn("replay").onclick = restart;
  function toggle() {
    if (!playing && at >= duration) restart();
    else run(!playing);
  }
  play.onclick = toggle;
  slider.oninput = () => seek(slider.valueAsNumber);
  loop.onclick = () => (loop.ariaPressed = String(loop.ariaPressed !== "true"));
  expand.onclick = () => {
    const focus = document.body.classList.toggle("focus");
    expand.replaceChildren(icon(focus ? "exit" : "expand"));
    expand.ariaPressed = String(focus);
    expand.title = focus ? "Exit focus (Esc)" : "Focus mode (F)";
  };
  btn("png").onclick = () =>
    download(
      scene.slug + "-" + store.read().seed + "-" + at.toFixed(2) + ".png",
      canvas.toDataURL(),
    );
  // [LAW:no-ambient-temporal-coupling] Only the transport advances time. A seek samples exactly one instant.
  function frame(now: number) {
    request = undefined;
    const elapsed = Math.max(0, now - last);
    last = now;
    if (playing && !document.hidden && !document.querySelector("dialog[open]")) {
      const next = at + (elapsed / 1000) * Number(speed.value);
      if (next >= duration && loop.ariaPressed !== "true") seek(duration);
      else {
        draw(next % duration);
        request = requestAnimationFrame(frame);
      }
    }
  }
  document.addEventListener("visibilitychange", schedule);
  // The captured close runs before a transient editor removes its dialog.
  document.addEventListener("close", event => {
    if (event.target instanceof HTMLDialogElement) schedule();
  }, true);
  window.addEventListener("keydown", (e) => {
    if (
      document.querySelector("dialog[open]") ||
      e.altKey ||
      e.repeat ||
      e.target instanceof HTMLInputElement ||
      e.target instanceof HTMLSelectElement
    )
      return;
    if (e.ctrlKey || e.metaKey) {
      if (e.code === "KeyZ") {
        e.preventDefault();
        btn(e.shiftKey ? "redo" : "undo").click();
      }
      return;
    }
    if (
      e.code === "Space" &&
      e.target instanceof HTMLButtonElement &&
      e.target.matches(":focus-visible")
    )
      return;
    if (e.key === "Escape" && expand.ariaPressed === "true") expand.click();
    const key: Record<string, string> = {
      Space: "go",
      KeyP: "play",
      KeyR: "replay",
      Period: "step",
      KeyF: "expand",
    };
    const id = key[e.code];
    if (id) {
      e.preventDefault();
      btn(id).click();
    }
  });
  return {
    get playing() {
      return playing;
    },
    draw: () => draw(at),
    get time() {
      return at;
    },
    mark,
    fire,
    toggle,
    restart,
    seek,
    start() {
      draw(0);
      run(!matchMedia("(prefers-reduced-motion: reduce)").matches);
    },
  };
}
export function meters(scene: Instrument) {
  let latest: readonly number[] = [];
  const items = scene.meters.map(({ label, unit, digits }, i) => {
    const b = el("button"),
      cap = el("span", "cap", label),
      value = el("strong"),
      delta = el("span", "delta");
    const fmt = new Intl.NumberFormat("en-US", {
      minimumFractionDigits: digits,
      maximumFractionDigits: digits,
    });
    b.append(cap, icon("pin"), value, delta);
    b.title = "Pin " + label + " to compare";
    b.ariaPressed = "false";
    $("#meters").append(b);
    let anchor: number | undefined;
    function update() {
      const n = latest[i]!;
      value.textContent = fmt.format(n) + formatUnit(unit);
      delta.textContent =
        anchor === undefined ? "" : (n >= anchor ? "+" : "") + fmt.format(n - anchor);
    }
    b.onclick = () => {
      anchor = anchor === undefined ? latest[i] : undefined;
      b.ariaPressed = String(anchor !== undefined);
      update();
      tell(label + (anchor === undefined ? " unpinned" : " pinned at " + value.textContent));
    };
    return update;
  });
  return (values: readonly number[]) => {
    latest = values;
    items.forEach((show) => show());
  };
}
