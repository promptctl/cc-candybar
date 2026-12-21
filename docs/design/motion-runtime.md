# Motion runtime constraints

What a TypeScript motion library can rely on in a clean consumer, the site and the bar's embedded WebKit. Each cell says how it is known:

- **M**: measured here, in the setup below
- **T**: traced from source
- **D**: documented by the vendor, not measured
- **U**: untested

The probes and how to rerun them are in [probes/motion-runtime](probes/motion-runtime/README.md). WebKit's scheduling of detached, occluded and presented panels is in [webkit-renderer-lifetime.md](webkit-renderer-lifetime.md) and is not repeated here.

## Setup

Measured on 2026-12-21 at `558258391`, on an Apple M4 Max running macOS 27.3 (26C60), on AC power, with a 120 Hz display. No visible window was opened.

| Host | What ran | Version |
| --- | --- | --- |
| Chrome | the clean consumer's ESM build over HTTP, headless, 800 × 200 at scale 1, with a second window from `window.open` | Google Chrome 159.0.8154.108 |
| Playwright WebKit | the same page, headless | Playwright WebKit 27.2 (build 2388, playwright-core 1.65.0). This is a separate engine build, not the system's. |
| Bar | the packaged `dist/bar-window` page, its CSP and the real renderer peer. The consumer's IIFE build runs in the owner page and draws into two attached session panels that are never ordered in, so both documents are `hidden`. | System WebKit 22626.1.17.11.6 (Safari 27.3) |
| Alpha 0 | a plain WKWebView in a window at alpha 0 that ignores the mouse, the only local way found to give system WebKit display frames without covering anything | the same system WebKit |

Consumer pins: `@dimforge/rapier2d-compat` 0.21.0, `@webgpu/types` 0.1.74, TypeScript 5.9.3, esbuild 0.28.2.

## Capabilities

| Capability | Chrome | Playwright WebKit | Bar |
| --- | --- | --- | --- |
| Canvas 2D with display-p3 and alpha readback | M yes | M yes | M yes |
| CSS canvas (`getCSSCanvasContext`) | M no | M yes | M yes |
| WebGL / WebGL2, alpha readback | M yes, ANGLE Metal on the GPU | M yes, Apple GPU | M yes, Apple GPU |
| WebGPU: device, compute pass and readback | M yes | M yes | M yes, in hidden panels too |
| WebGPU drawing to a canvas | U | U | U |
| OffscreenCanvas 2D / WebGL2 on the main thread | M yes / yes | M yes / yes | M yes / yes |
| WebGL2 in a worker via `transferControlToOffscreen` | M yes | M yes | M only with `worker-src blob:` |
| ResizeObserver `device-pixel-content-box` | M yes | M no (TypeError) | M no (TypeError) |
| `backdrop-filter`, `mix-blend-mode: plus-lighter` | M yes | M yes | M yes |
| `devicePixelRatio` | M 1 (headless) | M 1 (headless) | M 2 |
| WebGL contexts live at once | M 16, shared by every window of the page | M 16, shared | M 16, shared by both session panels |
| WebAssembly from bytes | M yes | M yes | M refused by the shipped CSP; yes with `'wasm-unsafe-eval'` |
| WebAssembly SIMD validates | M yes | M yes | M yes |
| Shared memory (threads) | M no; needs cross-origin isolation | M no | M no |
| Rapier 0.21 init after load | M 14 ms | M 20 ms | M 19 to 22 ms |
| Rapier state after 600 steps of 40 balls | M `780ba372` | M `780ba372` | M `780ba372` |
| Rapier memory across 20 world create/free cycles | M 1.5 MB, then flat at 1.8 MB | M same | M same |
| Timers in hidden panels | n/a | n/a | M a 1 s `setTimeout` answered at 1 s |

The WebGL budget was read by making 10 contexts in each of two windows, alternately. Each window lost its 2 oldest, so the 16 are shared. In the bar that means every session panel of one renderer draws from one budget.

WebGPU needs a secure context. The bar's `file://` page is one. A page loaded from an HTML string with no base URL is not, and has no `navigator.gpu` (**M**, the alpha-0 probe).

## Loading beside the page

How the native side loads the page decides what the page can load next to it. The bar uses `loadFileURL` with default preferences. Measured in a WKWebView in no window, as the bar's owner page sits:

| Native load | Module `import()` | `fetch` + `instantiateStreaming` | `fetch` + `instantiate` from bytes | Worker from a sibling script |
| --- | --- | --- | --- | --- |
| `loadFileURL`, default preferences (the bar) | M CORS-refused | M load failed | M load failed | M error |
| `loadFileURL`, file access from file URLs enabled (a private preference) | M yes | M refused: no `application/wasm` MIME type | M yes | M yes |
| A custom URL scheme handler serving the directory | M yes | M yes | M yes | M yes |

In the bar itself, under every CSP tried including none, module import and `fetch` failed as in the first row, and a classic `<script>` injected on demand loaded (**M**). In Chrome and Playwright WebKit over HTTP, all of these work (**M**).

## Two motion elements

Two elements in one document, each with its own canvas, WebGL context and frame loop. One settles, then wakes, then both are disposed. Callbacks per 300 ms:

| Phase | Chrome | Playwright WebKit | Alpha 0 | Bar |
| --- | --- | --- | --- | --- |
| both running | M 18 / 18 | M 9 / 9 | M 9 / 9 | M 0 / 0 (hidden) |
| A settled | M 0 / 19 | M 0 / 10 | M 0 / 9 | M 0 / 0 |
| A woken | M 18 / 18 | M 9 / 9 | M 9 / 9 | M 0 / 0 |
| both disposed | M 0 / 0, both contexts lost | M 0 / 0, lost | M 0 / 0, lost | M 0 / 0, lost |

A settled element costs no callbacks, and a disposed one releases its context. Two windows each kept their own frame clock: Chrome gave 60 and 61 callbacks a second, Playwright WebKit 30 and 31 (**M**).

At alpha 0, growing the window from 200 × 40 to 400 × 60 delivered a ResizeObserver entry of 400 × 60 (**M**).

## What a consumer bundles

| Output | Raw | gzip | brotli |
| --- | ---: | ---: | ---: |
| ESM entry with physics behind `import()` | 127 B | 137 B | 120 B |
| ESM entry with no physics at all | 150 B | 154 B | 125 B |
| Physics chunk (Rapier compat, base64 WASM) | 3.41 MB | 1.29 MB | 945 KB |
| IIFE entry, which inlines the dynamic import | 3.41 MB | 1.29 MB | 948 KB |
| Rapier's binary `.wasm`, for comparison | 2.40 MB | 907 KB | 673 KB |
| The site's `motion-player.js` today | 488 KB | 165 KB | 142 KB |
| The bar's `renderer.js` + `panel.js` today, read from disk | 2.39 MB | 675 KB | 540 KB |

In Chrome and Playwright WebKit, a page that never asks for physics requested `index.html`, `page.js` and the shared chunk, and never the physics chunk. The physics chunk was requested on first use (**M**).

- **M** The compat package bundles with plain esbuild. The non-compat `@dimforge/rapier2d` imports its `.wasm` as an ES module, and esbuild refuses it with no loader configured. **T** esbuild's `file` loader turns that import into a URL string where Rapier expects the module's exports, so that bundle cannot initialize. Using the binary package needs a bundler with WebAssembly ESM integration, or loading it by hand.
- **M** Rapier 0.21's declarations use `Symbol.dispose`. A strict consumer on `lib: es2022` fails `tsc` until it adds `esnext.disposable`.
- **M** TypeScript 5.9's DOM library declares no WebGPU types. A consumer adds `@webgpu/types`.

## Replay across engines

Rapier's WebAssembly gave the same 600-step state in V8 and in both JavaScriptCore builds (**M**). Plain JavaScript math did not. Over 2,000 inputs, Chrome and WebKit disagreed in at least one bit for `sin`, `cos`, `tan`, `exp`, `log`, `cbrt`, `atan`, `tanh`, `expm1`, `asin`, `acos`, `sinh`, `cosh`, `atan2` and `hypot`. They agreed for `sqrt`, `log1p` and `pow`. The two JavaScriptCore builds agreed with each other on every function (**M**). A model written in TypeScript replays bit for bit across engines only if it avoids the engines' `Math` transcendentals or brings its own. Otherwise a replay check across engines needs a tolerance.

## Checks that stay off the screen

| Where | Display frames per second | What differs from the target |
| --- | --- | --- |
| Headless Chrome | M 60 | scale 1, Chrome's engine and its math library |
| Headless Playwright WebKit | M 30 | a different WebKit build, scale 1 |
| WKWebView at alpha 0, ignoring the mouse | M 31 on a 120 Hz display; the page is `visible` | the reason for 30 Hz is unknown |
| The bar's panels, never ordered in | M 0; the page is `hidden` | everything that runs without frames runs: surfaces, WebAssembly, physics, memory, contexts |
| A window outside every display, or a view in no window | M 0; the page is `hidden` | n/a |

A presented panel's frame rate, its compositing over the terminal behind it, and live resize on a presented panel remain **U**. They need a presented panel on the unlocked CI desktop, the route `webkit-renderer-lifetime.md` used for visibility.

## The site

The motion page is built by esbuild as ES2022 modules with no code splitting, and the site sets no CSP (**T**, `site/build.mjs`). The site already keeps one WebAssembly dependency out of its pages by making it an external entry loaded only by a worker, the precedent for an optional engine (**T**, `@mlc-ai/web-llm` in `site/build.mjs`). It is published to GitHub Pages through the `gh-pages` branch (**T**, `.github/workflows/pages.yml`). GitHub Pages sets no custom response headers, so the site cannot be cross-origin isolated, and WebAssembly threads are out of reach there without another host (**D**).

## The bar's floor

Every bar cell is measured on Safari 27.3's WebKit. The bar is built for macOS 12, where Safari 17.6 was the last Safari release (**D**, [Safari 17.6 security content](https://support.apple.com/en-us/120913)), and an un-updated 12.0 has Safari 15. Whether an app's WKWebView on Monterey gets Safari 17.6's WebKit is **U**. `'wasm-unsafe-eval'` arrived in Safari 16 (**D**, [caniuse](https://caniuse.com/mdn-http_headers_content-security-policy_script-src_wasm-unsafe-eval)). Nothing here was run on the floor (**U**).

## Changes in our code

These are settings in this repository, not platform limits.

- **CSP:** WebAssembly needs `'wasm-unsafe-eval'` in the bar page's `script-src`, and an OffscreenCanvas worker needs `worker-src blob:` (`src/window-app/index.html`).
- **How the page loads:** serving the bar page through a custom URL scheme handler instead of `loadFileURL` gives it module imports, `fetch`, streamed WebAssembly and workers (`bar-window-native/RendererPeer.swift`). That makes lazy loading and Rapier's 673 KB binary package available. Under `loadFileURL`, an optional dependency must be a classic script the page injects, and WebAssembly must arrive as base64 inside a script.
- **Bundle format:** the bar's IIFE bundle (`tsdown.config.ts`) inlines any dynamic import, so a lazy dependency needs its own entry.
- **Code splitting on the site:** the site's esbuild run has no `splitting`. An optional dependency stays out of the motion page only as its own entry, as web-llm does, or with splitting turned on (`site/build.mjs`).
- **WebGL contexts:** the 16-context budget is per renderer, not per panel. A library that gives each element its own context exhausts it across sessions.
- **Transparent panel:** the panel and `main` are opaque (`bar-window-native/Panel.swift`, `src/window-app/panel.css`). Motion drawn over the terminal behind would need a non-opaque panel and a web view that draws no background (**U**).
- **Deployment floor:** macOS 12 (`bar-window-native/build.sh`, target `safari15`) admits Safari 15's WebKit, which has no `'wasm-unsafe-eval'`. Raising the floor is the alternative to a fallback for each capability older WebKit lacks.
