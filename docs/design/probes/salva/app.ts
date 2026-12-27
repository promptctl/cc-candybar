import { display } from "../../../../packages/motion/src/display";
import {
  Playback,
  type SavedPlayback,
} from "../../../../packages/motion/src/playback";
import { frameGraph } from "../../../../packages/motion/example/frame-graph";
import {
  initial,
  ready,
  tank,
  hz,
  Tank,
  type TankState,
  type Setup,
} from "./tank";
import { view } from "./view";

const byId = (id: string) => document.getElementById(id)!;
const state = byId("state");
async function start() {
  await ready();
  const canvas = document.querySelector("canvas")!;
  const painter = view(canvas),
    graph = frameGraph(byId("graph"));
  const first = tank(initial);
  await painter.prepare(first);
  const play = (t: Tank) => new Playback(t, Tank.open, hz, performance.now());
  let playback = play(first);
  let held: number | undefined;
  let saved: SavedPlayback<TankState> | undefined;
  const animation = display(window, frame);
  const cut = document.querySelector<HTMLButtonElement>("#cut")!;
  const pause = byId("pause");
  const save = document.querySelector<HTMLButtonElement>("#save")!;
  const restore = document.querySelector<HTMLButtonElement>("#restore")!;
  function advance() {
    playback.advance(performance.now());
  }
  function frame() {
    advance();
    const t = playback.current;
    painter.draw(t, t.positions(), t.setup.density < 1000);
    const label = playback.status;
    if (state.textContent !== label) state.textContent = label;
    graph.frame(t.tick);
    if (label === "Running") animation.schedule();
    else graph.pause();
  }
  function refresh() {
    pause.textContent = playback.status === "Paused" ? "Resume" : "Pause";
    cut.disabled = !playback.current.joint;
    animation.schedule();
  }
  function wake() {
    playback.resume(performance.now());
    refresh();
  }
  function release() {
    if (held === undefined) return;
    advance();
    const pointer = held;
    held = undefined;
    playback.current.release();
    save.disabled = false;
    if (canvas.hasPointerCapture(pointer))
      canvas.releasePointerCapture(pointer);
  }
  function showSetup() {
    graph.pause();
    const t = playback.current;
    byId("count").textContent = t.liquid
      ? (t.positions()!.length / 2).toLocaleString("en-US") + " particles"
      : "Rigid ballast";
    for (const name of ["load", "density"] as const) {
      document.querySelector<HTMLInputElement>(
        `input[name="${name}"][value="${t.setup[name]}"]`,
      )!.checked = true;
    }
    refresh();
  }
  function reset(next: Setup) {
    const fresh = tank(next);
    release();
    playback.current.dispose();
    playback = play(fresh);
    showSetup();
  }
  const events = new AbortController();
  const options = { signal: events.signal };
  const on = (id: string, run: () => void) =>
    byId(id).addEventListener("click", run, options);
  for (const id of ["shake", "turn"] as const)
    on(id, () => {
      release();
      advance();
      playback.current.driveVessel(id);
      wake();
    });
  on("cut", () => {
    advance();
    playback.edit((draft) => draft.cut());
    wake();
  });
  for (const payload of ["drop", "miss"] as const)
    on(payload, () => reset({ ...playback.current.setup, payload }));
  on("reset", () => reset({ ...playback.current.setup, payload: "tag" }));
  on("save", () => {
    saved = playback.capture(performance.now());
    byId("saved").textContent =
      "· " + (saved.state.tick / hz).toFixed(2) + " s";
    restore.disabled = false;
  });
  on("restore", () => {
    if (!saved) return;
    release();
    const next = Playback.restore(saved, Tank.open, hz, performance.now());
    playback.current.dispose();
    playback = next;
    showSetup();
  });
  on("pause", () => {
    if (playback.status === "Paused") {
      wake();
      return;
    }
    release();
    playback.pause(performance.now());
    refresh();
  });
  const selector = (name: string) =>
    document.querySelector<HTMLInputElement>(`input[name="${name}"]:checked`)!
      .value;
  document.querySelector("form")!.addEventListener(
    "change",
    () => {
      const load = selector("load");
      reset({
        load: load === "dense" || load === "ballast" ? load : "water",
        payload: "tag",
        density: Number(selector("density")),
      });
    },
    options,
  );
  canvas.addEventListener(
    "pointerdown",
    (e) => {
      if (held !== undefined || e.button !== 0) return;
      advance();
      const { x, y } = painter.locate(e);
      if (!playback.current.grab(x, y)) return;
      save.disabled = true;
      held = e.pointerId;
      canvas.setPointerCapture(e.pointerId);
      wake();
    },
    options,
  );
  canvas.addEventListener(
    "pointermove",
    (e) => {
      if (e.pointerId !== held) return;
      const { x, y } = painter.locate(e);
      advance();
      playback.current.move(x, y);
    },
    options,
  );
  for (const name of [
    "lostpointercapture",
    "pointercancel",
    "pointerup",
  ] as const)
    canvas.addEventListener(
      name,
      (e) => {
        if (e.pointerId === held) release();
      },
      options,
    );
  const resize = new ResizeObserver(() => animation.schedule());
  resize.observe(canvas);
  let resumeVisible = false;
  document.addEventListener(
    "visibilitychange",
    () => {
      if (document.hidden) {
        animation.cancel();
        release();
        resumeVisible = playback.status === "Running";
        if (resumeVisible) playback.pause(performance.now());
      } else {
        if (resumeVisible) wake();
        else refresh();
      }
    },
    options,
  );
  window.addEventListener(
    "pagehide",
    (e) => {
      if (e.persisted) return;
      events.abort();
      resize.disconnect();
      animation.cancel();
      release();
      playback.current.dispose();
      painter.dispose();
      graph.dispose();
    },
    options,
  );
  for (const controls of document.querySelectorAll("fieldset[disabled]"))
    (controls as HTMLFieldSetElement).disabled = false;
  showSetup();
}
start().catch((error) => {
  state.textContent = "Unavailable";
  byId("help").textContent = String(error);
  console.error(error);
});
