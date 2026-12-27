import { key, land, press, until } from "./runner";

const input = (id: string) => document.querySelector<HTMLInputElement>("#" + id)!;
function move(id: string, value: number) {
  const control = input(id);
  control.valueAsNumber = value;
  control.dispatchEvent(new Event("input"));
}

async function visit() {
  const meter = document.querySelector<HTMLButtonElement>("#meter")!;
  const canvas = document.querySelector("canvas")!;
  await until("the real statusline or a rendering failure", () =>
    document.querySelector("#state")!.textContent !== "Loading…");
  if (input("play").disabled) throw Error(document.querySelector("#error")!.textContent!);
  move("time", 3);
  if (meter.disabled) throw Error("Standalone Assemble did not seat its meter");
  const view = canvas.getBoundingClientRect(), box = meter.getBoundingClientRect();
  const gl = canvas.getContext("webgl2")!;
  const sx = gl.drawingBufferWidth / view.width, sy = gl.drawingBufferHeight / view.height;
  const width = Math.floor(box.width * sx), height = Math.floor(box.height * sy);
  // [LAW:behavior-not-structure] Read the submitted surface before the
  // browser releases its drawing buffer. No production test renderer.
  function pixels(seconds: number) {
    move("time", seconds);
    const data = new Uint8Array(width * height * 4);
    gl.readPixels(Math.round((box.left - view.left) * sx), Math.round((view.bottom - box.bottom) * sy),
      width, height, gl.RGBA, gl.UNSIGNED_BYTE, data);
    return data;
  }
  const before = pixels(3);
  move("tokens", 3982);
  const after = pixels(3);
  const moment = 1.27;
  move("time", moment);
  move("tokens", 3982);
  const partial = pixels(moment);
  if (!meter.disabled) throw Error("The broken label accepted an action");
  input("scramble").click();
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
  move("tokens", 3982);
  const final = pixels(3);
  if (meter.disabled || !final.every((value, i) => value === after[i]))
    throw Error("Seek and ink edits changed the final surface");
  await press(meter);
  const note = () => document.querySelector("#note")!.textContent!;
  if (!note().includes("3,982")) throw Error(note());
  move("tokens", 2448);
  meter.focus();
  await key("Enter");
  if (!note().includes("2,448")) throw Error(note());

  const blank = pixels(0);
  const choose = (mode: string) => document.querySelector<HTMLButtonElement>('[data-example="' + mode + '"]')!.click();
  choose("shatter");
  const old = pixels(0);
  if (!meter.disabled || !old.some((v, i) => v !== blank[i])) throw Error("Exit did not withdraw the visible action");
  const cooling = pixels(1.35);
  if (!cooling.some((v, i) => v > blank[i]! + 35)) throw Error("No visible cooling sparks");
  if (!pixels(3).every((v, i) => v === blank[i]) || !meter.disabled) throw Error("Exit did not leave a vacancy");

  choose("chain");
  function adjust(id: string, value: number) {
    move(id, value);
    input(id).dispatchEvent(new Event("change"));
  }
  const state = () => document.querySelector("#state")!.textContent;
  adjust("shatter", .5);
  pixels(1.42);
  if (state() !== "Shattering" || input("speed").valueAsNumber !== 1)
    throw Error("The slower sweep did not hold assembly independently of playback");
  adjust("assemble", 1.5);
  const code = document.querySelector("#code")!.textContent!;
  if (!code.includes("shatter({ speed: 0.5 })") || !code.includes("waitForLastBreak()") ||
      !code.includes("assemble(next, { speed: 1.5")) throw Error(code);
  input("reset").click();
  pixels(1.42);
  if (state() !== "Assembling") throw Error("The last break did not cue assembly");
  move("tokens", 3982);
  if (!pixels(4).every((v, i) => v === after[i]) || meter.disabled || gl.getError() !== gl.NO_ERROR)
    throw Error("The new meter did not survive the last outgoing ember");
  const end = input("time").valueAsNumber;
  input("strike").click();
  if (!meter.disabled) throw Error("The live item kept its action after removal");
  move("time", end + .35);
  input("strike").click();
  const last = pixels(end + 3.35);
  if (!last.every((v, i) => v === after[i]) || meter.disabled) throw Error("Second entrance lost the reading");
  pixels(0);
  if (!pixels(end + 3.35).every((v, i) => v === last[i])) throw Error("Replay lost the interrupted handoff");

  const lose = gl.getExtension("WEBGL_lose_context")!;
  lose.loseContext();
  await until("actions withdrawn during loss", () => meter.disabled);
  lose.restoreContext();
  await until("the restored reading becomes actionable", () => !meter.disabled);
  if (!pixels(end + 3.35).every((value, i) => value === last[i]))
    throw Error("Rendering did not recover");
  input("play").click();
  await until("Shatter reports playback latency", () =>
    /\d ms peak/.test(document.querySelector(".frame-graph")?.textContent ?? ""));
  return "reassembled";
}

land(visit());
