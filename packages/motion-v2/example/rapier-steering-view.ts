import type { Outcome } from "@promptctl/candymotion";
import { loadRapier } from "@promptctl/candymotion/rapier";
import { onDemand, playback } from "./host.js";
import { steering } from "./rapier-steering.js";

type Reading = ReturnType<ReturnType<typeof steering>["read"]>;
type Lens = "overview" | "closeup";

function draw(ctx: CanvasRenderingContext2D, lens: Lens, state: Reading) {
  const { sign, beacon } = state;
  const wide = lens === "overview";
  const signX = sign?.x ?? beacon?.x ?? 0;
  const beaconX = beacon?.x ?? signX;
  const centre = wide ? 0 : (signX + beaconX) / 2;
  const half = wide
    ? Math.max(2.5, Math.abs(signX) * 1.15, Math.abs(beaconX) * 1.15)
    : Math.max(0.055, Math.abs(signX - beaconX) * 0.9);
  const pixel = (x: number) => 625 + 420 * ((x - centre) / half);

  ctx.fillStyle = "#0d1920";
  ctx.fillRect(0, 0, 1120, 320);
  ctx.font = "500 28px system-ui";
  ctx.textAlign = "center";
  for (let i = -4; i <= 4; i++) {
    const x = 625 + i * 105;
    ctx.fillStyle = i === 0 ? "#69808e" : "#293941";
    ctx.fillRect(x - 1, 60, 2, 238);
    if (i % 2 === 0) {
      ctx.fillStyle = "#c3d3dc";
      ctx.fillText((centre + (half * i) / 4).toFixed(wide ? 2 : 3), x, 41, 185);
    }
  }
  ctx.textAlign = "left";
  ctx.fillText("x  /  m", 28, 41);

  function lane(
    label: string,
    y: number,
    ink: string,
    body: Reading["sign"],
    goal?: number,
  ) {
    ctx.fillStyle = "#263942";
    ctx.fillRect(178, y - 4, 896, 8);
    ctx.font = "600 32px system-ui";
    ctx.fillStyle = ink;
    ctx.fillText(label, 28, y + 10);
    if (wide && goal !== undefined) {
      const target = pixel(goal);
      ctx.fillRect(target - 2, y - 48, 4, 90);
      ctx.fillRect(target, y - 48, 27, 16);
    }
    if (!body) return;
    const { x, vx } = body;
    const marker = pixel(x);
    ctx.beginPath();
    ctx.roundRect(marker - 34, y - 24, 68, 48, 9);
    ctx.fill();
    ctx.fillStyle = "#102029";
    ctx.fillRect(marker - 2, y - 24, 4, 48);
    if (vx !== 0) {
      const side = Math.sign(vx);
      ctx.beginPath();
      ctx.moveTo(marker + side * 12, y - 11);
      ctx.lineTo(marker + side * 25, y);
      ctx.lineTo(marker + side * 12, y + 11);
      ctx.fill();
    }
  }

  lane("Sign", 117, "#60e2cd", sign, state.signGoal);
  lane("Beacon", 242, "#ffbf6d", beacon, state.beaconGoal);
}

async function mount(doc: Document) {
  const fork = await loadRapier();
  const element = (id: string) => doc.getElementById(id)!;
  const button = (id: string) => element(id) as HTMLButtonElement;
  const status = element("status");
  const play = button("play");
  const step = button("step");
  const swap = button("swap");
  const release = button("release");
  const rate = element("rate") as HTMLSelectElement;
  const retry = button("retry");
  const coil = button("coil");
  const restart = button("restart");
  let trial = steering(fork);
  let state = trial.read();

  function view(lens: Lens) {
    const panel = element(lens + "-panel");
    const toggle = element(lens + "-toggle") as HTMLInputElement;
    const ctx = (element(lens) as HTMLCanvasElement).getContext("2d")!;
    const stamp = element(lens + "-stamp");
    let paints = 0;
    function paint() {
      if (!toggle.checked) return;
      draw(ctx, lens, state);
      stamp.textContent = `Tick ${state.tick} · Rev ${state.revision} · Draws ${++paints}`;
    }
    function attach() {
      panel.hidden = !toggle.checked;
      paint();
    }
    toggle.onchange = attach;
    toggle.disabled = false;
    attach();
    return paint;
  }
  const overview = view("overview");
  const closeup = view("closeup");
  let playing: ReturnType<typeof start> | undefined;
  let mode: "ready" | "retry" | "stopped" = "ready";

  function controls() {
    play.textContent = playing ? "Pause" : "Play";
    play.disabled = rate.disabled = mode !== "ready";
    step.disabled = play.disabled || !!playing;
    release.disabled = play.disabled || state.signGoal === undefined;
    swap.disabled = release.disabled || state.beaconGoal === undefined;
    retry.disabled = mode !== "retry";
    coil.disabled = mode !== "ready";
    rate.value = String(state.rate);
  }

  function publish(fresh = false) {
    const prior = state;
    state = trial.read();
    const { tick, revision, steps, owed, remainder, receipts } = state;
    for (const [id, value] of Object.entries({
      tick,
      revision,
      steps,
      owed,
      remainder,
    }))
      element(id).textContent = String(value);
    for (const name of ["sign", "beacon"] as const) {
      element(name + "-goal").textContent = String(
        state[`${name}Goal`] ?? "Free",
      );
      element(name + "-x").textContent = state[name]?.x.toFixed(5) ?? "—";
      element(name + "-momentum").textContent =
        state[`${name}Momentum`]?.toFixed(3) ?? "—";
    }
    element("receipts").textContent = receipts.length
      ? receipts
          .map((r) => `${r.source} ${r.newtons > 0 ? "+" : ""}${r.newtons} N`)
          .join(" · ")
      : "No forces delivered.";
    if (fresh || prior.tick !== tick || prior.revision !== revision) {
      overview();
      closeup();
    }
    controls();
  }

  function pause() {
    playing?.timer.stop();
    playing = undefined;
  }

  function refused(reason: string) {
    pause();
    if (reason === "numerical fault" || reason === "disposed world")
      mode = "stopped";
    if (reason === "numerical fault") publish();
    controls();
    status.textContent =
      mode === "retry"
        ? "Step refused. Change the goal and retry the owed step with the same coil force."
        : `Stopped — ${reason}. Restart to begin again.`;
  }

  function start() {
    const now = performance.now();
    const run = playback(trial, now);
    const timer = onDemand(
      {
        time: trial,
        advance(at) {
          const result = run.advance(at);
          if (result.accepted) publish();
          return result;
        },
      },
      now,
      window,
      publish,
      refused,
    );
    return { run, timer };
  }

  function finish(result: Outcome<unknown>) {
    if (result.accepted) publish();
    else {
      if (
        result.cause !== "numerical fault" &&
        result.cause !== "disposed world"
      )
        publish();
      refused(result.cause);
    }
  }

  function pausePlayback() {
    const active = playing;
    if (!active) return;
    pause();
    status.textContent = "Paused.";
    finish(active.run.advance(performance.now()));
  }

  play.onclick = () => {
    if (playing) pausePlayback();
    else {
      playing = start();
      status.textContent = "Playing.";
      controls();
    }
  };
  step.onclick = () => {
    status.textContent = "Advanced one interval.";
    finish(trial.advance());
  };
  function edit(action: () => Outcome<unknown>, message: string) {
    status.textContent = message;
    if (playing) playing.timer.input(playing.run.input(action))();
    else finish(action());
  }
  swap.onclick = () =>
    edit(trial.swapGoals, "Goals swapped. Both pieces keep their momentum.");
  release.onclick = () => edit(trial.retireSignGoal, "The sign is coasting.");
  rate.onchange = () => {
    const speed = Number(rate.value);
    const active = playing;
    if (active) active.timer.input((now) => active.run.speed(now, speed))();
    else finish(trial.setRate(speed));
  };

  function reset(kind: "goals" | "coil") {
    pause();
    trial.dispose();
    trial = steering(fork, kind);
    mode = "ready";
    status.textContent = "Swap the goals, then step to compare the two pieces.";
    publish(true);
  }
  restart.onclick = () => reset("goals");
  coil.onclick = () => {
    reset("coil");
    const result = trial.attemptCoil();
    if (!result.accepted && result.cause === "incompatible endpoint")
      mode = "retry";
    finish(result);
  };
  // The refused attempt already accounted for 105 ms of host time.
  retry.onclick = () => {
    const result = trial.correctGoalAndRetry();
    if (result.accepted) {
      mode = "ready";
      status.textContent =
        "Step accepted with the corrected goal and the original coil.";
    }
    finish(result);
  };
  window.addEventListener("pagehide", (event) => {
    if (event.persisted) pausePlayback();
    else {
      pause();
      trial.dispose();
    }
  });
  publish();
  restart.disabled = false;
  element("loading").hidden = true;
}

if (typeof document !== "undefined")
  void mount(document).catch((error: unknown) => {
    document.getElementById("loading")!.textContent =
      error instanceof Error
        ? error.message
        : "The steering study could not start.";
  });
