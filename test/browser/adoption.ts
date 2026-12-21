import { strFromU8, type Unzipped } from "fflate";

// [LAW:one-source-of-truth] What an author carries from the Qwen page to a
// fresh project, and where the test serves it to that project's page.

// What Copy and Get service kit handed over.
export interface Adoption {
  // The config Copy put on the clipboard.
  config: string;
  // The zip Get service kit downloaded, in base64.
  kitBase64: string;
}

// [LAW:parse-dont-validate] The homepage's landing, as the test reads it.
export function adoptionOf(landed: unknown): Adoption {
  const { config, kitBase64 } = (landed ?? {}) as Record<string, unknown>;
  if (typeof config !== "string" || !config) throw Error(`The homepage landed no copied config: ${JSON.stringify(landed)?.slice(0, 200)}`);
  if (typeof kitBase64 !== "string" || !kitBase64) throw Error("The homepage landed no downloaded kit");
  return { config, kitBase64 };
}

// The fresh project's files, relative to the built site.
export const ADOPTED = { config: "adopted/config.json5", kit: "adopted/kit.zip" } as const;

// One file of a kit or of one of its plugins, named when it is missing.
export function fileOf<T>(files: Record<string, T>, name: string): T {
  const file = files[name];
  if (file === undefined) throw Error(`The kit has no ${name}: it holds ${Object.keys(files).join(", ")}`);
  return file;
}

// A plugin's files from a downloaded kit, by their names in the plugin, as
// an author unzips them beside their config.
export function kitPlugin(kit: Unzipped, name: string): Record<string, string> {
  const folder = `plugins/${name}/`;
  const files = Object.fromEntries(
    Object.entries(kit)
      .filter(([path]) => path.startsWith(folder) && !path.endsWith("/"))
      .map(([path, bytes]) => [path.slice(folder.length), strFromU8(bytes)]),
  );
  if (!Object.keys(files).length) throw Error(`The kit has no ${folder}: it holds ${Object.keys(kit).join(", ")}`);
  return files;
}
