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
  const before = pixels(2.8);
  move("tokens", 3982);
  const after = pixels(2.8);
  const moment = .90;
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
  const final = pixels(2.8);
  if (meter.disabled || !final.every((value, i) => value === after[i]))
    throw Error("Seek and ink edits changed the final surface");
  await press(meter);
  const note = () => document.querySelector("#note")!.textContent!;
  if (!note().includes("3,982")) throw Error(note());
  move("tokens", 2448);
  meter.focus();
  await key("Enter");
  if (!note().includes("2,448")) throw Error(note());

  const lose = gl.getExtension("WEBGL_lose_context")!;
  lose.loseContext();
  await until("actions withdrawn during loss", () => meter.disabled);
  lose.restoreContext();
  await until("the restored reading becomes actionable", () => !meter.disabled);
  if (!pixels(2.8).some((value, i) => i % 4 === 0 && value > 100))
    throw Error("Rendering did not recover");
  return "reassembled";
}

land(visit());
