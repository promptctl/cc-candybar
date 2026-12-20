// [LAW:one-source-of-truth] What an author carries from the Qwen page to a
// fresh project, and where the test serves it to that project's page.

// What Copy and Get service kit handed over.
export interface Adoption {
  // The config Copy put on the clipboard.
  config: string;
  // The zip Get service kit downloaded, as a data URL.
  kit: string;
}

// The fresh project's files, relative to the built site.
export const ADOPTED = { config: "adopted/config.json5", kit: "adopted/kit.zip" } as const;
