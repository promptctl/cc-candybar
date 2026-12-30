import path from "node:path";
import { build } from "esbuild";
import { studyFile } from "./studies.mjs";

// Bundle catalogue-owned clients alongside their pages. Clients sharing a
// destination directory can also share content-addressed dependencies.
// The adjacent entry URLs use each client's name, independent of its source folder.
export async function buildStudyClients(root, entries) {
  const clients = new Map();
  for (const entry of entries) {
    if (!("entryPoint" in entry)) continue;
    const folder = path.posix.dirname(studyFile(entry.href));
    const outdir = path.join(root, folder, "app");
    if (!clients.has(outdir)) clients.set(outdir, new Set());
    clients.get(outdir).add(entry.entryPoint);
  }
  for (const [outdir, entryPoints] of clients)
    await build({ entryPoints: [...entryPoints], outdir, entryNames: "[name]", bundle: true, splitting: true, format: "esm", minify: true });
}
