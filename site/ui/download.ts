import type { Download } from "../guide-api";

export function download({ filename, bytes, type }: Download) {
  return downloadFile(filename, bytes, type);
}

export function downloadFile(filename: string, bytes: BlobPart, type = "text/plain") {
  const link = document.createElement("a");
  link.href = URL.createObjectURL(new Blob([bytes], { type }));
  link.download = filename;
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(link.href), 1000);
  return filename;
}
