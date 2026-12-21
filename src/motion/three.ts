import { WebGLRenderer, PCFShadowMap } from "three";
import type { Output } from "./dom.js";
import { pixelsPerMetre } from "./geometry.js";
import { stageScene } from "./scene.js";

// [LAW:effects-at-boundaries] One scratch buffer serves all views owned
// by this caller. Copy while this draw still owns the buffer, before
// publication. No deferred bitmap can overtake a later action or refit.
function graphics(doc: Document, refresh: (event: Event) => void) {
  const canvas = doc.createElement("canvas");
  const renderer = new WebGLRenderer({
    canvas,
    alpha: true,
    stencil: true,
    antialias: true,
  });
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = PCFShadowMap;
  renderer.setClearColor(0, 0);
  canvas.addEventListener("webglcontextlost", refresh);
  canvas.addEventListener("webglcontextrestored", refresh);
  return {
    draw(
      stage: ReturnType<typeof stageScene>,
      ctx: CanvasRenderingContext2D,
      w: number,
      h: number,
      update: () => void,
    ) {
      if (renderer.getContext().isContextLost())
        throw Error("Lost the WebGL context");
      update();
      if (w > canvas.width || h > canvas.height)
        renderer.setSize(
          Math.max(w, canvas.width),
          Math.max(h, canvas.height),
          false,
        );
      renderer.setViewport(0, 0, w, h);
      renderer.setScissor(0, 0, w, h);
      renderer.setScissorTest(true);
      renderer.render(stage.scene, stage.camera);
      if (renderer.getContext().isContextLost())
        throw Error("Lost the WebGL context during the draw");
      if (ctx.canvas.width !== w || ctx.canvas.height !== h) {
        ctx.canvas.width = w;
        ctx.canvas.height = h;
      }
      ctx.globalCompositeOperation = "copy";
      ctx.drawImage(canvas, 0, canvas.height - h, w, h, 0, 0, w, h);
    },
    dispose() {
      canvas.removeEventListener("webglcontextlost", refresh);
      canvas.removeEventListener("webglcontextrestored", refresh);
      renderer.dispose();
      renderer.forceContextLoss();
    },
  };
}

export function threeDevice(): Output {
  const views = new Set<(event: Event) => void>();
  let device: ReturnType<typeof graphics> | undefined;
  function refresh(event: Event) {
    for (const view of views) view(event);
  }
  return {
    connect(stage, invalidate) {
      const doc = stage.ownerDocument;
      const canvas = doc.createElement("canvas");
      canvas.dataset.motionScene = "";
      canvas.setAttribute("aria-hidden", "true");
      canvas.style.cssText =
        "position:absolute;inset:0;pointer-events:none;width:100%;height:100%";
      const pen = canvas.getContext("2d");
      if (!pen) throw Error("A scene needs a presentation canvas");
      const scene = stageScene(stage);
      const onChange = (event: Event) => {
        // [LAW:single-enforcer] Three installs new GPU caches on restoration.
        // Release objects subscribed to the old context while it is lost.
        if (event.type === "webglcontextlost") scene.dispose();
        invalidate();
      };
      views.add(onChange);
      stage.append(canvas);
      return {
        present(picture) {
          const scale = doc.defaultView!.devicePixelRatio;
          const w = Math.round(picture.fit.extent.x * pixelsPerMetre * scale);
          const h = Math.round(picture.fit.extent.y * pixelsPerMetre * scale);
          if (!w || !h) {
            scene.dispose();
            canvas.width = canvas.height = 0;
            return;
          }
          device ??= graphics(doc, refresh);
          device.draw(scene, pen, w, h, () => scene.update(picture, scale));
        },
        dispose() {
          scene.dispose();
          canvas.remove();
          views.delete(onChange);
          if (!views.size) {
            device?.dispose();
            device = undefined;
          }
        },
      };
    },
  };
}
