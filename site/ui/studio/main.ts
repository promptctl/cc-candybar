import { instruments } from "./catalog";
import { mount } from "./app";
const page = instruments.find((scene) => scene.slug === document.body.dataset.instrument)!;
mount(page, instruments).catch((err) => {
  const panel = document.querySelector<HTMLElement>("#loading")!;
  panel.hidden = false;
  panel.textContent = "Could not start the studio. " + err.message;
  console.error(err);
});
