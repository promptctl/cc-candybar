import type { Device, Frame } from "@promptctl/motion";
import {
  mountBenchHost as mount,
  type HostKind,
} from "../../site/ui/motion-hosts";
import { handClock } from "./runner";

export const display = handClock(0);
export const benches: {
  kind: HostKind;
  root: HTMLElement;
  device: Device;
  read: () => Frame<string>;
}[] = [];

export const mountBenchHost: typeof mount = (
  kind,
  root,
  device,
  keys,
  setup,
  activate,
) => {
  const host = mount(kind, root, device, keys, setup, activate, display.clock);
  function read() {
    const view = host.world.presentation.get();
    if (view.state === "failed" || view.state === "stale") throw view.error;
    if (view.state !== "current") throw Error(`${kind} is ${view.state}`);
    return view.frame;
  }
  benches.push({ kind, root, device, read });
  return host;
};
