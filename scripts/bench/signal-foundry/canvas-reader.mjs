// Runs in the measured page. Decode the separate locator only to identify
// the backing store. Compare the artwork itself, excluding alpha and marker.
export function observeCanvas(environment) {
  const scope = environment ?? globalThis;
  const { document, HTMLCanvasElement, requestAnimationFrame } = scope;
  function context(id) {
    const canvas = document.querySelector(id);
    const ctx = canvas instanceof HTMLCanvasElement && canvas.getContext("2d");
    if (!ctx) throw Error("missing canvas " + id);
    return ctx;
  }
  const ink = context("#art"),
    marker = context("#marker");
  let previous,
    last = 0;
  function sample() {
    if (document.body.dataset.done) return;
    const start = performance.now();
    const bits = marker.getImageData(0, 0, 84, 1).data;
    let code = 0;
    for (let i = 0; i < 28; i++) code = 2 * code + Number(bits[i * 12] > 128);
    const scene = code & 0xffffff;
    if (code >>> 24 === 10 && scene > last) {
      last = scene;
      const pixels = ink.getImageData(0, 0, ink.canvas.width, ink.canvas.height).data;
      let changed = !previous;
      for (let i = 0; !changed && i < pixels.length; i += 4)
        changed =
          pixels[i] !== previous[i] ||
          pixels[i + 1] !== previous[i + 1] ||
          pixels[i + 2] !== previous[i + 2];
      previous = pixels;
      const end = performance.now();
      void scope.canvasSample({ scene, changed, end, readMs: end - start });
    }
    requestAnimationFrame(sample);
  }
  requestAnimationFrame(sample);
}
