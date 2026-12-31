import { loadRapier } from "@promptctl/candymotion/rapier";
import { exposureView } from "../../exposure-view.js";
import { liveSign, type LiveStatus } from "./live.js";
import { marquee, type WindowName } from "./marquee.js";
import { glasswing } from "./study.js";

const node = (id: string) => document.getElementById(id)!;
const button = (id: string) =>
  document.querySelector<HTMLButtonElement>(`#${id}`)!;
const rate = document.querySelector<HTMLSelectElement>("#rate")!;
const layout = document.querySelector<HTMLSelectElement>("#layout")!;
const host = {
  now: () => performance.now(),
  schedule(delay: number, wake: () => void) {
    const id = window.setTimeout(wake, delay);
    return () => window.clearTimeout(id);
  },
};
function text(id: string, value: number | string) {
  const target = node(id);
  if (target.textContent !== String(value)) target.textContent = String(value);
}

const prompts = {
  start: [
    "Ready",
    "Press Play to energize the coil. The sign will pause for your next cue.",
  ],
  moving: [
    "In motion",
    "Follow the pieces along the tracks. The next control will light up.",
  ],
  reverse: [
    "Coil on",
    "Reverse the current and swap the magnets’ destinations.",
  ],
  "retry-reversal": [
    "Move refused",
    "The coral magnet would cross its limit. Keep the new current and change its target.",
  ],
  left: [
    "Reversed",
    "The magnets are moving. Open the left shutter to uncover half the entrance.",
  ],
  right: [
    "Half open",
    "The right end still blocks the wing. Open the other shutter.",
  ],
  "retry-opening": [
    "Gate held",
    "The interlock refused the final opening. Release it to let the wing move.",
  ],
  strike: [
    "At rest",
    "The eyes are lit. Try a flash in the close-up, then strike the free wing.",
  ],
  done: [
    "At rest",
    "The bumper stopped the wing. Reset to run the sign again.",
  ],
} as const;

function panel({
  cue,
  scene,
  tick,
  revision,
  running,
  backlog,
  nativeSteps,
  rate: speed,
  fault,
}: LiveStatus) {
  const [label, prompt] = prompts[cue];
  const paused = cue === "moving" && !running;
  const retry = !fault && (cue === "retry-reversal" || cue === "retry-opening");
  text("phase", fault ? "Stopped" : paused ? "Paused" : label);
  const instruction = paused
    ? "Play to continue, or step through one physical interval."
    : prompt;
  text("cue", fault ? `${fault} · Reset to restart the sign.` : instruction);
  node("phase").toggleAttribute("data-hold", retry || !!fault);
  button("retry").hidden = !retry;
  text(
    "retry",
    cue === "retry-reversal" ? "Change goal & retry" : "Release & retry",
  );
  const transport = !fault && (cue === "start" || cue === "moving");
  button("play").disabled = !transport;
  button("play").classList.toggle("running", running);
  button("play").classList.toggle("current", transport);
  text("play", running ? "Pause" : "Play");
  button("step").disabled = !transport;
  for (const name of ["reverse", "left", "right", "strike"]) {
    button(name).disabled = !!fault || cue !== name;
    button(name).classList.toggle("current", !fault && cue === name);
  }
  rate.value = String(speed);
  rate.disabled = !!fault;
  const { glass, shutters, print } = scene;
  button("join").disabled = !!fault || glass.kind === "joined";
  text("join", glass.kind === "joined" ? "Glass joined" : "Join glass");
  text("tick", tick);
  text("revision", revision);
  text("native", nativeSteps);
  text("owed", backlog);
  const loads = scene.receipts.map(({ source }) => source);
  text(
    "loads",
    loads.length ? `Tick ${tick} delivered ${loads.join(", ")}.` : "",
  );
  text("amps", scene.amps);
  text("area", shutters.reading.area);
  text(
    "wing",
    scene.waiting
      ? shutters.reading.clear
        ? "moving"
        : "waiting"
      : scene.wingFits
        ? "inside"
        : "free",
  );
  text("length", (glass.metres * 100).toFixed(2));
  text("transmitted", glass.transmitted.toFixed(3));
  text("reflected", print.reflected.toFixed(3));
  const rim = glass.origins.map(
    ({ pane, parameter }) => `${pane} at ${(100 * parameter).toFixed(1)}%`,
  );
  text(
    "rim",
    `${glass.ties.length} equally near points. The shared edge traces to ${rim.join(" and ")}.`,
  );
  text(
    "varnish",
    `${print.incident.toFixed(2)} W/m² incident · ${(print.reflectance * 100).toFixed(2)}% reflected.`,
  );
}

let draws = 0;

function camera(app: ReturnType<typeof liveSign>, name: WindowName) {
  const screen = node(name);
  const detail = name === "closeup";
  const toggle = button(`${name}-toggle`);
  const stamp = `${name}-stamp`;
  let view: ReturnType<typeof exposureView> | undefined;
  function attached(active: boolean) {
    toggle.setAttribute("aria-pressed", String(active));
    toggle.textContent = active ? "Detach" : "Attach";
    if (detail) button("flash").disabled = !active;
  }
  function detach(message = "View detached") {
    view?.dispose();
    view = undefined;
    attached(false);
    const note = document.createElement("p");
    note.textContent = message;
    screen.replaceChildren(note);
    text(stamp, "");
    if (detail) {
      text("reference", "—");
      text("gain", "—");
    }
  }
  function attach() {
    const draw = marquee(screen, name);
    attached(true);
    view = exposureView<LiveStatus["scene"]>(
      app.observe,
      (scene, exposure) => {
        draw(scene, exposure);
        text(stamp, `Tick ${scene.tick} · Rev ${scene.revision}`);
        if (detail) {
          text("reference", exposure.reference.toFixed(3));
          text("gain", exposure.stops.toFixed(2));
        }
        text("draws", ++draws);
      },
      {
        now: host.now,
        request(paint) {
          const frame = requestAnimationFrame(() => {
            paint();
            if (view?.failure)
              detach("Paint failed. Attach to open a fresh view.");
          });
          return () => cancelAnimationFrame(frame);
        },
      },
    );
    if (view.failure) detach("View unavailable. Attach to try again.");
  }
  attach();
  return {
    toggle() {
      if (view) detach();
      else attach();
    },
    flash: () => view?.flash(),
    detach,
  };
}

function install(fork: Awaited<ReturnType<typeof loadRapier>>) {
  const version = new URL(import.meta.url).searchParams.get("v");
  if (version) {
    document
      .querySelectorAll<HTMLAnchorElement>(".reports a")
      .forEach((link) => {
        const report = new URL(link.href);
        report.searchParams.set("v", version);
        link.href = report.href;
      });
  }
  function start() {
    const speed = Number(rate.value);
    const app = liveSign(
      glasswing(fork, layout.value === "packed" ? "packed" : "record"),
      host,
      panel,
    );
    if (speed !== 1) app.setRate(speed);
    panel(app.status());
    draws = 0;
    const balcony = camera(app, "balcony");
    const closeup = camera(app, "closeup");
    return {
      app,
      balcony,
      closeup,
      dispose() {
        balcony.detach();
        closeup.detach();
        app.dispose();
      },
    };
  }
  let show = start();
  function reset() {
    show.dispose();
    show = start();
  }
  button("play").onclick = () => show.app.play(!show.app.status().running);
  button("step").onclick = () => show.app.step();
  button("reverse").onclick = () => show.app.reverse();
  button("left").onclick = () => show.app.openLeft();
  button("right").onclick = () => show.app.openRight();
  button("retry").onclick = () => show.app.retry();
  button("join").onclick = () => show.app.joinGlass();
  button("strike").onclick = () => show.app.strike();
  button("reset").onclick = reset;
  button("flash").onclick = () => show.closeup.flash();
  button("balcony-toggle").onclick = () => show.balcony.toggle();
  button("closeup-toggle").onclick = () => show.closeup.toggle();
  rate.onchange = () => show.app.setRate(Number(rate.value));
  layout.onchange = reset;
  window.addEventListener("pagehide", (event) => {
    if (!event.persisted) show.dispose();
  });
}

try {
  install(await loadRapier());
  node("loading").hidden = true;
  node("console").inert = false;
} catch (error) {
  text("loading", "The sign could not start. Reload the study to try again.");
  console.error(error);
}
