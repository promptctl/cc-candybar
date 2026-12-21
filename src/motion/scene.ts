import {
  AmbientLight,
  CanvasTexture,
  DoubleSide,
  Group,
  LinearFilter,
  Mesh,
  MeshBasicMaterial,
  MeshStandardMaterial,
  OrthographicCamera,
  PlaneGeometry,
  ReplaceStencilOp,
  Scene,
  SpotLight,
  SRGBColorSpace,
  Vector3,
} from "three";
import {
  bounds,
  localBoxes,
  geometryChange,
  type Box,
  type Point,
  type Run,
} from "./geometry.js";
import type { Drawing, Picture } from "./host.js";
import type { Control } from "./inputs.js";
import { gauge } from "./wet.js";

// [LAW:one-source-of-truth] Look down on the free surface. Moving a
// plate along this sightline preserves the projected anchor in the fit.
const angle = Math.PI / 3;
const cosine = Math.cos(angle);
function projected(p: Point, z: number) {
  return new Vector3(p.x, -p.y + z * Math.tan(angle), z);
}

function ink(
  doc: Document,
  span: Run,
  ratio: number,
  font: CSSStyleDeclaration,
) {
  const canvas = doc.createElement("canvas");
  canvas.width = Math.ceil(span.width * ratio);
  canvas.height = Math.ceil(span.height * ratio);
  const pen = canvas.getContext("2d");
  if (!pen) throw Error("Label needs a text canvas");
  pen.scale(canvas.width / span.width, canvas.height / span.height);
  pen.font = font.fontWeight + " " + font.fontSize + " " + font.fontFamily;
  pen.fillStyle = "#fff";
  pen.textBaseline = "middle";
  pen.textAlign = "center";
  const lines = span.text.split("\n");
  const lineHeight = parseFloat(font.lineHeight) || parseFloat(font.fontSize);
  lines.forEach((text, i) =>
    pen.fillText(
      text,
      span.width / 2,
      span.height / 2 + (i - (lines.length - 1) / 2) * lineHeight,
    ),
  );
  const map = new CanvasTexture(canvas);
  map.colorSpace = SRGBColorSpace;
  map.generateMipmaps = false;
  map.minFilter = LinearFilter;
  return map;
}

function windowPlane(box: Box, map: CanvasTexture, face: MeshStandardMaterial) {
  const geometry = new PlaneGeometry(1, 1);
  const label = new MeshBasicMaterial({
    map,
    transparent: true,
    depthTest: false,
    depthWrite: false,
  });
  const plate = new Mesh(geometry, face),
    letters = new Mesh(geometry, label);
  plate.receiveShadow = true;
  let last = -1;
  return {
    plate,
    letters,
    crop(end: number) {
      const width = Math.max(0, Math.min(box.width, end - box.x));
      if (last === width) return;
      last = width;
      plate.visible = letters.visible = width > 0;
      plate.scale.set(width, box.height, 1);
      plate.position.set(box.x + width / 2, -box.y - box.height / 2, 0);
      letters.position.copy(plate.position);
      letters.scale.copy(plate.scale);
      const uv = geometry.getAttribute("uv");
      uv.setX(1, width / box.width);
      uv.setX(3, width / box.width);
      uv.needsUpdate = true;
    },
    dispose() {
      geometry.dispose();
      map.dispose();
      label.dispose();
    },
  };
}

function plate(
  doc: Document,
  draw: Drawing,
  ratio: number,
  font: CSSStyleDeclaration,
) {
  const group = new Group();
  const fitted = draw.slot;
  const boxes = localBoxes(fitted);
  const type = font.font;
  const box = bounds(boxes);
  const face = new MeshStandardMaterial({
    transparent: true,
    depthTest: false,
    depthWrite: false,
    stencilWrite: true,
    stencilRef: 1,
    stencilZPass: ReplaceStencilOp,
  });
  face.shadowSide = DoubleSide;
  const panes = boxes.map((b, i) =>
    windowPlane(b, ink(doc, draw.slot.spans[i]!, ratio, font), face),
  );
  let liquid: ReturnType<typeof gauge> | undefined;
  const count = draw.pose.liquid?.depths.length;
  if (count !== undefined) liquid = gauge(count, box);
  // [LAW:single-enforcer] Submit the fitted faces, their wet area and
  // their ink as one ordered layer. A liquid can only cover the pixels
  // of its own visible faces. Reuse the same stencil for every vessel.
  const masks = panes.map((p) => p.plate);
  if (liquid) {
    // The leftmost run survives every nonempty right-to-left exit.
    // Even beyond the viewport its projected gauge may cross another face.
    const first = boxes.reduce((a, b, i) => (b.x < boxes[a]!.x ? i : a), 0);
    const mask = panes[first]!.plate;
    mask.frustumCulled = false;
    mask.onBeforeRender = (renderer) => renderer.clearStencil();
    masks.splice(first, 1);
    masks.unshift(mask);
  }
  group.add(
    ...masks,
    ...(liquid?.meshes ?? []),
    ...panes.map((p) => p.letters),
  );
  group.children.forEach((mesh, i) => {
    mesh.renderOrder = i;
  });
  return {
    group,
    matches(next: Drawing, scale: number, style: () => CSSStyleDeclaration) {
      return (
        (next.slot === fitted ||
          (geometryChange(fitted, next.slot) !== "shape" &&
            next.slot.spans.every((s, i) => s.text === fitted.spans[i]!.text) &&
            style().font === type)) &&
        ratio === scale &&
        count === next.pose.liquid?.depths.length
      );
    },
    update(next: Drawing, order: number) {
      const { pose, finish, aperture } = next;
      group.renderOrder = order;
      group.position.copy(projected(pose.center, finish.depth));
      group.rotation.z = -pose.angle;
      face.color.setHex(finish.albedo);
      face.roughness = finish.roughness;
      for (const pane of panes) {
        pane.plate.castShadow = finish.castsShadow;
        pane.letters.material.color.setHex(finish.ink);
        pane.crop(box.x + box.width * aperture);
      }
      liquid?.set(pose.liquid);
    },
    dispose() {
      group.removeFromParent();
      for (const pane of panes) pane.dispose();
      face.dispose();
      liquid?.dispose();
    },
  };
}

function inspectionLight(scene: Scene) {
  const light = new SpotLight(0xffffff, 1, 0, 1.05, 0.65, 2);
  light.castShadow = true;
  light.shadow.camera.near = 0.01;
  light.shadow.camera.far = 10;
  light.shadow.mapSize.set(1024, 1024);
  // Offset the lookup by the footprint of a texel at grazing incidence.
  light.shadow.normalBias = 0.002;
  light.shadow.bias = -0.00015;
  scene.add(light, light.target);
  return light;
}

export function stageScene(stage: HTMLElement) {
  const scene = new Scene(),
    camera = new OrthographicCamera(-1, 1, 1, -1, 0.01, 40);
  const plates = new Map<Control, ReturnType<typeof plate>>();
  const lights: SpotLight[] = [];
  scene.add(new AmbientLight(0xffffff, 1.85));
  function trimLights(n: number) {
    while (lights.length > n) {
      const light = lights.pop()!;
      scene.remove(light, light.target);
      light.dispose();
    }
  }
  return {
    scene,
    camera,
    update(picture: Picture, ratio: number) {
      const { x: w, y: h } = picture.fit.extent;
      camera.left = -w / 2;
      camera.right = w / 2;
      camera.top = (h * cosine) / 2;
      camera.bottom = -camera.top;
      const middle = projected({ x: w / 2, y: h / 2 }, 0);
      camera.position
        .copy(middle)
        .add(new Vector3(0, 10 * Math.sin(angle), 10 * cosine));
      camera.lookAt(middle);
      camera.updateProjectionMatrix();
      const doc = stage.ownerDocument;
      let font: CSSStyleDeclaration | undefined;
      const style = () => (font ??= doc.defaultView!.getComputedStyle(stage));
      for (const [c, prev] of plates) {
        const next = picture.drawings.get(c);
        if (
          !next ||
          next.pose.presence === "hidden" ||
          !prev.matches(next, ratio, style)
        ) {
          prev.dispose();
          plates.delete(c);
        }
      }
      let order = 0;
      for (const [c, draw] of picture.layers) {
        let item = plates.get(c);
        if (!item) {
          item = plate(doc, draw, ratio, style());
          plates.set(c, item);
          scene.add(item.group);
        }
        item.update(draw, ++order);
      }
      trimLights(picture.lights.length);
      for (const [i, beam] of picture.lights.entries()) {
        const light = lights[i] ?? (lights[i] = inspectionLight(scene));
        light.color.setHex(beam.color);
        light.intensity = beam.candela;
        light.position.copy(projected(beam.at, beam.depth));
        light.target.position.copy(
          projected(
            { x: beam.at.x + beam.aim.x, y: beam.at.y + beam.aim.y },
            0,
          ),
        );
      }
    },
    dispose() {
      trimLights(0);
      for (const entry of plates.values()) entry.dispose();
      plates.clear();
    },
  };
}
