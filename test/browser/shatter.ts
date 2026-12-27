import { handClock, key, land, press, takeDownloads, until } from "./runner";

const input = (id: string) => document.querySelector<HTMLInputElement>("#" + id)!;
function move(id: string, value: number) {
  const control = input(id);
  control.valueAsNumber = value;
  control.dispatchEvent(new Event("input"));
}
function adjust(id: string, value: number) {
  move(id, value);
  input(id).dispatchEvent(new Event("change"));
}

function bar(gl: WebGL2RenderingContext) {
  const w = gl.drawingBufferWidth, h = gl.drawingBufferHeight;
  const pixels = new Uint8Array(w * h * 4);
  gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
  return pixels;
}

function checkLoop(meter: HTMLButtonElement, gl: WebGL2RenderingContext) {
  // [LAW:no-ambient-temporal-coupling] Drive the real transport through
  // the final hold without depending on how fast Chrome can draw a frame.
  const clock = handClock(0), time = () => input("time").valueAsNumber;
  const now = performance.now, request = window.requestAnimationFrame, cancel = window.cancelAnimationFrame;
  function showing(expected: Uint8Array) {
    return bar(gl).every((value, i) => value === expected[i]);
  }
  try {
    performance.now = clock.now;
    window.requestAnimationFrame = (frame) => clock.clock.requestAnimationFrame(() => frame(clock.now()));
    window.cancelAnimationFrame = clock.clock.cancelAnimationFrame;
    input("replay").click();
    const webkit = bar(gl);
    clock.turn(5000);
    const end = time();
    clock.turn(400);
    if (meter.disabled || !end || time() !== end) throw Error("The loop did not hold the finished reading");
    input("play").click();
    clock.turn(1000);
    if (time() !== end || clock.pending()) throw Error("Pause during the hold did not stop playback");

    input("replay").click();
    clock.turn(200);
    clock.turn(300);
    if (!document.querySelector(".frame-graph")?.textContent?.includes("300 ms peak"))
      throw Error("Shatter did not report the interval between animation frames");
    move("tokens", 2448);
    clock.turn(5000);
    const juiced = bar(gl);
    if (showing(webkit)) throw Error("Both directions showed the same bar");
    clock.turn(900);
    if (time() !== 0 || !showing(juiced)) throw Error("Juiced jumped at the start of the return");
    if (input("tokens").valueAsNumber !== 2448) throw Error("Looping reverted the live reading");
    adjust("energy", .8);
    if (!showing(juiced)) throw Error("A physics edit switched the return back to WebKit");
    adjust("energy", 1);
    move("tokens", Number(input("tokens").defaultValue));
    clock.turn(100);
    if (!time()) throw Error("The second pass did not advance");
    adjust("scrambleSpeed", 30);
    adjust("shatterStagger", 2);
    clock.turn(100);
    if (time() !== .2) throw Error("Changing scramble speed interrupted playback");
    move("time", .5);
    adjust("scrambleSpeed", 60);
    adjust("shatterStagger", 1);
    clock.turn(1000);
    if (time() !== .5 || clock.pending()) throw Error("Slider edit moved the paused playhead");
    if (input("state").textContent !== "Handoff" || showing(webkit))
      throw Error("The return did not assemble while Juiced was still breaking");
    input("play").click();
    clock.turn(5000);
    if (meter.disabled || !showing(webkit)) throw Error("The return failed to rebuild WebKit");
    clock.turn(900);
    if (time() !== 0 || !showing(webkit)) throw Error("WebKit jumped at the start of the next loop");
    move("time", .5);
    if (input("state").textContent !== "Handoff")
      throw Error("The next loop waited for the whole bar to break");
  } finally {
    performance.now = now;
    window.requestAnimationFrame = request;
    window.cancelAnimationFrame = cancel;
  }
}

async function checkPresets(gl: WebGL2RenderingContext) {
  const downloads = takeDownloads();
  const name = "Slow sweep";
  move("speed", .75);
  move("gravity", 1.25);
  move("tokens", 2876);
  const handoff = document.querySelector<HTMLSelectElement>("#handoff")!;
  handoff.value = "last";
  handoff.dispatchEvent(new Event("change"));
  const controls = ["speed", "gravity", "tokens", "shatter", "shatterStagger", "energy", "assemble", "assembleStagger", "duration",
    "scrambleSpeed", "speedEase", "letterEase"].map(input);
  const saved = controls.map((control) => control.value);
  // Save a manual seed while fragments are still moving and letters
  // are scrambling. A finished bar would look the same for every seed.
  function sample() {
    move("time", 1.55);
    return bar(gl);
  }
  adjust("seed", 0);
  const zero = sample();
  if (input("seed").valueAsNumber !== 0 || !input("code").textContent?.includes("seed: 0,"))
    throw Error("Zero did not reach playback as a seed");
  const seed = 4294967295;
  adjust("seed", seed);
  const frame = bar(gl);
  if (frame.every((value, i) => value === zero[i])) throw Error("Editing the seed did not change playback");
  adjust("seed", seed + 1);
  if (input("seed").valueAsNumber !== seed || input("time").valueAsNumber !== 1.55 ||
      input("play").getAttribute("aria-label") !== "Play")
    throw Error("An invalid seed lost the last valid seed or disturbed paused playback");
  const sameFrame = () => sample().every((value, i) => value === frame[i]);
  function clear() {
    input("shuffle").click();
    if (sameFrame()) throw Error("Shuffle did not change the animation");
    input("reset").click();
    input("scramble").click();
    move("tokens", 1317);
  }
  function verify(source: string) {
    for (const [i, control] of controls.entries()) {
      if (control.value !== saved[i]) throw Error(`${source} restored ${control.id} as ${control.value} instead of ${saved[i]}`);
    }
    if (!input("scramble").checked || input("scrambleSpeed").disabled)
      throw Error(source + " lost the enabled scramble");
    if (input("seed").valueAsNumber !== seed || handoff.value !== "last")
      throw Error(source + " lost the seed or handoff");
    if (!sameFrame()) throw Error(source + " did not reproduce the seeded animation");
  }
  const position = input("time").value;
  input("save").click();
  input("presetName").value = name;
  input("presetName").dispatchEvent(new Event("input", { bubbles: true }));
  input("savePreset").click();
  if (input("time").value !== position || input("play").getAttribute("aria-label") !== "Play")
    throw Error("Saving a preset disturbed paused playback");
  clear();
  const preset = document.querySelector<HTMLSelectElement>("#preset")!;
  preset.value = name;
  preset.dispatchEvent(new Event("change"));
  verify("Named preset");

  input("export").click();
  await until("a preset download", () => downloads.length === 1);
  const { filename, bytes } = await downloads[0]!;
  if (!filename.endsWith(".json")) throw Error("Unexpected preset download " + filename);
  clear();
  const transfer = new DataTransfer();
  transfer.items.add(new File([bytes.slice()], filename, { type: "application/json" }));
  const file = input("presetFile");
  file.files = transfer.files;
  file.dispatchEvent(new Event("change"));
  await until("the imported preset to enable scrambling", () => input("scramble").checked);
  verify("Imported preset");
  const invalid = new DataTransfer();
  invalid.items.add(new File(['{"seed":22,"scramble":true,"handoff":"last","shatterSpeed":1}'], "incomplete.json"));
  file.files = invalid.files;
  file.dispatchEvent(new Event("change"));
  await until("the failed import to be reported", () => !!input("presetStatus").textContent?.includes("incomplete.json"));
  verify("Failed import");

  const legacy = JSON.parse(new TextDecoder().decode(bytes));
  delete legacy.shatterStagger;
  delete legacy.assembleStagger;
  legacy.seed = 813;
  legacy.scramble = false;
  const older = new DataTransfer();
  older.items.add(new File([JSON.stringify(legacy)], "older.json"));
  file.files = older.files;
  file.dispatchEvent(new Event("change"));
  await until("the previous preset format", () => !input("scramble").checked);
  if (input("shatterStagger").value !== "1" || input("assembleStagger").value !== "1" ||
      input("seed").valueAsNumber !== 813 || !input("scrambleSpeed").disabled)
    throw Error("Loading an older preset lost the seed, disabled scramble or default spacing");
}

async function visit() {
  const meter = document.querySelector<HTMLButtonElement>("#meter")!;
  const canvas = document.querySelector("canvas")!;
  await until("the real statusline or a rendering failure", () =>
    document.querySelector("#state")!.textContent !== "Loading…");
  if (input("play").disabled) throw Error(document.querySelector("#error")!.textContent!);
  const gl = canvas.getContext("webgl2")!;
  checkLoop(meter, gl);
  move("time", 5);
  if (meter.disabled) throw Error("The assembled meter never became readable");
  const view = canvas.getBoundingClientRect(), box = meter.getBoundingClientRect();
  const sx = gl.drawingBufferWidth / view.width, sy = gl.drawingBufferHeight / view.height;
  const width = Math.floor(box.width * sx), height = Math.floor(box.height * sy);
  // [LAW:behavior-not-structure] Read the submitted surface before the
  // browser releases its drawing buffer. No production test renderer.
  function currentPixels() {
    const data = new Uint8Array(width * height * 4);
    gl.readPixels(Math.round((box.left - view.left) * sx), Math.round((view.bottom - box.bottom) * sy),
      width, height, gl.RGBA, gl.UNSIGNED_BYTE, data);
    return data;
  }
  function pixels(seconds: number) {
    move("time", seconds);
    return currentPixels();
  }
  const before = pixels(5);
  move("tokens", 3982);
  const after = pixels(5);
  const moment = .89;
  move("time", moment);
  if (input("tokens").valueAsNumber !== 3982) throw Error("Rewinding reverted the live reading");
  const partial = pixels(moment);
  if (!meter.disabled) throw Error("The broken label accepted an action");
  const lettering = ["duration", "scrambleSpeed", "speedEase", "letterEase"].map(input);
  const defaults = lettering.map((control) => control.value);
  move("scrambleSpeed", 12);
  if (input("time").valueAsNumber !== moment || currentPixels().every((v, i) => v === partial[i]))
    throw Error("Dragging scramble speed did not redraw the paused label");
  adjust("scrambleSpeed", Number(input("scrambleSpeed").defaultValue));
  input("scramble").click();
  if (lettering.some((control) => !control.disabled)) throw Error("Scramble controls stayed active without ink");
  const clear = pixels(moment);
  move("tokens", 1317);
  const edited = pixels(moment);
  let changed = 0, holes = 0, ink = 0, gaps = 0;
  for (let i = 0; i < partial.length; i += 4) {
    const u = ((i / 4) % width) / width;
    // Choose the exact pixels where the two complete readings disagree.
    // Some are still empty, others already carry the new digits.
    if (Math.abs(before[i]! - after[i]!) > 120) {
      if (Math.abs(edited[i]! - clear[i]!) > 80) changed++;
      if (edited[i]! < 140 && clear[i] === edited[i] &&
          clear[i + 1] === edited[i + 1] && clear[i + 2] === edited[i + 2]) holes++;
    }
    if (u > .53 && u < .92) {
      if (Math.abs(partial[i]! - clear[i]!) > 80) ink++;
      // Sample the space a seated letter will occupy. A hole can be lit
      // by moving chips. It is darker than paper but lighter than the
      // final ink. Toggling the scramble must preserve even that spill.
      if (after[i]! < 95 && clear[i]! > after[i]! + 24 && clear[i]! < 140 && clear[i] === partial[i] &&
          clear[i + 1] === partial[i + 1] && clear[i + 2] === partial[i + 2]) gaps++;
    }
  }
  if (changed < 10 || !holes || ink < 10 || !gaps)
    throw Error("Partial label did not expose both ink and holes " + JSON.stringify({changed, holes, ink, gaps}));
  input("scramble").click();
  if (lettering.some((control) => control.disabled)) throw Error("Scramble controls did not re-enable");
  move("tokens", 3982);
  const final = pixels(5);
  if (meter.disabled || !final.every((value, i) => value === after[i]))
    throw Error("Seek and ink edits changed the final surface");
  await press(meter);
  const note = () => document.querySelector("#note")!.textContent!;
  if (!note().includes("3,982")) throw Error(note());
  move("tokens", 2448);
  meter.focus();
  await key("Enter");
  if (!note().includes("2,448")) throw Error(note());

  const old = pixels(0);
  if (!meter.disabled || old.every((v, i) => v === after[i])) throw Error("Exit did not withdraw the old action");
  const cooling = pixels(1.1);
  if (!cooling.some((v, i) => i % 4 === 0 && v > 160)) throw Error("No visible cooling sparks");

  const state = () => document.querySelector("#state")!.textContent;
  pixels(.5);
  adjust("shatterStagger", .75);
  adjust("assembleStagger", 1.8);
  if (input("shatter").valueAsNumber !== 1 || input("assemble").valueAsNumber !== 1 ||
      input("speed").valueAsNumber !== 1) throw Error("Stagger changed an effect or playback speed");
  adjust("energy", .8);
  adjust("shatter", .6);
  adjust("assemble", 1.5);
  adjust("duration", 1.2);
  adjust("scrambleSpeed", 30);
  adjust("speedEase", 40);
  adjust("letterEase", 60);
  const code = document.querySelector("#code")!.textContent!;
  if (input("time").valueAsNumber !== .5 || input("play").getAttribute("aria-label") !== "Play")
    throw Error("Changing effect settings restarted the paused chain");
  if (!['handoff: "first"', "shatterSpeed: 0.6", "shatterStagger: 0.75", "energy: 0.8", "assembleSpeed: 1.5",
    "assembleStagger: 1.8"].every((part) => code.includes(part))) throw Error(code);
  const compact = code.replace(/\s/g, "");
  if (!["scramble(1.2,", "rate:30", "speedEase:0.4", "letterEase:0.6"].every((part) => compact.includes(part)))
    throw Error("The requested scramble settings did not reach the call " + code);
  await checkPresets(gl);
  input("reset").click();
  if (lettering.some((control, i) => control.value !== defaults[i]))
    throw Error("Reset did not restore the scramble sliders");
  pixels(.5);
  if (state() !== "Handoff") throw Error("Reset did not restore per-segment timing");
  move("tokens", 3982);
  if (!pixels(4).every((v, i) => v === after[i]) || meter.disabled || gl.getError() !== gl.NO_ERROR)
    throw Error("The new meter did not survive the last outgoing ember");
  pixels(0);
  if (!pixels(4).every((v, i) => v === after[i])) throw Error("Rewind lost the edited reading");

  const lose = gl.getExtension("WEBGL_lose_context")!;
  // Wait for the context events themselves. Chrome can stop supplying
  // animation frames while the canvas has no rendering context.
  const contextEvent = (name: string) => new Promise<void>((resolve) =>
    canvas.addEventListener(name, () => window.setTimeout(resolve, 0), { once: true }));
  const lost = contextEvent("webglcontextlost");
  lose.loseContext();
  await lost;
  if (!meter.disabled) throw Error("The meter stayed active during context loss");
  const restored = contextEvent("webglcontextrestored");
  lose.restoreContext();
  await restored;
  if (meter.disabled) throw Error("The restored meter was not actionable");
  if (!pixels(4).every((value, i) => value === after[i]))
    throw Error("Rendering did not recover");
  return "reassembled";
}

land(visit());
