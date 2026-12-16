import type { Download } from "../guide-api";

export function download({ filename, bytes, type }: Download) {
  const link = document.createElement("a");
  link.href = URL.createObjectURL(new Blob([bytes], { type }));
  link.download = filename;
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(link.href), 1000);
  return filename;
}
