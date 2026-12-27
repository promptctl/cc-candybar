import { observable, runInAction } from "mobx";
import {
  three,
  type Device,
  MotionError,
  type Reading,
  type Recording,
} from "@promptctl/motion";
import { observe } from "@promptctl/motion/mobx";
import { mountHost, type Command, type Label } from "./hosts";
import { controls, forecast } from "./rehearsal";
import { frameGraph } from "./frame-graph";

function chart(
  section: HTMLElement,
  { hit, wait }: ReturnType<typeof forecast>,
) {
  const high = Math.max(1, ...hit, ...wait);
  function plot(trace: number[], path: string, legend: string) {
    const curve = trace.map((v, i) => [
      (320 * i) / (trace.length - 1),
      69 - (64 * v) / high,
    ]);
    section.querySelector(path)!.setAttribute("d", "M" + curve.join(" L"));
    section.querySelector(legend)!.textContent =
      Math.max(...trace).toFixed(1) + " px";
  }
  plot(hit, ".hit", ".peak");
  plot(wait, ".wait", ".baseline");
}

function report(error: unknown) {
  const message = error instanceof Error ? error.message : String(error);
  document.querySelector("#error")!.textContent = `Last error · ${message}`;
}

function experiment(
  kind: "strip" | "panel",
  device: Device,
  speed: Reading<number>,
  record: HTMLInputElement,
) {
  const template = document.querySelector<HTMLTemplateElement>("#experiment")!;
  const section = template.content
    .querySelector("section")!
    .cloneNode(true) as HTMLElement;
  const stage = section.querySelector<HTMLElement>(".stage")!;
  const activity = section.querySelector<HTMLElement>(".activity")!;
  const message = section.querySelector<HTMLOutputElement>(".message")!;
  const compare = section.querySelector<HTMLButtonElement>(".compare")!;
  const reset = section.querySelector<HTMLButtonElement>(".restart")!;
  const forecastTime = section.querySelector<HTMLElement>(".caption span")!;
  const strip = kind === "strip";
  section.id = kind;
  stage.classList.add(kind);
  section.querySelector("h2")!.textContent = strip
    ? "RichJS terminal"
    : "React controls";
  section.querySelector(".number")!.textContent = strip ? "01" : "02";
  const grid = section.querySelector("pattern")!;
  grid.id = kind + "-grid";
  section.querySelector("rect")!.setAttribute("fill", `url(#${grid.id})`);
  document.querySelector("#experiments")!.append(section);

  function mount() {
    const input = controls(speed);
    const host = mountHost(kind, stage, device, input.setup, activate);
    const { world } = host;
    const graph = frameGraph(
      section.querySelector<HTMLElement>(".frame-graph")!,
    );
    let launched = false;
    let savedPulses = 0;
    let label: Label = "Launch";
    let tight = false;
    let pulses = 0;
    let initial = true;
    let atLaunch = false;
    let history: Recording | undefined;

    function status() {
      const action =
        label === "Redo" ? "Launch undone" : launched ? "Launched" : "Ready";
      message.value = `${action} · ${pulses} pulse${pulses === 1 ? "" : "s"} · Gate ${tight ? "closed" : "open"}`;
    }

    // Focus changes can repaint a button during Tab or activation. The
    // native buttons keep their actions and use the last observed mass.
    function sample(view = world.presentation.get()) {
      if (view.state === "current") return view.frame;
      return "previous" in view ? view.previous : null;
    }

    function predict(fromLaunch: boolean) {
      const frame = sample();
      if (!frame) return;
      const saved = world.checkpoint();
      try {
        chart(section, forecast(saved, input.launch(frame)));
        atLaunch = fromLaunch;
        forecastTime.textContent = fromLaunch
          ? "At launch · 250 ms"
          : "Next 250 ms";
        delete section.dataset.choice;
      } finally {
        saved.dispose();
      }
    }

    function activate(key: Command) {
      const frame = sample();
      if (!frame) return;
      try {
        if (key === "checks") {
          input.pulse(frame);
          pulses++;
        } else if (key === "gate") {
          tight = !tight;
          host.show(label, tight);
        } else {
          if (history && label !== "Launch") {
            if (label === "Undo") {
              history.undo();
              label = "Redo";
            } else {
              history.redo();
              label = "Undo";
            }
            [pulses, savedPulses] = [savedPulses, pulses];
          } else {
            // Date the prediction and the real launch at the same instant.
            world.batch(() => {
              predict(true);
              world.commit(input.launch(frame));
            });
            launched = true;
            if (history) {
              savedPulses = pulses;
              label = "Undo";
            }
          }
          if (atLaunch) {
            section.dataset.choice = label === "Redo" ? "wait" : "hit";
          }
          host.show(label, tight);
        }
        status();
      } catch (error) {
        if (
          error instanceof MotionError &&
          key === "launch" &&
          label !== "Launch"
        ) {
          message.value = `${label} unavailable · ${error.message}. Restore the layout and speed or start a new run.`;
        } else report(error);
      }
    }

    const unsubscribe = world.presentation.subscribe(() => {
      const view = world.presentation.get();
      graph.present(view);
      compare.disabled = !sample(view);
      if (view.state === "current") {
        const state = view.activity === "idle" ? "At rest" : "Running";
        if (activity.textContent !== state) activity.textContent = state;
        if (initial) {
          initial = false;
          if (record.checked) history = world.record({ limit: 1 });
          predict(false);
        }
      } else if (view.state === "failed" || view.state === "stale") {
        activity.textContent = "Native controls";
      }
    });
    section.querySelector<HTMLButtonElement>(".scramble")!.onclick =
      host.scrambleChecks;
    compare.onclick = () => predict(false);
    compare.disabled = true;
    host.show(label, tight);
    status();
    return () => {
      unsubscribe();
      graph.dispose();
      history?.dispose();
      host.dispose();
    };
  }

  let dispose = mount();
  function restart() {
    dispose();
    dispose = mount();
  }
  reset.onclick = restart;
  record.addEventListener("change", restart);
  return () => {
    record.removeEventListener("change", restart);
    dispose();
    section.remove();
  };
}

async function start() {
  const speed = document.querySelector<HTMLInputElement>("#speed")!;
  const output = document.querySelector<HTMLOutputElement>("#speed-value")!;
  const record = document.querySelector<HTMLInputElement>("#record")!;
  const settings = observable({ speed: speed.valueAsNumber });
  speed.oninput = () => {
    runInAction(() => {
      settings.speed = speed.valueAsNumber;
    });
    output.value = settings.speed.toFixed(1) + " m/s";
  };
  const reading = observe(() => settings.speed);
  const device = await three((event) => {
    if (event.kind === "fault") report(event.error);
  });
  await Promise.all(Array.from(document.fonts, (face) => face.load()));
  const strip = experiment("strip", device, reading, record);
  const panel = experiment("panel", device, reading, record);
  window.addEventListener("pagehide", (event) => {
    if (event.persisted) return;
    strip();
    panel();
    device.dispose();
  });
}

void start().catch(report);
