import { centre, click, drag, key, land, nextFrame, until } from "./runner";

function check(condition: unknown, message: string): asserts condition {
  if (!condition) throw Error(message);
}

// [LAW:behavior-not-structure] Drive the published motion.html bundle with its
// real fonts, stylesheets, WebGL canvas, URL fragments and trusted pointer input.
async function visit() {
  const uncaught: string[] = [];
  window.addEventListener("error", (event) => {
    uncaught.push(event.error instanceof Error ? event.error.message : event.message);
  });
  window.addEventListener("unhandledrejection", (event) => {
    uncaught.push(
      event.reason instanceof Error ? event.reason.message : String(event.reason),
    );
  });

  function healthy() {
    if (uncaught.length > 0) throw Error("Uncaught page error: " + uncaught[0]);
    const alert = document.querySelector<HTMLElement>("#error");
    if (alert?.textContent) throw Error("Playground fault: " + alert.textContent);
    return true;
  }

  const presented = (host: "strip" | "panel") =>
    healthy() && !!document.querySelector(`#${host} .stage[data-motion-presented]`);
  const activity = (host: "strip" | "panel") =>
    document.querySelector<HTMLElement>(`#${host} .activity`)?.dataset.activity;
  const settled = (host: "strip" | "panel") =>
    presented(host) && activity(host) === "At rest";
  const bothSettled = () => settled("strip") && settled("panel");
  const status = (host: "strip" | "panel") =>
    document.querySelector<HTMLElement>(`#${host} .status-line`)?.textContent ?? "";

  function metric(host: "strip" | "panel", label: string): string {
    const rows = Array.from(document.querySelectorAll(`#${host} .metrics > div`));
    const row = rows.find((el) => el.querySelector("dt")?.textContent === label);
    return row?.querySelector("dd")?.textContent ?? "";
  }

  function action(host: "strip" | "panel", id: string): HTMLButtonElement {
    const btn = document.querySelector<HTMLButtonElement>(
      `#${host} [data-action="${id}"]`,
    );
    if (!btn) throw Error(`Missing action ${id} in ${host}`);
    return btn;
  }

  function stageControl(host: "strip" | "panel", command: string): HTMLButtonElement {
    const btn = document.querySelector<HTMLButtonElement>(
      `#${host} [data-command="${command}"]`,
    );
    if (!btn) throw Error(`Missing stage control ${command} in ${host}`);
    return btn;
  }

  function setSlider(id: string, value: number) {
    const input = document.querySelector<HTMLInputElement>(`#${id}`);
    if (!input) throw Error(`Missing slider #${id}`);
    const setter = Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value",
    )!.set!;
    setter.call(input, String(value));
    input.dispatchEvent(new Event("input", { bubbles: true }));
    input.dispatchEvent(new Event("change", { bubbles: true }));
  }

  function setChoice(id: string, value: string) {
    const select = document.querySelector<HTMLSelectElement>(`#${id}`);
    if (!select) throw Error(`Missing select #${id}`);
    select.value = value;
    select.dispatchEvent(new Event("change", { bubbles: true }));
  }

  // 1. Scene 01 (default): Elastic beam & persistent load
  await until(
    "elastic benches settle under persistent load with anvil pressure",
    () =>
      bothSettled() &&
      parseFloat(metric("strip", "Peak strain")) > 0 &&
      parseFloat(metric("panel", "Peak strain")) > 0 &&
      parseFloat(metric("strip", "Normal pressure")) > 0 &&
      parseFloat(metric("panel", "Normal pressure")) > 0,
  );
  const softStrain = parseFloat(metric("panel", "Peak strain"));

  // Retune stiffness live and verify reduced resting strain.
  setSlider("modulus-kpa", 440);
  await until(
    "retuned stiffer beam settles with lower strain",
    () => bothSettled() && parseFloat(metric("panel", "Peak strain")) < softStrain,
  );

  // Exercise keyboard focus on an elements() control to ensure :focus-visible
  // never invalidates button rasterization, then shift the pin across the anvil.
  stageControl("panel", "bracket").focus();
  await key("Tab");
  await nextFrame();
  healthy();
  action("panel", "shift-pin").click();
  await until(
    "shifted pin settles across anvil",
    () => settled("panel") && status("panel").includes("Pin shifted"),
  );

  // Disable anvil contact and confirm contact pressure clears.
  action("panel", "toggle-anvil").click();
  await until(
    "clearing anvil contact zeroes normal pressure",
    () => settled("panel") && parseFloat(metric("panel", "Normal pressure")) === 0,
  );

  // Release the tip weld and confirm both hosts settle rather than falling forever.
  action("strip", "toggle-weld").click();
  await until(
    "detached tip load settles cleanly at rest",
    () => settled("strip") && status("strip").includes("Weld released"),
  );

  // 2. URL fragment boundary: deep-link to joints, preserve across #top/#demo,
  // and surface unrecognized fragments visibly without silently resetting.
  location.hash = "#scene=joints";
  await until(
    "deep-linking #scene=joints mounts and settles both rail benches",
    () =>
      document.querySelector('[data-scene="joints"]')?.getAttribute("aria-selected") ===
        "true" && bothSettled(),
  );
  location.hash = "#top";
  await nextFrame();
  check(
    document.querySelector('[data-scene="joints"]')?.getAttribute("aria-selected") ===
      "true",
    "In-page #top anchor reset the active scene",
  );
  location.hash = "#event=ansi&columns=84";
  await until(
    "unrecognized legacy fragment surfaces a visible notice without resetting",
    () =>
      !!document.querySelector("[data-hash-notice]")?.textContent?.includes("event=ansi") &&
      document.querySelector('[data-scene="joints"]')?.getAttribute("aria-selected") ===
        "true",
  );

  // 3. Scene 02: Rail drive sleep against stop + wake on stop shift, pointer grab, couplers
  const restingX = parseFloat(metric("strip", "Carriage X"));
  action("strip", "shift-stop").click();
  await until(
    "shifting Stop R wakes the persistent rail drive and settles further right",
    () => settled("strip") && parseFloat(metric("strip", "Carriage X")) > restingX + 8,
  );

  // Trusted pointer grab on the WebGL canvas in both RichJS and React stages.
  for (const host of ["strip", "panel"] as const) {
    const start = centre(stageControl(host, "bob"));
    await drag(start, { x: start.x + 38, y: start.y - 10 });
    healthy();
  }
  await until("grabbed bobs settle back under spring+damper", bothSettled);
  check(
    parseFloat(metric("panel", "Damper loss")) > 0,
    "Expected positive damper dissipation after spring+damper motion",
  );

  for (const kind of ["cord", "pivot", "weld", "none"] as const) {
    setChoice("coupler-kind", kind);
    await nextFrame();
    healthy();
  }
  await until("uncoupled bob seats and settles cleanly at rest", bothSettled);

  // 4. Scene 03: Cut pieces, mass transfer, undo/redo, checkpoint & 250 ms fork chart
  document.querySelector<HTMLButtonElement>('[data-scene="impacts"]')!.click();
  check(location.hash === "#scene=impacts", "Tab click did not update location.hash");
  await until(
    "impacts benches settle with 2 cut pieces and diverging 250 ms forecasts",
    () =>
      bothSettled() &&
      metric("strip", "Target pieces") === "2" &&
      parseFloat(document.querySelector("#strip .peak")?.textContent ?? "0") >
        parseFloat(document.querySelector("#strip .baseline")?.textContent ?? "0"),
  );

  // Trusted click directly on the presented RichJS Powerline canvas control.
  await click(centre(stageControl("strip", "target")));
  await until(
    "clicking Target on the RichJS canvas spins the cut piece and records Undo",
    () =>
      presented("strip") &&
      status("strip").startsWith("Spun corner") &&
      !action("strip", "undo").disabled,
  );

  // Mass transfer, reflow check, undo/redo, and checkpoint save/restore on React bench.
  const baseMass = parseFloat(metric("panel", "Target mass"));
  action("panel", "add-mass").click();
  await until(
    "mass addition updates target mass and records mixing heat",
    () =>
      parseFloat(metric("panel", "Target mass")) > baseMass * 1.4 &&
      metric("panel", "Last exchange").includes("heat"),
  );
  const loadedMass = parseFloat(metric("panel", "Target mass"));

  // Reflow target width, verify Undo rejects mismatched geometry cleanly, then restore & Undo/Redo.
  action("panel", "widen-target").click();
  await until(
    "widening target reflows layout",
    () => settled("panel") && status("panel").startsWith("Widened target"),
  );
  action("panel", "undo").click();
  await until(
    "Undo reports layout mismatch while widened",
    () => status("panel").includes("Undo unavailable"),
  );
  action("panel", "widen-target").click();
  await until("returning target to standard width", () => settled("panel"));
  action("panel", "undo").click();
  await until(
    "Undo rewinds mass addition once layout matches",
    () => Math.abs(parseFloat(metric("panel", "Target mass")) - baseMass) < 0.05,
  );
  action("panel", "redo").click();
  await until(
    "Redo restores mass addition",
    () => Math.abs(parseFloat(metric("panel", "Target mass")) - loadedMass) < 0.05,
  );

  // Save checkpoint, shed mass, and restore checkpoint.
  action("panel", "save-checkpoint").click();
  action("panel", "shed-mass").click();
  await until(
    "mass shedding lowers target mass",
    () => parseFloat(metric("panel", "Target mass")) < loadedMass * 0.75,
  );
  action("panel", "restore-checkpoint").click();
  await until(
    "checkpoint restore recovers the saved target mass",
    () => Math.abs(parseFloat(metric("panel", "Target mass")) - loadedMass) < 0.05,
  );

  // Remount with 3-piece cut preset.
  setChoice("cut-preset", "three");
  await until(
    "switching cut preset remounts cleanly with 3 pieces",
    () => bothSettled() && metric("strip", "Target pieces") === "3",
  );

  healthy();
  return "verified playground benches";
}

land(visit());
