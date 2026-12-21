// The global both entries install and every driver calls. [LAW:one-source-of-truth]
import type { ProbeOptions, run } from "./probe";

declare global {
  interface Window {
    motionProbe: { run(options: Omit<ProbeOptions, "loadPhysics">): ReturnType<typeof run> };
    motionPhysics: typeof import("./physics");
  }
}
