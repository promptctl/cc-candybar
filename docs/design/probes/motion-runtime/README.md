# Motion runtime probes

The evidence behind [motion-runtime.md](../../motion-runtime.md). Run `sh run.sh` from anywhere. It installs the consumer from its lockfile into a fresh temporary directory, so the consumer never joins the repository's dependencies.

- `consumer/` is a clean TypeScript consumer. `src/probe.ts` is the one probe every host runs: it takes two windows to draw in and reads each window's own clock. `src/physics.ts` is the optional Rapier dependency. `build.mjs` bundles it as split ESM and as IIFE and records sizes. `drive.mjs` runs the ESM build in headless Chrome and Playwright WebKit.
- `embedded.probe.ts` runs the IIFE build inside the packaged bar through the real renderer peer, under the shipped CSP and three alternatives. It rides the process tier's harness, but only `run.sh` selects it.
- `webkit/frames.swift` counts a WKWebView's display frames in window placements nobody can see. At alpha 0 it also runs the whole probe and resizes the window.
- `webkit/loading.swift` loads one directory three ways a native app can, and tries a module import, WebAssembly by `fetch` and a worker in each.

The bar's panels are never ordered in, so the embedded run reports zero display frames by design. A presented panel needs a desktop nobody is using.
