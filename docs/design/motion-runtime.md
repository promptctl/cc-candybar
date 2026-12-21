# Motion runtime constraints

What a TypeScript motion library can rely on in a clean consumer, the site and the bar's embedded WebKit. Each cell says how it is known:

- **M**: measured here, in the setup below
- **T**: traced from source
- **D**: documented by the vendor, not measured
- **U**: untested

The probes and how to rerun them are in [probes/motion-runtime](probes/motion-runtime/README.md). WebKit's scheduling of detached, occluded and presented panels is in [webkit-renderer-lifetime.md](webkit-renderer-lifetime.md) and is not repeated here.

## Setup

Measured on 2026-12-21 at `558258391`, on an Apple M4 Max running macOS 27.3 (26C60), on AC power, with no window shown.

| Host | What ran | Version |
| --- | --- | --- |
| Chrome | the clean consumer's ESM build over HTTP, headless, 800 × 200 at scale 1 | Google Chrome 159.0.8154.108 |
| Playwright WebKit | the same page, headless | Playwright WebKit 27.2 (build 2388, playwright-core 1.65.0). This is a separate engine build, not the system's. |
| Bar | the packaged `dist/bar-window` page, its CSP and the real renderer peer. The consumer's IIFE build runs in the owner page and draws into two attached session panels that are never ordered in, so both documents are `hidden`. | System WebKit 22626.1.17.11.6 (Safari 27.3) |

Consumer pins: `@dimforge/rapier2d-compat` 0.21.0, `@webgpu/types` 0.1.74, TypeScript 5.9.3, esbuild 0.28.2.

## Capabilities

| Capability | Chrome | Playwright WebKit | Bar |
| --- | --- | --- | --- |
| Canvas 2D with display-p3 and alpha readback | M yes | M yes | M yes |
| CSS canvas (`getCSSCanvasContext`) | M no | M yes | M yes |
| WebGL / WebGL2, alpha readback | M yes, ANGLE Metal on the GPU | M yes, Apple GPU | M yes, Apple GPU |
| WebGPU: device, compute pass and readback | M yes | M yes | M yes, in hidden panels too |
| OffscreenCanvas 2D / WebGL2 on the main thread | M yes / yes | M yes / yes | M yes / yes |
| WebGL2 in a worker via `transferControlToOffscreen` | M yes | M yes | M only with `worker-src blob:` |
| ResizeObserver `device-pixel-content-box` | M yes | M no (TypeError) | M no (TypeError) |
| `backdrop-filter`, `mix-blend-mode: plus-lighter` | M yes | M yes | M yes |
| `devicePixelRatio` | M 1 (headless) | M 1 (headless) | M 2 |
| WebGL contexts live in one page | M 16; the 17th loses the oldest | M 16, same | M 16, same |
| WebAssembly from bytes | M yes | M yes | M refused by the shipped CSP; yes with `'wasm-unsafe-eval'` |
| WebAssembly SIMD validates | M yes | M yes | M yes |
| `fetch` of a sibling `.wasm` | M yes | M yes | M fails from `file://` with every policy tried, including none |
| Dynamic `import()` of a module | M yes | M yes | M CORS-refused from `file://`, including with no CSP |
| Classic `<script>` injected on demand | T yes | T yes | M loads under the shipped CSP |
| Shared memory (threads) | M no; needs cross-origin isolation | M no | M no |
| Rapier 0.21 init after load | M 13 ms | M 15 ms | M 18 to 21 ms |
| Rapier state after 600 steps of 40 balls | M `780ba372` | M `780ba372` | M `780ba372` |
| Rapier memory across 20 world create/free cycles | M 1.5 MB, then flat at 1.8 MB | M same | M same |
| `requestAnimationFrame` in one document | M 61/s | M 32/s | M 0 (hidden panels) |
| Two windows' frames, each on its own clock | M 60/s and 61/s | M 30/s and 31/s | M 0 and 0 |
| Timers in hidden panels | n/a | n/a | M a 1 s `setTimeout` answered at 1 s |
| Frames, compositing and resize on a presented panel | n/a | n/a | U (see below) |

## What a consumer bundles

| Output | Raw | gzip | brotli |
| --- | ---: | ---: | ---: |
| ESM entry with physics behind `import()` | 127 B | 137 B | 120 B |
| ESM entry with no physics at all | 150 B | 155 B | 127 B |
| Physics chunk (Rapier compat, base64 WASM) | 3.41 MB | 1.29 MB | 945 KB |
| IIFE entry, which inlines the dynamic import | 3.41 MB | 1.29 MB | 947 KB |
| Rapier's binary `.wasm`, for comparison | 2.40 MB | 907 KB | 673 KB |
| The site's `motion-player.js` today | 488 KB | 165 KB | 142 KB |
| The bar's `renderer.js` + `panel.js` today, read from disk | 2.39 MB | 675 KB | 540 KB |

In Chrome and Playwright WebKit, a page that never asks for physics requested `index.html`, `page.js` and the shared chunk, and never the physics chunk. The physics chunk was requested on first use (**M**).

- **M** The compat package bundles with plain esbuild. The non-compat `@dimforge/rapier2d` imports its `.wasm` as an ES module. esbuild refuses it without a loader, and its `file` loader produces a bundle whose import is a URL string, so the result breaks at runtime. Using that package needs a bundler with WebAssembly ESM integration.
- **M** Rapier 0.21's declarations use `Symbol.dispose`. A strict consumer on `lib: es2022` fails `tsc` until it adds `esnext.disposable`. `init()` takes no parameters in 0.21. Passing the older form is a compile error, while the runtime only warns.
- **M** TypeScript 5.9's DOM library declares no WebGPU types. A consumer adds `@webgpu/types`.

## Replay across engines

Rapier's WebAssembly gave the same 600-step state in V8 and in two JavaScriptCore builds (**M**). Plain JavaScript math did not. The two JavaScriptCore builds agreed with each other on every function. Over 2,000 inputs, Chrome and WebKit disagreed in at least one bit for `sin`, `cos`, `tan`, `exp`, `log`, `cbrt`, `atan`, `tanh`, `expm1`, `asin`, `acos`, `sinh`, `cosh`, `atan2` and `hypot`. They agreed for `sqrt`, `log1p` and `pow` (**M**). A model written in TypeScript replays bit-for-bit across engines only if it avoids engine `Math` transcendentals or brings its own. A replay check that compares across engines needs a tolerance otherwise.

## Checks that stay off the screen

| Where | Display frames | What differs from the target |
| --- | --- | --- |
| Headless Chrome | M 60/s | scale 1, Chrome's engine and its math library |
| Headless Playwright WebKit | M 30/s | a different WebKit build, scale 1, half the frame rate |
| The bar's panels, never ordered in | M 0, as the page is `hidden` | everything that runs without frames runs: surfaces, WebAssembly, physics, memory |
| A WKWebView in a window at alpha 0 that ignores the mouse | M 30/s, page `visible` | invisible and unclickable, but its rate is not a presented panel's |
| A window ordered in outside every display, or a view in no window | M 0, page `hidden` | n/a |

The alpha-0 window is the one local way found to give a WKWebView display frames without covering anything. It ran at 30 Hz on a display that presents faster, for a reason this probe didn't establish. A presented panel's frame rate, its compositing over the terminal behind it, and live resize under the display remain **U**. They need a presented panel on the unlocked CI desktop, the route `webkit-renderer-lifetime.md` used for visibility.

## The bar's floor

Every bar cell above is measured on Safari 27.3's WebKit. The bar is built for macOS 12, where the system WebKit is at best that of Safari 17.6, Monterey's last Safari (**D**, [Safari 17.6 security content](https://support.apple.com/en-us/120913)), and Safari 15 on an un-updated 12.0. `'wasm-unsafe-eval'` arrived in Safari 16 (**D**, [caniuse](https://caniuse.com/mdn-http_headers_content-security-policy_script-src_wasm-unsafe-eval)). Safari 16.4 shipped OffscreenCanvas with 2D only (**D**, [WebKit bug 253431](https://lists.webkit.org/pipermail/webkit-unassigned/2023-March/1091494.html)). Nothing here was run on the floor (**U**).

## Changes in our code

These are settings in this repository, not platform limits.

- **CSP:** WebAssembly needs `'wasm-unsafe-eval'` in the bar page's `script-src`, and an OffscreenCanvas worker needs `worker-src blob:` (`src/window-app/index.html`).
- **Lazy loading:** the bar loads from `file://`, where neither module imports nor `fetch` work. An optional dependency must ship as a classic script the page injects on first use, as base64 WASM inside a script, or the page must be served through a custom URL scheme handler instead of `loadFileURL` (that last option is untested).
- **Bundle format:** the bar's IIFE bundle (`tsdown.config.ts`) inlines any dynamic import, so a lazy dependency needs its own entry.
- **Code splitting on the site:** the site's esbuild run has no `splitting`. An optional dependency stays out of the motion page only as its own entry or with splitting turned on (`site/build.mjs`).
- **Transparent panel:** the panel and `main` are opaque (`bar-window-native/Panel.swift`, `src/window-app/panel.css`). Motion drawn over the terminal behind would need a non-opaque panel and a web view that draws no background (**U**).
- **Deployment floor:** macOS 12 (`bar-window-native/build.sh`, target `safari15`) admits Safari 15's WebKit, which has no `'wasm-unsafe-eval'`. Which later capabilities reach Monterey's Safari 17.6 is unverified. Raising the floor is the alternative to a fallback for each one that doesn't.
