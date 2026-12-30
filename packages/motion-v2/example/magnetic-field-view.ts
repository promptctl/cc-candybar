import type { Outcome } from "@promptctl/candymotion";
import { mark, showControls } from "./glasswing-view.js";
import { magneticStudy } from "./magnetic-field.js";

type Reading = ReturnType<ReturnType<typeof magneticStudy>["read"]>;
const digits = (n: number) => Number(n.toFixed(4));
const pair = ({ x, y }: { x: number; y: number }, format = digits) =>
  `(${format(x)}, ${format(y)})`;
const degrees = (radians: number) =>
  `${Number(((180 * radians) / Math.PI).toFixed(1))}°`;

function diagram(doc: Document, state: Reading) {
  const view = doc.createDocumentFragment();
  // One grid interval represents the same fraction of a metre and a tesla.
  // Keep the scale fixed for the first move and turn. Zoom out for longer trips.
  let radius = 1;
  function include(x: number, y: number) {
    radius = Math.max(radius, Math.abs(x - 1) / 2, Math.abs(y - 0.5) / 1.1);
  }
  if (state.source) include(state.source.at.x, state.source.at.y);
  for (const { at, sample } of [state.fixed, state.traveller]) {
    include(at.x, at.y);
    if (sample) include(at.x + sample.x, at.y + sample.y);
  }
  const span = 2 ** Math.ceil(Math.log2(radius));
  const scale = 164 / span;
  const x = (metres: number) => 413 + (metres - 1) * scale;
  const y = (metres: number) => 238 - (metres - 0.5) * scale;
  function label(text: string, x: number, y: number) {
    const node = mark(doc, "text", "", { x, y });
    node.setAttribute("text-anchor", "middle");
    node.textContent = text;
    view.append(node);
  }
  for (let i = -4; i <= 4; i++) {
    const u = 1 + (i * span) / 2;
    view.append(
      mark(doc, "line", u === 0 ? "axis" : "grid", {
        x1: x(u),
        x2: x(u),
        y1: 49,
        y2: 425,
      }),
    );
    label(String(u), x(u), 458);
  }
  for (let i = -2; i <= 2; i++) {
    const v = 0.5 + (i * span) / 2;
    view.append(
      mark(doc, "line", v === 0 ? "axis" : "grid", {
        x1: 60,
        x2: 762,
        y1: y(v),
        y2: y(v),
      }),
    );
    label(String(v), 32, y(v) + 7);
  }
  label(
    `One square = ${span / 2} m   ·   Arrow scale = ${span / 2} T per square`,
    400,
    28,
  );

  if (state.source) {
    const { at, angle } = state.source;
    const coil = mark(doc, "g", "source", {});
    coil.setAttribute(
      "transform",
      `translate(${x(at.x)} ${y(at.y)}) rotate(${(-angle * 180) / Math.PI})`,
    );
    for (const r of [18, 24, 30])
      coil.append(mark(doc, "circle", "winding", { r }));
    coil.append(mark(doc, "line", "winding", { x1: 30, x2: 43 }));
    view.append(coil);
  }
  for (const name of ["fixed", "traveller"] as const) {
    const { at, sample } = state[name];
    const probe = mark(doc, "g", name, {});
    const cx = x(at.x),
      cy = y(at.y);
    if (sample?.bearing !== undefined) {
      const dx = scale * sample.x,
        dy = -scale * sample.y;
      const length = scale * sample.magnitude;
      const size = Math.min(1, length / 24);
      const shaft = 1 - (12 * size) / length;
      const head = mark(doc, "path", "head", {});
      head.setAttribute("d", "M0 0 L-18 -10 L-18 10 Z");
      head.setAttribute(
        "transform",
        `translate(${cx + dx} ${cy + dy}) rotate(${(-sample.bearing * 180) / Math.PI}) scale(${size})`,
      );
      probe.append(
        mark(doc, "line", "vector", {
          x1: cx,
          y1: cy,
          x2: cx + dx * shaft,
          y2: cy + dy * shaft,
        }),
        head,
      );
    }
    probe.append(mark(doc, "circle", "probe", { cx, cy, r: 9 }));
    view.append(probe);
  }
  doc.getElementById("scene")!.replaceChildren(view);
}

function mount(doc: Document) {
  const element = (id: string) => doc.getElementById(id)!;
  const button = (id: string) => element(id) as HTMLButtonElement;
  const move = button("move");
  const turn = button("turn");
  const power = button("power");
  const uniform = button("uniform");
  const reset = button("reset");
  const repack = button("repack");
  const comparison = element("comparison");
  const status = element("status");
  const output = (id: string, value: number | string) => {
    element(id).textContent = String(value);
  };
  let study = magneticStudy();
  let state = study.read();

  function present() {
    const { current, source } = state;
    output("tick", state.tick);
    output("revision", state.revision);
    output(
      "current",
      source ? `${current > 0 ? "+" : ""}${current} A` : "Uniform",
    );
    output(
      "source",
      source ? `${pair(source.at)} m · ${degrees(source.angle)}` : "No coil",
    );
    for (const name of ["fixed", "traveller"] as const) {
      const { at, sample } = state[name];
      output(name + "-at", pair(at));
      // Preserve small nonzero readings that have a measured bearing.
      const format =
        sample && digits(sample.magnitude) === 0
          ? (n: number) => Number(n.toPrecision(4))
          : digits;
      output(name + "-vector", sample ? pair(sample, format) : "No sample");
      output(name + "-magnitude", sample ? format(sample.magnitude) : "—");
      output(
        name + "-bearing",
        !sample
          ? "—"
          : sample.bearing === undefined
            ? "No direction"
            : degrees(sample.bearing),
      );
    }
    power.textContent = current ? "Power off" : "Power on";
    move.disabled = turn.disabled = power.disabled = !source;
    uniform.textContent = source ? "Use uniform field" : "Use coil";
    comparison.hidden = true;
    diagram(doc, state);
  }

  function update(result: Outcome<unknown>, message: string) {
    if (!result.accepted) {
      status.textContent = `Edit refused — ${result.cause}.`;
      return;
    }
    state = study.read();
    present();
    status.textContent = message;
  }

  move.onclick = () =>
    update(
      study.moveCoil(),
      "The traveller moved with the coil. The fixed probe stayed in place.",
    );
  turn.onclick = () =>
    update(study.turn(), "The coil and both probes turned a quarter turn.");
  power.onclick = () =>
    update(
      study.power(state.current === 0),
      state.current === 0
        ? "The coil is on."
        : "Both probes measure zero. Neither reading has a direction.",
    );
  uniform.onclick = () =>
    update(
      study.useUniform(state.kind === "coil"),
      state.kind === "coil"
        ? "Both probes sample the same uniform field."
        : "The probes are sampling the coil again.",
    );
  repack.onclick = () => {
    const { count, moved, before, after } = study.repack();
    output(
      "matched",
      `${moved} probe rows moved. All ${count} readings matched by probe identity before and after the move.`,
    );
    for (const [step, work] of Object.entries({ before, after })) {
      output(step + "-selected", work.selectedRows);
      output(step + "-visits", work.bulkRowVisits);
      output(step + "-calls", work.fieldCalls);
    }
    comparison.hidden = false;
    status.textContent = "Repacking complete.";
  };
  const start = "Move the coil, then turn it to compare the two readings.";
  reset.onclick = () => {
    study.dispose();
    study = magneticStudy();
    state = study.read();
    status.textContent = start;
    present();
  };
  window.addEventListener("pagehide", (event) => {
    if (!event.persisted) study.dispose();
  });
  status.textContent = start;
  showControls(
    element("loading"),
    [move, turn, power, uniform, reset, repack],
    present,
  );
}

if (typeof document !== "undefined") mount(document);
