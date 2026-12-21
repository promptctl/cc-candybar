// The capability probe one TypeScript consumer bundles. The same module runs
// in every host; a host differs only in the windows it hands to `run` and in
// the clock those windows own. [LAW:one-type-per-behavior]

// Every check reports what happened, its error text included, so a refused
// capability is a reading and not a missing one. [LAW:no-silent-failure]
// A window is a whole realm: its own constructors, timers and clock.
export type Realm = Window & typeof globalThis;

type Outcome<T> = { ok: true; value: T } | { ok: false; error: string };

async function attempt<T>(check: () => T | Promise<T>): Promise<Outcome<T>> {
  try {
    return { ok: true, value: await check() };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? `${error.name}: ${error.message}` : String(error) };
  }
}

// A window's own timer, so a wait runs on the clock of the document it reads.
const after = (win: Realm, ms: number) => new Promise<void>((done) => win.setTimeout(done, ms));
// A wait that a suspended clock cannot hold forever: it reports which of the two came first.
const within = <T>(win: Realm, ms: number, work: Promise<T>) =>
  Promise.race([work, after(win, ms).then(() => "timed out" as const)]);

function canvas(win: Realm, width = 64, height = 32) {
  const element = win.document.createElement("canvas");
  element.width = width;
  element.height = height;
  win.document.body.append(element);
  return element;
}

function glRenderer(gl: WebGLRenderingContext | WebGL2RenderingContext) {
  const info = gl.getExtension("WEBGL_debug_renderer_info");
  return info ? gl.getParameter(info.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER);
}

// Which drawing surfaces a document gets, and whether its pixels keep alpha.
async function surfaces(win: Realm) {
  const doc = win.document as Document & { getCSSCanvasContext?: unknown };
  return {
    canvas2d: await attempt(() => {
      const ctx = canvas(win).getContext("2d", { colorSpace: "display-p3" })!;
      ctx.fillStyle = "rgba(255, 0, 0, 0.5)";
      ctx.fillRect(0, 0, 1, 1);
      return { colorSpace: ctx.getContextAttributes().colorSpace, halfRedPixel: Array.from(ctx.getImageData(0, 0, 1, 1).data) };
    }),
    cssCanvas: typeof doc.getCSSCanvasContext === "function",
    webgl: await attempt(() => glRenderer(canvas(win).getContext("webgl")!)),
    webgl2: await attempt(() => {
      const gl = canvas(win).getContext("webgl2", { premultipliedAlpha: false, preserveDrawingBuffer: true })!;
      gl.clearColor(0, 0, 1, 0.5);
      gl.clear(gl.COLOR_BUFFER_BIT);
      const pixel = new Uint8Array(4);
      gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, pixel);
      return { renderer: glRenderer(gl), halfBluePixel: Array.from(pixel) };
    }),
    webgpu: await attempt(() => computeOnGpu(win)),
    offscreen2d: await attempt(() => !!new win.OffscreenCanvas(4, 4).getContext("2d")),
    offscreenWebgl2: await attempt(() => !!new win.OffscreenCanvas(4, 4).getContext("webgl2")),
    workerOffscreen: await attempt(() => workerDraw(win)),
    devicePixelRatio: win.devicePixelRatio,
    devicePixelBox: await attempt(() => devicePixelBox(win)),
    css: Object.fromEntries(
      [
        ["backdrop-filter", "blur(2px)"],
        ["-webkit-backdrop-filter", "blur(2px)"],
        ["mix-blend-mode", "plus-lighter"],
        ["filter", "url(#x)"],
      ].map(([property, value]) => [`${property}: ${value}`, win.CSS.supports(property, value)]),
    ),
  };
}

// WebGPU end to end: an adapter, a device, and a compute pass whose result is
// read back, so a present API that cannot run work does not pass.
async function computeOnGpu(win: Realm) {
  if (!win.navigator.gpu) throw new Error("navigator.gpu is absent");
  const adapter = await within(win, 2000, win.navigator.gpu.requestAdapter());
  if (adapter === "timed out" || !adapter) throw new Error(`no adapter (${adapter})`);
  const device = await adapter.requestDevice();
  const input = new Float32Array([1, 2, 3, 4]);
  const storage = device.createBuffer({ size: input.byteLength, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST });
  const readback = device.createBuffer({ size: input.byteLength, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST });
  device.queue.writeBuffer(storage, 0, input);
  const module = device.createShaderModule({
    code: "@group(0) @binding(0) var<storage, read_write> v: array<f32>; @compute @workgroup_size(4) fn main(@builtin(global_invocation_id) i: vec3u) { v[i.x] = v[i.x] * 2.0; }",
  });
  const pipeline = device.createComputePipeline({ layout: "auto", compute: { module, entryPoint: "main" } });
  const encoder = device.createCommandEncoder();
  const pass = encoder.beginComputePass();
  pass.setPipeline(pipeline);
  pass.setBindGroup(0, device.createBindGroup({ layout: pipeline.getBindGroupLayout(0), entries: [{ binding: 0, resource: { buffer: storage } }] }));
  pass.dispatchWorkgroups(1);
  pass.end();
  encoder.copyBufferToBuffer(storage, 0, readback, 0, input.byteLength);
  device.queue.submit([encoder.finish()]);
  const mapped = await within(win, 2000, readback.mapAsync(GPUMapMode.READ));
  if (mapped === "timed out") throw new Error("the compute result never mapped");
  const doubled = Array.from(new Float32Array(readback.getMappedRange().slice(0)));
  device.destroy();
  // GPUAdapterInfo keeps its fields on the prototype, which JSON skips.
  return { vendor: adapter.info.vendor, architecture: adapter.info.architecture, doubled };
}

// A worker that draws on a canvas transferred from the document.
async function workerDraw(win: Realm) {
  const target = canvas(win).transferControlToOffscreen();
  const source = "onmessage = ({ data }) => { const gl = data.getContext('webgl2'); postMessage(!!gl); }";
  const worker = new win.Worker(URL.createObjectURL(new Blob([source], { type: "text/javascript" })));
  const answer = new Promise<boolean>((resolve, reject) => {
    worker.onmessage = ({ data }) => resolve(data);
    worker.onerror = (event) => reject(new Error(event.message || "worker error"));
  });
  worker.postMessage(target, [target]);
  const drew = await within(win, 2000, answer);
  worker.terminate();
  if (drew === "timed out") throw new Error("the worker never answered");
  return { webgl2InWorker: drew };
}

async function devicePixelBox(win: Realm) {
  const element = canvas(win);
  const size = new Promise<{ inlineSize: number; blockSize: number }>((resolve) => {
    const observer = new win.ResizeObserver(([entry]: ResizeObserverEntry[]) => {
      observer.disconnect();
      const box = entry.devicePixelContentBoxSize?.[0];
      resolve(box ? { inlineSize: box.inlineSize, blockSize: box.blockSize } : { inlineSize: -1, blockSize: -1 });
    });
    observer.observe(element, { box: "device-pixel-content-box" });
  });
  const answer = await within(win, 1000, size);
  if (answer === "timed out") throw new Error("ResizeObserver delivered nothing within 1 s");
  return answer;
}

// A module that adds two i32s, and one that uses a SIMD instruction.
const ADD = new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0, 1, 7, 1, 96, 2, 127, 127, 1, 127, 3, 2, 1, 0, 7, 7, 1, 3, 97, 100, 100, 0, 0, 10, 9, 1, 7, 0, 32, 0, 32, 1, 106, 11]);
const SIMD = new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0, 1, 5, 1, 96, 0, 1, 123, 3, 2, 1, 0, 10, 10, 1, 8, 0, 65, 0, 253, 15, 253, 98, 11]);

async function wasm(win: Realm) {
  const W = win.WebAssembly;
  const add = (instance: WebAssembly.Instance) => (instance.exports.add as (a: number, b: number) => number)(2, 3);
  return {
    inline: await attempt(async () => add((await W.instantiate(ADD)).instance)),
    simdValid: W.validate(SIMD),
    fetched: await attempt(async () => add((await W.instantiateStreaming(win.fetch("add.wasm"))).instance)),
    fetchedBytes: await attempt(async () => add((await W.instantiate(await (await win.fetch("add.wasm")).arrayBuffer())).instance)),
    sharedMemory: typeof SharedArrayBuffer === "function" && win.crossOriginIsolated,
  };
}

// FNV-1a over the bits of every double, so two engines agree only if every bit does.
export function hashDoubles(values: Iterable<number>) {
  const view = new DataView(new ArrayBuffer(8));
  let hash = 0x811c9dc5;
  for (const value of values) {
    view.setFloat64(0, value);
    for (let i = 0; i < 8; i++) hash = Math.imul(hash ^ view.getUint8(i), 0x01000193) >>> 0;
  }
  return hash.toString(16).padStart(8, "0");
}

// Engine libm differences: a model stepped in plain TypeScript replays across
// engines only if these agree.
function mathHashes() {
  const inputs = Array.from({ length: 2000 }, (_, i) => (i - 1000) * 0.0137 + 1e-3);
  const unary = ["sin", "cos", "tan", "exp", "log", "sqrt", "cbrt", "atan", "tanh", "expm1", "log1p", "asin", "acos", "sinh", "cosh"] as const;
  return {
    ...Object.fromEntries(unary.map((name) => [name, hashDoubles(inputs.map((x) => Math[name](x)))])),
    pow: hashDoubles(inputs.map((x) => Math.pow(Math.abs(x) + 0.5, 1.7))),
    atan2: hashDoubles(inputs.map((x) => Math.atan2(x, 0.37))),
    hypot: hashDoubles(inputs.map((x) => Math.hypot(x, 0.37))),
  };
}

// Display frames each window delivers over one interval, read on that window's clock.
async function frames(windows: Realm[], ms: number) {
  const stamps = windows.map(() => [] as number[]);
  let running = true;
  windows.forEach((win, i) => {
    const tick = (time: number) => {
      stamps[i].push(time);
      if (running) win.requestAnimationFrame(tick);
    };
    win.requestAnimationFrame(tick);
  });
  const t0 = windows[0].performance.now();
  await after(windows[0], ms);
  running = false;
  const waited = windows[0].performance.now() - t0;
  return stamps.map((times) => {
    const gaps = times.slice(1).map((t, i) => t - times[i]).sort((a, b) => a - b);
    return {
      waitedMs: Math.round(waited),
      callbacks: times.length,
      medianGapMs: gaps.length ? +gaps[gaps.length >> 1].toFixed(2) : null,
      worstGapMs: gaps.length ? +gaps[gaps.length - 1].toFixed(2) : null,
    };
  });
}

// How many WebGL contexts the windows hold before the engine loses one, made
// in turn across the windows, so a budget they share shows as losses in each.
async function contextBudget(windows: Realm[], perWindow: number) {
  const made = windows.map((win) => ({ win, contexts: [] as WebGLRenderingContext[], lost: 0 }));
  for (let i = 0; i < perWindow; i++)
    for (const window of made) {
      const element = canvas(window.win, 4, 4);
      element.addEventListener("webglcontextlost", () => window.lost++);
      window.contexts.push(element.getContext("webgl")!);
    }
  await after(windows[0], 50);
  const lost = made.map((window) => window.lost);
  // A context the engine already lost offers no extensions, and needs no release.
  for (const window of made) for (const gl of window.contexts.filter((gl) => !gl.isContextLost())) gl.getExtension("WEBGL_lose_context")!.loseContext();
  return { perWindow, lostPerWindow: lost };
}

// Two motion elements in one document, each with its own canvas, context and
// loop: one settles and wakes while the other runs, then both are disposed.
async function lifecycle(win: Realm, phaseMs: number) {
  const element = () => {
    const gl = canvas(win, 32, 32).getContext("webgl")!;
    let frames = 0;
    let id = 0;
    const tick = () => {
      frames++;
      gl.clearColor(frames % 2, 0, 0, 1);
      gl.clear(gl.COLOR_BUFFER_BIT);
      id = win.requestAnimationFrame(tick);
    };
    return {
      gl,
      frames: () => frames,
      start: () => (id = win.requestAnimationFrame(tick)),
      stop: () => win.cancelAnimationFrame(id),
    };
  };
  const [a, b] = [element(), element()];
  const phase = async () => {
    const before = [a.frames(), b.frames()];
    await after(win, phaseMs);
    return { a: a.frames() - before[0], b: b.frames() - before[1] };
  };
  a.start();
  b.start();
  const bothRunning = await phase();
  a.stop();
  const aSettled = await phase();
  a.start();
  const aWoken = await phase();
  for (const e of [a, b]) {
    e.stop();
    e.gl.getExtension("WEBGL_lose_context")!.loseContext();
    (e.gl.canvas as HTMLCanvasElement).remove();
  }
  const disposed = await phase();
  return { phaseMs, bothRunning, aSettled, aWoken, disposed, contextsLost: [a.gl.isContextLost(), b.gl.isContextLost()] };
}

// The optional physics dependency, loaded only by a page that asks for it.
async function physics(load: () => Promise<typeof import("./physics")>) {
  const started = performance.now();
  const module = await attempt(load);
  if (!module.ok) return { load: module };
  return { loadMs: +(performance.now() - started).toFixed(1), ...(await module.value.measure()) };
}

export type ProbeOptions = {
  // The window the probe draws in, and a second one for the rows about two
  // windows. Rows about one document use the first alone.
  windows: [Realm, Realm];
  framesMs: number;
  loadPhysics: () => Promise<typeof import("./physics")>;
};

export async function run({ windows: [first, second], framesMs, loadPhysics }: ProbeOptions) {
  return {
    host: {
      userAgent: first.navigator.userAgent,
      secureContext: first.isSecureContext,
      visibility: [first.document.visibilityState, second.document.visibilityState],
      sameDocument: first === second,
    },
    surfaces: await attempt(() => surfaces(first)),
    wasm: await attempt(() => wasm(first)),
    math: mathHashes(),
    physics: await attempt(() => physics(loadPhysics)),
    framesSameWindow: await attempt(() => frames([first, first], framesMs)),
    framesTwoWindows: await attempt(() => frames([first, second], framesMs)),
    lifecycle: await attempt(() => lifecycle(first, 300)),
    contextBudget: await attempt(() => contextBudget([first], 40)),
    contextBudgetTwoWindows: await attempt(() => contextBudget([first, second], 10)),
  };
}
