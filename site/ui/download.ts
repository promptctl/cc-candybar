import { strToU8, zipSync } from "fflate";

export function download(source: string, plugin?: { definition: string; data: string }) {
  // The paths here are the relative paths the config and plugin resolve.
  const file = plugin
    ? new Blob(
        [
          zipSync(
            {
              "config.json5": strToU8(source),
              "plugins/deploy/plugin.json5": strToU8(plugin.definition),
              "plugins/deploy/deploy.json": strToU8(plugin.data),
            },
            { level: 0 },
          ).slice().buffer,
        ],
        { type: "application/zip" },
      )
    : new Blob([source], { type: "text/plain;charset=utf-8" });
  const link = document.createElement("a");
  link.href = URL.createObjectURL(file);
  link.download = plugin ? "cc-candybar-deploy.zip" : "config.json5";
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(link.href), 1000);
}
