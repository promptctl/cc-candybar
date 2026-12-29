import { handClock, key, land, press, takeDownloads, until } from "./runner";

const input = (id: string) => document.querySelector<HTMLInputElement>("#" + id)!;
const playbackCall = () => input("code").textContent!.replace(/\s/g, "");
// Row by row has pickups underway and strikes left in both directions.
const overlap = 1;
function orderedPass() {
  select("shatterOrder", "rows");
  select("assembleOrder", "rows");
}
function autoOrders() {
  return ["shatterOrder", "assembleOrder"].map((id) => {
    const hint = input(id + "Hint").textContent!;
    const order = [...input(id).querySelectorAll("option")].find((option) =>
      option.value !== "auto" && option.value !== "random" && hint.includes(option.text));
    if (input(id).value !== "auto" || !order) throw Error("Auto did not name a pattern for " + id);
    return order.value;
  }).join("/");
}
function saveAs(name: string) {
  input("save").click();
  input("presetName").value = name;
  input("presetName").dispatchEvent(new Event("input", { bubbles: true }));
  input("savePreset").click();
}
const segments = (count: number) =>
  document.querySelector<HTMLInputElement>(`input[name="segmentCount"][value="${count}"]`)!;
function globalControls() {
  const slow = document.querySelector<HTMLButtonElement>('button[data-speed="0.25"]');
  const many = segments(48);
  if (!slow?.checkVisibility() || !(many?.checkVisibility() || many?.labels?.[0]?.checkVisibility()))
    throw Error("Global speed and segment controls must remain available while editing");
  return { slow, many };
}

function move(id: string, value: number) {
  const control = input(id);
  control.valueAsNumber = value;
  control.dispatchEvent(new Event("input"));
}
function adjust(id: string, value: number) {
  move(id, value);
  input(id).dispatchEvent(new Event("change"));
}
function select(id: string, value: string) {
  const control = document.querySelector<HTMLSelectElement>("#" + id)!;
  control.value = value;
  control.dispatchEvent(new Event("input"));
  control.dispatchEvent(new Event("change"));
}

function chooseCurve(family: string, name: string) {
  function buttonIn(group: string, label: string) {
    const button = [...input(group).querySelectorAll("button")].find((b) => b.textContent === label);
    if (!button?.checkVisibility()) throw Error("Cannot choose " + label);
    return button;
  }
  const before = input("code").textContent;
  buttonIn("curveFamilies", family).click();
  if (input("code").textContent !== before) throw Error("Browsing presets changed playback");
  const button = buttonIn("curveChoices", name);
  if (!button.querySelector("svg")?.checkVisibility()) throw Error("No curve preview for " + name);
  button.click();
  if (button.ariaPressed !== "true" || input("curvePreset").textContent !== name)
    throw Error("The gallery did not select " + name);
}

function bar(gl: WebGL2RenderingContext) {
  const w = gl.drawingBufferWidth, h = gl.drawingBufferHeight;
  const pixels = new Uint8Array(w * h * 4);
  gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
  return pixels;
}

function checkSlowMotion(gl: WebGL2RenderingContext, clock: ReturnType<typeof handClock>) {
  // [LAW:behavior-not-structure] Six refreshes at 120 Hz cover only
  // 5 ms at 0.1×. Motion must be visible even between physics ticks.
  function sample(effect: string, startMs: number) {
    move("time", startMs / 1000);
    const first = bar(gl);
    let previous = first;
    input("play").click();
    for (let frame = 1; frame <= 6; frame++) {
      clock.turn(1000 / 120);
      const expected = startMs / 1000 + frame / 1200;
      if (Math.abs(input("time").valueAsNumber - expected) > .000001)
        throw Error(`${effect} playhead missed frame ${frame} at 0.1×`);
      const next = bar(gl);
      if (next.every((v, i) => v === previous[i]))
        throw Error(`${effect} repeated frame ${frame} at 0.1×`);
      previous = next;
    }
    move("time", startMs / 1000);
    if (!bar(gl).every((v, i) => v === first[i]))
      throw Error("Seeking back changed the slow-motion " + effect + " frame");
  }
  // Isolate each source of motion. By the last sample all ten outgoing
  // beams have vanished and only the incoming fragments are moving.
  move("speed", .1);
  move("assembleAfter", 100);
  input("scramble").click();
  sample("Shatter", 321);
  select("shatterEffect", "teleport");
  sample("Teleport", 321);
  sample("Assembly", 2171);
  select("assembleEffect", "scan");
  sample("Scan in", 2171);
  input("assembleEffectReset").click();
  input("shatterEffectReset").click();
  input("scrambleReset").click();
  input("assembleAfterReset").click();
  input("speedReset").click();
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
    const outward = autoOrders();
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
    // A completed bar uses the original assembly grain. Recutting it
    // for the other direction must leave the entire surface intact.
    move("pieces", 17);
    move("tokens", 2448);
    input("sceneTab").click();
    input("tokensCurve").click();
    chooseCurve("Favorites", "Linear");
    move("curveTo", 3100);
    input("curveDone").click();
    if (autoOrders() !== outward) throw Error("Replay or an edit changed the current Auto orders");
    clock.turn(5000);
    const juiced = bar(gl);
    if (input("reading").textContent !== (3100).toLocaleString("en-US"))
      throw Error("Token easing never reached the target");
    if (showing(webkit)) throw Error("Both directions showed the same bar");
    clock.turn(900);
    if (time() !== 0 || !showing(juiced)) throw Error("Juiced jumped at the start of the return");
    if (input("tokens").valueAsNumber !== 2448) throw Error("Looping reverted the live reading");
    const returning = autoOrders();
    if (returning === outward) throw Error("Both Auto orders stayed fixed across the reference loop");
    saveAs("Return patterns");
    input("shuffle").click();
    select("preset", "Return patterns");
    if (autoOrders() !== returning) throw Error("The saved Auto preset lost its place in the sequence");
    // A pair of opposing patterns may leave no visible handoff. Use
    // matching sweeps to inspect overlap and the partially seated label.
    orderedPass();
    adjust("energy", .8);
    if (!showing(juiced)) throw Error("A physics edit switched the return back to WebKit");
    adjust("energy", 1);
    // The original reading is below this curve's 2448–3100 slider.
    input("tokensCurve").click();
    move("curveFrom", Number(input("tokens").defaultValue));
    input("curveDone").click();
    clock.turn(100);
    if (!time()) throw Error("The second pass did not advance");
    adjust("scrambleSpeed", 30);
    adjust("shatterStagger", 2);
    clock.turn(100);
    if (time() !== .2) throw Error("Changing scramble speed interrupted playback");
    move("time", overlap);
    adjust("scrambleSpeed", 60);
    adjust("shatterStagger", 0);
    clock.turn(1000);
    if (time() !== overlap || clock.pending()) throw Error("Slider edit moved the paused playhead");
    if (input("state").textContent !== "Handoff" || showing(webkit))
      throw Error("The return did not assemble while Juiced was still breaking");
    input("play").click();
    clock.turn(5000);
    if (meter.disabled || !showing(webkit)) throw Error("The return failed to rebuild WebKit");
    clock.turn(900);
    if (time() !== 0 || !showing(webkit)) throw Error("WebKit jumped at the start of the next loop");
    input("tokensCurve").click();
    input("curveRemove").click();
    input("curveDone").click();
    input("speedCurve").click();
    chooseCurve("Favorites", "Linear");
    move("curveTo", .5);
    clock.turn(500);
    if (time() <= .25 || time() >= .5) throw Error("Playback did not slow progressively during the edit");
    input("curveRemove").click();
    input("curveDone").click();
    input("shatterTab").click();
    checkSlowMotion(gl, clock);
    move("time", overlap);
    if (input("state").textContent !== "Handoff")
      throw Error("The next loop waited for the whole bar to break");
    move("pieces", 0);
  } finally {
    performance.now = now;
    window.requestAnimationFrame = request;
    window.cancelAnimationFrame = cancel;
  }
}

function checkAssemblyTrigger() {
  // At one second in row order, at least half the segments have broken,
  // the first opening is clear, and the last strike is still to come.
  const expectState = (state: string) => {
    if (input("state").textContent !== state || input("time").valueAsNumber !== overlap ||
        input("play").getAttribute("aria-label") !== "Play")
      throw Error("Changing the assembly trigger should show " + state + " on the same paused frame");
  };
  move("assembleAfter", 100);
  expectState("Shattering");
  move("assembleAfter", 50);
  expectState("Handoff");
  if (!input("assemblyTiming").textContent?.includes("5 of 10 shattered"))
    throw Error("The assembly trigger did not show how many segments must shatter");
  move("assembleDelay", 500);
  expectState("Shattering");
  input("assembleDelayReset").click();
  expectState("Handoff");
  input("assembleAfterReset").click();
}

async function checkTabs() {
  const tabs = [...document.querySelectorAll<HTMLButtonElement>('[role="tab"]')];
  const panels = [...document.querySelectorAll('[role="tabpanel"]')];
  const position = input("time").value;
  if (tabs.find((tab) => tab.ariaSelected === "true")?.textContent?.trim() !== "Exit")
    throw Error("Exit was not the initial panel");
  if (document.querySelector("#energyEase, #speedEase, #letterEase"))
    throw Error("Obsolete easing controls remain in the settings");
  if (!input("seedReset")?.checkVisibility()) throw Error("No reset for the seed");
  if (!input("seedLock")?.checkVisibility() || !input("segmentCountLock")?.checkVisibility())
    throw Error("Missing seed or segment count lock");
  const groups = {
    Assemble: ["assembleEffect", "gatherPieces", "gatherTravel", "gatherEnergy", "scramble", "scrambleSpeed", "hold", "duration"],
    Sequence: ["shatter", "shatterMotion", "shatterStagger", "shatterOrder", "exitOneAtATime", "assemble", "assembleMotion",
      "assembleStagger", "assembleAfter", "assembleDelay", "assembleOrder", "oneAtATime"],
    Scene: ["speed", "gravity", "tokens"],
    Exit: ["shatterEffect", "pieces", "travel", "energy", "exitScramble"],
  };
  for (const [name, controls] of Object.entries(groups)) {
    const tab = tabs.find((button) => button.textContent?.trim() === name)!;
    await press(tab);
    globalControls();
    const panel = document.getElementById(tab.getAttribute("aria-controls")!)!;
    if (tab.ariaSelected !== "true" || controls.some((id) => !panel.contains(input(id)) || !input(id).checkVisibility()) ||
        panels.filter((element) => element.checkVisibility()).length !== 1)
      throw Error("Selecting " + name + " did not isolate its controls");
    for (const id of controls) {
      if (!input(id + "Reset")?.checkVisibility()) throw Error("No reset for " + id);
      if (!input(id + "Lock")?.checkVisibility()) throw Error("No randomization lock for " + id);
      if (input(id).type === "range" && id !== "assembleAfter" && id !== "assembleDelay" &&
          !input(id + "Curve").checkVisibility())
        throw Error("No easing editor for " + id);
    }
    if (name === "Sequence") checkAssemblyTrigger();
    if (input("time").value !== position || input("play").getAttribute("aria-label") !== "Play")
      throw Error("Selecting " + name + " disturbed the paused animation");
  }
}

function checkEffectDefaults() {
  if (input("shatterEffect").value !== "shatter" || input("assembleEffect").value !== "assemble")
    throw Error("Expected the original fragment exit and entrance");
}

function checkExitChoices(gl: WebGL2RenderingContext) {
  const die = input("shatterEffectRoll"), pool = input("exitPool");
  const effect = () => input("shatterEffect").value;
  const pick = (name: string) => pool.querySelector<HTMLButtonElement>(`[aria-label="${name}"]`)!;
  const seed = input("seed").value;
  move("time", .56);
  select("shatterEffect", "scramble");
  if (input("exitScramble").checkVisibility() || !input("exitHold").checkVisibility())
    throw Error("Standalone Scramble out should own the timing");
  const scrambled = bar(gl);
  for (const id of ["exitScrambleSpeed", "exitDuration", "exitHold"]) {
    if (!["Curve", "Lock", "Reset"].every((suffix) => input(id + suffix).checkVisibility()))
      throw Error("An exit Scramble control is incomplete");
  }
  move("exitScrambleSpeed", 10);
  if (bar(gl).every((v, i) => v === scrambled[i]) || input("scrambleSpeed").valueAsNumber !== 60)
    throw Error("Scramble out should change the outgoing letters independently");
  input("exitScrambleSpeedReset").click();
  if (!bar(gl).every((v, i) => v === scrambled[i])) throw Error("Reset lost the outgoing glyphs");
  select("shatterEffect", "scan");
  const scan = bar(gl);
  input("exitScramble").click();
  if (input("exitHold").checkVisibility() || !input("exitDuration").checkVisibility() ||
      bar(gl).every((v, i) => v === scan[i]) || playbackCall().includes("exitHold:"))
    throw Error("A scan with a text overlay should retain the scan's own timing");
  input("exitScrambleReset").click();
  input("shatterEffectReset").click();
  die.click();
  if (effect() === "shatter" || input("seed").value !== seed || input("assembleEffect").value !== "assemble")
    throw Error("The exit die should change just the exit effect");
  select("shatterEffect", "random");
  for (const label of ["Shatter", "Dissipate", "Scan out", "Scramble"]) pick(label).click();
  if (input("pieces").checkVisibility() || !pool.checkVisibility()) throw Error("Excluding Shatter left fragment controls active");
  const before = bar(gl);
  die.click();
  const mixed = bar(gl);
  if (effect() !== "random" || mixed.every((v, i) => v === before[i]) ||
      input("time").valueAsNumber !== .56 || input("play").getAttribute("aria-label") !== "Play")
    throw Error("Rolling exits failed to redraw the paused mix in place");
  const code = playbackCall();
  if (!code.includes('exitPool:["burn","teleport"]') || !code.includes("exitRoll:"))
    throw Error("Current animation is missing the selected exits or the roll");
  saveAs("Mixed exits");
  select("shatterEffect", "auto");
  const hint = input("shatterEffectHint"), first = hint.textContent;
  die.click();
  if (hint.textContent === first || effect() !== "auto" || !/Burn away|Teleport/.test(hint.textContent!))
    throw Error("Auto did not name another allowed exit");
  pick("Teleport").click();
  pick("Burn away").click();
  if (pick("Burn away").ariaPressed !== "true" || die.checkVisibility()) throw Error("Removed the last available exit");
  input("shatterEffectReset").click();
  checkEffectDefaults();
  select("shatterEffect", "random");
  if (pool.querySelectorAll('[aria-pressed="true"]').length !== 6) throw Error("Reset did not restore all exit options");
  select("preset", "Mixed exits");
  if (effect() !== "random" || playbackCall() !== code || !bar(gl).every((v, i) => v === mixed[i]))
    throw Error("The preset did not reproduce the mixed exit frame");
  input("randomizePanel").click();
  if (effect() !== "random" || pick("Shatter").ariaPressed !== "false")
    throw Error("Randomizing the panel discarded the chosen exit pool");
  select("preset", "Mixed exits");
  input("shatterEffectReset").click();
}

function checkEntryChoices(gl: WebGL2RenderingContext) {
  input("assembleTab").click();
  const pool = input("entryPool"), die = input("assembleEffectRoll"), overlay = input("scramble");
  const effect = () => input("assembleEffect").value;
  const pick = (name: string) => pool.querySelector<HTMLButtonElement>(`[aria-label="${name}"]`)!;
  const sequence = () => panelValues(input("sequencePanel"));
  const before = sequence();
  overlay.click();
  if (input("scrambleSpeed").checkVisibility()) throw Error("An unused text effect left its controls visible");
  select("assembleEffect", "scramble");
  if (overlay.checkVisibility() || !input("scrambleSpeed").checkVisibility() || input("scrambleSpeed").disabled)
    throw Error("Standalone Scramble should have its own active controls with the overlay off");
  move("time", overlap);
  const frame = bar(gl);
  move("scrambleSpeed", 10);
  if (bar(gl).every((v, i) => v === frame[i])) throw Error("Standalone Scramble did not draw new glyphs");
  input("scrambleSpeedReset").click();
  if (!bar(gl).every((v, i) => v === frame[i])) throw Error("Reset did not restore the seeded glyphs");
  move("hold", .4);
  if (bar(gl).every((v, i) => v === frame[i])) throw Error("Holding Scramble did not delay letter resolution");
  input("holdCurve").click();
  chooseCurve("Favorites", "Linear");
  move("curveTo", .8);
  input("curveDone").click();

  select("assembleEffect", "random");
  if (!pool.checkVisibility() || !die.checkVisibility()) throw Error("Missing entrance mix controls");
  pick("Scramble").click();
  if (input("hold").checkVisibility()) throw Error("Excluded Scramble left controls visible with the overlay off");
  pick("Scramble").click();
  pick("Gather pieces").click();
  if (!input("hold").checkVisibility()) throw Error("Enabled Scramble in a mix is missing its controls");
  for (const label of ["Condense", "Scan in", "Scramble"]) pick(label).click();
  die.click();
  const mixed = bar(gl), code = playbackCall();
  const counts = ["Burn in", "Beam in"].map((label) => Number(pick(label).querySelector("span")!.textContent));
  if (!counts.every((n) => n > 0) || !code.includes('entryPool:["teleport","burn"]'))
    throw Error("The selected entrance mix should both burn and beam segments into place");
  saveAs("Mixed entrances");
  input("assembleEffectLock").click();
  if (die.checkVisibility()) throw Error("Locked entrance offered a reroll");
  input("randomizePanel").click();
  if (effect() !== "random" || pick("Gather pieces").ariaPressed !== "false")
    throw Error("Panel randomization lost the locked entrance mix");
  input("assembleEffectLock").click();
  select("assembleEffect", "auto");
  const hint = input("assembleEffectHint"), first = hint.textContent;
  die.click();
  if (hint.textContent === first || effect() !== "auto" || hint.textContent?.includes("Gather pieces"))
    throw Error("Auto did not choose another enabled entrance");
  input("assembleEffectReset").click();
  select("preset", "Mixed entrances");
  if (effect() !== "random" || overlay.checked || input("hold").valueAsNumber !== .4 || Number(input("hold").max) !== .8 ||
      pick("Gather pieces").ariaPressed !== "false" || playbackCall() !== code || !bar(gl).every((v, i) => v === mixed[i]))
    throw Error("The saved mix did not restore its settings and seeded appearance");
  if (sequence() !== before || input("time").valueAsNumber !== overlap || input("play").getAttribute("aria-label") !== "Play")
    throw Error("Editing entrances changed the sequence or moved the paused playhead");
  input("reset").click();
  orderedPass();
  input("shatterTab").click();
}

function checkBurnSpread(gl: WebGL2RenderingContext) {
  // Separate exits by 600 ms and let each puff clear in 525 ms. With
  // assembly waiting, the before/after difference isolates one segment.
  move("shatter", .25);
  move("shatterMotion", 2.25);
  function spread(index: number) {
    function sample(age: number) {
      move("time", index * .6 + age);
      return bar(gl);
    }
    const before = sample(0), burning = sample(.06), gone = sample(.55);
    const difference = (frame: Uint8Array, i: number) => Math.abs(before[i]! - frame[i]!) +
      Math.abs(before[i + 1]! - frame[i + 1]!) + Math.abs(before[i + 2]! - frame[i + 2]!);
    const width = gl.drawingBufferWidth;
    const face: number[] = [], changed: number[] = [];
    for (let i = 0; i < before.length; i += 4) {
      if (difference(gone, i) < 100) continue;
      const x = (i / 4) % width;
      face.push(x);
      if (difference(burning, i) > 100) changed.push(x);
    }
    if (changed.length < face.length / 20) throw Error("Too little of the segment changed to see a fire");
    const middle = face.sort((a, b) => a - b)[Math.floor(face.length / 2)]!;
    return changed.filter((x) => x < middle).length / changed.length;
  }
  // [LAW:behavior-not-structure] The middle segment of row two starts
  // at the same time in both orders. Only its burning neighbor changes.
  const left = spread(7);
  select("shatterOrder", "zigzag");
  const right = spread(7);
  select("shatterOrder", "rows");
  if (!(left > 2 / 3 && right < 1 / 3))
    throw Error(`Expected the fire to follow its neighbor, got left-side shares of ${left} and ${right}`);
  input("shatterReset").click();
  input("shatterMotionReset").click();
}

function checkEffects(gl: WebGL2RenderingContext, meter: HTMLButtonElement) {
  checkEffectDefaults();
  move("time", 5);
  const settled = bar(gl);
  // [LAW:behavior-not-structure] Change one effect on a paused frame.
  // A different label or playback call alone won't change the drawing.
  function compare(id: string, effects: string[], at: number) {
    move("time", at);
    const frames = [bar(gl)];
    for (const effect of effects) {
      select(id, effect);
      if (input("time").valueAsNumber !== at || input("play").getAttribute("aria-label") !== "Play")
        throw Error("Choosing " + effect + " disturbed paused playback");
      const frame = bar(gl);
      if (frames.some((other) => !frame.some((v, i) => Math.abs(v - other[i]!) > 40)))
        throw Error(id + " " + effect + " looked the same as another effect");
      frames.push(frame);
    }
    return frames.at(-1)!;
  }
  // Keep all incoming material off the stage while comparing exits.
  move("assembleAfter", 100);
  compare("shatterEffect", ["teleport", "smoke", "scan", "scramble", "burn"], .32);
  checkBurnSpread(gl);
  const burst = ["pieces", "travel", "energy"];
  if (burst.some((id) => input(id).checkVisibility())) throw Error("Burn should hide fragment controls");
  input("sequenceTab").click();
  if (!input("shatterMotion").checkVisibility()) throw Error("Burn lost the shared segment speed control");
  input("assembleTab").click();
  input("assembleAfterReset").click();
  move("time", overlap);
  const arriving = bar(gl);
  move("gatherPieces", 6);
  if (bar(gl).every((v, i) => v === arriving[i])) throw Error("Gather pieces did not change the incoming cut");
  input("gatherPiecesReset").click();
  if (!bar(gl).every((v, i) => v === arriving[i])) throw Error("Auto gathering lost the fitted pieces");
  const mixed = compare("assembleEffect", ["smoke", "teleport", "scramble", "burn", "scan"], overlap);
  const call = playbackCall();
  if (input("gatherPieces").checkVisibility() || call.includes("gather:"))
    throw Error("Scan in retained controls for gathering fragments");
  if (!call.includes('exit:"burn"') || !call.includes('entry:"scan"'))
    throw Error("The playback call lost the chosen effects");
  saveAs("Burn and scan");
  move("time", 5);
  if (meter.disabled || !bar(gl).every((v, i) => v === settled[i]))
    throw Error("Burn and scan did not settle on the same usable bar");
  move("time", overlap);
  if (!bar(gl).every((v, i) => v === mixed[i])) throw Error("Rewinding changed the burn and scan frame");
  input("assembleEffectReset").click();
  if (input("shatterEffect").value !== "burn") throw Error("Resetting the entrance changed the exit");
  input("shatterTab").click();
  input("shatterEffectReset").click();
  checkEffectDefaults();
  if (burst.some((id) => !input(id).checkVisibility())) throw Error("Reset left fragment controls hidden");
  select("preset", "Burn and scan");
  if (playbackCall() !== call || !bar(gl).every((v, i) => v === mixed[i]))
    throw Error("Loading the preset lost the effect pair or its appearance");
  input("reset").click();
  checkEffectDefaults();
  orderedPass();
}

function checkAssemblyRange(value: number, min = 1.23, max = 3) {
  const slider = input("assemble");
  if (slider.valueAsNumber !== value || Number(slider.min) !== min || Number(slider.max) !== max)
    throw Error(`Expected Assemble start rate ${value} in ${min}–${max}, got ${slider.value} in ${slider.min}–${slider.max}`);
}

function checkAssemblyReadout() {
  const at = input("time").valueAsNumber, order = input("assembleOrder").value;
  const speed = input("assemble").valueAsNumber;
  select("assembleOrder", "rows");
  input("assembleCurve").click();
  chooseCurve("Favorites", "Linear");
  move("curveFrom", 1);
  move("curveTo", 9);
  input("curveDone").click();
  function read(seconds: number) {
    move("time", seconds);
    checkAssemblyRange(1, 1, 9);
    if (input("assembleMotionValue").textContent !== "0.80×")
      throw Error("Changing the assembly start rate affected the segment speed");
    return input("assembleValue").textContent!;
  }
  if (read(0) !== "1.00×") throw Error("Assembly showed the wrong speed before the first pickup");
  // The outgoing segments may block the first pickup. Sample more often
  // than the first 150 ms step, then rewind to the same pickup.
  const end = Number(input("time").max);
  let early = .1;
  while (early < end && read(early) === "1.00×") early += .1;
  const middle = input("assembleValue").textContent!, value = parseFloat(middle);
  if (!(value > 1 && value < 9))
    throw Error("Expected intermediate assembly speed during pickup, got " + middle);
  if (read(end) !== "9.00×" || read(early) !== middle)
    throw Error("Assembly speed lost its target or changed after rewinding");
  move("time", at);
  input("assembleReset").click();
  adjust("assemble", speed);
  select("assembleOrder", order);
}

function checkCurves(gl: WebGL2RenderingContext) {
  const at = input("time").value;
  input("travelCurve").click();
  if (!input("curveEditor").checkVisibility() || input("curveFrom").valueAsNumber !== .5)
    throw Error("Travel easing did not start at the current distance");
  const active = (group: string) => input(group).querySelector('[aria-pressed="true"]')?.textContent;
  if (active("curveFamilies") !== "Favorites" || active("curveChoices"))
    throw Error("A fresh control should open Favorites without applying a curve");
  chooseCurve("Favorites", "Out Cubic");
  input("curveFamilies").querySelectorAll("button").forEach((button) => {
    if (button.textContent === "Out") button.click();
  });
  if (active("curveChoices") !== "Out Cubic") throw Error("The Out family lost the selected favorite");
  move("curveTo", 1.8);
  // [LAW:behavior-not-structure] Compare the same paused instant. Moving
  // a handle must affect the outgoing fragments, even before Done.
  const before = bar(gl);
  move("x1", .85);
  const edited = bar(gl);
  if (edited.every((v, i) => v === before[i])) throw Error("Editing travel easing did not redraw the shatter");
  const swap = input("curveSwap");
  if (!swap?.checkVisibility()) throw Error("No swap control for travel endpoints");
  for (const [from, to] of [[1.8, .5], [.5, 1.8]] as const) {
    swap.click();
    if (input("travel").valueAsNumber !== from || input("curveFrom").valueAsNumber !== from ||
        input("curveTo").valueAsNumber !== to || input("x1").valueAsNumber !== .85)
      throw Error("Swapping endpoints lost the travel range or its custom easing");
  }
  const { slow, many } = globalControls();
  slow.click();
  if (slow.getAttribute("aria-pressed") !== "true" || input("speed").valueAsNumber !== .25)
    throw Error("The speed shortcut and playback slider disagreed");
  move("speed", 1);
  if (slow.getAttribute("aria-pressed") !== "false") throw Error("The playback slider left the old shortcut selected");
  many.click();
  if (!many.checked || bar(gl).every((v, i) => v === edited[i]))
    throw Error("Choosing 48 segments did not redraw the paused animation");
  if (input("time").value !== at || input("play").getAttribute("aria-label") !== "Play")
    throw Error("Global controls interrupted the paused animation");
  segments(12).click();
  input("curveDone").click();
  input("energyCurve").click();
  if (!swap.checkVisibility() || input("curveFrom").valueAsNumber !== .8)
    throw Error("Burst energy did not use the shared range editor");
  chooseCurve("Favorites", "Spring");
  move("stiffness", 250);
  if (input("curvePreset").textContent !== "Custom") throw Error("Editing spring stiffness left the preset unchanged");
  input("curveReset").click();
  if (input("stiffness").valueAsNumber !== 100) throw Error("Reset did not restore the spring preset");
  input("curveRemove").click();
  if (input("curvePreset").textContent !== "No easing") throw Error("Removing a curve left it active");
  chooseCurve("In", "In Quad");
  input("curveDone").click();
  input("sequenceTab").click();
  checkAssemblyReadout();
  input("assembleCurve").click();
  move("curveFrom", 1.23);
  move("curveTo", 1.23);
  checkAssemblyRange(1.23, 1.23, 1.23);
  move("curveTo", 3);
  checkAssemblyRange(1.23);
  swap.click();
  checkAssemblyRange(3);
  input("curveDone").click();
  adjust("assemble", 1.5);
  checkAssemblyRange(1.5);
  adjust("assemble", 3);
  checkAssemblyRange(3);
  adjust("assemble", 2.75);
  input("shatterTab").click();
  if (input("time").value !== at || input("play").getAttribute("aria-label") !== "Play")
    throw Error("Editing curves disturbed paused playback");
  verifyCurves("Switching controls");
}

function verifyCurves(source: string, cleared = false) {
  input("travelCurve").click();
  if (cleared ? input("curvePreset").textContent !== "No easing" :
      input("x1").valueAsNumber !== .85 || input("curveTo").valueAsNumber !== 1.8)
    throw Error(source + " did not restore travel easing");
  input("curveDone").click();
  input("energyCurve").click();
  if (input("curvePreset").textContent !== (cleared ? "No easing" : "In Quad"))
    throw Error(source + " did not restore burst easing");
  input("curveDone").click();
}

function checkBurstDefaults() {
  if (input("pieces").valueAsNumber !== 0 || input("travel").valueAsNumber !== 1 || input("energy").valueAsNumber !== 1)
    throw Error("The original cut pattern, travel distance and burst energy were not restored");
  verifyCurves("Loading defaults", true);
}

function checkStaggerDefaults() {
  for (const id of ["shatterStagger", "assembleStagger"]) {
    const slider = input(id);
    if (slider.valueAsNumber !== 0 || input(id + "Value").textContent !== "0" ||
        slider.min !== "0" || slider.max !== "47" || slider.step !== "1")
      throw Error(id + " should start at zero and allow up to 47 segments ahead");
  }
}

function checkOrderDefaults() {
  if (input("shatterOrder").value !== "auto" || input("assembleOrder").value !== "auto" || input("oneAtATime").checked)
    throw Error("Did not restore automatic segment order");
  checkStaggerDefaults();
}

function checkMotionDefaults() {
  for (const id of ["shatterMotion", "assembleMotion"]) {
    const slider = input(id);
    if (slider.valueAsNumber !== 1 || Number(slider.min) !== .25 || Number(slider.max) !== 4 ||
        input(id + "Curve").classList.contains("active"))
      throw Error("Reset failed to restore the default segment speed for " + id);
  }
}

function checkSettingResets() {
  const at = input("time").value, seed = input("seed").value, pieces = input("pieces").value;
  input("travelReset").click();
  input("energyCurve").click();
  if (input("curvePreset").textContent !== "In Quad") throw Error("Resetting travel lost the burst curve");
  input("curveDone").click();
  if (!input("energyReset").checkVisibility()) throw Error("A custom curve hid its reset button");
  input("energyReset").click();
  verifyCurves("Individual resets", true);
  if (input("travel").valueAsNumber !== 1 || input("energy").valueAsNumber !== 1)
    throw Error("Reset left the underlying slider tuned");
  input("sequenceTab").click();
  input("assembleReset").click();
  checkAssemblyRange(1, .25, 2);
  if (input("assembleMotion").valueAsNumber !== .8 || input("assembleMotion").max !== "5")
    throw Error("Resetting start rate also reset segment speed");
  input("assembleMotionReset").click();
  input("assembleAfterReset").click();
  if (input("assembleAfter").valueAsNumber !== 0 || input("assembleDelay").valueAsNumber !== 250)
    throw Error("Resetting the break threshold should preserve the extra delay");
  input("assembleDelayReset").click();
  if (input("assembleDelay").valueAsNumber !== 0) throw Error("Reset did not clear the extra delay");
  input("exitOneAtATime").click();
  input("exitOneAtATimeReset").click();
  if (!input("oneAtATime").checked) throw Error("Resetting serial exits changed the entrance sequence");
  input("oneAtATimeReset").click();
  if (input("assembleOrder").value !== "zigzag") throw Error("Resetting one at a time changed the assembly order");
  input("assembleOrderReset").click();
  input("assembleStaggerReset").click();
  if (input("shatterOrder").value !== "rows") throw Error("Resetting assembly order changed the shatter order");
  input("shatterMotionReset").click();
  if (input("shatter").valueAsNumber !== .6) throw Error("Resetting segment speed changed the start rate");
  checkMotionDefaults();
  input("shatterOrderReset").click();
  input("shatterStaggerReset").click();
  checkOrderDefaults();
  input("shatterTab").click();
  if (input("pieces").value !== pieces || input("seed").value !== seed ||
      input("time").value !== at || input("play").getAttribute("aria-label") !== "Play")
    throw Error("Resetting an effect disturbed another setting or paused playback");
}

function settingValue(control: HTMLInputElement) {
  return [control.value, control.checked, control.min, control.max, input(control.id + "Curve")?.textContent];
}

function panelValues(panel: Element) {
  return JSON.stringify([...panel.querySelectorAll<HTMLInputElement>("input, select")].map(settingValue));
}

function checkLockedRandomize() {
  const locked = ["shatterEffect", "travel", "energy", "exitScramble", "exitDuration", "gatherTravel", "assembleEffect", "assembleAfter", "assembleOrder",
    "oneAtATime", "scramble", "speed"];
  const toggle = (id: string) => input(id + "Lock").click();
  const panels = [...document.querySelectorAll('[role="tabpanel"]')];
  const button = input("randomizePanel"), seed = input("seed").value, at = input("time").value;
  locked.forEach(toggle);
  // A lock only applies to randomization. The new start sits inside the
  // existing travel range, so saving just its current endpoints loses data.
  adjust("travel", .9);
  globalControls().slow.click();
  if (input("travel").disabled || input("travel").valueAsNumber !== .9 || input("speed").valueAsNumber !== .25)
    throw Error("Locking a setting blocked a manual edit");
  const values = () => JSON.stringify(locked.map((id) => settingValue(input(id))));
  const expected = values();
  function checkLocks() {
    if (values() !== expected || input("seed").value !== seed || !segments(12).checked)
      throw Error("Randomization changed a locked setting, seed or segment count");
    if (input("time").value !== at || input("play").getAttribute("aria-label") !== "Play")
      throw Error("Randomization disturbed paused playback");
  }
  for (const panel of panels) {
    const tab = input(panel.getAttribute("aria-labelledby")!);
    tab.click();
    if (!button?.checkVisibility() || button.textContent?.trim() !== "Randomize " + tab.textContent)
      throw Error("Missing randomize action for " + tab.textContent);
    const before = panels.map(panelValues);
    button.click();
    checkLocks();
    for (const [i, other] of panels.entries()) {
      const changed = panelValues(other) !== before[i];
      if (other === panel && !changed) throw Error("Randomize skipped " + panel.id);
      if (other !== panel && changed) throw Error("Randomizing " + panel.id + " also changed " + other.id);
    }
    if (panel.id === "shatterPanel") {
      const first = panelValues(panel);
      button.click();
      if (panelValues(panel) === first) throw Error("Another Exit roll repeated the first");
      checkLocks();
      verifyCurves("Randomize Exit");
    }
  }
  input("shatterTab").click();

  const locks = [...locked, "seed", "segmentCount"];
  toggle("seed");
  toggle("segmentCount");
  saveAs("Locked tuning");
  function roll() {
    input("randomize").click();
    checkLocks();
    verifyCurves("Randomize all");
    return JSON.stringify([panels.map(panelValues), input("code").textContent]);
  }
  const next = roll();
  if (roll() === next) throw Error("Locking the seed froze the other settings");
  locks.forEach(toggle);
  select("preset", "Locked tuning");
  if (locks.some((id) => input(id + "Lock").ariaPressed !== "true") || roll() !== next)
    throw Error("The saved preset lost its locks or next roll");
}

function checkRandomize(gl: WebGL2RenderingContext) {
  const button = input("randomize"), seed = input("seed").valueAsNumber;
  if (!button?.checkVisibility()) throw Error("Randomize all is missing");
  move("time", .5);
  const panels = [...document.querySelectorAll('[role="tabpanel"]')];
  const original = panels.map(panelValues);
  button.click();
  if (input("seed").valueAsNumber === seed || input("time").valueAsNumber !== .5 ||
      input("play").getAttribute("aria-label") !== "Play")
    throw Error("Randomize all should apply a new seed at the paused playhead");
  for (const [i, panel] of panels.entries()) {
    if (panelValues(panel) === original[i]) throw Error("Randomize all skipped " + panel.id);
  }
  const frame = bar(gl), call = input("code").textContent;
  saveAs("Random tuning");
  button.click();
  if (input("preset").value || input("code").textContent === call)
    throw Error("Randomizing again left the saved tuning selected or unchanged");
  select("preset", "Random tuning");
  if (input("code").textContent !== call || !bar(gl).every((v, i) => v === frame[i]))
    throw Error("Loading the randomized preset lost its animation");
  adjust("seed", seed);
}

async function checkPresets(gl: WebGL2RenderingContext) {
  const downloads = takeDownloads();
  const name = "Slow sweep";
  move("speed", .75);
  move("gravity", 1.25);
  move("tokens", 2876);
  const at = input("time").value;
  input("sequenceTab").click();
  select("shatterOrder", "rows");
  input("shatterMotionCurve").click();
  chooseCurve("Favorites", "Linear");
  move("curveTo", 2);
  input("curveDone").click();
  select("assembleOrder", "zigzag");
  input("assembleMotionCurve").click();
  chooseCurve("Favorites", "In Cubic");
  move("curveTo", 5);
  input("curveDone").click();
  input("assembleStaggerCurve").click();
  move("curveTo", 0);
  input("curveDone").click();
  input("oneAtATime").click();
  adjust("assembleAfter", 50);
  adjust("assembleDelay", 250);
  const code = playbackCall();
  if (!['order:"rows"', 'order:"zigzag"', "oneAtATime:true", "afterPercent:50", "delayMs:250"]
      .every((part) => code.includes(part)))
    throw Error("Segment order and timing did not reach playback " + code);
  if (input("time").value !== at || input("play").getAttribute("aria-label") !== "Play")
    throw Error("Changing segment order disturbed paused playback");
  input("shatterTab").click();
  const controls = ["speed", "gravity", "tokens", "shatter", "shatterMotion", "shatterStagger", "shatterOrder", "energy",
    "pieces", "travel", "assemble", "assembleMotion", "assembleStagger", "assembleOrder", "duration",
    "scrambleSpeed", "hold", "assembleAfter", "assembleDelay"].map(input);
  const saved = controls.map((control) => control.value);
  // Sample mid-shatter. A finished bar would look the same for every seed.
  function sample() {
    move("time", 1.55);
    return bar(gl);
  }
  adjust("seed", 0);
  const zero = sample();
  if (input("seed").valueAsNumber !== 0 || !playbackCall().includes("seed:0,"))
    throw Error("Zero did not reach playback as a seed");
  input("seedReset").click();
  if (input("seed").value !== "813" || input("assembleAfter").valueAsNumber !== 50 ||
      input("assembleDelay").valueAsNumber !== 250)
    throw Error("Resetting the seed failed to preserve the chosen assembly timing");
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
    checkAssemblyRange(1, .25, 2);
    checkMotionDefaults();
    segments(0).click();
    checkBurstDefaults();
    checkOrderDefaults();
    input("scramble").click();
    move("tokens", 1317);
  }
  function verify(source: string) {
    checkAssemblyRange(2.75);
    if (input("shatterMotion").max !== "2" || input("assembleMotion").max !== "5")
      throw Error(source + " lost an independent segment speed curve");
    if (input("assembleStagger").max !== "3" || input("assembleStagger").step !== "1")
      throw Error(source + " did not restore the stagger curve in whole segments");
    if (!segments(12).checked) throw Error(source + " did not restore the selected segment count");
    for (const [i, control] of controls.entries()) {
      if (control.value !== saved[i]) throw Error(`${source} restored ${control.id} as ${control.value} instead of ${saved[i]}`);
    }
    if (!input("scramble").checked || input("scrambleSpeed").disabled)
      throw Error(source + " lost the enabled scramble");
    if (input("seed").valueAsNumber !== seed || !input("oneAtATime").checked)
      throw Error(source + " lost the seed or one-at-a-time assembly");
    verifyCurves(source);
    if (!sameFrame()) throw Error(source + " did not reproduce the seeded animation");
  }
  const position = input("time").value;
  saveAs(name);
  if (input("time").value !== position || input("play").getAttribute("aria-label") !== "Play")
    throw Error("Saving a preset disturbed paused playback");
  clear();
  select("preset", name);
  verify("Named preset");
  checkLockedRandomize();
  select("preset", name);
  checkSettingResets();
  if (input("preset").value) throw Error("Individual resets left the saved preset selected");
  select("preset", name);

  input("export").click();
  await until("a preset download", () => downloads.length === 1);
  const { filename, bytes } = await downloads[0]!;
  if (!filename.endsWith(".json")) throw Error("Unexpected preset download " + filename);
  clear();
  async function upload(name: string, data: BlobPart, valid = true) {
    const transfer = new DataTransfer();
    transfer.items.add(new File([data], name, { type: "application/json" }));
    const file = input("presetFile");
    file.files = transfer.files;
    file.dispatchEvent(new Event("change"));
    const status = () => input("presetStatus").textContent!;
    await until("the result of importing " + name, () => status().includes(name));
    if (status().startsWith("Loaded") !== valid) throw Error("Unexpected import result: " + status());
  }
  await upload(filename, bytes.slice());
  verify("Imported preset");
  await upload("incomplete.json", '{"seed":22,"scramble":true,"handoff":"last","shatterSpeed":1}', false);
  verify("Failed import");

  const json = new TextDecoder().decode(bytes);
  const { exit, entry, effects, scene } = JSON.parse(json);
  if (exit.stagger !== 2 || entry.stagger !== 3 || entry.afterPercent !== 50 || entry.delayMs !== 250 ||
      effects.shatter.pieces !== 24 || !effects.scramble.overlay || effects.scramble.hold !== .4 || scene.tokens !== 2876)
    throw Error("Export did not separate the two sequences from the effects and scene");
  if (/burstEase|energyEase|speedEase|letterEase/.test(json)) throw Error("Export retained an obsolete easing");

  const previous = JSON.parse(json);
  delete previous.exit.oneAtATime;
  delete previous.effects.gather;
  delete previous.effects.exitScramble;
  previous.effects.exitPool = ["shatter", "burn", "teleport"];
  move("gatherPieces", 18);
  input("exitOneAtATime").click();
  input("exitScramble").click();
  await upload("previous.json", JSON.stringify(previous));
  if (input("gatherPieces").valueAsNumber !== 0 || input("exitScramble").checked || input("exitOneAtATime").checked)
    throw Error("An older preset should get Auto gathering and no extra exit overlay");

  // [LAW:behavior-not-structure] Use historical field names and units.
  // An export made by today's UI cannot exercise this import path.
  const older = {
    seed: 813, handoff: "first", shatterSpeed: .6, assembleSpeed: 1.5, burstEnergy: 1,
    playbackSpeed: .75, gravityG: 1.25, tokens: 2876, scramble: false,
    scrambleHz: 30, resolveSeconds: 1.2, speedEasePercent: 40, letterEasePercent: 60,
  };
  const linear = { kind: "cubic", x1: 0, y1: 0, x2: 1, y2: 1 };
  const legacy = {
    ...older, handoff: "cold", segmentCount: 12, oneAtATime: true, scramble: true,
    shatterOrder: "rows", assembleOrder: "zigzag", assembleSpeed: 2.75, shatterStagger: .75, assembleStagger: 1.8,
    piecesPerSegment: 24, travelDistance: .5, burstEnergy: .8, burstEase: 3,
    easing: {
      curves: { energyEase: linear, speedEase: linear, letterEase: linear },
      ramps: {
        shatterStagger: { to: .25, curve: linear }, assembleStagger: { to: 4, curve: linear },
        assemble: { sliderFrom: 1.23, to: 3, curve: linear },
        travel: { to: 1.8, curve: { kind: "cubic", x1: .85, y1: .61, x2: .355, y2: 1 } },
        energy: { to: .2, curve: { kind: "cubic", x1: .55, y1: .085, x2: .68, y2: .53 } },
      },
    },
  };
  select("shatterEffect", "teleport");
  select("assembleEffect", "smoke");
  await upload("gaps.json", JSON.stringify(legacy));
  checkEffectDefaults();
  if (input("assembleAfter").valueAsNumber !== 100 || input("assembleDelay").valueAsNumber !== 0)
    throw Error("The previous wait for effects setting did not migrate to the last break");
  checkStaggerDefaults();
  const motion = input("assembleMotion");
  if (input("shatterMotion").valueAsNumber !== .6 || motion.valueAsNumber !== 2.75 ||
      Number(motion.min) !== 1.23 || Number(motion.max) !== 3)
    throw Error("An older preset lost its shared speed value or curve range");
  input("assembleMotionReset").click();
  checkAssemblyRange(2.75);
  verifyCurves("Loading a time-based stagger preset");
  await upload("older.json", JSON.stringify(older));
  if (!segments(0).checked) throw Error("A preset without a segment count did not restore Auto");
  checkBurstDefaults();
  checkOrderDefaults();
  if (input("assembleAfter").valueAsNumber || input("assembleDelay").valueAsNumber)
    throw Error("A per-segment preset added a wait for assembly");
  input("assembleTab").click();
  if (input("seed").valueAsNumber !== 813 || input("scrambleSpeed").checkVisibility())
    throw Error("Loading an older preset lost the seed or exposed a disabled Scramble");
  input("shatterTab").click();
}

async function visit() {
  const meter = document.querySelector<HTMLButtonElement>("#meter")!;
  const canvas = document.querySelector("canvas")!;
  await until("the real statusline or a rendering failure", () =>
    document.querySelector("#state")!.textContent !== "Loading…");
  if (input("play").disabled) throw Error(document.querySelector("#error")!.textContent!);
  const gl = canvas.getContext("webgl2")!;
  checkOrderDefaults();
  if (location.hash === "#effects") {
    checkLoop(meter, gl);
    await checkTabs();
    checkEffects(gl, meter);
    checkExitChoices(gl);
    checkEntryChoices(gl);
    return "effects";
  }
  // Start with a known handoff for the partially assembled meter,
  // independently of the pass and order used by the loop checks.
  orderedPass();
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
  // The token label starts arriving around 1.38 s in row order.
  const moment = 1.9;
  move("time", moment);
  if (input("tokens").valueAsNumber !== 3982) throw Error("Rewinding reverted the live reading");
  const partial = pixels(moment);
  if (!meter.disabled) throw Error("The broken label accepted an action");
  const lettering = ["duration", "scrambleSpeed", "hold"].map(input);
  const defaults = lettering.map((control) => control.value);
  move("scrambleSpeed", 12);
  if (input("time").valueAsNumber !== moment || currentPixels().every((v, i) => v === partial[i]))
    throw Error("Dragging scramble speed did not redraw the paused label");
  adjust("scrambleSpeed", Number(input("scrambleSpeed").defaultValue));
  input("assembleTab").click();
  input("scramble").click();
  if (lettering.some((control) => control.checkVisibility())) throw Error("Unused Scramble controls stayed visible");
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
  input("scrambleReset").click();
  if (!input("scramble").checked || lettering.some((control) => control.disabled || !control.checkVisibility()))
    throw Error("Reset did not re-enable scrambling");
  input("shatterTab").click();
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
  // [LAW:behavior-not-structure] Drag without releasing. A new readout
  // alone won't change the fragments on the paused frame.
  let previous = bar(gl);
  for (const [id, value] of Object.entries({ pieces: 24, travel: .5, energy: .8, shatterMotion: 1.25 })) {
    move(id, value);
    const frame = bar(gl);
    if (input("time").valueAsNumber !== .5 || input("play").getAttribute("aria-label") !== "Play" ||
        frame.every((v, i) => v === previous[i]))
      throw Error("Dragging " + id + " did not redraw the paused shatter in place");
    previous = frame;
  }
  adjust("shatterStagger", 2);
  adjust("assembleStagger", 3);
  if (input("shatterStaggerValue").textContent !== "2" || input("assembleStaggerValue").textContent !== "3")
    throw Error("Stagger readouts must show independent segment counts");
  if (input("shatter").valueAsNumber !== 1 || input("assemble").valueAsNumber !== 1 ||
      input("speed").valueAsNumber !== 1) throw Error("Stagger changed an effect or playback speed");
  adjust("shatter", .6);
  adjust("assemble", 1.5);
  adjust("assembleMotion", .8);
  adjust("duration", 1.2);
  adjust("scrambleSpeed", 30);
  adjust("hold", .4);
  const code = playbackCall();
  if (input("time").valueAsNumber !== .5 || input("play").getAttribute("aria-label") !== "Play")
    throw Error("Changing effect settings restarted the paused chain");
  if (!["startRate:0.6", "stagger:2", "energy:0.8", "pieces:24", "travel:0.5", "startRate:1.5",
    "segmentSpeed:1.25", "segmentSpeed:0.8", "stagger:3"].every((part) => code.includes(part))) throw Error(code);
  if (!["scramble:{", "seconds:1.2", "rate:30", "hold:0.4"].every((part) => code.includes(part)))
    throw Error("The requested scramble settings did not reach the call " + code);
  checkCurves(gl);
  await checkPresets(gl);
  checkRandomize(gl);
  input("reset").click();
  if (lettering.some((control, i) => control.value !== defaults[i]))
    throw Error("Reset did not restore the scramble sliders");
  checkOrderDefaults();
  orderedPass();
  pixels(overlap);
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
  return "tuning";
}

land(visit());
