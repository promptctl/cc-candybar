import { control, follow, mount, value, type Action } from "@promptctl/motion";
import { richStrip } from "@promptctl/motion/rich";

export function showSample(bar: HTMLElement, send: Action, inspect: Action) {
  const reading = value({ label: "A17 · Send", action: send })
  const sample = control(reading)
  const view = mount(richStrip(bar), [sample])
  const spring = view.attach(follow(sample))

  return {
    ready: () => reading.set({ label: "A17 · Inspect", action: inspect }),
    release: () => spring.detach(),
    dispose: () => view.dispose()
  }
}
