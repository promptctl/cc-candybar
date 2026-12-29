import { materialFrame } from "@promptctl/candymotion";
import { at } from "./plate.js";

// A rectangular plate with its body origin at (1,.5) and 2 m per unit.
const origin = at(1, 0.5);
const frame = materialFrame(origin, 2);
const pin = frame.world(at(1.5, 1), { x: 7, y: -2, angle: Math.PI });
if (Math.abs(pin.x - 6) > 1e-12 || Math.abs(pin.y + 3) > 1e-12)
  throw Error("translated plate");
const local = frame.material(frame.local(1, 1));
if (local.x !== 1.5 || local.y !== 1) throw Error("local point");

function refused(call: () => unknown) {
  try {
    call();
  } catch (error) {
    if (error instanceof RangeError) return;
    throw error;
  }
  throw Error("silently used a different coordinate system");
}
// @ts-expect-error a world observation is not local metres
refused(() => frame.material(pin));
// @ts-expect-error a material point does not name the local frame
refused(() => frame.material(origin));
const other = materialFrame(at(0, 0.5), 2);
refused(() => frame.material(other.metres(origin)));
const roundTrip = frame.material(frame.metres(local));
if (roundTrip.x !== 1.5 || roundTrip.y !== 1) throw Error("round trip");
