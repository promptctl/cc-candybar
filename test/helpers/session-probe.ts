// The in-page observer the visible WebKit tests read a live panel through,
// bundled as a script a staged panel can load.
import { buildSync } from "esbuild";

export function sessionProbe(): string {
  return buildSync({
    entryPoints: ["test/browser/window-session.ts"],
    bundle: true,
    write: false,
    format: "iife",
    globalName: "CandybarSession",
    platform: "browser",
    target: "es2022",
  }).outputFiles[0]!.text;
}
